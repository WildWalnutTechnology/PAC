"""Run with python3 -B test_sound.py in a source checkout."""
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sound


def recording():
    return ["sound.py", "--windows=no", "_sound_record", "-", "-", "pulsesrc",
            "device=Xpra-Speaker.monitor", "opus+mka", "", "1.0"]


class SoundTest(unittest.TestCase):
    def test_only_default_webm_speaker(self):
        args = recording()
        self.assertTrue(sound.browser_recorder(args))
        self.assertEqual(args, recording()[:-2] + ["complexity=0,frame-size=60", "1.0"])
        for i, value in ((2, "_sound_play"), (2, "_sound_query"), (3, "file"),
                         (5, "alsasrc"), (7, "flac"), (8, "bitrate=128000")):
            args = recording()
            args[i] = value
            before = args.copy()
            self.assertFalse(sound.browser_recorder(args))
            self.assertEqual(args, before)
        self.assertFalse(sound.browser_recorder(recording()[:-1]))

    def test_other_versions_and_opt_out_run_original_command(self):
        for version, disable in (("3.1.4", "1"), ("3.1.3", "0")):
            args = recording()
            with patch.dict(sys.modules, xpra=SimpleNamespace(__version__=version)), \
                    patch.dict(os.environ, PAC_VLC_AUDIO=disable), \
                    patch.object(os, "execv", side_effect=SystemExit) as run:
                with self.assertRaises(SystemExit):
                    sound.main(args)
                run.assert_called_once_with(sound.XPRA, [sound.XPRA, *recording()[1:]])

    def test_queue_moves_only_the_old_pending_flag(self):
        class Sender:
            def get_packet(self):
                return self.packet

        sender = sound.recorder_class(Sender)()
        for more in (False, True):
            sender.packet = (b"data", None, None, more)
            self.assertEqual(sender.get_packet(), (b"data", None, None, None, True, more))
        for original in ((b"data", None, None, Mock()), (None, None, None, None, False, True)):
            sender.packet = original
            self.assertIs(sender.get_packet(), original)

    def source(self, installed=True, success=True):
        class Source:
            def setup_pipeline_and_bus(self, elements):
                self.elements = elements
                return success

        sound.gate_silence(Source, lambda *plugins: installed)
        return Source()

    def test_silence_waits_for_webm_and_stops_polling(self):
        src = self.source()
        src.pipeline = Mock()
        src.timeout_add = Mock()
        original = ["pulsesrc", "volume name=volume", "opusenc"]
        self.assertTrue(src.setup_pipeline_and_bus(original))
        self.assertEqual(src.elements[0], original[0])
        self.assertIn("leaky=false", src.elements[1])
        self.assertEqual(src.elements[2:], original[1:])
        check = src.timeout_add.call_args.args[1]
        src.buffer_count = 23
        self.assertTrue(check())
        src.pipeline.get_by_name.assert_not_called()
        src.buffer_count = 24
        self.assertFalse(check())
        src.pipeline.get_by_name.assert_called_once_with("pacquiet")
        src.pipeline.get_by_name.return_value.set_property.assert_called_once_with("leaky", True)
        src.pipeline = None
        self.assertFalse(check())

    def test_preserve_pipeline_without_plugins_or_expected_element(self):
        for src, original in ((self.source(False), ["pulsesrc", "volume name=volume"]),
                              (self.source(), ["pulsesrc", "opusenc"])):
            self.assertTrue(src.setup_pipeline_and_bus(original))
            self.assertIs(src.elements, original)
        self.assertFalse(self.source(success=False).setup_pipeline_and_bus(["volume name=volume"]))

    def test_gstreamer_keeps_even_single_sample_bursts_after_silence(self):
        try:
            import gi
        except ImportError:
            self.skipTest("Requires the VLC image's GStreamer bindings")
        gi.require_version("Gst", "1.0")
        from gi.repository import Gst

        Gst.init(None)

        class Source:
            def setup_pipeline_and_bus(self, elements):
                self.pipeline = Gst.parse_launch(" ! ".join(elements))
                return True

            def timeout_add(self, _interval, callback):
                self.enable = callback

        sound.gate_silence(Source, lambda *names: all(Gst.ElementFactory.find(n) for n in names))
        src = Source()
        src.setup_pipeline_and_bus([
            "appsrc name=src format=time caps=audio/x-raw,format=S16LE,layout=interleaved,rate=48000,channels=2",
            "volume name=volume", "fakesink name=out sync=false signal-handoffs=true",
        ])
        pipeline = src.pipeline
        frames = []
        pipeline.get_by_name("out").connect(
            "handoff", lambda _sink, buf, _pad: frames.append(buf.extract_dup(0, buf.get_size())))
        feed = pipeline.get_by_name("src")
        src.buffer_count = 24
        self.assertFalse(src.enable())
        # One least-significant bit, with long spans of silence before each burst.
        samples = bytes(2880 * 4)
        duration = 60 * Gst.MSECOND
        try:
            pipeline.set_state(Gst.State.PLAYING)
            for index in range(250):
                data = b"\x01" + samples[1:] if index in (80, 165, 245) else samples
                buf = Gst.Buffer.new_wrapped(data)
                buf.pts, buf.duration = index * duration, duration
                self.assertEqual(feed.emit("push-buffer", buf), Gst.FlowReturn.OK)
            feed.emit("end-of-stream")
            event = pipeline.get_bus().timed_pop_filtered(
                6 * Gst.SECOND, Gst.MessageType.ERROR | Gst.MessageType.EOS)
            self.assertIsNotNone(event)
            self.assertEqual(event.type, Gst.MessageType.EOS)
        finally:
            pipeline.set_state(Gst.State.NULL)
        output = b"".join(frames)
        self.assertEqual(output.count(b"\x01"), 3)
        self.assertLess(len(output), 200 * len(samples))


if __name__ == "__main__":
    unittest.main()
