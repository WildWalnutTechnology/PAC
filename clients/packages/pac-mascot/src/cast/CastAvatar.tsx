import { useId, useEffect, useRef, useState, type CSSProperties } from "react";
import { CAST_IDS } from "../appearance.ts";
import type { PortraitState } from "../portrait/buddy.js";
import { pointGaze, restGaze } from "./gaze.ts";
import { playGestures } from "./gestures.ts";
import { IdleProps, TaskProp } from "./props.tsx";
import "./cast.css";

export { CAST_IDS };
export type CastId = (typeof CAST_IDS)[number];

export type CastState = PortraitState;

const seconds: Record<CastState, number> = {
  idle: 3.2,
  thinking: 2.4,
  running: 0.9,
  searching: 2.8,
  computerRunning: 1.25,
  controllingComputer: 1.6,
  needYou: 1.65,
  done: 1.8,
  error: 1.2,
  offline: 1,
};

type Playback = "hidden" | "still" | "active";
type ActivityListener = (playback: Playback) => void;
const listeners = new Map<Element, ActivityListener>();
const visible = new Set<Element>();
let observer: IntersectionObserver | undefined;
let motionQuery: MediaQueryList | undefined;

function notify(element: Element) {
  const hidden = !visible.has(element) || document.hidden;
  listeners.get(element)?.(hidden ? "hidden" : motionQuery?.matches ? "still" : "active");
}

function refresh() {
  for (const element of listeners.keys()) notify(element);
}

function watchPlayback(element: Element, callback: ActivityListener) {
  if (!observer) {
    motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
    motionQuery.addEventListener("change", refresh);
    document.addEventListener("visibilitychange", refresh);
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!listeners.has(entry.target)) continue;
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
        notify(entry.target);
      }
    });
  }
  listeners.set(element, callback);
  observer.observe(element);
  return () => {
    observer?.unobserve(element);
    listeners.delete(element);
    visible.delete(element);
    if (!listeners.size) {
      observer?.disconnect();
      observer = undefined;
      motionQuery?.removeEventListener("change", refresh);
      motionQuery = undefined;
      document.removeEventListener("visibilitychange", refresh);
    }
  };
}

// Vite needs the template literal inside new URL to collect the sprite sheets.
// Keep it outside the component so React Compiler cannot hoist its argument.
function spriteUrl(character: string, clip: string) {
  return new URL(`./assets/${character}/${clip}.webp?no-inline`, import.meta.url).href;
}

interface CastAvatarProps {
  character: CastId;
  state?: CastState;
  size?: number;
  theme?: "light" | "dark";
  label?: string;
  motion?: boolean;
  interactive?: boolean;
  /** Lean toward the pointer while it is over the avatar. */
  follow?: boolean;
  idleTricks?: boolean;
  onActivity?: (() => void) | undefined;
  idleAction?: string;
  /** Bump to play the poke squash and spark once. */
  poke?: number;
  playbackRate?: number;
  frame?: number;
}

/** Clips slower than this per cycle blend each sample into the next, so 24 samples still move smoothly. */
const BLEND_FROM_SECONDS = 1.5;

export function CastAvatar({
  character,
  state = "idle",
  size = 80,
  theme,
  label = "PAC",
  motion = true,
  interactive = true,
  follow = false,
  idleTricks = true,
  onActivity,
  idleAction = "",
  poke = 0,
  frame,
  playbackRate = 1,
}: CastAvatarProps) {
  const root = useRef<HTMLSpanElement>(null);
  const actor = useRef<HTMLSpanElement>(null);
  const [playback, setPlayback] = useState<Playback>("hidden");
  // Each avatar starts at its own point of the cycle, so a list of them never breathes in lockstep.
  const id = useId();
  const phase =
    (Array.from(id).reduce(
      (hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619),
      2166136261,
    ) >>>
      0) /
    2 ** 32;
  const rate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  const canPlay =
    motion &&
    state !== "offline" &&
    frame === undefined &&
    Number.isFinite(playbackRate) &&
    playbackRate > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe viewport visibility and OS motion preferences to suspend playback.
  useEffect(() => {
    const element = root.current;
    if (element) return watchPlayback(element, setPlayback);
  }, []);
  const playing = canPlay && playback === "active";
  const standing = state === "idle" || state === "searching";
  const clip = standing ? (!playing && frame === undefined ? "portrait" : "idle") : state;
  const atlas = clip !== "portrait" && clip !== "offline";
  const src = playback === "hidden" ? undefined : spriteUrl(character, clip);
  const duration = seconds[state] / rate;
  const blend = playing && atlas && duration >= BLEND_FROM_SECONDS;
  const still = state === "idle" || state === "offline" ? 0 : 6;
  const index =
    frame !== undefined && Number.isFinite(frame)
      ? Math.min(23, Math.max(0, Math.floor(frame)))
      : still;
  const style = {
    "--cast-size": size + "px",
    "--cast-duration": duration + "s",
    "--cast-phase": phase,
  } as CSSProperties;
  const tracking = follow && interactive && playing;
  const idle = playing && state === "idle" && !idleAction;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop the gesture timer and compositor animation as soon as playback or the pose changes.
  useEffect(() => {
    const host = root.current;
    const element = actor.current;
    if (idle && host && element && (interactive || idleTricks))
      return playGestures(host, element, size, interactive, idleTricks, rate);
  }, [idle, size, interactive, idleTricks, rate]);

  return (
    <span
      role="img"
      aria-label={label}
      className="pac-cast"
      data-character={character}
      data-pose={state}
      data-clip={clip}
      data-playing={playing}
      data-interactive={interactive && playing ? "" : undefined}
      data-theme={theme}
      ref={root}
      style={style}
      onPointerEnter={onActivity}
      onPointerDown={onActivity}
      onPointerMove={
        tracking
          ? (event) => {
              if (event.pointerType !== "touch")
                pointGaze(event.currentTarget, event.clientX, event.clientY);
            }
          : undefined
      }
      onPointerLeave={(event) => restGaze(event.currentTarget)}
    >
      <span className={tracking ? "pac-cast-gaze" : undefined}>
        <span
          ref={actor}
          className="pac-cast-actor"
          data-idle-action={playing && state === "idle" && idleAction ? idleAction : undefined}
        >
          <span key={poke} className={playing && poke > 0 ? "pac-cast-poke" : undefined}>
            <span className="pac-cast-window">
              {src === undefined ? null : !atlas ? (
                <img key={src} className="pac-cast-frame" src={src} alt="" draggable={false} />
              ) : playing ? (
                <>
                  <span
                    key={src}
                    className={blend ? "pac-cast-rows pac-cast-now" : "pac-cast-rows"}
                  >
                    <img className="pac-cast-columns" src={src} alt="" draggable={false} />
                  </span>
                  {blend && (
                    <span key={src + "#next"} className="pac-cast-rows pac-cast-next">
                      <img className="pac-cast-columns" src={src} alt="" draggable={false} />
                    </span>
                  )}
                </>
              ) : (
                <img
                  key={src}
                  className="pac-cast-sheet"
                  src={src}
                  alt=""
                  draggable={false}
                  style={{
                    transform: `translate(${(-(index % 6) * 100) / 6}%, ${(-Math.floor(index / 6) * 100) / 4}%)`,
                  }}
                />
              )}
            </span>
          </span>
          {idle && idleTricks && size >= 44 && <IdleProps />}
        </span>
      </span>
      {src && <TaskProp state={state} />}
      {playing && poke > 0 && (
        <svg className="pac-cast-overlay" viewBox="0 0 160 160" aria-hidden="true">
          <path
            key={poke}
            className="pac-cast-spark"
            fill="#f4b647"
            d="m132 12 2.8 7.2 7.2 2.8-7.2 2.8-2.8 7.2-2.8-7.2-7.2-2.8 7.2-2.8z"
          />
        </svg>
      )}
    </span>
  );
}
