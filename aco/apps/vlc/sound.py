"""VLC's Xpra sound helper. Leave the distro package and other Xpra clients untouched."""
import os
import runpy
import sys

XPRA = "/usr/bin/xpra"


def browser_recorder(args):
    if "_sound_record" not in args:
        return False
    i = args.index("_sound_record")
    # MODE - - PLUGIN PLUGIN_OPTS CODECS CODEC_OPTS VOLUME
    if (i + 7 >= len(args) or args[i + 1:i + 4] != ["-", "-", "pulsesrc"]
            or args[i + 5:i + 7] != ["opus+mka", ""]):
        return False
    # Fewer per-frame wakeups. Keep Xpra's existing Opus complexity and bit rate.
    args[i + 6] = "complexity=0,frame-size=60"
    return True


def recorder_class(base):
    class Recorder(base):
        def get_packet(self):
            packet = super().get_packet()
            # Debian's Xpra 3.1.3 callee returns has_more in slot four.
            # Protocol._add_packet_to_queue expects fail_cb, synchronous,
            # has_more there. Otherwise a burst consumes only one wakeup.
            if len(packet) == 4 and isinstance(packet[3], bool):
                return (*packet[:3], None, True, packet[3])
            return packet

    return Recorder


def gate_silence(source, plugins_available):
    """Let the WebM client initialize, then avoid encoding a silent monitor."""
    setup = source.setup_pipeline_and_bus

    def setup_monitor(self, elements):
        volume = next((i for i, item in enumerate(elements) if item.startswith("volume name=")), None)
        if volume is None or not plugins_available("cutter", "audioresample", "audioconvert"):
            return setup(self, elements)
        # Well below the RMS of one nonzero 16-bit sample in a stereo buffer.
        # Keep 2.6 seconds of silence and a short pre-roll. PulseAudio keeps
        # running, so the first samples of a newly opened file are available.
        gate = ("audioconvert ! audioresample ! audio/x-raw,format=S16LE,rate=48000,channels=2 ! "
                "cutter name=pacquiet threshold=0.000000001 run-length=2600000000 "
                "pre-length=120000000 leaky=false ! audioconvert ! audioresample")
        if not setup(self, [*elements[:volume], gate, *elements[volume:]]):
            return False

        def enable():
            if not self.pipeline:
                return False
            if self.buffer_count < 24:
                return True
            self.pipeline.get_by_name("pacquiet").set_property("leaky", True)
            return False

        self.timeout_add(400, enable)
        return True

    source.setup_pipeline_and_bus = setup_monitor


def main(args):
    import xpra

    if (getattr(xpra, "__version__", "") != "3.1.3"
            or os.getenv("PAC_VLC_AUDIO") == "0" or not browser_recorder(args)):
        os.execv(XPRA, [XPRA, *args[1:]])
    os.environ.setdefault("XPRA_SOUND_SOURCE_BUFFER_TIME", "480")
    os.environ.setdefault("XPRA_SOUND_SOURCE_LATENCY_TIME", "60")
    os.environ.setdefault("XPRA_SOUND_QUEUE_SOURCE_TIME", "480")
    from xpra.sound import src, wrapper

    wrapper.sound_record = recorder_class(wrapper.sound_record)
    gate_silence(src.SoundSource, src.has_plugins)
    runpy.run_path(XPRA, run_name="__main__")


if __name__ == "__main__":
    main(sys.argv)
