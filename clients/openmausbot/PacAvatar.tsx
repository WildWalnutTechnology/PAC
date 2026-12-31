import { pacLabel } from "./PacLabels";
import {
  type CSSProperties,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { avatarMarks } from "@/lib/avatar-marks";
import { useTurnLive, type LiveStatus } from "@/state/turn-status";
import { useMotionBeat } from "@/components/mascot-beat";
import { toolSurfaceKind } from "@/../shared/tool-surface";
import { CastAvatar, CAST_IDS } from "@/pac-mascot/cast/CastAvatar";
import { Buddy, type PortraitState } from "@/pac-mascot/portrait/buddy.js";
import { useAvatarMotion, watchPortrait } from "@/pac-mascot/playback";
import { avatarForStyle } from "@/pac-mascot/avatarLooks";
import { castOf } from "@/pac-mascot/casts";
import { spiritOf } from "@/pac-mascot/appearance";
import { PortraitAvatar } from "@/pac-mascot/portrait/PortraitAvatar";
import { portraits, portraitFor, portraitHairColor } from "@/pac-mascot/portraits";
import { homeAvatarSpec } from "@/pac-mascot/homeLook";
import type { MausAvatarHandle, MausAvatarProps } from "@/components/Avatar";

export const pacPortraits = portraits;
export const PAC_HAIR_COLORS = [
  "#a67b60",
  "#5c4644",
  "#c29b64",
  "#ba6972",
  "#9580b6",
  "#638eac",
  "#658d7c",
] as const;

const avatarStates: Record<string, PortraitState> = {
  thinking: "thinking",
  searching: "searching",
  working: "running",
  listening: "thinking",
  notifying: "needYou",
  waiting: "needYou",
  needYou: "needYou",
  curious: "needYou",
  suspicious: "needYou",
  happy: "done",
  proud: "done",
  sleeping: "offline",
  drowsy: "offline",
  alerting: "error",
  error: "error",
};

function workingPose(status: LiveStatus | null): PortraitState {
  switch (status?.activity) {
    case "thinking":
    case "connecting":
    case "summarizing":
      return "thinking";
    case "search":
    case "web":
      return "searching";
    case "command":
      return "computerRunning";
    case "tool":
      return status.tool && toolSurfaceKind(status.tool) ? "controllingComputer" : "running";
    default:
      return "running";
  }
}

// Bundled PAC App assets can run in an older ACO document without the theme shim.
// Use the same attribute/event as the shim so either load order works.
function setAvatarStyle(value: unknown) {
  if (value !== "card" && value !== "3d") return;
  const root = document.documentElement;
  if (root.dataset.pacAvatarStyle === value) return;
  root.dataset.pacAvatarStyle = value;
  window.dispatchEvent(new Event("pac-avatar-style"));
}

// The computer injects the saved choices before first paint. PAC can update
// them while the same document stays mounted between visits.
const choices = new Map<string, string>();
if (typeof document !== "undefined") {
  if (!document.documentElement.dataset.pacAvatarStyle) {
    setAvatarStyle(new URLSearchParams(window.location.search).get("pacAvatarStyle"));
  }
  const initial = document.getElementById("pac-avatars")?.textContent;
  if (initial) {
    for (const [id, value] of Object.entries(JSON.parse(initial))) {
      if (typeof value === "string") choices.set(id, value);
    }
  }
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data?.source !== "pac") return;
    if (event.data.type === "theme") return setAvatarStyle(event.data.avatarStyle);
    if (event.data.type !== "avatars") return;
    let changed = false;
    for (const [id, value] of Object.entries(event.data.values ?? {})) {
      if (typeof value !== "string" || choices.get(id) === value) continue;
      choices.set(id, value);
      changed = true;
    }
    if (changed) window.dispatchEvent(new Event("pac-avatar-style"));
  });
}

function subscribe(listener: () => void) {
  window.addEventListener("pac-avatar-style", listener);
  return () => window.removeEventListener("pac-avatar-style", listener);
}
function style() {
  return document.documentElement.dataset.pacAvatarStyle === "3d" ? "3d" : "card";
}
export function usePacAvatarStyle() {
  return useSyncExternalStore(subscribe, style);
}
export function usePacSavedLook(id?: string) {
  return useSyncExternalStore(subscribe, () => (id ? choices.get(id) : undefined));
}

export const originalLook = homeAvatarSpec;
type Look = Parameters<typeof homeAvatarSpec>[0];

export function pacAvatarSpec(bot: Look) {
  return (bot.id && choices.get(bot.id)) || originalLook(bot);
}

export function pacCharacter(bot: Look) {
  return castOf(avatarForStyle(style(), bot.id ?? "main", pacAvatarSpec(bot))) ?? "";
}

const names = {
  lavender: "Lavender",
  coral: "Coral",
  ivory: "Ivory",
  tomato: "Tomato",
  onyx: "Onyx",
  aviator: "Aviator",
  mint: "Mint",
  moss: "Moss",
  diver: "Diver",
  matcha: "Matcha",
  lemon: "Lemon",
  berry: "Berry",
  beret: "Beret",
  bucket: "Bucket hat",
} as const;

export function pacName(character: (typeof CAST_IDS)[number]) {
  return pacLabel(names[character]);
}

export function PacPortraitSvg(props: {
  portrait: (typeof portraits)[number];
  hairColor?: string | null;
  state?: PortraitState;
  size?: number;
  label?: string;
  animated?: boolean;
  trackPointer?: boolean;
}) {
  const {
    portrait,
    hairColor,
    state = "idle",
    size = 44,
    label,
    animated = true,
    trackPointer = true,
  } = props;
  const svg = useRef<SVGSVGElement>(null);
  const player = useRef<Buddy | null>(null);
  const still = !useAvatarMotion(animated);
  const compact = size < 44;

  useLayoutEffect(() => {
    const element = svg.current;
    if (!element) return;
    const buddy = new Buddy(element, portrait.persona, {
      botId: portrait.spec,
      compact,
      size,
      state: "idle",
      interactive: trackPointer && !still,
      still,
      follow: trackPointer && !still,
      idleTricks: !still,
    });
    player.current = buddy;
    const stop = still ? undefined : watchPortrait(element, buddy);
    return () => {
      stop?.();
      buddy.dispose();
      player.current = null;
    };
  }, [portrait, compact, size, trackPointer, still]);

  useLayoutEffect(() => {
    player.current?.setState(state);
  });

  return (
    <svg
      ref={svg}
      role="img"
      aria-label={label || portrait.name}
      className="pac-portrait"
      style={hairColor ? ({ "--portrait-hair": hairColor } as CSSProperties) : undefined}
      data-pose={state}
      data-portrait={portrait.spec}
      width={size}
      height={size}
      viewBox={compact ? "18 8 164 180" : "5 -16 190 212"}
    />
  );
}

export function MausAvatarComponent(
  props: MausAvatarProps & { pacThreadId?: string; pacBotId?: string; pacPreview?: string },
  ref: React.Ref<MausAvatarHandle>,
) {
  const {
    color,
    bodyId = "cursor",
    state = "idle",
    size = 44,
    label,
    kind,
    animated,
    trackPointer,
  } = props;
  const host = useRef<HTMLSpanElement>(null);
  const [poke, setPoke] = useState(0);
  const style = usePacAvatarStyle();
  const saved = usePacSavedLook(props.pacBotId);
  const look =
    props.pacPreview ||
    saved ||
    originalLook({
      mascotBody: bodyId,
      color,
      mascotMaterial: props.material,
      mascotBodyColor: props.bodyColor,
    });
  const seed = props.pacBotId || look;
  const spec = avatarForStyle(style, seed, look);
  const portraitMode = !spiritOf(spec) && !castOf(spec);
  const live = useTurnLive(state === "working" ? props.pacThreadId : undefined);
  const celebrating = useMotionBeat(
    props.motion === "celebrate" ? props.motion : undefined,
    props.motionKey ?? 0,
  );
  // A one-off expression lasts until the Bot changes pose or supplies a new expression.
  const [override, setOverride] = useState<{
    state: typeof state;
    initial: number | undefined;
    value: number;
  } | null>(null);
  const current =
    portraitMode &&
    override !== null &&
    override.state === state &&
    override.initial === props.expression;
  if (override && !current) setOverride(null);
  const motion = useAvatarMotion(animated !== false);
  useImperativeHandle(
    ref,
    () => ({
      blink: () => {
        if (motion) setPoke((n) => n + 1);
      },
      spin: (duration = 480) => {
        if (motion)
          host.current?.animate(
            [{ transform: "rotate(0)" }, { transform: "rotate(360deg)" }],
            duration,
          );
      },
      setExpression: (value: number) => {
        if (portraitMode) setOverride({ state, initial: props.expression, value });
      },
    }),
    [motion, state, props.expression, portraitMode],
  );

  const pose =
    state === "working"
      ? workingPose(live.status)
      : state === "idle" && celebrating
        ? "done"
        : (avatarStates[state] ?? "idle");
  if (spiritOf(spec)) {
    return (
      <span
        ref={host}
        {...avatarMarks(kind, "mascot")}
        data-bot-state={state}
        data-pac-character=""
        data-pac-avatar={spec}
        data-pac-thread={state === "working" ? props.pacThreadId : undefined}
        style={{ display: "inline-flex", flexShrink: 0, width: size, height: size }}
      >
        <PortraitAvatar
          bot={{ botId: seed, name: label, avatar: spec }}
          state={pose}
          size={size}
          motion={animated !== false}
          follow={trackPointer !== false}
          interactive={trackPointer !== false}
          poke={motion ? poke + (props.motionKey ?? 0) : 0}
        />
      </span>
    );
  }
  if (portraitMode) {
    const expression = current ? override.value : props.expression;
    const portrait = portraitFor(seed, spec);
    const expressionPose = expression
      ? (["idle", "done", "needYou", "running", "offline"] as const)[expression % 5]
      : undefined;
    return (
      <span
        ref={host}
        {...avatarMarks(kind, "mascot")}
        data-bot-state={state}
        data-pac-character=""
        data-pac-thread={state === "working" ? props.pacThreadId : undefined}
        data-pac-avatar={spec}
        data-finish={props.material}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          width: size,
          height: size,
        }}
      >
        <PacPortraitSvg
          portrait={portrait}
          hairColor={portraitHairColor(spec)}
          state={expressionPose ?? pose}
          size={size}
          label={label}
          animated={motion}
          trackPointer={trackPointer !== false}
        />
      </span>
    );
  }

  const character = castOf(spec)!;
  return (
    <span
      ref={host}
      {...avatarMarks(kind, "mascot")}
      data-bot-state={state}
      data-pac-character={character}
      data-pac-thread={state === "working" ? props.pacThreadId : undefined}
      data-pac-avatar={"cast:" + character}
      style={{
        display: "inline-flex",
        flexShrink: 0,
        width: size,
        height: size,
      }}
    >
      <CastAvatar
        character={character}
        size={size}
        label={label}
        state={pose}
        motion={animated !== false}
        follow={trackPointer !== false}
        interactive={trackPointer !== false}
        poke={motion ? poke + (props.motionKey ?? 0) : 0}
      />
    </span>
  );
}
