import { CastAvatar, type CastId } from "./cast/CastAvatar.tsx";
import { castOf } from "./casts.ts";
import type { PortraitState } from "./portrait/buddy.js";
import { PortraitAvatar, type PortraitAvatarProps } from "./portrait/PortraitAvatar.tsx";
import { homeAvatarSpec, type HomeLook } from "./homeLook.ts";
import { SkinAvatar, useBotAvatarSkin, type BotAvatarSkin } from "./skin.tsx";

export type BuddyState = PortraitState;
/** Bot、任务、投递的状态 → 形象的状态。 */
export function buddyStateOf(status: string | null | undefined): BuddyState {
  switch (status) {
    case "searching":
    case "computerRunning":
    case "controllingComputer":
      return status;
    case "thinking":
    case "queued":
    case "starting":
    case "open":
      return "thinking";
    case "running":
    case "working":
      return "running";
    case "waiting":
    case "needsApproval":
    case "needYou":
      return "needYou";
    case "completed":
    case "done":
      return "done";
    case "failed":
    case "error":
      return "error";
    case "offline":
    case "disabled":
      return "offline";
    default:
      return "idle";
  }
}

export interface BotAvatarProps extends PortraitAvatarProps {
  bot: PortraitAvatarProps["bot"] & { homeLook?: HomeLook };
  stage?: boolean;
  /** Pickers can preview one specific look or bypass the active theme. */
  skin?: boolean | BotAvatarSkin;
}

export function BotAvatar(props: BotAvatarProps) {
  const active = useBotAvatarSkin(
    props.skin === undefined || props.skin === true ? props.bot.botId : null,
    props.bot.avatar || (props.bot.homeLook && homeAvatarSpec(props.bot.homeLook)),
    props.bot.homeLook?.id,
  );
  const skin = typeof props.skin === "object" ? props.skin : active;
  const base = skin?.avatar ? { ...props, bot: { ...props.bot, avatar: skin.avatar } } : props;
  let avatar = baseAvatar(base, skin?.cast ?? castOf(base.bot.avatar));
  if (!skin?.src && !skin?.states) return avatar;
  const state = props.state ?? "idle";
  const pose = skin.states?.[state];
  // Wrap the base from lowest to highest priority. Only the visible image is loaded.
  for (const src of pose === skin.src ? [pose] : [skin.src, pose]) {
    if (!src) continue;
    avatar = (
      <SkinAvatar
        key={src}
        src={src}
        label={props.bot.name || "Bot"}
        state={state}
        size={props.size ?? 36}
        motion={props.motion ?? true}
      >
        {avatar}
      </SkinAvatar>
    );
  }
  return avatar;
}

function baseAvatar(props: BotAvatarProps, cast: CastId | undefined) {
  if (!cast) return <PortraitAvatar {...props} />;
  const {
    bot,
    size = 36,
    state = "idle",
    theme,
    motion = true,
    follow,
    interactive = true,
    reveal = false,
  } = props;
  const castEl = (
    <CastAvatar
      character={cast}
      label={bot.name || "Bot"}
      state={state}
      idleTricks={props.idleTricks ?? true}
      onActivity={props.onActivity}
      size={size}
      motion={motion}
      {...(props.poke ? { poke: props.poke } : {})}
      interactive={interactive}
      {...(theme ? { theme } : {})}
      {...(follow ? { follow } : {})}
    />
  );
  return reveal && motion ? <span className="pac-cast-reveal">{castEl}</span> : castEl;
}
