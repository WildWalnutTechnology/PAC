import { CAST_IDS } from "./cast/CastAvatar.tsx";
import { homeSpiritOf } from "./appearance.ts";
import { portraits, withPortraitHair } from "./portraits.ts";
// Legacy OpenMausBot picker order and color offsets, shared by both renderers.
const bodies = [
  "cursor",
  "blob",
  "circle",
  "squircle",
  "capsule",
  "drop",
  "shield",
  "hexagon",
  "diamond",
  "star",
  "obj-controller",
  "obj-barbell",
  "obj-mug",
  "obj-lightbulb",
];
const colors = [
  "green",
  "blue",
  "red",
  "orange",
  "purple",
  "cyan",
  "pink",
  "yellow",
  "teal",
  "coral",
  "silver",
  "chrome",
];
// First 32 BOT_BODY_IDS in upstream order for portrait slot decoding.
const portraitBodies = [
  "cursor",
  "blob",
  "circle",
  "squircle",
  "capsule",
  "drop",
  "shield",
  "hexagon",
  "diamond",
  "star",
  "pumpkin",
  "ghost",
  "witch",
  "bat",
  "cat",
  "skull",
  "monster",
  "mummy",
  "vampire",
  "spider",
  "rocket",
  "anaar",
  "chakri",
  "sparkler",
  "bomb",
  "laddu",
  "chakli",
  "jalebi",
  "katli",
  "karanji",
  "obj-controller",
  "obj-barbell",
];
export interface HomeLook {
  id?: string;
  color?: string;
  mascotBody?: string | null;
  mascotMaterial?: string | null;
  mascotBodyColor?: string | null;
}
export function homeAvatarSpec(bot: HomeLook) {
  const spirit = homeSpiritOf(bot);
  if (spirit) return spirit.spec;
  if (bot.mascotMaterial === "matte") {
    const colorIndex = Math.max(0, colors.indexOf(bot.color ?? "green"));
    const bodyIndex = Math.max(0, portraitBodies.indexOf(bot.mascotBody ?? "cursor"));
    const portrait = portraits[(colorIndex * 32 + bodyIndex) % portraits.length];
    if (!portrait) return "";
    return withPortraitHair(portrait.spec, bot.mascotBodyColor ?? undefined);
  }
  const slot = bodies.indexOf(bot.mascotBody ?? "cursor");
  if (slot < 0) return "";
  return (
    "cast:" + CAST_IDS[(slot + Math.max(0, colors.indexOf(bot.color ?? "green"))) % CAST_IDS.length]
  );
}
