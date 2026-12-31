#!/usr/bin/env python3
"""Build an unsigned ACO system-only update from a verified official release.

Run python3 aco/release/build-system-update.py BASE NEW with a fresh version. Signing and
publication stay in build-runtime-release.sh. The application binaries, UI,
compatibility minimums and component sources retain their base build identity.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
from concurrent.futures import ThreadPoolExecutor

ROOT = Path(__file__).resolve().parents[2]
IMAGE = ROOT / "aco/image"
RELEASE = ROOT / "release-runtime"
ZST = "runtime-linux-x64.tar.zst"
GZ = "runtime-linux-x64.tar.gz"
EXE = "t3-linux-x64"
EXTRA = ("pac-node-linux-amd64", "aco-component-sources.tar.gz")


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def metadata(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return {"sha256": h.hexdigest(), "size": path.stat().st_size}


def base_release(version, script):
    cache = RELEASE / "base-archives" / version
    cache.mkdir(parents=True, exist_ok=True)

    def fetch(name, expected=None):
        path = cache / name
        if not path.exists():
            url = f"https://www.pac.computer/runtime/{version}/{name}"
            with tempfile.NamedTemporaryFile(dir=cache) as f:
                subprocess.run(["curl", "--proto", "=https", "--proto-redir", "=https",
                                "-fsSL", "--retry", "3", "--max-time", "900", "--max-filesize",
                                str(expected["size"] if expected else 1024 * 1024), url],
                               stdout=f, check=True)
                if expected:
                    require(metadata(Path(f.name)) == expected, "invalid download: " + name)
                os.link(f.name, path)
        require(not path.is_symlink() and path.is_file(), "invalid cache entry: " + name)
        if expected:
            require(metadata(path) == expected, "invalid cached asset: " + name)
        return path

    manifest, sig = fetch("manifest.json"), fetch("manifest.sig")
    keys = re.findall(r'^ACO_RELEASE_KEYS="([^"]+)"$', script, re.M)
    require(len(keys) == 2 and keys[0] == keys[1], "installer and updater trust sets differ")
    verify = ROOT / "aco/release/release-signing.sh"
    require(any(subprocess.run([verify, "verify", key, manifest, sig], env=dict(os.environ, TMPDIR=str(cache)))
                .returncode == 0 for key in keys[0].split()), "invalid release signature")
    metadata_in = json.loads(manifest.read_bytes())
    require(metadata_in["version"] == version, "wrong base version")
    require(set(metadata_in["assets"]) == {EXE, ZST, GZ, *EXTRA}, "unexpected base assets")
    for name in (ZST, *EXTRA):
        fetch(name, metadata_in["assets"][name])
    return cache, metadata_in


def overlay(script):
    updater, = re.findall(r"<<'AGENT'\n(.*?)^AGENT$", script, re.M | re.S)
    subprocess.run(["bash", "-n"], input=updater.encode(), check=True)
    files = {"pac-system/bin/" + name: (updater.encode(), 0o755) for name in ("pac-agent", "aco-updater")}
    helper = ROOT / "aco" / "tools" / "desktop-ip.py"
    require(not helper.is_symlink(), "unexpected desktop helper link")
    files["pac-system/bin/aco-desktop-ip"] = (helper.read_bytes(), 0o755)
    for name in ("aco-desktop-route", "pac-desktop-route.service", "pac-desktop-route.path"):
        folder, mode = ("bin", 0o755) if name == "aco-desktop-route" else ("systemd", 0o644)
        path = IMAGE / name
        require(not path.is_symlink(), "unexpected link " + name)
        files[f"pac-system/{folder}/{name}"] = (path.read_bytes(), mode)
    for name, mode in (("manager.py", 0o755), ("portable.py", 0o644), ("settings.py", 0o755)):
        path = IMAGE / "desktop-apps" / name
        require(not path.is_symlink(), "unexpected link " + name)
        files["pac-system/desktop-apps/" + name] = (path.read_bytes(), mode)
    return files


def add(archive, name, data, mode=0o644):
    info = tarfile.TarInfo(name)
    info.mode, info.size = mode, len(data)
    archive.addfile(info, io.BytesIO(data))


def index_of(files):
    return b"".join(files[name].encode() + b"  " + name + b"\n" for name in sorted(files))


def assemble(old, new, packed, dest, changes):
    # Never extract the Linux file tree onto a case-insensitive Mac volume.
    base = f"t3-{old}-linux-x64"
    target = f"t3-{new}-linux-x64"
    original, index = {}, None
    raw = dest / "runtime.tar"
    with subprocess.Popen(["zstd", "-dqc", packed], stdout=subprocess.PIPE) as unzip, \
            tarfile.open(fileobj=unzip.stdout, mode="r|", bufsize=1024*1024) as src, \
            tarfile.open(raw, "w", format=tarfile.GNU_FORMAT) as out:
        for item in src:
            root, _, name = item.name.partition("/")
            require(root == base and (item.isdir() or item.isfile()), "unexpected entry " + item.name)
            require(".." not in name.split("/") and not name.startswith("/") and
                    "\\" not in name and "\n" not in name, "unexpected path " + name)
            if item.isdir():
                item.name = target + "/" + name
                out.addfile(item)
                continue
            data = src.extractfile(item).read()
            if name == ".pac-index":
                require(index is None, "duplicate index")
                index = data
                continue
            key = os.fsencode(name)
            require(key not in original, "duplicate entry " + name)
            original[key] = hashlib.sha256(data).hexdigest()
            if name == "t3":
                (dest / EXE).write_bytes(data)
            if name not in changes:
                add(out, target + "/" + name, data, item.mode)
        unzip.stdout.read()
        require(unzip.wait() == 0, "zstd decompression failed")
        require(index_of(original) == index, "base index mismatch")
        updated = original.copy()
        for name, (data, mode) in changes.items():
            add(out, target + "/" + name, data, mode)
            updated[name.encode()] = hashlib.sha256(data).hexdigest()
        index = index_of(updated)
        add(out, target + "/.pac-index", index)
    (dest / EXE).chmod(0o755)
    delta = dest / "delta.tar"
    with tarfile.open(delta, "w") as out:
        add(out, ".pac-index", index)
        for name, (data, mode) in changes.items():
            add(out, "files/" + name, data, mode)
    print(f"Verified {len(original)} base files. Overlay:", *changes, flush=True)
    return raw, delta


def compress(src, dest):
    cmd = ["gzip", "-n", "-6", "-c"] if dest.name == GZ else ["zstd", "-q", "-10", "-T2", "-c"]
    with dest.open("wb") as out:
        subprocess.run([*cmd, src], stdout=out, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("version")
    args = parser.parse_args()
    old, new = args.base, args.version
    require(all(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", v) for v in (old, new)), "invalid version")
    require(tuple(map(int, new.split("."))) > tuple(map(int, old.split("."))), "version must increase")
    require(not (RELEASE / new).exists(), "output already exists")
    script = (IMAGE / "bootstrap.sh").read_text()
    cache, base = base_release(old, script)
    with tempfile.TemporaryDirectory(dir=RELEASE) as work:
        dest = Path(work) / new
        dest.mkdir()
        raw, delta = assemble(old, new, cache / ZST, dest, overlay(script))
        require(metadata(dest / EXE) == base["assets"][EXE], "unexpected t3 binary")
        for name in EXTRA:
            shutil.copyfile(cache / name, dest / name)
        patch = f"delta-from-{old}.tar.zst"
        with ThreadPoolExecutor(3) as pool:
            jobs = [pool.submit(compress, src, dest / name) for src, name in
                    ((raw, ZST), (raw, GZ), (delta, patch))]
            for job in jobs:
                job.result()
        raw.unlink()
        delta.unlink()
        manifest = dict(version=new, requires=base["requires"],
                        assets={name: metadata(dest / name) for name in base["assets"]},
                        deltas={old: dict(file=patch, **metadata(dest / patch))})
        (dest / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")) + "\n")
        require(not (RELEASE / new).exists(), "output already exists")
        dest.rename(RELEASE / new)
        print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
