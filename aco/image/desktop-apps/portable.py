"""Pinned upstream desktop builds that Debian 13 does not package natively."""
import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
from typing import NamedTuple


class Package(NamedTuple):
    name: str
    size: int
    url: str
    digest: str
    executable: str
    icon: str


PACKAGES = Path("/opt/pac/desktop-apps/packages")
BIN = Path("/usr/local/bin")
MENU = Path("/usr/local/share/applications")
SANDBOX = Path("/opt/google/chrome/chrome-sandbox")
BUILDS = {
    "blender": Package(
        "Blender", 1_395_671_040,
        "https://download.blender.org/release/Blender4.3/blender-4.3.2-linux-x64.tar.xz",
        "4da1c956673c0485e63054e563ee69198cc8f80d8157dd7592dffc8a6a5592e6",
        "blender", "blender.svg",
    ),
    "godot": Package(
        "Godot", 138_928_128,
        "https://github.com/godotengine/godot/releases/download/4.8-stable/Godot_v4.8-stable_linux.x86_64.zip",
        "df6cc1aa1dab73ae61bfe9607a4cbcd8e9d8312f1c2792bc7234c2c3bb3b8893",
        "Godot_v4.8-stable_linux.x86_64", "icon.svg",
    ),
    "freecad": Package(
        "FreeCAD", 3_004_047_360,
        "https://github.com/FreeCAD/FreeCAD/releases/download/26.3/FreeCAD_26.3-Linux-x86_64.AppImage",
        "e2028091b1e4168ce75f62f49e9a6694932f7865911a712efed1368ee96c39b2",
        "AppRun", "org.freecad.FreeCAD.svg",
    ),
    "slicer": Package(
        "3D Slicer", 1_753_706_496,
        "https://download.slicer.org/bitstream/6aa1beb7ce9de556d3010204",
        "ac76c5061a8fff20d4e59732855f74360930fd4891450085bcbc6a8eb1a1f4ad"
        "e9a1ca4fc633142661b714dbe8c4604306079f9546e52053faa5e6f99410cf76",
        "Slicer", "Slicer.png",
    ),
    "chromium": Package(
        "Chromium", 703_668_224,
        "https://storage.googleapis.com/chromium-browser-snapshots/Linux_x64/1771103/chrome-linux.zip",
        "1e6aa30a4b3e5c8fc5963d9ed43edd03a87e0883c9446372a3d388e7e8e03e50",
        "chrome", "product_logo_48.png",
    ),
}
APPS = {key: (build.name, build.size) for key, build in BUILDS.items()}


def _links(key):
    commands = ("Slicer", "slicer") if key == "slicer" else (key,)
    return {**{BIN / name: PACKAGES / key / "launch" for name in commands},
            MENU / f"pac-{key}.desktop": PACKAGES / key / "app.desktop"}


def _owned(path, key):
    marker = path / ".pac-app-id"
    return (not path.is_symlink() and not marker.is_symlink() and marker.is_file()
            and marker.read_text().strip() == key)


def _sandbox_available():
    return (SANDBOX.is_file() and SANDBOX.stat().st_uid == 0
            and SANDBOX.stat().st_mode & stat.S_ISUID and os.access(SANDBOX, os.X_OK))


def installed(key):
    build = BUILDS[key]
    path = PACKAGES / key
    return (_owned(path, key) and os.access(path / build.executable, os.X_OK)
            and os.access(path / "launch", os.X_OK)
            and all(link.is_symlink() and link.readlink() == target and target.is_file()
                    for link, target in _links(key).items())
            and (key != "chromium" or (bool(_sandbox_available())
                 and (path / "chrome-sandbox").is_symlink()
                 and (path / "chrome-sandbox").readlink() == SANDBOX)))


def _prepare_dirs():
    for directory in (PACKAGES, BIN, MENU):
        for part in [*reversed(directory.parents), directory]:
            if not part.exists():
                part.mkdir()
                part.chmod(0o755)
            if (part.is_symlink() or not part.is_dir() or part.stat().st_uid != 0
                    or part.stat().st_mode & 0o022):
                raise RuntimeError(f"Unsafe installation directory: {part}")


def _unprivileged(args, cwd, stdout=subprocess.DEVNULL):
    # nobody:nogroup. Never run a downloaded AppImage as root.
    subprocess.run(args, cwd=cwd, check=True, stdin=subprocess.DEVNULL, stdout=stdout,
                   user=65534, group=65534, extra_groups=[], umask=0o022, timeout=1200,
                   env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": "/nonexistent"})


def _download(target, url, digest):
    with target.open("xb") as output:
        _unprivileged(["/usr/bin/curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir",
                       "=https", "--max-filesize", "900000000", "--connect-timeout", "20",
                       "--max-time", "900", "--retry", "2", url], target.parent, output)
    with target.open("rb") as source:
        actual = hashlib.file_digest(source, "sha512" if len(digest) == 128 else "sha256")
    if actual.hexdigest() != digest:
        raise RuntimeError(f"Checksum mismatch for {url}")
    target.chmod(0o644)


def _extract(key, stage):
    build = BUILDS[key]
    archive = stage / "archive"
    print(f"Downloading {build.name}…", flush=True)
    _download(archive, build.url, build.digest)
    print(f"Verified {build.name}. Extracting…", flush=True)
    work = stage / "unpack"
    work.mkdir(mode=0o700)
    os.chown(work, 65534, 65534)
    if key == "freecad":
        archive.chmod(0o755)
        _unprivileged([archive, "--appimage-extract"], work)
        payload = work / "squashfs-root"
    elif key in ("chromium", "godot"):
        _unprivileged(["/usr/bin/unzip", "-q", archive], work)
        payload = work / "chrome-linux" if key == "chromium" else work
    else:
        _unprivileged(["/usr/bin/tar", "-xf", archive, "--strip-components=1"], work)
        payload = work
    stage.chmod(0o700)
    if payload.is_symlink() or not payload.is_dir():
        raise RuntimeError("Missing application directory")
    # FreeCAD's AppImage creates private directories and executables. Once
    # root owns the tree, pac must still be able to traverse it and run them.
    # X preserves the distinction between data and executable files.
    subprocess.run(["/usr/bin/chmod", "-R", "a+rX,go-w,ug-s", payload], check=True)
    subprocess.run(["/usr/bin/chown", "-hRP", "root:root", payload], check=True)
    payload.chmod(0o755)
    exe = payload / build.executable
    if exe.is_symlink() or not exe.is_file():
        raise RuntimeError(f"Missing executable: {build.executable}")
    exe.chmod(0o755)
    if key == "godot":
        stage.chmod(0o711)
        _download(stage / "godot.svg",
                  "https://raw.githubusercontent.com/godotengine/godot/4.8-stable/misc/logo/icon.svg",
                  "1443ae974842b81765d5b50e6a729ebbf41eba2e9e515ab0919f2ea5c8b8f475")
        (stage / "godot.svg").rename(payload / build.icon)
    return payload


def _write_launchers(key, payload):
    build = BUILDS[key]
    path = PACKAGES / key
    command = f'exec "{path / build.executable}"'
    script = "#!/bin/sh\n"
    if key == "chromium":
        # A system-owned Chromium looks for the sandbox next to its executable.
        # Reuse Google's maintained helper without installing a new setuid binary.
        (payload / "chrome-sandbox").symlink_to(SANDBOX)
        script += f"unset CHROME_USER_DATA_DIR CHROME_CONFIG_HOME\nexport CHROME_DEVEL_SANDBOX={SANDBOX}\n"
        command += ' --user-data-dir="${XDG_CONFIG_HOME:-$HOME/.config}/chromium"'
    script += command + ' "$@"\n'
    entry = (f"[Desktop Entry]\nType=Application\nName={build.name}\nExec={path}/launch\n"
             f"Icon={path / build.icon}\nTerminal=false\n")
    for name, content, mode in (("launch", script, 0o755), ("app.desktop", entry, 0o644),
                                (".pac-app-id", key + "\n", 0o644)):
        with (payload / name).open("x") as output:
            output.write(content)
            os.fchmod(output.fileno(), mode)


def install(key):
    build = BUILDS[key]
    _prepare_dirs()
    path = PACKAGES / key
    if installed(key):
        return
    if key == "chromium" and not _sandbox_available():
        raise RuntimeError("Install Google Chrome stable first to provide the Chromium sandbox.")
    if os.path.lexists(path) or any(os.path.lexists(link) for link in _links(key)):
        raise RuntimeError(f"Existing files for {build.name} cannot be overwritten.")
    with tempfile.TemporaryDirectory(dir=PACKAGES) as tmp:
        stage = Path(tmp)
        stage.chmod(0o711)
        payload = _extract(key, stage)
        _write_launchers(key, payload)
        payload.rename(path)
        try:
            for link, target in _links(key).items():
                # Slicer and slicer can be the same directory entry on a shared volume.
                if not (link.is_symlink() and link.readlink() == target):
                    link.symlink_to(target)
            if not installed(key):
                raise RuntimeError(f"Installation check failed for {build.name}")
        except BaseException:
            remove(key)
            raise


def remove(key):
    build = BUILDS[key]
    _prepare_dirs()
    path = PACKAGES / key
    if not _owned(path, key):
        if os.path.lexists(path):
            raise RuntimeError(f"Refusing to remove an unmanaged {build.name} directory.")
        return
    for link, target in _links(key).items():
        if link.is_symlink() and link.readlink() == target:
            link.unlink()
    shutil.rmtree(path)
