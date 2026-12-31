#!/usr/bin/python3 -I
"""Agent desktop adapter for the PCManFM session started by ACO (including 0.5.35)."""
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

PCMANFM = "/usr/bin/pcmanfm"
WALLPAPERS = Path("/opt/pac/desktop-apps/wallpapers")
DEFAULT = ("starry", "dark", 0)


def selection(value):
    match = re.fullmatch(r"pac:([a-z]+|#[0-9a-f]{6}):(light|dark):([0-9]{1,2})", value)
    if not match or int(match[3]) > 60:
        return DEFAULT
    # Older PAC App versions publish the stock clouds on every foreground event.
    if match[1] == "tide" and int(match[3]) == 0:
        return DEFAULT
    return match[1], match[2], int(match[3])


def current(database):
    if database.is_file():
        try:
            # DESKTOP.state stores one JSON string for this cloud computer. Never create a DB.
            with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=0.15)) as db:
                row = db.execute("SELECT value FROM kv WHERE key='wallpaper' AND length(value)<80").fetchone()
                if row:
                    value = json.loads(row[0])
                    if isinstance(value, str):
                        return selection(value)
        except (sqlite3.Error, ValueError):
            return None
    return DEFAULT


def picture(choice, folder):
    name, tone, dim = choice
    source = WALLPAPERS / (name + "-" + tone + ".jpg")
    if not source.is_file():
        source = WALLPAPERS / (name + ".jpg")
    if not name.startswith("#"):
        if not source.is_file():
            source = WALLPAPERS / "starry.jpg"
        if not dim:
            return source

    from gi.repository import GdkPixbuf
    # Only two generated files per session, so changing the dimmer never fills the disk.
    if name.startswith("#"):
        color = bytes.fromhex(name[1:])
        rgb = bytes(round(channel * (100 - dim) / 100) for channel in color)
        image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, False, 8, 2, 2)
        image.fill(int.from_bytes(rgb + b"\xff", "big"))
    else:
        original = GdkPixbuf.Pixbuf.new_from_file(str(source))
        image = original.copy()
        image.fill(0xff)
        original.composite(image, 0, 0, image.get_width(), image.get_height(), 0, 0, 1, 1,
                           GdkPixbuf.InterpType.NEAREST, round(255 * (100 - dim) / 100))
    # Alternate paths so PCManFM invalidates its cache and never sees a partial PNG.
    first, second = (folder / "background-0.png", folder / "background-1.png")
    target, old = (second, first) if first.exists() else (first, second)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        pending = Path(tmp) / "render.png"
        image.savev(str(pending), "png", [], [])
        pending.replace(target)
    old.unlink(missing_ok=True)
    return target


def watch(parent, database, folder, previous):
    seen = None
    while os.getppid() == parent:
        time.sleep(2)
        if os.getppid() != parent:
            return
        try:
            revision = [(file.stat().st_mtime_ns if file.is_file() else None)
                        for file in (database, database.with_suffix(".sqlite-wal"))]
            if seen == revision:
                continue
            choice = current(database)
            if choice is None:
                continue
            if choice != previous:
                wallpaper = picture(choice, folder)
                subprocess.run([PCMANFM, "--profile", "default", "--set-wallpaper", str(wallpaper),
                                "--wallpaper-mode=crop"], check=True, timeout=5)
                previous = choice
            seen = revision
        except (OSError, subprocess.SubprocessError):
            continue


def configure(config):
    # Only ACO-generated config, never a user's own PCManFM profile.
    root = next((p for p in config.parents if p.name == "computer"), None)
    if root is None or config.parts[-2:] != ("session", "config"):
        return
    folder = config.parent / "wallpapers"
    database = root.parent / "desktop.sqlite"
    desktop = config / "pcmanfm/default/desktop-items-0.conf"
    if not desktop.is_file() or not (Path.home() / "应用程序").is_dir():
        return
    choice = current(database) or DEFAULT
    wallpaper = picture(choice, folder)
    (config / "user-dirs.dirs").write_text('XDG_DESKTOP_DIR="$HOME/应用程序"\n')
    content = re.sub(r"(?m)^wallpaper=.*$", lambda _: "wallpaper=" + str(wallpaper), desktop.read_text())
    desktop.write_text(content)
    libfm = config / "libfm/libfm.conf"
    if "[ui]" not in libfm.read_text():
        with libfm.open("a") as f:
            f.write("\n[ui]\nbig_icon_size=60\n")
    parent = os.getpid()
    if os.fork() == 0:
        try:
            watch(parent, database, folder, choice)
        finally:
            os._exit(0)


if __name__ == "__main__":
    if (os.geteuid() != 0 and sys.argv[1:] == ["--desktop", "--profile", "default"]
            and os.environ.get("XDG_CONFIG_HOME", "").startswith("/")):
        try:
            configure(Path(os.environ["XDG_CONFIG_HOME"]))
        except Exception as error:
            print("PAC desktop appearance:", error, file=sys.stderr)
    os.execv(PCMANFM, [PCMANFM, *sys.argv[1:]])
