"""Wine does not reliably forward XRandR changes as WM_DISPLAYCHANGE."""
import subprocess

import gi

gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib


screen = Gdk.Screen.get_default()
pending = None


def refresh():
    global pending
    pending = None
    # Do not keep a helper running in Wine: the session ends when Wine exits.
    try:
        subprocess.run(["/usr/lib/wine/wine64", "/opt/everything/resize.exe"], timeout=5)
    except subprocess.TimeoutExpired:
        pass


def on_resize(_screen):
    global pending
    if pending is not None:
        GLib.source_remove(pending)
    pending = GLib.timeout_add(160, refresh)


screen.connect("size-changed", on_resize)
GLib.MainLoop().run()
