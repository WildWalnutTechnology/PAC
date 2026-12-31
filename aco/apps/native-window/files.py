"""Open an explicitly selected PAC item in the already-running desktop program."""
import asyncio
import os
import time
from pathlib import Path

from aiohttp import web

FILES = Path("/files")


def mounted_path(target):
    if not isinstance(target, str) or not target or "\0" in target:
        raise ValueError
    path = Path(target)
    if path.is_absolute() or ".." in path.parts or not path.parts:
        raise ValueError
    root = FILES / path.parts[0]
    # A symlink in a shared folder must not select the program's config or another mount.
    actual = (FILES / path).resolve(strict=True)
    if root not in FILES.iterdir() or not actual.is_relative_to(root):
        raise ValueError
    return actual


class WindowStartup:
    def __init__(self, program):
        self.name = b"everything.exe" if program == "everything" else b"vlc.vlc"
        self.recover = program == "vlc"
        self.next_check = time.monotonic() + 4

    async def ready(self, _request):
        process = await asyncio.create_subprocess_exec(
            "wmctrl", "-lx", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        output, _ = await process.communicate()
        if self.name in output.lower():
            self.recover = False
            return web.Response(text="Ready")

        # On a cold start Qt can create a hidden VLC window which Openbox never
        # manages. Ask that instance to show it once, only before first readiness.
        # The next probe must still observe a managed window.
        if self.recover and process.returncode == 0 and time.monotonic() >= self.next_check:
            self.next_check = time.monotonic() + 2
            found = await asyncio.create_subprocess_exec(
                "xdotool", "search", "--class", "^vlc$",
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            if await found.wait() == 0 and self.recover:
                self.recover = False
                show = await asyncio.create_subprocess_exec(
                    "dbus-send", "--session", "--type=method_call",
                    "--dest=org.mpris.MediaPlayer2.vlc", "/org/mpris/MediaPlayer2",
                    "org.mpris.MediaPlayer2.Raise")
                await show.wait()
        raise web.HTTPServiceUnavailable(text="Starting")


async def open_file(request):
    if request.content_type != "application/json" or request.headers.get("X-PAC-Open") != "1":
        raise web.HTTPUnsupportedMediaType()
    try:
        target = mounted_path((await request.json())["path"])
    except (KeyError, TypeError, ValueError, OSError, RuntimeError):
        raise web.HTTPBadRequest(text="请从应用可访问的 PAC 文件夹中选择文件。")
    if os.environ["PAC_PROGRAM"] == "vlc":
        if not target.is_file():
            raise web.HTTPBadRequest(text="请选择媒体文件或播放列表。")
        # A file URI encodes colons and leading dashes as filename data for VLC.
        command = ["vlc", "--one-instance", "--no-playlist-enqueue", "--", target.as_uri()]
    else:
        switch = "-path" if target.is_dir() else "-select"
        command = ["/usr/lib/wine/wine64", "/config/Everything/everything.exe", switch,
                   "P:\\" + str(target.relative_to(FILES)).replace("/", "\\")]
    child = await asyncio.create_subprocess_exec(*command)
    # The first instance can still be coming up when the window is opened at a file.
    # Reap a first instance asynchronously; never block the page until the user quits.
    asyncio.create_task(child.wait())
    return web.Response(status=202)


async def input_text(request):
    method = request.headers.get("X-PAC-Input")
    if request.content_type != "text/plain" or method not in ("paste", "compose"):
        raise web.HTTPUnsupportedMediaType()
    data = await request.read()
    async with request.app["input_lock"]:
        # xsel acquires the X11 clipboard before the focused Wine or Qt widget receives Paste.
        if method == "paste":
            command = ["xsel", "--clipboard", "--input"]
        elif os.environ["PAC_PROGRAM"] == "everything":
            # X11 keycodes cannot represent a committed CJK string in a Win32 edit control.
            try:
                data = data.decode("utf-8").encode("utf-16-le")
            except UnicodeDecodeError:
                raise web.HTTPBadRequest()
            command = ["/usr/lib/wine/wine64", "/opt/everything/input.exe"]
        else:
            command = ["xdotool", "type", "--clearmodifiers", "--file", "-"]
        writer = await asyncio.create_subprocess_exec(
            *command, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        await writer.communicate(data)
        if writer.returncode:
            raise web.HTTPServiceUnavailable()
        if method == "paste":
            keys = await asyncio.create_subprocess_exec("xdotool", "key", "--clearmodifiers", "ctrl+v")
            if await keys.wait():
                raise web.HTTPServiceUnavailable()
    return web.Response(status=204)


if __name__ == "__main__":
    app = web.Application(client_max_size=1024 * 1024)
    app["input_lock"] = asyncio.Lock()
    app.router.add_post("/input-text", input_text)
    app.router.add_get("/ready", WindowStartup(os.environ["PAC_PROGRAM"]).ready)
    app.router.add_post("/open-file", open_file)
    if os.environ["PAC_PROGRAM"] == "everything":
        from selections import connect_selections
        connect_selections(app, mounted_path)
    web.run_app(app, host="127.0.0.1", port=14501, print=None, access_log=None)
