import { casts, castOf, type AvatarStyle } from "./casts.ts";
import { spiritOf } from "./appearance.ts";
import { portraitFor, portraitHairColor, withPortraitHair } from "./portraits.ts";

export function themeLookForBot<T>(pool: readonly T[], botId: string): T {
  if (botId === "main-bot" || botId === "main") return pool[0]!;
  let hash = 0;
  for (const character of botId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return pool[hash % pool.length]!;
}

/** Single choices keep their original wire format. Only an explicit pick adds another theme. */
export function saveAvatarChoice(value: string | null | undefined, choice: string): string {
  const prefix = choice.slice(0, choice.lastIndexOf(":") + 1);
  const replacedPrefix = choice.startsWith("portrait:") ? "portrait:" : prefix;
  const other = value
    ?.split("|")
    .filter(
      (spec) =>
        !spec.startsWith(replacedPrefix) &&
        (/^(portrait:|cast:|theme:)/.test(spec) || (choice.startsWith("theme:") && spiritOf(spec))),
    );
  return [choice, ...(other ?? [])].join("|");
}

export function avatarForStyle(style: AvatarStyle, botId: string, saved?: string | null) {
  const specs = saved?.split("|") ?? [];
  for (const spec of specs) {
    if (spiritOf(spec)) return spec;
    if (castOf(spec)) return spec;
    if (spec.startsWith("portrait:")) {
      return withPortraitHair(portraitFor(botId, spec).spec, portraitHairColor(spec));
    }
  }
  const legacy = specs.find((spec) => spec && !spec.startsWith("theme:"));
  if (legacy) {
    return withPortraitHair(portraitFor(botId, legacy).spec, portraitHairColor(legacy));
  }
  return style === "3d" ? themeLookForBot(casts, botId).spec : portraitFor(botId).spec;
}
