import { CAST_IDS, type CastId } from "./cast/CastAvatar.tsx";
import { spiritOf } from "./appearance.ts";

/** The 3D cast, stored on a bot as `cast:<id>`. */
export const casts = CAST_IDS.map((id) => ({ spec: `cast:${id}`, id }));

export function castOf(avatar?: string | null): CastId | undefined {
  if (!avatar?.startsWith("cast:")) return undefined;
  const id = avatar.slice("cast:".length);
  return CAST_IDS.find((cast) => cast === id);
}

export type AvatarStyle = "card" | "3d" | "spirit";
export const avatarStyleOf = (avatar?: string | null): AvatarStyle =>
  castOf(avatar) ? "3d" : spiritOf(avatar) ? "spirit" : "card";
