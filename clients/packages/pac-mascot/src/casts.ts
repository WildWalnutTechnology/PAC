import { CAST_IDS, type CastId } from "./cast/CastAvatar.tsx";
import { spiritOf } from "./appearance.ts";

/** The 3D cast, stored on a bot as `cast:<id>`. */
export const casts = CAST_IDS.map((id) => ({ spec: `cast:${id}`, id }));

export function castOf(avatar?: string | null): CastId | undefined {
  if (!avatar?.startsWith("cast:")) return undefined;
  const id = avatar.slice("cast:".length);
  return CAST_IDS.find((cast) => cast === id);
}

const furs: Record<CastId, string> = {
  lavender: "#b685e8",
  coral: "#f1693f",
  ivory: "#c4ab87",
  tomato: "#d42a24",
  onyx: "#55585e",
  aviator: "#e5992a",
  mint: "#4fbf6b",
  moss: "#7f8f1e",
  diver: "#1b5fc4",
  matcha: "#8fb32f",
  lemon: "#e0bd2b",
  berry: "#9c1c4c",
  beret: "#6f9bcb",
  bucket: "#dfae35",
};

/** The body color of a look, for marks drawn next to the bot. Card portraits have none. */
export function avatarColorOf(avatar?: string | null): string | undefined {
  const spec = avatar?.split("|", 1)[0];
  const cast = castOf(spec);
  return cast ? furs[cast] : spiritOf(spec)?.profile.mascotBodyColor;
}

export type AvatarStyle = "card" | "3d" | "spirit";
export const avatarStyleOf = (avatar?: string | null): AvatarStyle =>
  castOf(avatar) ? "3d" : spiritOf(avatar) ? "spirit" : "card";
