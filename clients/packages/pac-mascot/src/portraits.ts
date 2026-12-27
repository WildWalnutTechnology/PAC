import professions from "./portrait/professions.json" with { type: "json" };

export const portraits = professions.flatMap((profession) =>
  [profession.persona, ...(profession.alternates ?? [])].map((persona, index) => ({
    spec: `portrait:${profession.id}:${index}`,
    name: profession.name + (index ? ` ${"ABC"[index]}` : ""),
    profession: profession.id,
    variant: index,
    persona,
  })),
);
const bySpec = new Map(portraits.map((portrait) => [portrait.spec, portrait]));

export function portraitHairColor(avatar?: string | null) {
  const match = avatar?.match(/^(portrait:[^:@]+:\d+)@(#[0-9a-f]{6})$/i);
  return match && bySpec.has(match[1]!) ? match[2]!.toLowerCase() : undefined;
}

export function withPortraitHair(spec: string, color: string | undefined) {
  return color ? `${spec}@${color}` : spec;
}

export function portraitFor(botId: string, avatar?: string | null) {
  const saved = avatar && bySpec.get(avatar.split("@", 1)[0]!);
  if (saved) return saved;
  if (botId === "main-bot" || botId === "main") return portraits[0]!;
  let hash = 0;
  for (const ch of botId + ":" + (avatar ?? "")) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return portraits[hash % portraits.length]!;
}
