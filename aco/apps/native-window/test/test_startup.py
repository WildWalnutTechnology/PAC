"""Run in the native window image with python3 -B test/test_startup.py."""
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from files import WindowStartup, web


class WindowStartupTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.commands = []
        self.windows = b""
        self.hidden = False
        self.wm_status = 0

        async def spawn(*args, **kwargs):
            self.commands.append(args)
            child = AsyncMock()
            child.returncode = self.wm_status if args[0] == "wmctrl" else 0
            child.communicate.return_value = (self.windows, None)
            child.wait.return_value = 1 if args[0] == "xdotool" and not self.hidden else 0
            return child

        cmd = patch("files.asyncio.create_subprocess_exec", spawn)
        cmd.start()
        self.addCleanup(cmd.stop)

    async def pending(self, app):
        with self.assertRaises(web.HTTPServiceUnavailable):
            await app.ready(None)

    async def test_no_recovery_without_a_window_or_manager(self):
        app = WindowStartup("vlc")
        await self.pending(app)
        app.next_check = 0
        self.wm_status = 1
        await self.pending(app)
        self.wm_status = 0
        await self.pending(app)
        await self.pending(app)
        self.assertEqual([a[0] for a in self.commands],
                         ["wmctrl", "wmctrl", "wmctrl", "xdotool", "wmctrl"])

    async def test_hidden_is_raised_once_but_never_counts_as_ready(self):
        app = WindowStartup("vlc")
        self.hidden = True
        for _ in range(3):
            app.next_check = 0
            await self.pending(app)
        self.assertEqual([a[-1] for a in self.commands if a[0] == "dbus-send"],
                         ["org.mpris.MediaPlayer2.Raise"])
        self.windows = b"0x003 0 vlc.Vlc desktop VLC"
        self.assertEqual((await app.ready(None)).status, 200)

    async def test_never_raise_after_first_readiness(self):
        app = WindowStartup("vlc")
        self.windows = b"0x003 0 vlc.vlc desktop VLC"
        self.assertEqual((await app.ready(None)).status, 200)
        self.windows, self.hidden = b"", True
        app.next_check = 0
        await self.pending(app)
        self.assertEqual([a[0] for a in self.commands], ["wmctrl", "wmctrl"])

    async def test_everything_uses_only_its_own_check(self):
        app = WindowStartup("everything")
        self.windows, self.hidden = b"0x003 0 vlc.vlc desktop VLC", True
        app.next_check = 0
        await self.pending(app)
        self.windows = b"0x004 0 everything.Everything.exe desktop Everything"
        self.assertEqual((await app.ready(None)).status, 200)
        self.assertEqual([a[0] for a in self.commands], ["wmctrl", "wmctrl"])


if __name__ == "__main__":
    unittest.main()
