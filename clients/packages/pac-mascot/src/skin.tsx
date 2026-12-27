import { createContext, type ReactNode, useContext, useState } from "react";
import type { CastId } from "./cast/CastAvatar.tsx";
import type { PortraitState } from "./portrait/buddy.js";
import "./skin.css";

export interface BotAvatarSkin {
  readonly src?: string | null;
  readonly states?: Partial<Record<PortraitState, string>>;
  /** An explicit role from the theme overrides the bot's saved character. */
  readonly cast?: CastId;
  /** The underlying portrait or cast selected for the active theme. */
  readonly avatar?: string;
}

export type BotAvatarSkinResolver = (
  botId: string,
  avatar?: string | null,
  seed?: string,
) => BotAvatarSkin | null;

export const BotAvatarSkinContext = createContext<BotAvatarSkinResolver | null>(null);

export function useBotAvatarSkin(
  botId: string | null,
  avatar?: string | null,
  seed?: string,
): BotAvatarSkin | null {
  const resolve = useContext(BotAvatarSkinContext);
  return botId === null ? null : (resolve?.(botId, avatar, seed) ?? null);
}

/** Keyed by image URL. A broken image yields to the next available look. */
export function SkinAvatar(props: {
  readonly src: string;
  readonly label: string;
  readonly state: PortraitState;
  readonly size: number;
  readonly motion: boolean;
  readonly children: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return props.children;
  return (
    <span
      role="img"
      aria-label={props.label}
      className="pac-skin-avatar"
      data-state={props.state}
      data-motion={props.motion ? "" : undefined}
      style={{ width: props.size, height: props.size }}
    >
      <img src={props.src} alt="" draggable={false} onError={() => setFailed(true)} />
    </span>
  );
}
