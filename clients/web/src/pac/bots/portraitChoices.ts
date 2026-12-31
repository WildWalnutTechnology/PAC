import { portraits, type CastId, type Spirit } from "@pac/mascot";
import { type Msg, msg, type useMessages } from "gt-react";
export const hairColors = [
  "#a67b60",
  "#5c4644",
  "#c29b64",
  "#ba6972",
  "#9580b6",
  "#638eac",
  "#658d7c",
];

export const professions = portraits.filter((portrait) => portrait.variant === 0);
export const spiritNames = {
  ghost: msg("Ghost"),
  cloud: msg("Cloud"),
  droplet: msg("Droplet"),
  triangle: msg("Rice ball"),
  octopus: msg("Octopus"),
  jellyfish: msg("Jellyfish"),
  circle: msg("Bubble"),
  diamond: msg("Diamond"),
  squircle: msg("Squircle"),
  capsule: msg("Capsule"),
  hexagon: msg("Hexagon"),
  pebble: msg("Pebble"),
  spark: msg("Spark"),
  pentagon: msg("Pentagon"),
  flower: msg("Flower"),
} satisfies Record<Spirit["id"], string>;

const withVariants = new Set(portraits.filter((p) => p.variant > 0).map((p) => p.profession));

/** "Programmer B" for a profession with alternates, plain "Engineer" for one without. */
export function portraitLabel(
  m: ReturnType<typeof useMessages>,
  portrait: { readonly profession: string; readonly variant: number },
) {
  const role = m(roleNames[portrait.profession]!);
  return withVariants.has(portrait.profession) ? `${role} ${"ABC"[portrait.variant]}` : role;
}
export const roleNames: Record<string, string | Msg> = {
  butler: msg({ context: "agent profession" })`Butler`,
  secretary: msg({ context: "agent profession" })`Personal secretary`,
  finance: msg({ context: "agent profession" })`Financial adviser`,
  travel: msg({ context: "agent profession" })`Travel adviser`,
  buyer: msg({ context: "agent profession" })`Personal shopper`,
  doctor: msg({ context: "agent profession" })`Doctor`,
  coach: msg({ context: "agent profession" })`Fitness coach`,
  home: msg({ context: "agent profession" })`House manager`,
  care: msg({ context: "agent profession" })`Caregiver`,
  teacher: msg({ context: "agent profession" })`Teacher`,
  coder: msg({ context: "agent profession" })`Programmer`,
  editor: msg({ context: "agent profession" })`Editor`,
  analyst: msg({ context: "agent profession" })`Analyst`,
  designer: msg({ context: "agent profession" })`Designer`,
  fun: msg({ context: "agent profession" })`Companion`,
  security: msg({ context: "agent profession" })`Security adviser`,
  lawyer: msg({ context: "agent profession" })`Lawyer`,
  org_boss: msg({ context: "agent profession" })`Executive`,
  org_assistant: msg({ context: "agent profession" })`Assistant`,
  org_pm: msg({ context: "agent profession" })`Product manager`,
  org_eng: msg({ context: "agent profession" })`Engineer`,
  org_ops: msg({ context: "agent profession" })`Systems operator`,
  org_designer: msg({ context: "agent profession" })`Design specialist`,
  org_data: msg({ context: "agent profession" })`Data analyst`,
  org_mkt: msg({ context: "agent profession" })`Marketing`,
  org_sales: msg({ context: "agent profession" })`Sales`,
  org_support: msg({ context: "agent profession" })`Customer support`,
  org_operation: msg({ context: "agent profession" })`Operations`,
  org_hr: msg({ context: "agent profession" })`Human resources`,
  org_finlegal: msg({ context: "agent profession" })`Finance and legal`,
};

export const castNames = {
  lavender: msg("Lavender"),
  coral: msg("Coral scarf"),
  ivory: msg("Ivory cube"),
  tomato: msg("Tomato"),
  onyx: msg("Onyx star"),
  aviator: msg("Golden aviator"),
  mint: msg("Mint crown"),
  moss: msg("Moss explorer"),
  diver: msg("Blue diver"),
  matcha: msg("Matcha cap"),
  lemon: msg("Lemon beanie"),
  berry: msg("Berry sweater"),
  beret: msg("Blue beret"),
  bucket: msg("Buttercup bucket hat"),
} satisfies Record<CastId, string>;
