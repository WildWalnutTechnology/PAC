import { useLayoutEffect, useRef } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { observeResize } from "~/lib/observeResize";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { isMusicWallpaper, type DesktopAppearance, type LiveWallpaperId } from "./appearance.logic";
import { readWallpaperMusic, watchWallpaperMusic } from "./wallpaperMusic";
import { createLiveScene } from "./liveScenes";

export type WallpaperSurface = "desktop" | "embedded" | "rail" | "preview" | "still";

// The Dock and the desktop are separate React trees showing two crops of one frame.
// Only the main desktop runs the simulation. Keep the rail's bitmap as narrow as its clip.
type Frame = { id: LiveWallpaperId; canvas: HTMLCanvasElement };
let currentFrame: Frame | undefined;
const mirrors = new Set<(frame: Frame) => void>();

function mirrorDesktop(canvas: HTMLCanvasElement, id: LiveWallpaperId) {
  const context = canvas.getContext("2d");
  const mirror = (frame: Frame) => {
    if (frame.id !== id || !context) return;
    const source = frame.canvas;
    const width = Math.ceil(source.width * fraction);
    if (!width) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== source.height) canvas.height = source.height;
    context.clearRect(0, 0, width, source.height);
    context.drawImage(source, 0, 0, width, source.height, 0, 0, width, source.height);
  };
  let fraction = 0;
  const stopResize = observeResize([canvas, document.documentElement], () => {
    fraction = canvas.clientWidth / Math.max(1, window.innerWidth);
    if (currentFrame) mirror(currentFrame);
  });

  mirrors.add(mirror);
  return () => {
    mirrors.delete(mirror);
    stopResize();
  };
}

export function LiveWallpaper(props: {
  readonly id: LiveWallpaperId;
  readonly computerKey?: string | undefined;
  readonly surface: WallpaperSurface;
  readonly night: boolean;
  readonly appearance: DesktopAppearance;
  readonly suspended?: boolean | undefined;
}) {
  const { id, surface, appearance, computerKey, suspended } = props;
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const ref = useRef<HTMLCanvasElement>(null);
  const paused = appearance.livePaused || surface === "still";
  const { liveInteractive, liveSpeed } = appearance;
  const night = props.night ? 1 : 0;
  const inView = useRef(false);
  const clock = useRef({ time: 0, x: 0.5, y: 0.5, intensity: 0, night, strength: 0 });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- own the canvas and stop its frame loop when hidden
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (reduced) {
      canvas.width = 0;
      return;
    }
    // A covered desktop or fading layer can keep its last bitmap (or its poster
    // on first mount) without creating a new GPU scene just to pause it.
    if (suspended) return;
    if (surface === "rail") return mirrorDesktop(canvas, id);

    const musical = isMusicWallpaper(id);
    const state = clock.current;
    const from = state.night;
    const changeTime = performance.now();
    if (paused) state.night = night;
    if (!liveInteractive) state.strength = 0;
    const frame = { id, canvas };
    let scene: ReturnType<typeof createLiveScene> | undefined;
    let unwatch: (() => void) | undefined;
    let startTimer: number | undefined;
    let request = 0;
    let last = 0;
    let targetX = state.x;
    let targetY = state.y;
    let unavailable = false;

    const draw = () => {
      if (!scene) return;
      const levels = musical && !paused ? readWallpaperMusic(computerKey, id) : undefined;
      const result = scene.draw(
        state.time,
        state.x,
        state.y,
        state.intensity,
        state.night,
        levels?.bass,
        levels?.treble,
      );
      if (result === "pending") {
        // A paused scene still needs one complete frame before the Dock can mirror it.
        if (paused) request = requestAnimationFrame(draw);
        return;
      }
      unavailable = result === false;
      if (unavailable) {
        stop();
        scene.dispose();
        scene = undefined;
      }
      if (surface === "desktop" && !canvas.closest("[data-pac-wallpaper-exit]")) {
        currentFrame = frame;
        for (const mirror of mirrors) mirror(frame);
      }
    };
    // The canvas extends behind the Dock. Anchor the music to the visible desktop,
    // while pointer coordinates and the mirrored Dock still use the whole canvas.
    const root = surface === "preview" ? null : canvas.closest("[data-pac-desktop]");
    const desktop =
      surface === "desktop" && id === "ferro"
        ? canvas.closest<HTMLElement>("[data-pac-page-wallpaper]")
        : null;
    let centerX = 0.5;
    let needsResize = true;
    let resizeTimer: number | undefined;
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (!w || !h) return;
      needsResize = false;
      const limit = surface === "preview" ? 1024 : 2560;
      const scale = Math.min(window.devicePixelRatio, limit / Math.max(w, h));
      const width = Math.max(1, Math.round(w * scale));
      const height = Math.max(1, Math.round(h * scale));
      const nextCenter = 1 - (desktop?.clientWidth ?? w) / (2 * w);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      if (!scene) scene = createLiveScene(canvas, id, nextCenter);
      else if (centerX !== nextCenter) scene.setCenterX?.(nextCenter);
      centerX = nextCenter;
    };
    const updateSize = () => {
      if (unavailable) return;
      needsResize = true;
      if (paused) {
        cancelAnimationFrame(request);
        resize();
        draw();
      }
    };
    const stopResize = observeResize(desktop ? [canvas, desktop] : canvas, () => {
      // Paint the first visible frame promptly. During a drag let CSS scale
      // the current bitmap, then resize the backing buffers at the final size.
      if (!scene) return updateSize();
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(updateSize, 120);
    });

    let pendingX: number | undefined;
    let pendingY = 0;
    const tick = (now: number) => {
      request = requestAnimationFrame(tick);
      const elapsed = now - last;
      const frameInterval = scene?.frameInterval ?? 1000 / 30;
      if (elapsed < frameInterval - 1) return;
      if (root?.querySelector("[data-window-dragging]")) {
        last = now;
        return;
      }
      if (needsResize) resize();
      if (pendingX !== undefined) applyPointer(pendingX, pendingY);
      const blend = Math.min(1, Math.max(0, (now - changeTime) / 200));
      state.night = from + (night - from) * blend;
      const dt = last ? Math.min(elapsed, Math.max(100, frameInterval)) / 1000 : 0;
      last = now;
      state.time += dt * liveSpeed;
      const ease = 1 - Math.exp(-dt * 6);
      state.x += (targetX - state.x) * ease;
      state.y += (targetY - state.y) * ease;
      state.intensity += (state.strength - state.intensity) * ease;
      draw();
    };
    const leave = () => {
      pendingX = undefined;
      state.strength = 0;
    };
    const move = (event: PointerEvent) => {
      if (
        event.buttons &&
        event.target instanceof Element &&
        event.target.closest("[data-pac-window]")
      )
        return;
      if (event.type === "pointerdown") {
        applyPointer(event.clientX, event.clientY, event);
        return;
      }
      // Resolve the latest position once per painted frame without retaining
      // the event or its target while the desktop is busy dragging a window.
      pendingX = event.clientX;
      pendingY = event.clientY;
    };
    const applyPointer = (clientX: number, clientY: number, down?: PointerEvent) => {
      pendingX = undefined;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const x = (clientX - bounds.left) / bounds.width;
      const y = (clientY - bounds.top) / bounds.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return leave();
      if (down && scene?.ripple) {
        const target = down.target;
        if (
          down.button !== 0 ||
          down.ctrlKey ||
          !(target instanceof Element) ||
          target.closest("[data-layout-item], button, a, input, [role=button]")
        )
          return;
        // The canvas is behind the UI. Only its own empty desktop or preview
        // should accept taps, even when the preview overlays a live desktop.
        const owner = surface === "preview" ? "[data-pac-wallpaper-preview]" : "[data-pac-desktop]";
        const area = surface === "preview" ? owner : "[data-pac-layout-board]";
        if (!target.closest(area) || target.closest(owner) !== canvas.closest(owner)) return;
        scene.ripple(x, y, state.time);
      }
      targetX = x;
      targetY = y;
      // The cloud camera moves the whole horizon, so keep its travel shorter.
      state.strength = id === "tide" ? 0.25 : 0.32;
    };
    const finishTouch = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") leave();
    };
    const stop = () => {
      leave();
      unwatch?.();
      unwatch = undefined;
      window.clearTimeout(startTimer);
      cancelAnimationFrame(request);
      last = 0;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerdown", move, true);
      window.removeEventListener("pointerup", finishTouch, true);
      window.removeEventListener("pointercancel", leave);
      document.removeEventListener("pointerleave", leave);
    };
    const sync = () => {
      stop();
      if (!inView.current || document.hidden || paused || unavailable) return;
      if (musical && computerKey !== undefined) unwatch = watchWallpaperMusic(computerKey, id);
      if (!getDocumentActivity().focused) return;
      // The poster is already visible. Skip shader compilation and canvas
      // allocation altogether when the user is just passing through.
      if (!scene && !musical && surface !== "preview") {
        startTimer = window.setTimeout(() => {
          request = requestAnimationFrame(tick);
        }, 180);
      } else {
        request = requestAnimationFrame(tick);
      }
      if (liveInteractive) {
        window.addEventListener("pointermove", move, { capture: true, passive: true });
        window.addEventListener("pointerdown", move, { capture: true, passive: true });
        window.addEventListener("pointerup", finishTouch, true);
        window.addEventListener("pointercancel", leave);
        document.addEventListener("pointerleave", leave);
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView.current = entry?.isIntersecting ?? false;
      sync();
    });
    const unsubscribe = paused ? undefined : subscribeDocumentActivity(sync);
    if (!paused) {
      observer.observe(canvas);
      // Replacing a visible scene on speed or theme changes keeps the same audio session.
      if (inView.current) sync();
    }
    return () => {
      stop();
      window.clearTimeout(resizeTimer);
      scene?.dispose();
      stopResize();
      observer.disconnect();
      unsubscribe?.();
      if (currentFrame === frame) currentFrame = undefined;
    };
  }, [id, surface, paused, suspended, liveInteractive, liveSpeed, night, reduced, computerKey]);

  return (
    <canvas
      ref={ref}
      aria-hidden
      data-pac-scene={id}
      className="pointer-events-none absolute inset-0 size-full"
      style={surface === "rail" ? { width: "var(--pac-icon-rail-width)" } : undefined}
    />
  );
}
