#!/usr/bin/python3 -I
"""Fixed catalog for the Agent desktop on Debian 13. Never run desktop apps as root."""

import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
from typing import NamedTuple

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import portable


class AptApp(NamedTuple):
    name: str
    mb: int
    command: str
    packages: tuple[str, ...]


# Match the UI locales passed to desktop applications by the ACO server.
UI_LOCALES = ("en_US", "de_DE", "es_ES", "fr_FR", "ja_JP", "ko_KR",
              "pl_PL", "pt_BR", "ru_RU", "sv_SE", "zh_CN")
OFFICE_LANGUAGES = ("de", "es", "fr", "ja", "ko", "pl", "pt-br", "ru", "sv", "zh-cn")
MOZILLA_LANGUAGES = ("de", "es-es", "fr", "ja", "ko", "pl", "pt-br", "ru", "sv-se", "zh-cn")

# Estimates include typical dependencies. Shared packages are only installed once.
SYSTEM = {
    "chrome": ("Google Chrome", 420, ("/opt/google/chrome/chrome", "/usr/bin/google-chrome-stable")),
    "python": ("Python 3", 35, ("/usr/bin/python3",)),
    "node": ("Node.js", 120, ("/opt/pac/node/bin/node", "/usr/local/bin/node", "/usr/bin/node")),
    "git": ("Git", 50, ("/usr/bin/git",)),
}
# Every entry is a graphical or command line package from Debian 13 main. The first package owns
# the command, which is relative to /usr/bin unless it is absolute.
APT = {
    "firefox": AptApp("Firefox", 320, "firefox-esr",
                      ("firefox-esr", *("firefox-esr-l10n-" + lang for lang in MOZILLA_LANGUAGES))),
    "thunderbird": AptApp("Thunderbird", 330, "thunderbird",
                          ("thunderbird", *("thunderbird-l10n-" + lang for lang in MOZILLA_LANGUAGES))),
    "telegram": AptApp("Telegram", 175, "telegram-desktop", ("telegram-desktop",)),
    "okular": AptApp("Okular", 255, "okular", ("okular",)),
    "xournalpp": AptApp("Xournal++", 15, "xournalpp", ("xournalpp",)),
    "pdfarranger": AptApp("PDF Arranger", 16, "pdfarranger", ("pdfarranger",)),
    "calibre": AptApp("calibre", 665, "calibre", ("calibre",)),
    "zim": AptApp("Zim", 5, "zim", ("zim",)),
    "scribus": AptApp("Scribus", 290, "scribus", ("scribus",)),
    "krita": AptApp("Krita", 475, "krita", ("krita",)),
    "darktable": AptApp("darktable", 75, "darktable", ("darktable",)),
    "vlc": AptApp("VLC", 65, "vlc", ("vlc",)),
    "audacity": AptApp("Audacity", 75, "audacity", ("audacity",)),
    "obs": AptApp("OBS Studio", 90, "obs", ("obs-studio",)),
    "shotcut": AptApp("Shotcut", 360, "shotcut", ("shotcut",)),
    "handbrake": AptApp("HandBrake", 35, "ghb", ("handbrake",)),
    "librecad": AptApp("LibreCAD", 110, "librecad", ("librecad",)),
    "geany": AptApp("Geany", 16, "geany", ("geany",)),
    "sqlitebrowser": AptApp("DB Browser for SQLite", 50, "sqlitebrowser", ("sqlitebrowser",)),
    "meld": AptApp("Meld", 10, "meld", ("meld",)),
    "filezilla": AptApp("FileZilla", 45, "filezilla", ("filezilla",)),
    "remmina": AptApp("Remmina", 12, "remmina",
                      ("remmina", "remmina-plugin-rdp", "remmina-plugin-vnc")),
    "keepassxc": AptApp("KeePassXC", 75, "keepassxc", ("keepassxc-full",)),
    "fileroller": AptApp("File Roller", 46, "file-roller", ("file-roller",)),
    "calculator": AptApp("Calculator", 48, "gnome-calculator", ("gnome-calculator",)),
    "flameshot": AptApp("Flameshot", 38, "flameshot", ("flameshot",)),
    "qbittorrent": AptApp("qBittorrent", 56, "qbittorrent", ("qbittorrent",)),
    "stellarium": AptApp("Stellarium", 660, "stellarium", ("stellarium",)),
    "supertuxkart": AptApp("SuperTuxKart", 810, "/usr/games/supertuxkart", ("supertuxkart",)),
    "ffmpeg": AptApp("FFmpeg", 175, "ffmpeg", ("ffmpeg",)),
    "imagemagick": AptApp("ImageMagick", 20, "convert", ("imagemagick",)),
    "libreoffice": AptApp("LibreOffice", 435, "libreoffice",
                          ("libreoffice", "libreoffice-gtk3",
                           *("libreoffice-l10n-" + lang for lang in OFFICE_LANGUAGES))),
    "gimp": AptApp("GIMP", 220, "gimp", ("gimp",)),
    "inkscape": AptApp("Inkscape", 155, "inkscape", ("inkscape",)),
    "kdenlive": AptApp("Kdenlive", 965, "kdenlive", ("kdenlive",)),
    "openscad": AptApp("OpenSCAD", 65, "openscad", ("openscad",)),
    "kicad": AptApp("KiCad", 810, "kicad", ("kicad", "kicad-symbols", "kicad-footprints")),
    "qgis": AptApp("QGIS", 1145, "qgis", ("qgis",)),
    "paraview": AptApp("ParaView", 1545, "paraview", ("paraview",)),
    "gcc": AptApp("GCC", 220, "gcc", ("gcc", "libc6-dev")),
}
DEFAULT_APT = ("firefox", "ffmpeg", "imagemagick", "libreoffice")
DEFAULT_PORTABLE = ("blender", "godot")
BASE = """
python3 python3-gi gir1.2-gtk-3.0 locales curl ca-certificates tar xz-utils unzip
xauth xvfb x11-utils dbus-x11 desktop-file-utils mesa-utils libgl1-mesa-dri
libpulse-mainloop-glib0 libpcre2-16-0 libxkbcommon-x11-0 libxcb-cursor0 libxcb-icccm4 libxcb-image0
libxcb-keysyms1 libxcb-render-util0 libglu1-mesa libxrender1 libsm6 libxt6t64 libxss1
libpulse0 libnss3 libxcb-xinerama0 libxkbcommon0 libxcb-xinput0 libxcb-util1
libxcb-shape0 libxcb-randr0 libxi6 libxfixes3 libxxf86vm1 libxrandr2 libxcursor1
libxinerama1 libegl1 libgl1 libdbus-1-3 libxcomposite1 libxdamage1 libgbm1 libasound2t64
""".split()
STATE = Path("/var/lib/pac-desktop-apps")
APT_GET = (
    "/usr/bin/apt-get", "-o", "Dir::Etc::sourcelist=sources.list.d/debian.sources",
    "-o", "Dir::Etc::sourceparts=-", "-o", "APT::Get::List-Cleanup=0",
    "-o", "Acquire::Retries=2", "-o", "DPkg::Lock::Timeout=60",
)


def output(*args):
    return subprocess.check_output(args, text=True, stdin=subprocess.DEVNULL).splitlines()


def run(*args):
    subprocess.run(args, check=True, stdin=subprocess.DEVNULL)


def packages():
    lines = output("/usr/bin/dpkg-query", "-W", "-f=${db:Status-Status} ${binary:Package}\\n")
    return {line.split()[1].removesuffix(":amd64") for line in lines if line.startswith("installed ")}


def apt_installed(app, present):
    return app.packages[0] in present and os.access(os.path.join("/usr/bin", app.command), os.X_OK)


def catalog():
    present = packages()
    for key, (name, mb, paths) in SYSTEM.items():
        found = any(os.access(path, os.X_OK) for path in paths)
        yield dict(id=key, name=name, installed=found, required=True, bytes=mb * 1_000_000)
    for key, app in APT.items():
        yield dict(id=key, name=app.name, installed=apt_installed(app, present),
                   required=False, bytes=app.mb * 1_000_000)
    for key, (name, size) in portable.APPS.items():
        yield dict(id=key, name=name, installed=portable.installed(key), required=False, bytes=size)


def owned():
    try:
        return set(json.loads((STATE / "packages.json").read_text()))
    except FileNotFoundError:
        return set()


def remember(names):
    temp = STATE / "packages.new"
    temp.write_text(json.dumps(sorted(names)))
    temp.replace(STATE / "packages.json")


def changes(plan, action):
    return {line.split()[1].removesuffix(":amd64") for line in plan if line.startswith(action + " ")}


def install_packages(names):
    before = packages()
    if set(names) <= before:
        return
    print("正在刷新软件列表…", flush=True)
    run(*APT_GET, "update", "--error-on=any")
    args = (*APT_GET, "--no-install-recommends", "--no-remove", "install", *names)
    new = changes(output(*args, "--simulate"), "Inst") - before
    run(*args, "-y")
    after = packages()
    remember(((owned() & before) | new) & after)
    if not set(names) <= after:
        raise RuntimeError("未能确认所有软件包均已安装。")


def remove_packages(app):
    present = packages()
    tracked = owned() & present
    # Companion packages may have been installed by the user before this manager.
    targets = {app.packages[0]} & present
    targets.update(set(app.packages[1:]) & tracked)
    if not targets:
        return
    # Ask APT what would be orphaned, but never execute a system-wide autoremove.
    # Keep manual packages, the GUI/portable runtime, and other applications.
    previous_orphans = changes(output(*APT_GET, "--simulate", "autoremove"), "Remv")
    plan = output(*APT_GET, "--simulate", "--auto-remove", "remove", *sorted(targets))
    automatic = {name.removesuffix(":amd64") for name in output("/usr/bin/apt-mark", "showauto")}
    protected = set(BASE) | {other.packages[0] for other in APT.values()}
    targets |= (changes(plan, "Remv") & tracked & automatic) - protected - previous_orphans
    plan = output(*APT_GET, "--simulate", "--no-auto-remove", "remove", *sorted(targets))
    if changes(plan, "Remv") != targets or changes(plan, "Inst") or changes(plan, "Purg"):
        raise RuntimeError("其他软件仍需要这些组件，已取消卸载。")
    # dpkg receives only this exact set and rechecks dependencies under its lock.
    # It cannot silently extend the removal plan or purge configuration files.
    run("/usr/bin/dpkg", "--remove", *sorted(targets))
    remaining = packages()
    remember(tracked & remaining)
    if targets & remaining:
        raise RuntimeError("未能确认软件已卸载。")


def bake():
    install_packages([*BASE, *(pkg for key in DEFAULT_APT for pkg in APT[key].packages)])
    available = set(output("/usr/bin/locale", "-a"))
    for locale in UI_LOCALES:
        if locale + ".utf8" not in available:
            run("/usr/bin/localedef", "-i", locale, "-f", "UTF-8", locale + ".UTF-8")
    for key in DEFAULT_PORTABLE:
        if not portable.installed(key):
            portable.install(key)
    required = set(DEFAULT_APT + DEFAULT_PORTABLE) | {"python", "node", "git"}
    missing = [row["name"] for row in catalog() if row["id"] in required and not row["installed"]]
    if missing:
        raise RuntimeError("缺少预装软件：" + ", ".join(missing))


def change(action, key):
    print(("正在安装 " if action == "install" else "正在卸载 ") + key, flush=True)
    if key in APT:
        app = APT[key]
        if action == "install":
            install_packages(app.packages)
        else:
            remove_packages(app)
        installed = apt_installed(app, packages())
    else:
        if action == "install":
            if not portable.installed(key):
                portable.install(key)
        else:
            portable.remove(key)
        installed = portable.installed(key)
    if installed != (action == "install"):
        raise RuntimeError("软件状态与请求不符，请刷新后重试。")
    print("已完成。", flush=True)


def base_release():
    """os-release of the base system. ACO shows its own name and keeps this copy beside it."""
    kept = Path("/usr/lib/os-release.debian")
    return (kept if kept.is_file() else Path("/etc/os-release")).read_text()


def main(args):
    factory = args == ["bake"] and "SUDO_USER" not in os.environ
    if args == ["list"]:
        print(json.dumps(list(catalog()), ensure_ascii=False))
        return
    if not factory and not (len(args) == 2 and args[0] in ("install", "remove")
                            and args[1] not in SYSTEM and (args[1] in APT or args[1] in portable.APPS)):
        raise ValueError("仅允许安装或卸载列表中的可选软件。")
    if os.geteuid() != 0:
        raise PermissionError("需要管理员权限。")
    os.chdir("/")
    os.umask(0o022)
    os.environ.clear()
    os.environ.update(PATH="/usr/sbin:/usr/bin:/sbin:/bin", HOME="/root", LC_ALL="C.UTF-8",
                      DEBIAN_FRONTEND="noninteractive", NEEDRESTART_MODE="l")
    if (os.uname().machine != "x86_64" or not Path("/etc/apt/sources.list.d/debian.sources").is_file()
            or 'VERSION_CODENAME=trixie' not in base_release().splitlines()):
        raise RuntimeError("需要基于 Debian 13 amd64 的 ACO 系统盘和官方软件源。")
    STATE.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(STATE, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("另一项软件变更正在进行，请稍后重试。") from None
        if factory:
            bake()
        else:
            change(*args)
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
