"""Only an official, complete Linux ACO archive can become a service release."""
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
from pathlib import Path

from bundle import KEYS, SIGNER

ORIGIN = "https://www.pac.computer/runtime"
ARCHIVE = "runtime-linux-x64.tar.zst"
GIB = 1024**3
MIN_FREE = 512 * 1024**2


class Refused(Exception):
    pass


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}", value, re.ASCII):
        raise Refused("Expected an exact ACO version such as 0.5.55")
    return tuple(map(int, value.split(".")))


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def space(directory, size):
    if shutil.disk_usage(directory).free < size + MIN_FREE:
        raise Refused(f"Insufficient disk space on {directory} including the 512 MiB safety margin")


def fetch(work, source, target, name, limit):
    dest = work / name
    if source is None:
        status = subprocess.check_output([
            "curl", "-qfsS", "--proto", "=https", "--location", "--proto-redir", "=https",
            "--max-redirs", "4", "--connect-timeout", "15", "--max-time", "1200",
            "--retry", "2", "--max-filesize", str(limit), "-w", "%{http_code}", "-o", dest,
            f"{ORIGIN}/{target}/{name}",
        ])
        if status != b"200":
            raise Refused(f"Unexpected response for {name}")
    else:
        # Copy to a private directory before verifying. A mutable source is never extracted in place.
        fd = os.open(source / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as incoming, dest.open("xb") as out:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise Refused(f"Expected a regular file for {name}")
            remaining = limit + 1
            while remaining and (chunk := incoming.read(min(remaining, 1024**2))):
                remaining -= len(chunk)
                out.write(chunk)
    if not 0 < dest.stat().st_size <= limit:
        raise Refused(f"Invalid size for {name}")
    return dest


def verified_asset(work, source, target):
    version(target)
    manifest = fetch(work, source, target, "manifest.json", 1024**2)
    signature = fetch(work, source, target, "manifest.sig", 4096)
    if not any(subprocess.run(
        ["bash", "-s", "--", "verify", key, manifest, signature],
        input=SIGNER.encode(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={"PATH": os.environ["PATH"], "TMPDIR": str(work)}, check=False,
    ).returncode == 0 for key in KEYS):
        raise Refused("Untrusted ACO manifest signature")
    payload = json.loads(manifest.read_bytes())
    if payload.get("version") != target:
        raise Refused("Signed manifest belongs to a different ACO version")
    asset = payload["assets"][ARCHIVE]
    size = asset["size"]
    if type(size) is not int or not 0 < size <= 2 * GIB or not re.fullmatch(r"[a-f0-9]{64}", asset["sha256"]):
        raise Refused("Invalid signed asset description")
    space(work, size)
    archive = fetch(work, source, target, ARCHIVE, size)
    if archive.stat().st_size != size or sha256(archive) != asset["sha256"]:
        raise Refused("ACO archive size or digest mismatch")
    return archive


def unpack(archive, tree):
    # The release builder rejects links. Create files explicitly, never apply archive owners,
    # special permissions, devices, or writes through links as the host administrator.
    top = None
    directories = {tree}

    def directory(path):
        if path not in directories:
            directory(path.parent)
            path.mkdir(mode=0o755)
            directories.add(path)

    remaining = min(6 * GIB, shutil.disk_usage(tree).free - MIN_FREE)
    checked = 0
    with subprocess.Popen(["zstd", "-qdc", archive], stdout=subprocess.PIPE) as decoder:
        try:
            with tarfile.open(fileobj=decoder.stdout, mode="r|", bufsize=65536) as entries:
                for entry in entries:
                    path = Path(entry.name)
                    if (not path.parts or len(path.parts) > 128 or path.is_absolute() or ".." in path.parts or
                            not (entry.isdir() or entry.isreg()) or entry.size < 0):
                        raise Refused("Invalid member in ACO archive")
                    top = top or path.parts[0]
                    if path.parts[0] != top or (len(path.parts) < 2 and not entry.isdir()):
                        raise Refused("Invalid ACO archive layout")
                    dest = tree.joinpath(*path.parts[1:])
                    # Small files and directories also consume blocks. Account for concurrent
                    # writes while extracting the larger assets.
                    size = max(4096, (entry.size + 4095) // 4096 * 4096)
                    remaining -= size
                    checked += size
                    if remaining < 0:
                        raise Refused("Insufficient space or oversized ACO archive")
                    if checked >= 16 * 1024**2:
                        space(tree, size)
                        checked = 0
                    if entry.isdir():
                        directory(dest)
                        continue
                    directory(dest.parent)
                    with entries.extractfile(entry) as src, dest.open("xb") as out:
                        shutil.copyfileobj(src, out, 1024**2)
                    dest.chmod(0o755 if entry.mode & 0o111 else 0o644)
            # A tar reader can finish before the zstd frame footer.
            while decoder.stdout.read(1024**2):
                pass
        finally:
            decoder.stdout.close()
    if decoder.returncode:
        raise Refused("Invalid compressed ACO archive")
    space(tree, 0)


def verify_tree(tree, digest):
    index = tree / ".pac-index"
    if tree.is_symlink() or index.is_symlink() or not digest or sha256(index) != digest:
        raise Refused("ACO release index changed")
    expected = set()
    for row in index.read_text().splitlines():
        name = row[66:]
        if (not re.fullmatch(r"[a-f0-9]{64}  .+", row) or Path(name).is_absolute()
                or ".." in Path(name).parts or name in expected):
            raise Refused("Invalid ACO file index")
        expected.add(name)
    if not {"t3", "client/index.html", "pac-cli/pac"} <= expected or not os.access(tree / "t3", os.X_OK):
        raise Refused("Incomplete ACO runtime or web client")
    for folder, dirs, files in os.walk(tree):
        for name in [*dirs, *files]:
            path = Path(folder, name)
            entry = path.lstat()
            mode = entry.st_mode
            if entry.st_uid != os.geteuid() or mode & 0o022:
                raise Refused("Unexpected owner or writable file in ACO release")
            if stat.S_ISDIR(mode):
                continue
            rel = str(path.relative_to(tree))
            if not stat.S_ISREG(mode) or (rel != ".pac-index" and rel not in expected):
                raise Refused("Unexpected file in ACO release")
    result = subprocess.run(["sha256sum", "--quiet", "--strict", "--check", ".pac-index"],
                            cwd=tree, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if result.returncode:
        raise Refused("ACO file checksum verification failed")


def stage(root, source, target, *, scratch=None):
    version(target)
    final = root / target
    with tempfile.TemporaryDirectory(prefix=".install-", dir=scratch or root) as tmp:
        work = Path(tmp)
        archive = verified_asset(work, source, target)
        tree = work / "tree"
        tree.mkdir(mode=0o755)
        unpack(archive, tree)
        digest = sha256(tree / ".pac-index")
        verify_tree(tree, digest)
        if final.exists() or final.is_symlink():
            verify_tree(final, digest)
        else:
            tree.rename(final)
        return digest
