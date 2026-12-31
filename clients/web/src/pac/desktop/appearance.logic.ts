/**
 * 桌面个性化与显示选项: wallpaper, accent colour, widget style, macOS view options (icon size, grid
 * spacing, text size, label position, item info, icon preview), sorting, stacks, and positions.
 */
import { canonicalDesktopAppId } from "@t3tools/pac-contracts";

export type BuiltinWallpaperId =
  | "starry"
  | "orbit"
  | "perihelion"
  | "lightspeed"
  | "drift"
  | "parallax"
  | "eclipse"
  | "binary"
  | "comet"
  | "vortex"
  | "dawn"
  | "lagoon"
  | "forest"
  | "dune"
  | "aurora"
  | "graphite"
  | "mist"
  | "amber"
  | "arctic"
  | "bamboo"
  | "beacon"
  | "borealis"
  | "canal"
  | "cassini"
  | "cyclone"
  | "delta"
  | "earthrise"
  | "helix"
  | "highlands"
  | "horizon"
  | "infinity"
  | "jade"
  | "karst"
  | "meadow"
  | "medusa"
  | "moonlit"
  | "nebula"
  | "nightline"
  | "opal"
  | "portico"
  | "prism"
  | "redwoods"
  | "resonance"
  | "satin"
  | "saturn"
  | "singularity"
  | "slipstream"
  | "snowfall"
  | "solstice"
  | "sossusvlei"
  | "stardust"
  | "summit"
  | "terraces"
  | "titan"
  | "totality"
  | "undertow"
  | "yakushima";

/** Whether light (white) or dark text reads best on a wallpaper. */
export type WallpaperTone = "dark" | "light";

export const LIVE_WALLPAPERS = ["tide", "embers", "cosmos", "rings", "ferro", "fluid"] as const;
export type LiveWallpaperId = (typeof LIVE_WALLPAPERS)[number];
export const isLiveWallpaperId = (id: unknown): id is LiveWallpaperId =>
  LIVE_WALLPAPERS.some((item) => item === id);
export const isMusicWallpaper = (id: LiveWallpaperId) => id === "ferro" || id === "fluid";
export const LIVE_SPEEDS = [0.5, 1, 1.5] as const;
export const ROTATION_MINUTES = [0, 5, 15, 30, 60] as const;

export type WallpaperChoice =
  | { readonly kind: "live"; readonly id: LiveWallpaperId }
  | { readonly kind: "builtin"; readonly id: BuiltinWallpaperId }
  | { readonly kind: "color"; readonly color: string }
  | { readonly kind: "upload"; readonly id: string };

/** 填充 / 适应 / 拉伸 / 居中 / 平铺, like the wallpaper settings of a desktop OS. */
export type WallpaperFit = "fill" | "fit" | "stretch" | "center" | "tile";
export const WALLPAPER_FITS: ReadonlyArray<WallpaperFit> = [
  "fill",
  "fit",
  "stretch",
  "center",
  "tile",
];

export type AccentId = "mono" | "blue" | "purple" | "pink" | "red" | "orange" | "yellow" | "green";

export type WidgetStyle = "solid" | "glass" | "ceramic";
export type IconSize = "small" | "medium" | "large";
export const ICON_SIZES: ReadonlyArray<IconSize> = ["small", "medium", "large"];

export interface UploadedWallpaper {
  /** Key of the image in this device's wallpaper store. */
  readonly id: string;
  readonly tone: WallpaperTone;
}

export const DESKTOP_GRID_STEPS = [8, 16, 32] as const;
export type DesktopGridStep = (typeof DESKTOP_GRID_STEPS)[number];

/**
 * macOS Finder Desktop "Sort By" modes:
 * - `none`: 无 (free pixel placement; Clean Up snaps to nearest cross-grid cell)
 * - `snap`: 紧贴网格 (Snap to Grid — manual placement that auto-snaps to nearest cross-grid cell)
 * - `name` | `kind`: continuous automatic sort
 */
export const DESKTOP_SORT_CRITERIA = ["name", "kind"] as const;
export type DesktopSortCriterion = (typeof DESKTOP_SORT_CRITERIA)[number];

export const DESKTOP_ICON_ORDERS = ["none", "snap", ...DESKTOP_SORT_CRITERIA] as const;
export type DesktopIconOrder = (typeof DESKTOP_ICON_ORDERS)[number];

export const DESKTOP_TEXT_SIZES = [11, 12, 13, 14] as const;
export type DesktopTextSize = (typeof DESKTOP_TEXT_SIZES)[number];

export type DesktopLabelPosition = "bottom" | "right";

export type DesktopPosition = {
  readonly x: number;
  readonly y: number;
  /** Fractional row on scrolling desktops, independent of how many rows are below it. */
  readonly row?: number;
};

/** Logical cell on the orthogonal cross-grid (`col = 0` is the rightmost column, `row = 0` top). */
export type DesktopGridCell = { readonly col: number; readonly row: number };

export const isManualIconOrder = (order: DesktopIconOrder): order is "none" | "snap" =>
  order === "none" || order === "snap";

export interface DesktopAppearance {
  readonly homeLayoutVersion: 3;
  /** Free pixel ratios (0..1), used when `iconOrder === "none"`. */
  readonly positions: Readonly<Record<string, DesktopPosition>>;
  /** Orthogonal cross-grid cells (`col` from right, `row` from top), used when `iconOrder === "snap"`. */
  readonly gridPositions: Readonly<Record<string, DesktopGridCell>>;
  readonly iconNames: Readonly<Record<string, string>>;
  /** Preserves the order of manually added apps in older desktop layouts. */
  readonly addedShortcuts: readonly string[];
  /** Individual widget IDs hidden via widget edit mode (`widget:clock`, `widget:work`, etc.). */
  readonly hiddenWidgets: ReadonlyArray<string>;
  readonly widgetIds: readonly string[];
  readonly wallpaper: WallpaperChoice;
  readonly musicWallpapers: readonly LiveWallpaperId[];
  readonly livePaused: boolean;
  readonly liveInteractive: boolean;
  readonly liveSpeed: (typeof LIVE_SPEEDS)[number];
  readonly favorites: readonly WallpaperChoice[];
  readonly rotationMinutes: (typeof ROTATION_MINUTES)[number];
  readonly fit: WallpaperFit;
  /** Darkens the wallpaper, 0–60 %. */
  readonly dim: number;
  readonly accent: AccentId;
  readonly widgetStyle: WidgetStyle;
  /** Keep 3D customizations separate so the default desktop survives theme switches. */
  readonly accent3D: AccentId;
  readonly widgetStyle3D: WidgetStyle;
  readonly iconSize: IconSize;
  readonly gridStep: DesktopGridStep;
  readonly iconOrder: DesktopIconOrder;
  readonly textSize: DesktopTextSize;
  readonly labelPosition: DesktopLabelPosition;
  readonly showLabels: boolean;
  readonly showWidgets: boolean;
  /** This computer's own images, newest first. */
  readonly uploads: ReadonlyArray<UploadedWallpaper>;
}

export const MAX_UPLOADS = 8;
export const MAX_DIM = 60;

export const DEFAULT_APPEARANCE: DesktopAppearance = {
  homeLayoutVersion: 3,
  positions: {},
  gridPositions: {},
  iconNames: {},
  addedShortcuts: [],
  hiddenWidgets: [],
  widgetIds: ["widget:clock", "widget:system"],
  wallpaper: { kind: "live", id: "tide" },
  musicWallpapers: [],
  livePaused: false,
  liveInteractive: true,
  liveSpeed: 1,
  favorites: [],
  rotationMinutes: 0,
  fit: "fill",
  dim: 0,
  accent: "mono",
  widgetStyle: "glass",
  accent3D: "purple",
  widgetStyle3D: "ceramic",
  iconSize: "medium",
  gridStep: 16,
  iconOrder: "snap",
  textSize: 12,
  labelPosition: "bottom",
  showLabels: true,
  showWidgets: true,
  uploads: [],
};

export interface BuiltinWallpaper {
  readonly id: BuiltinWallpaperId;
  /** CSS background-image, or null for a bundled image resolved by the view. */
  readonly image: string | null;
  /** `null` follows the app's colour mode. */
  readonly tone: WallpaperTone | null;
}

export const BUILTIN_WALLPAPERS: ReadonlyArray<BuiltinWallpaper> = [
  { id: "starry", image: null, tone: null },
  { id: "orbit", image: null, tone: "dark" },
  { id: "perihelion", image: "var(--pac-wallpaper-perihelion)", tone: null },
  { id: "lightspeed", image: "var(--pac-wallpaper-lightspeed)", tone: null },
  { id: "drift", image: "var(--pac-wallpaper-drift)", tone: null },
  { id: "parallax", image: "var(--pac-wallpaper-parallax)", tone: null },
  { id: "eclipse", image: "var(--pac-wallpaper-eclipse)", tone: null },
  { id: "binary", image: "var(--pac-wallpaper-binary)", tone: null },
  { id: "comet", image: "var(--pac-wallpaper-comet)", tone: null },
  { id: "vortex", image: "var(--pac-wallpaper-vortex)", tone: null },
  {
    id: "dawn",
    image:
      "radial-gradient(120% 90% at 15% 10%, #ffd9c2 0%, transparent 55%), radial-gradient(110% 80% at 90% 20%, #c9b8ff 0%, transparent 60%), linear-gradient(160deg, #ffe9dc 0%, #f3c6d9 45%, #b9b3f2 100%)",
    tone: "light",
  },
  {
    id: "lagoon",
    image:
      "radial-gradient(90% 70% at 80% 85%, #19c3b4 0%, transparent 60%), radial-gradient(100% 80% at 10% 0%, #2a5bd7 0%, transparent 65%), linear-gradient(170deg, #071a3a 0%, #0b3d6b 50%, #0f6d7a 100%)",
    tone: "dark",
  },
  {
    id: "forest",
    image:
      "radial-gradient(100% 70% at 20% 100%, #3f7d4a 0%, transparent 60%), radial-gradient(80% 60% at 85% 10%, #a3c27a 0%, transparent 60%), linear-gradient(165deg, #142a1c 0%, #1f4a2e 55%, #2f6b3c 100%)",
    tone: "dark",
  },
  {
    id: "dune",
    image:
      "radial-gradient(130% 60% at 50% 110%, #c8643c 0%, transparent 60%), radial-gradient(90% 60% at 80% 0%, #ffe2b0 0%, transparent 60%), linear-gradient(175deg, #fbe3c2 0%, #eeb184 50%, #d9855a 100%)",
    tone: "light",
  },
  {
    id: "aurora",
    image:
      "radial-gradient(70% 50% at 25% 30%, rgba(56, 230, 160, 0.55) 0%, transparent 70%), radial-gradient(60% 50% at 75% 20%, rgba(150, 90, 255, 0.5) 0%, transparent 70%), linear-gradient(180deg, #050816 0%, #0a1430 60%, #101a3c 100%)",
    tone: "dark",
  },
  {
    id: "graphite",
    image:
      "radial-gradient(100% 80% at 30% 20%, #4a4d55 0%, transparent 60%), linear-gradient(160deg, #26282d 0%, #17181b 100%)",
    tone: "dark",
  },
  {
    id: "mist",
    image:
      "radial-gradient(100% 80% at 70% 15%, #ffffff 0%, transparent 60%), linear-gradient(165deg, #eef1f5 0%, #d9dee6 55%, #c5ccd8 100%)",
    tone: "light",
  },
  { id: "amber", image: "var(--pac-wallpaper-amber)", tone: "dark" },
  { id: "arctic", image: "var(--pac-wallpaper-arctic)", tone: "light" },
  { id: "bamboo", image: "var(--pac-wallpaper-bamboo)", tone: "light" },
  { id: "beacon", image: "var(--pac-wallpaper-beacon)", tone: "dark" },
  { id: "borealis", image: "var(--pac-wallpaper-borealis)", tone: "dark" },
  { id: "canal", image: "var(--pac-wallpaper-canal)", tone: "dark" },
  { id: "cassini", image: "var(--pac-wallpaper-cassini)", tone: "dark" },
  { id: "cyclone", image: "var(--pac-wallpaper-cyclone)", tone: "dark" },
  { id: "delta", image: "var(--pac-wallpaper-delta)", tone: "dark" },
  { id: "earthrise", image: "var(--pac-wallpaper-earthrise)", tone: "dark" },
  { id: "helix", image: "var(--pac-wallpaper-helix)", tone: "dark" },
  { id: "highlands", image: "var(--pac-wallpaper-highlands)", tone: "light" },
  { id: "horizon", image: "var(--pac-wallpaper-horizon)", tone: "dark" },
  { id: "infinity", image: "var(--pac-wallpaper-infinity)", tone: "dark" },
  { id: "jade", image: "var(--pac-wallpaper-jade)", tone: "light" },
  { id: "karst", image: "var(--pac-wallpaper-karst)", tone: "light" },
  { id: "meadow", image: "var(--pac-wallpaper-meadow)", tone: "light" },
  { id: "medusa", image: "var(--pac-wallpaper-medusa)", tone: "dark" },
  { id: "moonlit", image: "var(--pac-wallpaper-moonlit)", tone: "dark" },
  { id: "nebula", image: "var(--pac-wallpaper-nebula)", tone: "dark" },
  { id: "nightline", image: "var(--pac-wallpaper-nightline)", tone: "dark" },
  { id: "opal", image: "var(--pac-wallpaper-opal)", tone: "light" },
  { id: "portico", image: "var(--pac-wallpaper-portico)", tone: "light" },
  { id: "prism", image: "var(--pac-wallpaper-prism)", tone: "light" },
  { id: "redwoods", image: "var(--pac-wallpaper-redwoods)", tone: "dark" },
  { id: "resonance", image: "var(--pac-wallpaper-resonance)", tone: "dark" },
  { id: "satin", image: "var(--pac-wallpaper-satin)", tone: "dark" },
  { id: "saturn", image: "var(--pac-wallpaper-saturn)", tone: "dark" },
  { id: "singularity", image: "var(--pac-wallpaper-singularity)", tone: "dark" },
  { id: "slipstream", image: "var(--pac-wallpaper-slipstream)", tone: "dark" },
  { id: "snowfall", image: "var(--pac-wallpaper-snowfall)", tone: "light" },
  { id: "solstice", image: "var(--pac-wallpaper-solstice)", tone: "light" },
  { id: "sossusvlei", image: "var(--pac-wallpaper-sossusvlei)", tone: "dark" },
  { id: "stardust", image: "var(--pac-wallpaper-stardust)", tone: "dark" },
  { id: "summit", image: "var(--pac-wallpaper-summit)", tone: "dark" },
  { id: "terraces", image: "var(--pac-wallpaper-terraces)", tone: "dark" },
  { id: "titan", image: "var(--pac-wallpaper-titan)", tone: "dark" },
  { id: "totality", image: "var(--pac-wallpaper-totality)", tone: "dark" },
  { id: "undertow", image: "var(--pac-wallpaper-undertow)", tone: "dark" },
  { id: "yakushima", image: "var(--pac-wallpaper-yakushima)", tone: "dark" },
];

/** Solid colours offered next to the colour picker. */
export const SOLID_COLORS: ReadonlyArray<string> = [
  "#1c1c1e",
  "#3a3a3c",
  "#1f3b73",
  "#2d5f5d",
  "#4b3a6b",
  "#7a2e3b",
  "#c9b79c",
  "#e9e9ec",
];

export const ACCENTS: ReadonlyArray<{ readonly id: AccentId; readonly color: string | null }> = [
  { id: "mono", color: null },
  { id: "blue", color: "#2f7cf6" },
  { id: "purple", color: "#9b5de5" },
  { id: "pink", color: "#e8508a" },
  { id: "red", color: "#e5484d" },
  { id: "orange", color: "#f08c2e" },
  { id: "yellow", color: "#e9b824" },
  { id: "green", color: "#30a46c" },
];

/** CSS colour of the accent; `null` is the monochrome look (text colour). */
export function accentColor(accent: AccentId): string | null {
  return ACCENTS.find((entry) => entry.id === accent)?.color ?? null;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Relative luminance (0–1) of a #rrggbb colour. */
export function luminance(hex: string, dim = 0): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) => {
    const c = (((value >> shift) & 0xff) / 255) * (1 - dim / 100);
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

/** Tone of an image from its average luminance (0–1). */
export const toneOfLuminance = (value: number): WallpaperTone => (value > 0.45 ? "light" : "dark");

const sceneColors: Record<LiveWallpaperId, Record<WallpaperTone, string>> = {
  tide: { light: "#9dd6ff", dark: "#07132d" },
  embers: { light: "#9dc3db", dark: "#173148" },
  cosmos: { light: "#ecf1fb", dark: "#110e17" },
  rings: { light: "#edf1f7", dark: "#050813" },
  ferro: { light: "#f1f2f4", dark: "#0a0a0a" },
  fluid: { light: "#cde9f2", dark: "#062637" },
};

export function liveWallpaperColor(id: LiveWallpaperId, mode: WallpaperTone): string {
  return sceneColors[id][mode];
}

/** The Agent computer has stills for the bundled scenes. Uploaded images and their IDs stay local. */
export function agentWallpaper(
  { wallpaper, dim }: Pick<DesktopAppearance, "wallpaper" | "dim">,
  mode: WallpaperTone,
): string {
  let id = "starry";
  if (wallpaper.kind === "live" && isLiveWallpaperId(wallpaper.id)) id = wallpaper.id;
  if (wallpaper.kind === "builtin" && BUILTIN_WALLPAPERS.some((item) => item.id === wallpaper.id))
    id = wallpaper.id;
  if (wallpaper.kind === "color" && HEX.test(wallpaper.color)) id = wallpaper.color.toLowerCase();
  const percent = Number.isFinite(dim) ? Math.round(Math.min(MAX_DIM, Math.max(0, dim))) : 0;
  // The stock PAC App clouds would otherwise replace the Agent desktop's star trails on focus.
  if (id === "tide" && percent === 0) id = "starry";
  return `pac:${id}:${mode}:${percent}`;
}

/** Compare black and white text against the dimmed solid colour or representative scene colour. */
export function wallpaperTone(
  appearance: DesktopAppearance,
  mode: WallpaperTone = "light",
): WallpaperTone {
  const { wallpaper, dim } = appearance;
  if (wallpaper.kind === "live" || wallpaper.kind === "color") {
    const color =
      wallpaper.kind === "live" ? liveWallpaperColor(wallpaper.id, mode) : wallpaper.color;
    const level = luminance(color, dim) + 0.05;
    return level / 0.05 >= 1.05 / level ? "light" : "dark";
  }
  // At this opacity even a white pixel is dark enough for white lettering.
  if (luminance("#ffffff", dim) <= 1.05 / 4.5 - 0.05) return "dark";
  if (wallpaper.kind === "builtin") {
    return BUILTIN_WALLPAPERS.find((entry) => entry.id === wallpaper.id)?.tone ?? mode;
  }
  return appearance.uploads.find((entry) => entry.id === wallpaper.id)?.tone ?? "dark";
}

/** background-size / -repeat / -position for an image wallpaper. */
export function fitStyle(fit: WallpaperFit): {
  backgroundSize: string;
  backgroundRepeat: string;
  backgroundPosition: string;
} {
  switch (fit) {
    case "fill":
      return {
        backgroundSize: "cover",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
      };
    case "fit":
      return {
        backgroundSize: "contain",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
      };
    case "stretch":
      return {
        backgroundSize: "100% 100%",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
      };
    case "center":
      return {
        backgroundSize: "auto",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
      };
    case "tile":
      return { backgroundSize: "auto", backgroundRepeat: "repeat", backgroundPosition: "top left" };
  }
}

/** Largest size within `max`×`max` keeping the aspect ratio; never scales up. */
export function fitWithin(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function wallpaperKey(choice: WallpaperChoice): string {
  return `${choice.kind}:${choice.kind === "color" ? choice.color.toLowerCase() : choice.id}`;
}

export function sameChoice(left: WallpaperChoice, right: WallpaperChoice): boolean {
  return wallpaperKey(left) === wallpaperKey(right);
}

function withFavorites(appearance: DesktopAppearance, favorites: readonly WallpaperChoice[]) {
  return {
    ...appearance,
    favorites,
    rotationMinutes: favorites.length >= 2 ? appearance.rotationMinutes : 0,
  } satisfies DesktopAppearance;
}

export function toggleFavorite(
  appearance: DesktopAppearance,
  choice: WallpaperChoice,
): DesktopAppearance {
  const { favorites } = appearance;
  const remaining = favorites.filter((entry) => !sameChoice(entry, choice));
  return withFavorites(
    appearance,
    remaining.length === favorites.length ? [...favorites, choice] : remaining,
  );
}

export function nextFavorite(appearance: DesktopAppearance): DesktopAppearance {
  const { favorites, wallpaper } = appearance;
  if (favorites.length < 2) return appearance;
  const index = favorites.findIndex((entry) => sameChoice(entry, wallpaper));
  return { ...appearance, wallpaper: favorites[(index + 1) % favorites.length]! };
}

function withoutUploads(appearance: DesktopAppearance, ids: readonly string[]): DesktopAppearance {
  if (ids.length === 0) return appearance;
  return withFavorites(
    appearance,
    appearance.favorites.filter((entry) => entry.kind !== "upload" || !ids.includes(entry.id)),
  );
}

/** Adds an upload in front (selecting it), dropping the oldest past MAX_UPLOADS. */
export function addUpload(
  appearance: DesktopAppearance,
  upload: UploadedWallpaper,
): { appearance: DesktopAppearance; dropped: ReadonlyArray<string> } {
  const uploads = [upload, ...appearance.uploads.filter((entry) => entry.id !== upload.id)];
  const dropped = uploads.slice(MAX_UPLOADS).map((entry) => entry.id);
  return {
    appearance: {
      ...withoutUploads(appearance, dropped),
      uploads: uploads.slice(0, MAX_UPLOADS),
      wallpaper: { kind: "upload", id: upload.id },
    },
    dropped,
  };
}

/** Removes an upload; the wallpaper falls back to the default when it was the current one. */
export function removeUpload(appearance: DesktopAppearance, id: string): DesktopAppearance {
  const current = appearance.wallpaper.kind === "upload" && appearance.wallpaper.id === id;
  return {
    ...withoutUploads(appearance, [id]),
    uploads: appearance.uploads.filter((entry) => entry.id !== id),
    wallpaper: current ? DEFAULT_APPEARANCE.wallpaper : appearance.wallpaper,
  };
}

function oneOf<T extends string>(value: unknown, allowed: ReadonlyArray<T>, fallback: T): T {
  return typeof value === "string" && (allowed as ReadonlyArray<string>).includes(value)
    ? (value as T)
    : fallback;
}

function uniqueIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

// Users who chose a static wallpaper should not get motion on upgrade. Never add the substitute to favorites.
function wallpaperFallback(raw: unknown): WallpaperChoice {
  if (typeof raw === "object" && raw !== null && "kind" in raw) {
    // A still wallpaper that is no longer bundled, or the wallpaper of a theme.
    if (raw.kind === "theme" || raw.kind === "builtin") {
      const id = "id" in raw ? raw.id : null;
      const light =
        raw.kind === "theme" ? id === "paper-ink" : id === "dawn" || id === "dune" || id === "mist";
      return { kind: "color", color: light ? "#e9e9ec" : "#1c1c1e" };
    }
  }
  return DEFAULT_APPEARANCE.wallpaper;
}

function mergeNetworkIcon<T>(stored: Record<string, T>) {
  const old = stored["icon:pac.egress"];
  if (old !== undefined) {
    stored["icon:pac.network"] ??= old;
    delete stored["icon:pac.egress"];
  }
  return stored;
}

/** Reads a stored appearance, keeping what is valid and defaulting the rest. */
export function normalizeAppearance(raw: unknown): DesktopAppearance {
  if (typeof raw !== "object" || raw === null) return DEFAULT_APPEARANCE;
  const value = raw as Record<string, unknown>;
  const uploads: UploadedWallpaper[] = Array.isArray(value.uploads)
    ? value.uploads
        .filter(
          (entry): entry is { id: string; tone: unknown } =>
            typeof entry === "object" &&
            entry !== null &&
            typeof (entry as { id?: unknown }).id === "string",
        )
        .map((entry) => ({ id: entry.id, tone: oneOf(entry.tone, ["dark", "light"], "dark") }))
        .slice(0, MAX_UPLOADS)
    : [];
  function readChoice(item: unknown): WallpaperChoice | null {
    if (typeof item !== "object" || item === null) return null;
    const choice = item as Record<string, unknown>;
    if (choice.kind === "live" && isLiveWallpaperId(choice.id))
      return { kind: "live", id: choice.id };
    if (choice.kind === "builtin") {
      const builtin = BUILTIN_WALLPAPERS.find((entry) => entry.id === choice.id);
      if (builtin) return { kind: "builtin", id: builtin.id };
    }
    if (choice.kind === "color" && typeof choice.color === "string" && HEX.test(choice.color))
      return { kind: "color", color: choice.color.toLowerCase() };
    if (
      choice.kind === "upload" &&
      typeof choice.id === "string" &&
      uploads.some((entry) => entry.id === choice.id)
    )
      return { kind: "upload", id: choice.id };
    return null;
  }
  const favorites = new Map<string, WallpaperChoice>();
  if (Array.isArray(value.favorites)) {
    for (const entry of value.favorites) {
      const choice = readChoice(entry);
      if (choice) favorites.set(wallpaperKey(choice), choice);
    }
  }
  const dim = typeof value.dim === "number" && Number.isFinite(value.dim) ? value.dim : 0;
  const currentLayout = value.homeLayoutVersion === DEFAULT_APPEARANCE.homeLayoutVersion;
  const positions: Record<string, DesktopPosition> = {};
  if (currentLayout && value.positions && typeof value.positions === "object") {
    for (const [id, pos] of Object.entries(value.positions)) {
      if (!id.startsWith("widget:") && !id.startsWith("icon:")) continue;
      if (
        typeof pos?.x === "number" &&
        typeof pos.y === "number" &&
        Number.isFinite(pos.x) &&
        Number.isFinite(pos.y)
      ) {
        positions[id] = {
          x: Math.min(1, Math.max(0, pos.x)),
          y: Math.min(1, Math.max(0, pos.y)),
          ...(Number.isFinite(pos.row) && pos.row >= 0 ? { row: pos.row } : {}),
        };
      }
    }
  }
  const gridPositions: Record<string, DesktopGridCell> = {};
  if (currentLayout && value.gridPositions && typeof value.gridPositions === "object") {
    for (const [id, cell] of Object.entries(value.gridPositions)) {
      if (!id.startsWith("icon:") && !id.startsWith("widget:")) continue;
      if (
        typeof cell?.col === "number" &&
        typeof cell.row === "number" &&
        Number.isInteger(cell.col) &&
        Number.isInteger(cell.row) &&
        cell.col >= 0 &&
        cell.row >= 0
      ) {
        gridPositions[id] = { col: cell.col, row: cell.row };
      }
    }
  }
  // Older desktops stored only widgets explicitly added as extra copies.
  const selectedWidgets = uniqueIds(value.widgetIds ?? value.widgetCopies).filter((id) =>
    /^widget:(clock|work|system|care|bots|usage)(?::[\w-]+)?$/.test(id),
  );
  const widgetIds = currentLayout
    ? selectedWidgets
    : [...new Set([...DEFAULT_APPEARANCE.widgetIds, ...selectedWidgets])];
  const rawOrder = ["dateModified", "dateCreated", "size", "tags"].includes(String(value.iconOrder))
    ? "name"
    : value.iconOrder === "manual"
      ? "snap"
      : value.iconOrder;
  const textSize = DESKTOP_TEXT_SIZES.includes(value.textSize as DesktopTextSize)
    ? (value.textSize as DesktopTextSize)
    : DEFAULT_APPEARANCE.textSize;
  return {
    homeLayoutVersion: 3,
    positions: mergeNetworkIcon(positions),
    gridPositions: mergeNetworkIcon(gridPositions),
    iconNames: mergeNetworkIcon(
      Object.fromEntries(
        Object.entries(
          value.iconNames && typeof value.iconNames === "object" ? value.iconNames : {},
        ).filter(
          (entry): entry is [string, string] =>
            entry[0].startsWith("icon:") &&
            typeof entry[1] === "string" &&
            entry[1].trim().length > 0,
        ),
      ),
    ),
    addedShortcuts: [...new Set(uniqueIds(value.addedShortcuts).map(canonicalDesktopAppId))],
    widgetIds,
    hiddenWidgets: uniqueIds(value.hiddenWidgets).filter((id) => widgetIds.includes(id)),
    wallpaper: readChoice(value.wallpaper) ?? wallpaperFallback(value.wallpaper),
    musicWallpapers: uniqueIds(value.musicWallpapers)
      .filter(isLiveWallpaperId)
      .filter(isMusicWallpaper),
    livePaused: value.livePaused === true,
    liveInteractive: value.liveInteractive !== false,
    liveSpeed:
      LIVE_SPEEDS.find((speed) => speed === value.liveSpeed) ?? DEFAULT_APPEARANCE.liveSpeed,
    favorites: [...favorites.values()],
    rotationMinutes:
      favorites.size >= 2
        ? (ROTATION_MINUTES.find((minutes) => minutes === value.rotationMinutes) ?? 0)
        : 0,
    fit: oneOf(value.fit, WALLPAPER_FITS, DEFAULT_APPEARANCE.fit),
    dim: Math.round(Math.min(MAX_DIM, Math.max(0, dim))),
    accent: oneOf(
      value.accent,
      ACCENTS.map((entry) => entry.id),
      DEFAULT_APPEARANCE.accent,
    ),
    widgetStyle: oneOf(
      value.widgetStyle,
      ["solid", "glass", "ceramic"],
      DEFAULT_APPEARANCE.widgetStyle,
    ),
    accent3D: oneOf(
      value.accent3D,
      ACCENTS.map((entry) => entry.id),
      DEFAULT_APPEARANCE.accent3D,
    ),
    widgetStyle3D: oneOf(
      value.widgetStyle3D,
      ["solid", "glass", "ceramic"],
      DEFAULT_APPEARANCE.widgetStyle3D,
    ),
    iconSize: oneOf(value.iconSize, ICON_SIZES, DEFAULT_APPEARANCE.iconSize),
    gridStep: value.gridStep === 8 || value.gridStep === 32 ? value.gridStep : 16,
    iconOrder: oneOf(rawOrder, DESKTOP_ICON_ORDERS, DEFAULT_APPEARANCE.iconOrder),
    textSize,
    labelPosition: oneOf(
      value.labelPosition,
      ["bottom", "right"],
      DEFAULT_APPEARANCE.labelPosition,
    ),
    showLabels: typeof value.showLabels === "boolean" ? value.showLabels : true,
    showWidgets: typeof value.showWidgets === "boolean" ? value.showWidgets : true,
    uploads,
  };
}
