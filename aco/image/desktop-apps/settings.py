#!/usr/bin/python3 -I
"""Per-computer software settings. Only the fixed manager command runs as root."""
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import threading
from pathlib import Path

MANAGER = "/opt/pac/desktop-apps/manager.py"
GROUPS = {
    "办公与创作": {
        "libreoffice": "文档、表格和演示文稿",
        "blender": "三维建模、动画和渲染",
        "godot": "2D 和 3D 游戏开发",
        "gimp": "照片修饰和图层编辑",
        "inkscape": "矢量绘图和 SVG 编辑",
        "kdenlive": "多轨视频剪辑",
        "ffmpeg": "音视频转码 · 命令行",
        "imagemagick": "图片转换和批量处理",
        "okular": "阅读和批注 PDF、电子书",
        "xournalpp": "手写笔记和 PDF 标注",
        "pdfarranger": "合并、拆分和重排 PDF 页面",
        "calibre": "电子书管理和格式转换",
        "zim": "本地笔记和个人知识库",
        "scribus": "海报、画册和杂志排版",
        "krita": "数字绘画和插画",
        "darktable": "RAW 照片冲洗和管理",
    },
    "影音": {
        "vlc": "播放各种格式的音视频",
        "audacity": "录音和音频剪辑",
        "obs": "录屏和直播",
        "shotcut": "轻量视频剪辑",
        "handbrake": "视频压缩和转码",
    },
    "网络与沟通": {
        "firefox": "内置浏览器，每个桌面使用单独的用户资料",
        "thunderbird": "邮件和日历",
        "telegram": "即时通讯",
        "filezilla": "FTP 和 SFTP 文件传输",
        "remmina": "连接 RDP 和 VNC 远程桌面",
        "qbittorrent": "BT 下载",
    },
    "工具与娱乐": {
        "keepassxc": "本地加密密码库",
        "fileroller": "压缩和解压文件",
        "calculator": "科学计算和单位换算",
        "flameshot": "截图和标注",
        "stellarium": "三维星空模拟",
        "supertuxkart": "卡丁车竞速游戏",
    },
    "工程与数据": {
        "freecad": "参数化机械设计",
        "openscad": "用代码生成三维模型",
        "kicad": "电路图和电路板设计",
        "qgis": "地图和地理数据分析",
        "paraview": "科学数据可视化",
        "slicer": "三维医学影像处理",
        "librecad": "二维工程制图",
    },
    "浏览与开发": {
        "chrome": "Agent 电脑的默认浏览器",
        "chromium": "独立浏览器，使用单独的用户资料",
        "python": "Python 运行环境",
        "node": "JavaScript 运行环境",
        "git": "版本管理",
        "gcc": "C 语言编译器",
        "geany": "轻量代码编辑器",
        "sqlitebrowser": "查看和编辑 SQLite 数据库",
        "meld": "对比和合并文件",
    },
}
# A launcher is either a package's .desktop file or a fixed (Exec, Icon) pair.
# A package name or output line is never a path.
LOCAL = Path("/usr/local/share/applications")
SYSTEM = Path("/usr/share/applications")
SHORTCUTS = {
    "software": ("软件管理", LOCAL / "pac-software.desktop"),
    "blender": ("Blender", LOCAL / "pac-blender.desktop"),
    "godot": ("Godot", LOCAL / "pac-godot.desktop"),
    "freecad": ("FreeCAD", LOCAL / "pac-freecad.desktop"),
    "slicer": ("3D Slicer", LOCAL / "pac-slicer.desktop"),
    "chromium": ("Chromium", LOCAL / "pac-chromium.desktop"),
    "chrome": ("Google Chrome", ("/usr/local/bin/pac-software --browser", "google-chrome")),
    "firefox": ("Firefox", ("/usr/local/bin/pac-software --firefox", "firefox-esr")),
    "thunderbird": ("Thunderbird", SYSTEM / "thunderbird.desktop"),
    "telegram": ("Telegram", SYSTEM / "org.telegram.desktop.desktop"),
    "okular": ("Okular", SYSTEM / "org.kde.okular.desktop"),
    "xournalpp": ("Xournal++", SYSTEM / "com.github.xournalpp.xournalpp.desktop"),
    "pdfarranger": ("PDF Arranger", SYSTEM / "com.github.jeromerobert.pdfarranger.desktop"),
    "calibre": ("calibre", SYSTEM / "calibre-gui.desktop"),
    "zim": ("Zim", SYSTEM / "org.zim_wiki.Zim.desktop"),
    "scribus": ("Scribus", SYSTEM / "scribus.desktop"),
    "krita": ("Krita", SYSTEM / "org.kde.krita.desktop"),
    "darktable": ("darktable", SYSTEM / "org.darktable.darktable.desktop"),
    "vlc": ("VLC", SYSTEM / "vlc.desktop"),
    "audacity": ("Audacity", SYSTEM / "audacity.desktop"),
    "obs": ("OBS Studio", SYSTEM / "com.obsproject.Studio.desktop"),
    "shotcut": ("Shotcut", SYSTEM / "org.shotcut.Shotcut.desktop"),
    "handbrake": ("HandBrake", SYSTEM / "fr.handbrake.ghb.desktop"),
    "librecad": ("LibreCAD", SYSTEM / "librecad.desktop"),
    "geany": ("Geany", SYSTEM / "geany.desktop"),
    "sqlitebrowser": ("DB Browser for SQLite", SYSTEM / "sqlitebrowser.desktop"),
    "meld": ("Meld", SYSTEM / "org.gnome.Meld.desktop"),
    "filezilla": ("FileZilla", SYSTEM / "filezilla.desktop"),
    "remmina": ("Remmina", SYSTEM / "org.remmina.Remmina.desktop"),
    "keepassxc": ("KeePassXC", SYSTEM / "org.keepassxc.KeePassXC.desktop"),
    "fileroller": ("File Roller", SYSTEM / "org.gnome.FileRoller.desktop"),
    "calculator": ("Calculator", SYSTEM / "org.gnome.Calculator.desktop"),
    "flameshot": ("Flameshot", SYSTEM / "org.flameshot.Flameshot.desktop"),
    "qbittorrent": ("qBittorrent", SYSTEM / "org.qbittorrent.qBittorrent.desktop"),
    "stellarium": ("Stellarium", SYSTEM / "org.stellarium.Stellarium.desktop"),
    "supertuxkart": ("SuperTuxKart", SYSTEM / "supertuxkart.desktop"),
    "libreoffice": ("LibreOffice", SYSTEM / "libreoffice-startcenter.desktop"),
    "gimp": ("GIMP", SYSTEM / "gimp.desktop"),
    "inkscape": ("Inkscape", SYSTEM / "org.inkscape.Inkscape.desktop"),
    "kdenlive": ("Kdenlive", SYSTEM / "org.kde.kdenlive.desktop"),
    "openscad": ("OpenSCAD", SYSTEM / "openscad.desktop"),
    "kicad": ("KiCad", SYSTEM / "org.kicad.kicad.desktop"),
    "qgis": ("QGIS", SYSTEM / "org.qgis.qgis.desktop"),
    "paraview": ("ParaView", SYSTEM / "org.paraview.ParaView.desktop"),
    "imagemagick": ("ImageMagick", ("/usr/bin/display-im7.q16 -nostdin %F", "display-im7.q16")),
    "ffmpeg": ("FFmpeg", ("/usr/bin/xfce4-terminal --disable-server --title=FFmpeg "
                          "--execute /usr/local/bin/pac-software --ffmpeg", "/opt/pac/desktop-apps/ffmpeg.svg")),
}


def managed(content):
    return b"# PAC software " + hashlib.sha256(content).hexdigest().encode() + b"\n" + content


def desktop_launcher():
    # The home folder is shared by all desktops. Resolve the active profile
    # and its proxy at launch, not when generating shortcuts in the image.
    launcher = Path(os.environ.get("BROWSER", ""))
    if (not launcher.is_absolute() or launcher.parts[-3:] != ("session", "data", "pac-chrome.sh")
            or not launcher.is_file() or launcher.is_symlink()):
        sys.exit("请从 Agent 电脑内打开浏览器。")
    return launcher


def launch_chrome():
    launcher = desktop_launcher()
    os.execv(launcher, [str(launcher)])


def launch_firefox():
    # Firefox locks its profile, so two desktops cannot share one. Keep it beside Chrome's.
    # A second launch on the same desktop reuses the running window.
    profile = desktop_launcher().parents[2] / "firefox-profile"
    profile.mkdir(mode=0o700, exist_ok=True)
    os.execv("/usr/bin/firefox-esr", ["firefox-esr", "--profile", str(profile)])


def launch_ffmpeg():
    # FFmpeg is a CLI. Leave a usable prompt instead of a window that exits immediately.
    os.chdir(Path.home())
    version = subprocess.check_output(["/usr/bin/ffmpeg", "-version"], text=True).splitlines()[0]
    print(f"{version}\n\n查看帮助    ffmpeg -h\n提取音频    ffmpeg -i input.mp4 -vn output.mp3\n",
          flush=True)
    os.execv("/bin/bash", ["bash", "-i"])


def sync_shortcuts(apps):
    """Only remove our own unchanged copies, never a user-edited file or symlink."""
    folder = Path.home() / "应用程序"
    folder.mkdir(exist_ok=True)
    directory = os.open(folder, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for key, (name, source) in SHORTCUTS.items():
            if key != "software" and key not in apps:
                continue
            filename = name + ".desktop"
            installed = key == "software" or apps[key]["installed"]
            desired = None
            if installed and isinstance(source, tuple):
                command, icon = source
                desired = managed((f"[Desktop Entry]\nType=Application\nName={name}\n"
                                   f"Exec={command}\nIcon={icon}\nTerminal=false\n").encode())
            elif installed and source.is_file():
                desired = managed(source.read_bytes())
            try:
                info = os.stat(filename, dir_fd=directory, follow_symlinks=False)
                if not stat.S_ISREG(info.st_mode) or info.st_size > 256 * 1024:
                    continue
                fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
                with os.fdopen(fd, "rb") as f:
                    current = f.read(256 * 1024 + 1)
                if current == desired or current != managed(current.partition(b"\n")[2]):
                    continue
                os.unlink(filename, dir_fd=directory)
            except FileNotFoundError:
                pass
            if desired:
                fd = os.open(filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o755, dir_fd=directory)
                with os.fdopen(fd, "wb") as f:
                    f.write(desired)
    finally:
        os.close(directory)


def catalog():
    result = subprocess.run([MANAGER, "list"], check=False, text=True, capture_output=True, timeout=30)
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-300:] or "无法获取软件列表")
    apps = {item["id"]: item for item in json.loads(result.stdout)}
    for group in GROUPS.values():
        for key in group:
            app = apps.get(key, {})
            if not (isinstance(app.get("name"), str) and type(app.get("bytes")) is int
                    and type(app.get("installed")) is bool and type(app.get("required")) is bool):
                raise ValueError("软件列表不完整，请刷新后重试。")
    return apps


def size(value):
    return f"{value / 1e9:.1f} GB" if value >= 1e9 else f"{max(1, round(value / 1e6))} MB"


def change(key, action, update):
    with subprocess.Popen(
        ["/usr/bin/sudo", "-n", MANAGER, action, key],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, errors="replace",
    ) as process:
        last = ""
        for line in process.stdout:
            if line.strip():
                last = line.strip()[-300:]
                update(last)
        if process.wait():
            raise RuntimeError(last or "操作未完成，请刷新后重试。")


def show_settings():
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import GLib, Gtk, Pango

    GLib.set_prgname("pac-software")
    GLib.set_application_name("软件管理")
    window = Gtk.Window(title="软件管理")
    window.set_wmclass("pac-software", "PacSoftware")
    window.set_icon_name("preferences-system")
    window.set_default_size(710, 520)
    window.set_position(Gtk.WindowPosition.CENTER)
    root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, border_width=16)
    window.add(root)
    bar = Gtk.Box(spacing=12)
    root.pack_start(bar, False, False, 0)
    summary = Gtk.Label(xalign=0)
    bar.pack_start(summary, True, True, 0)
    search = Gtk.SearchEntry(placeholder_text="搜索软件或用途", width_chars=16)
    bar.add(search)
    refresh = Gtk.Button(label="刷新")
    bar.add(refresh)
    note = Gtk.Label(label="同一台云电脑上的所有 Agent 桌面共享这些软件。标注的大小为估算值，包含共享依赖。", xalign=0)
    note.get_style_context().add_class("dim-label")
    note.set_line_wrap(True)
    note.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR)
    root.pack_start(note, False, False, 0)
    scroll = Gtk.ScrolledWindow()
    scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
    scroll.set_min_content_height(200)
    root.pack_start(scroll, True, True, 0)
    rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
    scroll.add(rows)
    footer = Gtk.Box(spacing=8)
    root.pack_start(footer, False, False, 0)
    spinner = Gtk.Spinner()
    footer.add(spinner)
    message = Gtk.Label(xalign=0, ellipsize=Pango.EllipsizeMode.END, selectable=True)
    footer.pack_start(message, True, True, 0)

    apps = {}
    busy = False

    def status(text):
        message.set_text(text)
        message.set_tooltip_text(text)

    def choose(_button, key):
        app = apps[key]
        if busy or app["required"]:
            return
        if app["installed"]:
            dialog = Gtk.MessageDialog(
                transient_for=window, modal=True, message_type=Gtk.MessageType.WARNING,
                text=f"卸载 {app['name']}？",
            )
            dialog.format_secondary_text("所有桌面都将移除这个软件，已保存的作品和个人设置会保留。请先保存工作并关闭软件。")
            dialog.add_button("取消", Gtk.ResponseType.CANCEL)
            remove = dialog.add_button("卸载", Gtk.ResponseType.OK)
            remove.get_style_context().add_class("destructive-action")
            dialog.set_default_response(Gtk.ResponseType.CANCEL)
            answer = dialog.run()
            dialog.destroy()
            if answer != Gtk.ResponseType.OK:
                return
        run(key)

    def render(*_):
        for row in rows.get_children():
            row.destroy()
        query = search.get_text().strip().casefold()
        for category, group in GROUPS.items():
            header = None
            for key, description in group.items():
                app = apps.get(key)
                if not app or query not in f"{category} {app['name']} {description}".casefold():
                    continue
                if not header:
                    header = Gtk.Label(xalign=0, margin_top=8, margin_bottom=4)
                    header.set_markup(f"<b>{category}</b>")
                    rows.pack_start(header, False, False, 0)
                row = Gtk.Box(spacing=16, margin_end=12, margin_top=3, margin_bottom=3)
                info = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
                info.add(Gtk.Label(label=app["name"], xalign=0))
                details = Gtk.Label(label=description, xalign=0)
                details.get_style_context().add_class("dim-label")
                info.add(details)
                row.pack_start(info, True, True, 0)
                row.add(Gtk.Label(label="约 " + size(app["bytes"]) if app["bytes"] else "—"))
                installed = app["installed"]
                state = Gtk.Label(label="已安装" if installed else "未安装", width_chars=6)
                if not installed:
                    state.get_style_context().add_class("dim-label")
                row.add(state)
                if app["required"]:
                    row.add(Gtk.Label(label="系统必需", width_request=84))
                else:
                    button = Gtk.Button(label="卸载" if installed else "安装", width_request=84)
                    button.set_valign(Gtk.Align.CENTER)
                    button.connect("clicked", choose, key)
                    row.add(button)
                rows.pack_start(row, False, False, 0)
        if apps and not rows.get_children():
            rows.add(Gtk.Label(label="没有匹配的软件", margin_top=24))
        rows.show_all()

    def finish(fresh, text):
        nonlocal busy, apps
        busy = False
        spinner.stop()
        refresh.set_sensitive(True)
        rows.set_sensitive(fresh is not None)
        if fresh is not None:
            apps = fresh
            window.set_title(f"软件管理 · {len(apps)} 个应用")
            count = sum(app["installed"] for app in apps.values())
            free = size(shutil.disk_usage("/").free)
            summary.set_markup(f"<b>已安装 {count} / {len(apps)}</b>   ·   磁盘可用 {free}")
            render()
        status(text or "桌面快捷方式也可在主目录的「应用程序」文件夹中找到。")

    def run(key=None):
        nonlocal busy
        if busy:
            return
        busy = True
        rows.set_sensitive(False)
        refresh.set_sensitive(False)
        spinner.start()
        title = "正在读取软件列表"
        if key:
            action = "remove" if apps[key]["installed"] else "install"
            title = ("正在卸载 " if action == "remove" else "正在安装 ") + apps[key]["name"]
        status(title)

        def work():
            text = ""
            fresh = None
            try:
                if key:
                    change(key, action, lambda line: GLib.idle_add(status, f"{title} · {line}"))
            except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                text = f"{title[2:]}失败 · {error}"
            try:
                fresh = catalog()
                if key and not text:
                    verb = "安装" if action == "install" else "卸载"
                    success = fresh[key]["installed"] == (action == "install")
                    text = f"{fresh[key]['name']} {verb}" + ("完成" if success else "未生效，请重试。")
                sync_shortcuts(fresh)
            except (OSError, RuntimeError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as error:
                issue = "更新快捷方式失败" if fresh is not None else "刷新失败"
                text += f" {issue} · {error}"
            GLib.idle_add(finish, fresh, text)

        threading.Thread(target=work).start()

    def closing(*_):
        if busy:
            status("软件管理仍在运行，完成后即可关闭窗口。")
        return busy

    window.connect("delete-event", closing)
    window.connect("destroy", Gtk.main_quit)
    search.connect("search-changed", render)
    refresh.connect("clicked", lambda _: run())
    window.show_all()
    run()
    Gtk.main()


if __name__ == "__main__":
    if os.geteuid() == 0:
        sys.exit("请以普通用户运行软件管理。")
    if sys.argv[1:] == ["--sync"]:
        sync_shortcuts(catalog())
    elif sys.argv[1:] == ["--browser"]:
        launch_chrome()
    elif sys.argv[1:] == ["--firefox"]:
        launch_firefox()
    elif sys.argv[1:] == ["--ffmpeg"]:
        launch_ffmpeg()
    elif len(sys.argv) == 1:
        show_settings()
    else:
        sys.exit("用法：pac-software [--sync | --browser | --firefox | --ffmpeg]")
