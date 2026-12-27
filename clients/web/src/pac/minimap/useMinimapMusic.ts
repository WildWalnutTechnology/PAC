import { useEffect } from "react";
import {
  MINIMAP_MUSIC_MIN_LEVEL,
  MINIMAP_MUSIC_IDLE_LEVEL,
  minimapMusicLevels,
  smoothMinimapMusicLevel,
} from "./minimapMusicLevels";
import { requestMinimapAudio } from "./minimapMusicSettings";

export function useMinimapMusic(strips: ReadonlyMap<number, HTMLSpanElement>, enabled: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the system audio stream and analyser while the minimap is visible
  useEffect(() => {
    if (!enabled || !navigator.mediaDevices?.getDisplayMedia) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const inactive = () => motion.matches || document.hidden;
    let release: (() => void) | undefined;
    let requesting = false;
    const start = async () => {
      if (requesting || release || inactive()) return;
      let recording: Awaited<ReturnType<typeof requestMinimapAudio>> | undefined;
      let context: AudioContext | undefined;
      let source: MediaStreamAudioSourceNode | undefined;
      let frame: number | undefined;
      // An older grant or resume can settle after another visit started.
      const stop = () => {
        if (release !== stop) return;
        release = undefined;
        recording?.audio.removeEventListener("ended", stop);
        recording?.stream.getAudioTracks().forEach((track) => track.stop());
        source?.disconnect();
        void context?.close().catch(() => undefined);
        if (frame === undefined) return;
        window.cancelAnimationFrame(frame);
        strips.forEach((strip) => {
          // React clears the inline scale when the setting is switched off.
          if (strip.style.scale) strip.style.scale = `${MINIMAP_MUSIC_IDLE_LEVEL} 1`;
          strip.style.removeProperty("transition-property");
        });
      };
      release = stop;
      try {
        requesting = true;
        const capture = await requestMinimapAudio().finally(() => {
          requesting = false;
        });
        if (release !== stop) {
          capture.stream.getAudioTracks().forEach((track) => track.stop());
          return;
        }
        recording = capture;
        const { audio } = capture;
        if (inactive() || audio.readyState !== "live") return stop();
        audio.addEventListener("ended", stop);
        context = new AudioContext({ latencyHint: "interactive" });
        source = context.createMediaStreamSource(new MediaStream([audio]));
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0;
        source.connect(analyser);
        await context.resume();
        if (release !== stop) return;
        if (inactive()) return stop();
        const samples = new Float32Array(analyser.fftSize);
        const previousLevels = new WeakMap<HTMLSpanElement, number>();
        let lastPaint = -Infinity;
        let resting = false;
        const draw = (timestamp: number) => {
          if (inactive()) return stop();
          frame = window.requestAnimationFrame(draw);
          if (timestamp - lastPaint < 16 || !strips.size) return;
          const elapsed = Number.isFinite(lastPaint) ? timestamp - lastPaint : 16;
          lastPaint = timestamp;
          analyser.getFloatTimeDomainData(samples);
          const silent = !samples.some((value) => Math.abs(value) > 0.002);
          if (silent && resting) return;
          resting = silent;
          const levels = silent ? [] : minimapMusicLevels(samples, strips.size);
          strips.forEach((strip, index) => {
            const target = silent
              ? MINIMAP_MUSIC_IDLE_LEVEL
              : (levels[index] ?? MINIMAP_MUSIC_MIN_LEVEL);
            const level = smoothMinimapMusicLevel(
              previousLevels.get(strip) ?? MINIMAP_MUSIC_IDLE_LEVEL,
              target,
              elapsed,
            );
            previousLevels.set(strip, level);
            if (resting && Math.abs(level - MINIMAP_MUSIC_IDLE_LEVEL) > 0.001) resting = false;
            if (!silent && strip.parentElement?.matches(":hover, :focus-visible")) {
              strip.style.removeProperty("scale");
              previousLevels.set(strip, 1);
              return;
            }
            if (strip.style.transitionProperty !== "none") strip.style.transitionProperty = "none";
            const scale = `${level.toFixed(2)} 1`;
            if (strip.style.scale !== scale) strip.style.scale = scale;
          });
        };
        frame = window.requestAnimationFrame(draw);
      } catch {
        stop();
      }
    };
    const activate = () => void start();
    // Capture always starts with a gesture, including after switching back.
    const suspend = () => {
      if (inactive()) release?.();
    };
    window.addEventListener("pointerdown", activate);
    document.addEventListener("visibilitychange", suspend);
    motion.addEventListener("change", suspend);
    return () => {
      window.removeEventListener("pointerdown", activate);
      document.removeEventListener("visibilitychange", suspend);
      motion.removeEventListener("change", suspend);
      release?.();
    };
  }, [strips, enabled]);
}
