/**
 * 主题商店: a theme bundles the accent colour, sidebar and desktop icons and the look
 * of the Agents (Bots) in one XML file (format: docs/theme-xml.md). Pure data and rules; the
 * parser lives in themeXml.ts and the store in themeStore.ts.
 */
import { themeLookForBot, type BuddyState, type CastId } from "@pac/mascot";
import type { ThemeTokens } from "./themeTokens";
import type { AccentId, WidgetStyle } from "../desktop/appearance.logic";

export const THEME_3D_ID = "pac-3d";
export type ThemeBase = "pac-default" | typeof THEME_3D_ID;
export const THEME_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export const THEME_NAMESPACE = "https://pac.computer/ns/theme/1";
export const THEME_FORMAT = 1;
/** Imported files past this size are refused. */
export const MAX_THEME_BYTES = 20 * 1024 * 1024;

/** Sidebar (icon rail) entries a theme can redraw. */
export const RAIL_SLOTS = [
  "computers",
  "chats",
  "bots",
  "work",
  "files",
  "create",
  "space",
  "desktop",
] as const;
export type RailSlot = (typeof RAIL_SLOTS)[number];

/**
 * Where an icon goes: `rail.<slot>` for the sidebar, `app.<appId>` for a desktop / Dock / launcher
 * icon (PAC's own apps such as `app.pac.files`, or any installed app id), `app.*` for every app
 * the theme does not name.
 */
export type IconTarget = "logo" | `rail.${RailSlot}` | `${"app" | "dock" | "file"}.${string}`;

/** `image` shows the picture as drawn; `mask` uses its shape in the surrounding text colour. */
export type IconMode = "image" | "mask";

export interface ThemeIcon {
  /** An https URL, or a blob:/data: URL made from the file's embedded picture. */
  readonly src: string;
  readonly mode: IconMode;
}

export interface ThemeAgent {
  readonly src: string | null;
  readonly states?: Partial<Record<BuddyState, string>>;
  readonly cast?: CastId;
  readonly name: string | null;
  /** The bot this look is for; null joins the pool the other bots draw from. */
  readonly bot: string | null;
}

export interface ThemeText {
  /** Text without a `lang`, used when no translation fits. */
  readonly fallback: string;
  /** By language (`zh`, `en`, `ja`…). */
  readonly byLang: Readonly<Record<string, string>>;
}

export interface PacTheme {
  readonly base: ThemeBase;
  readonly tokens: ThemeTokens;
  readonly id: string;
  readonly version: string;
  readonly name: ThemeText;
  readonly description: ThemeText | null;
  readonly author: string | null;
  readonly preview: string | null;
  readonly accent: AccentId | null;
  readonly widgetStyle: WidgetStyle | null;
  readonly icons: Readonly<Record<string, ThemeIcon>>;
  readonly agents: ReadonlyArray<ThemeAgent>;
}

/** Why a theme file could not be read. */
export type ThemeProblem =
  | { readonly code: "too-large" }
  | { readonly code: "not-xml"; readonly detail: string }
  | { readonly code: "not-theme" }
  | { readonly code: "format"; readonly format: string }
  | { readonly code: "missing"; readonly what: "id" | "name" }
  | { readonly code: "bad-id"; readonly id: string }
  | { readonly code: "empty" };

const DATA_IMAGE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|svg\+xml)(?:;charset=[\w-]+)?(?:;base64)?,/i;

/**
 * Pictures may only be https URLs or embedded images; anything else (javascript:, file:, http:,
 * relative paths) is dropped so a shared theme cannot reach into the device.
 */
export function isAllowedImageSource(value: string): boolean {
  const src = value.trim();
  if (DATA_IMAGE.test(src)) return true;
  try {
    return new URL(src).protocol === "https:";
  } catch {
    return false;
  }
}

/** Text in the App's language: an exact tag, then its base language, then the untagged text. */
export function localized(text: ThemeText, locale: string): string {
  const lower = locale.toLowerCase();
  const base = lower.split("-")[0]!;
  for (const [lang, value] of Object.entries(text.byLang)) {
    if (lang.toLowerCase() === lower) return value;
  }
  for (const [lang, value] of Object.entries(text.byLang)) {
    if (lang.toLowerCase().split("-")[0] === base) return value;
  }
  return text.fallback;
}

/** Icon for `rail.files`, `app.pac.files`…; apps fall back to the theme's `app.*` icon. */
export function themeIconFor(theme: PacTheme | null, target: IconTarget): ThemeIcon | null {
  if (theme === null) return null;
  const exact = theme.icons[target];
  if (exact) return exact;
  if (target.startsWith("file.")) return theme.icons["file.*"] ?? null;
  if (target.startsWith("dock."))
    return theme.icons["dock.*"] ?? themeIconFor(theme, `app.${target.slice(5)}`);
  return target.startsWith("app.") ? (theme.icons["app.*"] ?? null) : null;
}

/**
 * A bot-specific look takes precedence over a saved pool choice. Fall back to a stable
 * assignment by bot id when the user hasn't picked or the pool has changed.
 */
export function themeAgentFor(
  theme: PacTheme | null,
  botId: string,
  choice?: number,
): ThemeAgent | null {
  if (theme === null || theme.agents.length === 0) return null;
  const own = theme.agents.find((agent) => agent.bot === botId);
  if (own) return own;
  const pool = theme.agents.filter((agent) => agent.bot === null);
  return (
    (choice !== undefined ? pool[choice] : undefined) ??
    (pool.length === 0 ? null : themeLookForBot(pool, botId))
  );
}

/** What a theme changes, for the store's cards. */
export function themeContents(theme: PacTheme): {
  readonly railIcons: number;
  readonly appIcons: number;
  readonly agents: number;
} {
  const targets = Object.keys(theme.icons);
  return {
    railIcons: targets.filter((target) => target.startsWith("rail.")).length,
    appIcons: targets.filter((target) => target.startsWith("app.")).length,
    agents: theme.agents.length,
  };
}

/** A safe download name for a theme file. */
export const themeFileName = (id: string): string => `${id}.pactheme.xml`;
