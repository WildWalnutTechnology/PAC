import {
  type CSSProperties,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { Buddy, type PortraitState } from "./buddy.js";
import { portraitFor, portraitHairColor } from "../portraits.ts";
import { spiritOf } from "../appearance.ts";
import "./portrait.css";

export interface PortraitAvatarProps {
  bot: { botId: string; name?: string; avatar?: string | null };
  state?: PortraitState;
  size?: number;
  theme?: "light" | "dark";
  motion?: boolean;
  /** Share task animation timing between live portraits of this Bot. */
  syncKey?: string;
  poke?: number;
  onActivity?: () => void;
  follow?: boolean;
  interactive?: boolean;
  /** Play a staged layer-by-layer reveal animation on mount (used in Bot creation). */
  reveal?: boolean;
  /** Play autonomous idle activities (music, coffee, patrol, etc.) when idle. Defaults to true. */
  idleTricks?: boolean;
  /** Tight head-only viewBox crop (no extra headroom for props), used in composite group clusters. */
  crop?: "tight";
}

const query = "(prefers-reduced-motion: reduce)";
function subscribeMotion(listener: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const prefersStill = () => window.matchMedia(query).matches;
const serverStill = () => true;

export function PortraitAvatar({
  bot,
  size = 36,
  state = "idle",
  theme,
  motion = true,
  follow = false,
  interactive = true,
  reveal = false,
  idleTricks = true,
  crop,
  syncKey,
  poke = 0,
  onActivity,
}: PortraitAvatarProps) {
  const svg = useRef<SVGSVGElement>(null);
  const player = useRef<Buddy | null>(null);
  const reduced = useSyncExternalStore(subscribeMotion, prefersStill, serverStill);
  const still = reduced || !motion;
  const compact = crop === "tight" || size < 44;
  const spirit = spiritOf(bot.avatar?.split("|", 1)[0]);
  const portrait = spirit ? undefined : portraitFor(bot.botId, bot.avatar);
  const initialSpirit = useEffectEvent(() => spirit);
  const pose = state;
  const initialPose = useEffectEvent(() => pose);
  const initialIdleTricks = useEffectEvent(() => idleTricks);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mount the SVG player and pause it when hidden.
  useLayoutEffect(() => {
    const element = svg.current;
    if (!element) return;
    const buddy = new Buddy(element, portrait?.persona ?? {}, {
      spirit: initialSpirit(),
      botId: bot.botId,
      compact,
      size,
      state: initialPose(),
      ...(syncKey ? { syncKey } : {}),
      interactive: interactive && !still,
      still,
      follow,
      idleTricks: initialIdleTricks(),
    });
    player.current = buddy;
    let frame = 0;
    let last = 0;
    let visible = false;
    function tick(ms: number) {
      buddy.step(last ? Math.min((ms - last) / 1000, 0.05) : 0, ms);
      last = ms;
      frame = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(frame);
      last = 0;
      if (visible && !document.hidden && !still) frame = requestAnimationFrame(tick);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      sync();
    });
    if (!still) observer.observe(element);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      buddy.dispose();
      player.current = null;
    };
  }, [bot.botId, portrait, compact, size, interactive, still, follow, syncKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- send task transitions to the mounted SVG player.
  useLayoutEffect(() => {
    if (spirit) player.current?.setSpirit(spirit);
    player.current?.setState(pose);
  }, [pose, spirit]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- toggle autonomous idle tricks without remounting.
  useLayoutEffect(() => {
    player.current?.setIdleTricks(idleTricks);
  }, [idleTricks]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forward a one-shot interaction to the SVG player.
  useLayoutEffect(() => {
    if (poke && !still) player.current?.poke();
  }, [poke, still]);
  return (
    <svg
      ref={svg}
      role="img"
      aria-label={bot.name || "Bot"}
      className={reveal && !still ? "pac-portrait pac-portrait-reveal" : "pac-portrait"}
      style={{ "--portrait-hair": portraitHairColor(bot.avatar) } as CSSProperties}
      data-theme={theme}
      onPointerEnter={onActivity}
      onPointerDown={onActivity}
      data-sync-portrait={syncKey}
      data-pose={pose}
      data-portrait={portrait?.spec}
      data-spirit={spirit?.id}
      data-motion={still ? "still" : "live"}
      width={size}
      height={size}
      viewBox={crop === "tight" ? "26 14 148 164" : compact ? "18 8 164 180" : "5 -16 190 212"}
    />
  );
}
