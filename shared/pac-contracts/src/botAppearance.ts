// OpenMaus persists a closed set of body and finish IDs. Match the whole combination so
// importing a bot with a metallic finish alone never assigns a PAC spirit.
const presets = [
  { id: "ghost", body: "obj-ghost", color: "#8762eb" },
  { id: "cloud", body: "obj-cloud", color: "#437ff2" },
  { id: "droplet", body: "drop", color: "#17aead" },
  { id: "triangle", body: "obj-egg", color: "#f39a26" },
  { id: "octopus", body: "obj-sprout", color: "#ef6877" },
  { id: "jellyfish", body: "obj-watering-can", color: "#cc5ac3" },
  { id: "circle", body: "circle", color: "#5286ef" },
  { id: "diamond", body: "diamond", color: "#17a578" },
  { id: "squircle", body: "squircle", color: "#9162dd" },
  { id: "capsule", body: "capsule", color: "#db5796" },
  { id: "hexagon", body: "hexagon", color: "#159db2" },
  { id: "pebble", body: "blob", color: "#b77953" },
  { id: "spark", body: "star", color: "#f05443" },
  { id: "pentagon", body: "shield", color: "#5869cb" },
  { id: "flower", body: "obj-sprout", color: "#e99a20" },
] as const;

export const spirits = presets.map(({ id, body, color }) => ({
  id,
  spec: `spirit:${id}` as const,
  profile: {
    mascotMaterial: "metallic",
    mascotBody: body,
    mascotBodyColor: color,
    mascotExpression: null,
    avatarCrop: "mascot",
  } as const,
}));

export type Spirit = (typeof spirits)[number];

/** Pick once when a creation draft starts, never while rendering its avatar. */
export function newBotSpirit(): Spirit {
  return spirits[Math.floor(Math.random() * spirits.length)]!;
}

export function spiritOf(spec?: string | null) {
  return spirits.find((spirit) => spirit.spec === spec);
}

interface HomeLook {
  mascotBody?: unknown;
  mascotMaterial?: unknown;
  mascotBodyColor?: unknown;
  color?: unknown;
}

export function homeSpiritOf(bot: HomeLook) {
  return spirits.find(
    ({ profile }) =>
      bot.mascotMaterial === profile.mascotMaterial &&
      bot.mascotBody === profile.mascotBody &&
      bot.mascotBodyColor === profile.mascotBodyColor,
  );
}

// The order of these slots is part of the stored OpenMaus profile. The ACO
// service can encode them without depending on React or artwork from the client.
export const CAST_IDS = [
  "lavender",
  "coral",
  "ivory",
  "tomato",
  "onyx",
  "aviator",
  "mint",
  "moss",
  "diver",
  "matcha",
  "lemon",
  "berry",
  "beret",
  "bucket",
] as const;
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
const professions = [
  "butler",
  "secretary",
  "finance",
  "travel",
  "buyer",
  "doctor",
  "coach",
  "home",
  "care",
  "teacher",
  "coder",
  "editor",
  "analyst",
  "designer",
  "fun",
  "security",
  "lawyer",
  "org_boss",
  "org_assistant",
  "org_pm",
  "org_eng",
  "org_ops",
  "org_designer",
  "org_data",
  "org_mkt",
  "org_sales",
  "org_support",
  "org_operation",
  "org_hr",
  "org_finlegal",
];
const portraitSpecs = professions.flatMap((role) =>
  (role.startsWith("org_") ? [0] : [0, 1, 2]).map((index) => `portrait:${role}:${index}`),
);
const hairColor = /^#[0-9a-f]{6}$/i;

export function homeAvatarOf(bot: HomeLook) {
  const spirit = homeSpiritOf(bot);
  if (spirit) return spirit.spec;
  const color = typeof bot.color === "string" ? Math.max(0, colors.indexOf(bot.color)) : 0;
  const body = typeof bot.mascotBody === "string" ? bot.mascotBody : "cursor";
  if (bot.mascotMaterial === "matte") {
    const slot = color * portraitBodies.length + Math.max(0, portraitBodies.indexOf(body));
    const spec = portraitSpecs[slot % portraitSpecs.length]!;
    const hair = bot.mascotBodyColor;
    return typeof hair === "string" && hairColor.test(hair) ? `${spec}@${hair}` : spec;
  }
  const slot = bodies.indexOf(body);
  return slot < 0 ? "" : "cast:" + CAST_IDS[(slot + color) % CAST_IDS.length];
}

/** Only explicit built-in choices can change the home bot. Other theme entries stay local. */
export function homeAvatarProfile(avatar: string | undefined) {
  const spec = avatar?.split("|", 1)[0];
  if (!spec) return;
  const spirit = spiritOf(spec);
  if (spirit) return spirit.profile;
  const reset = { avatarCrop: "mascot", mascotExpression: null, mascotBodyColor: null };
  const cast = CAST_IDS.findIndex((id) => spec === "cast:" + id);
  if (cast >= 0)
    return { ...reset, color: colors[0], mascotBody: bodies[cast], mascotMaterial: null };
  const [key, hair, extra] = spec.split("@");
  const index = portraitSpecs.indexOf(key!);
  if (index < 0 || extra !== undefined || (hair !== undefined && !hairColor.test(hair))) return;
  return {
    ...reset,
    color: colors[Math.floor(index / portraitBodies.length)],
    mascotBody: portraitBodies[index % portraitBodies.length],
    mascotMaterial: "matte",
    mascotBodyColor: hair ?? null,
  };
}
