import { useSyncExternalStore } from "react";

import { smoothMinimapMusicLevel } from "../minimap/minimapMusicLevels";
import { requestMinimapAudio } from "../minimap/minimapMusicSettings";
import type { LiveWallpaperId } from "./appearance.logic";
import { readDesktopAppearance, updateAppearance } from "./appearanceStore";

type Target = { key: string; id: string };
type Levels = { bass: number; treble: number };
type Session = Target & {
  started?: Promise<void>;
  release?: () => void;
  sample?: () => Levels;
};

const silence: Levels = { bass: 0, treble: 0 };
const views = new Set<Target>();
const listeners = new Set<() => void>();
let current: Session | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of listeners) listener();
}

function sessionFor(key: string | undefined, id: string) {
  return current && current.key === key && current.id === id ? current : undefined;
}

export function useWallpaperMusic(key: string, id: string): "off" | "pending" | "on" {
  return useSyncExternalStore(subscribe, () => {
    const session = sessionFor(key, id);
    return !session ? "off" : session.sample ? "on" : "pending";
  });
}

function watching(key: string, id: string) {
  for (const view of views) if (view.key === key && view.id === id) return true;
  return false;
}

// Only an explicit switch change updates the preference. A disappearing
// desktop releases its stream without changing the user's saved selection.
export async function setWallpaperMusic(key: string, id: LiveWallpaperId, enabled: boolean) {
  if (enabled) {
    await startWallpaperMusic(key, id);
    if (!sessionFor(key, id)?.sample) return;
  } else if (sessionFor(key, id)) {
    stopWallpaperMusic();
  }
  updateAppearance(key, (appearance) => {
    const others = appearance.musicWallpapers.filter((item) => item !== id);
    return { ...appearance, musicWallpapers: enabled ? [...others, id] : others };
  });
}

export function watchWallpaperMusic(key: string, id: LiveWallpaperId) {
  const view = { key, id };
  views.add(view);
  const remembered = () => readDesktopAppearance(key).musicWallpapers.includes(id);
  // Electron requires a user gesture. A click returning to the desktop usually
  // supplies it. On cold launch wait for interaction with the visible wallpaper.
  // Browsers require a fresh share selection via the explicit Reconnect button.
  const resume = () => {
    if (document.hidden || !remembered() || sessionFor(key, id)) return;
    if (current && watching(current.key, current.id)) return;
    void startWallpaperMusic(key, id).catch(() => {
      // Keep the preference and offer Reconnect if a grant has expired.
    });
  };
  const activate = (event: PointerEvent) => {
    if (
      !(event.target instanceof Element) ||
      !event.target.closest("[data-pac-layout-board], [data-pac-wallpaper-preview]")
    )
      return;
    window.removeEventListener("pointerdown", activate);
    resume();
  };
  if (window.desktopBridge && remembered() && !sessionFor(key, id)) {
    if (navigator.userActivation?.isActive) resume();
    else window.addEventListener("pointerdown", activate);
  }
  return () => {
    if (!views.delete(view)) return;
    window.removeEventListener("pointerdown", activate);
    // Preview and desktop effects can be replaced in the same React commit.
    queueMicrotask(() => {
      if (sessionFor(key, id) && !watching(key, id)) stopWallpaperMusic();
    });
  };
}

export function stopWallpaperMusic() {
  const session = current;
  if (!session) return;
  current = undefined;
  document.removeEventListener("visibilitychange", onVisibility);
  session.release?.();
  notify();
}

function onVisibility() {
  if (document.hidden) stopWallpaperMusic();
}

export async function startWallpaperMusic(key: string, id: string): Promise<void> {
  const existing = sessionFor(key, id);
  if (existing) return existing.started;
  if (document.hidden || !watching(key, id)) throw new Error("No visible music wallpaper.");
  stopWallpaperMusic();
  const session: Session = { key, id };
  current = session;
  document.addEventListener("visibilitychange", onVisibility);
  session.started = connect(session);
  notify();
  return session.started;
}

async function connect(session: Session) {
  try {
    const { stream, audio } = await requestMinimapAudio();
    const stopTracks = () => stream.getAudioTracks().forEach((track) => track.stop());
    if (session !== current) {
      stopTracks();
      return;
    }
    let context: AudioContext | undefined;
    let source: MediaStreamAudioSourceNode | undefined;
    session.release = () => {
      audio.removeEventListener("ended", stopWallpaperMusic);
      stopTracks();
      source?.disconnect();
      void context?.close().catch(() => undefined);
    };
    if (document.hidden || !watching(session.key, session.id) || audio.readyState !== "live") {
      stopWallpaperMusic();
      return;
    }
    audio.addEventListener("ended", stopWallpaperMusic);
    context = new AudioContext({ latencyHint: "interactive" });
    source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.minDecibels = -86;
    analyser.maxDecibels = -18;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    await context.resume();
    if (session !== current) return;
    session.sample = spectrum(analyser, context.sampleRate, session.id === "ferro");
    notify();
  } catch (error) {
    if (session !== current) return;
    stopWallpaperMusic();
    throw error;
  }
}

function spectrum(analyser: AnalyserNode, sampleRate: number, magnetic: boolean) {
  const flux = magnetic
    ? {
        db: new Float32Array(analyser.frequencyBinCount),
        floor: new Float32Array(analyser.frequencyBinCount),
      }
    : undefined;
  const bins = new Uint8Array(analyser.frequencyBinCount);
  const bin = (hz: number) =>
    Math.min(bins.length, Math.ceil((hz * analyser.fftSize) / sampleRate));
  let previous = -1;
  let levels = silence;
  function band(low: number, high: number, last: number, dt: number) {
    const from = bin(low);
    const to = bin(high);
    let sum = 0;
    // Keep sustained notes in the signal. Positive spectral flux adds
    // punch to attacks even when the bass line is already loud.
    if (flux) {
      const blend = 1 - Math.exp(-dt / 95);
      let attack = 0;
      for (let i = from; i < to; i++) {
        const amplitude = 10 ** (flux.db[i]! / 20);
        const delta = amplitude - flux.floor[i]!;
        sum += amplitude * amplitude;
        if (delta > 0) attack += delta * delta;
        flux.floor[i] = flux.floor[i]! + blend * delta;
      }
      // Compensate for the analyser's Blackman window, then compress the range.
      const level = (power: number) => Math.sqrt(3.6 * Math.sqrt(power));
      return Math.min(1, 0.7 * level(sum) + 0.65 * level(attack));
    }
    let peak = 0;
    for (let i = from; i < to; i++) {
      const level = bins[i]! / 255;
      sum += level * level;
      peak = Math.max(peak, level);
    }
    const rms = Math.sqrt(sum / Math.max(1, to - from));
    const value = smoothMinimapMusicLevel(last, 0.6 * peak + 0.4 * rms, dt);
    return value < 0.002 ? 0 : value;
  }
  return () => {
    // All views on this document see the same timestamp throughout a rendered frame.
    const now = Number(document.timeline.currentTime ?? performance.now());
    if (previous === now) return levels;
    const dt = previous < 0 ? 1000 / 30 : now - previous;
    previous = now;
    if (flux) analyser.getFloatFrequencyData(flux.db);
    else analyser.getByteFrequencyData(bins);
    levels = {
      bass: band(35, 190, levels.bass, dt),
      treble: band(magnetic ? 190 : 2200, 10500, levels.treble, dt),
    };
    return levels;
  };
}

export function readWallpaperMusic(key: string | undefined, id: string): Levels {
  return sessionFor(key, id)?.sample?.() ?? silence;
}
