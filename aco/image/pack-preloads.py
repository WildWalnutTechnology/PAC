#!/usr/bin/env python3
"""Stream a deterministic, deduplicated docker-save archive from pinned PAC images."""

import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile
import tempfile

MIB = 1024 * 1024
MAX_BUNDLE = 12 * 1024 * MIB
HEX = r"[0-9a-f]{64}"


def require(valid, reason):
    if not valid:
        raise ValueError(reason)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def unpack(archive, temp):
    """Never extract a user-supplied path, link, device or directory."""
    blobs = {}
    manifest = None
    total = 0
    with tarfile.open(archive, mode="r|gz", bufsize=MIB) as source:
        for entry in source:
            total += entry.size
            require(total <= MAX_BUNDLE, "archive exceeds limit")
            if entry.name == "manifest.json":
                require(entry.isfile() and manifest is None and entry.size <= MIB, "bad manifest")
                manifest = json.load(source.extractfile(entry))
            elif re.fullmatch("blobs/sha256/" + HEX, entry.name):
                require(entry.isfile() and entry.name not in blobs, "invalid or duplicate blob")
                sha = entry.name.split("/")[-1]
                target = temp / sha
                with target.open("xb") as out:
                    stream = source.extractfile(entry)
                    for chunk in iter(lambda: stream.read(MIB), b""):
                        out.write(chunk)
                require(digest(target) == sha, "blob hash mismatch")
                blobs[entry.name] = target
    require(isinstance(manifest, list) and len(manifest) == 1, "expected one image")
    return manifest[0], blobs


def add(bundle, name, stream, size):
    header = tarfile.TarInfo(name)
    header.size = size
    bundle.addfile(header, stream)


def add_layer(bundle, path, expected, remaining, written):
    with tempfile.TemporaryFile(dir=path.parent) as raw, path.open("rb") as blob:
        # docker save writes either a gzip blob or an uncompressed layer tar.
        src = gzip.GzipFile(fileobj=blob) if blob.peek(2)[:2] == b"\x1f\x8b" else blob
        with src:
            sha = hashlib.sha256()
            for chunk in iter(lambda: src.read(MIB), b""):
                remaining -= len(chunk)
                require(remaining >= 0, "expanded bundle exceeds limit")
                sha.update(chunk)
                raw.write(chunk)
        require(sha.hexdigest() == expected, "layer diff_id mismatch")
        size = raw.tell()
        raw.seek(0)
        if expected not in written:
            add(bundle, f"layers/{expected}.tar", raw, size)
            written.add(expected)
    return remaining


def pack(folder, catalog, listing, dest):
    manifest = []
    seen = {}
    configs = set()
    written = set()
    tags = set()
    rows = {}
    remaining = MAX_BUNDLE
    with tarfile.open(fileobj=dest, mode="w|", bufsize=MIB) as bundle:
        for line in catalog.read_text().splitlines():
            slug, tag, sha, size = line.split("\t")
            require(re.fullmatch(r"[a-z0-9][a-z0-9._-]*", slug) and slug not in rows, "bad app name")
            require(re.fullmatch(r"[a-z0-9][a-z0-9_./-]*:[\w.-]+", tag) and tag not in tags, "bad tag")
            require(re.fullmatch(HEX, sha), "bad image hash")
            path = folder / f"{slug}-{sha[:12]}.tar.gz"
            require(path.stat().st_size == int(size) and digest(path) == sha, "bad app archive")
            with tempfile.TemporaryDirectory(dir=folder) as temp:
                image, blobs = unpack(path, Path(temp))
                require(image["RepoTags"] == [tag], "catalog tag mismatch")
                config = blobs[image["Config"]]
                require(config.stat().st_size <= 8 * MIB, "oversized image config")
                info = json.loads(config.read_bytes())
                require((info["os"], info["architecture"]) == ("linux", "amd64"), "wrong platform")
                require(info["rootfs"]["type"] == "layers", "unsupported rootfs")
                layers = []
                for name, key in zip(image["Layers"], info["rootfs"]["diff_ids"], strict=True):
                    require(re.fullmatch("sha256:" + HEX, key), "invalid layer digest")
                    diff_id = key.split(":")[1]
                    blob = blobs[name]
                    # Each digest is verified before being used as a cache key.
                    if name not in seen:
                        remaining = add_layer(bundle, blob, diff_id, remaining, written)
                        seen[name] = diff_id
                    require(seen[name] == diff_id, "inconsistent shared layer")
                    layers.append(f"layers/{diff_id}.tar")
                config_name = f"{config.name}.json"
                if config_name not in configs:
                    with config.open("rb") as stream:
                        add(bundle, config_name, stream, config.stat().st_size)
                    configs.add(config_name)
                manifest.append({"Config": config_name, "RepoTags": [tag], "Layers": layers})
                rows[slug] = f"{slug}\t{tag}\tsha256:{config.name}\n"
                tags.add(tag)
        require(rows, "empty catalog")
        payload = json.dumps(manifest, separators=(",", ":")).encode()
        add(bundle, "manifest.json", io.BytesIO(payload), len(payload))
    listing.write_text("".join(rows.values()))


def split(path, plan, output):
    """Retain one copy of identical file contents across different tar layers.

    Offsets address the unmodified docker-save stream, including tar headers
    and padding. Do not extract any paths or reserialize layer metadata.
    """
    positions = {}
    copies = {}
    with tarfile.open(path, "r:") as bundle:
        for layer in bundle:
            if not layer.name.startswith("layers/") or not layer.isfile():
                continue
            with tarfile.open(fileobj=bundle.extractfile(layer), mode="r:") as entries:
                for item in entries:
                    if not item.isfile() or item.sparse is not None or item.size < 16384:
                        continue
                    if item.offset_data + item.size > layer.size:
                        raise ValueError("payload outside layer")
                    with entries.extractfile(item) as data:
                        key = (item.size, hashlib.file_digest(data, "sha256").digest())
                    start = layer.offset_data + item.offset_data
                    first = positions.setdefault(key, start)
                    if first != start:
                        copies[first] = (first, item.size)
                        copies[start] = (first, item.size)
    ranges = [[pos, *copies[pos]] for pos in sorted(copies)]
    total = path.stat().st_size
    require(0 < total <= MAX_BUNDLE, "oversized Docker archive")
    digest = hashlib.sha256()
    with path.open("rb") as src:
        def transfer(length, keep):
            require(length >= 0, "overlapping payloads")
            while length:
                data = src.read(min(length, MIB))
                require(data, "incomplete layer")
                digest.update(data)
                if keep:
                    output.write(data)
                length -= len(data)

        for start, first, size in ranges:
            transfer(start - src.tell(), True)
            transfer(size, start == first)
        transfer(total - src.tell(), True)
    plan.write_text(json.dumps({"size": total, "sha256": digest.hexdigest(), "ranges": ranges}))


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        archive = Path(tmp) / "docker-save.tar"
        with archive.open("xb") as output:
            pack(folder, Path(sys.argv[2]), Path(sys.argv[3]), output)
        split(archive, Path(sys.argv[4]), sys.stdout.buffer)
