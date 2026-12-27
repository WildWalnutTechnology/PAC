/**
 * Reads a theme file (format: docs/theme-xml.md). Elements may carry the theme namespace or
 * none; unknown elements and attributes are ignored so newer files still open, and every picture
 * or colour that fails the checks in theme.logic.ts is dropped rather than failing the file.
 */
import { CAST_IDS, type BuddyState } from "@pac/mascot";
import { readThemeTokens } from "./themeTokens";
import { ACCENTS, type AccentId } from "../desktop/appearance.logic";
import {
  isAllowedImageSource,
  MAX_THEME_BYTES,
  RAIL_SLOTS,
  THEME_FORMAT,
  THEME_3D_ID,
  THEME_ID,
  type IconMode,
  type PacTheme,
  type ThemeAgent,
  type ThemeIcon,
  type ThemeProblem,
  type ThemeText,
} from "./theme.logic";

const MAX_ICONS = 256;
const MAX_AGENTS = 64;
const STATES: readonly BuddyState[] = [
  "idle",
  "thinking",
  "running",
  "searching",
  "computerRunning",
  "controllingComputer",
  "needYou",
  "done",
  "error",
  "offline",
];
const FILE_TARGET =
  /^file\.(?:\*|folder|sheet|doc|pdf|image|slides|code|archive|audio|video|file)$/;
const APP_TARGET = /^(?:app|dock)\.(?:\*|[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/;
const RAIL_TARGET = new RegExp(`^rail\\.(?:${RAIL_SLOTS.join("|")})$`);
const SVG_NS = "http://www.w3.org/2000/svg";

export type ThemeParseResult =
  | { readonly ok: true; readonly theme: PacTheme }
  | { readonly ok: false; readonly problem: ThemeProblem };

const children = (parent: Element, name: string): Element[] =>
  Array.from(parent.children).filter((child) => child.localName === name);

const child = (parent: Element, name: string): Element | null => children(parent, name)[0] ?? null;

const attr = (element: Element, name: string): string | null => {
  const value = element.getAttribute(name)?.trim();
  return value ? value : null;
};

function text(elements: ReadonlyArray<Element>): ThemeText | null {
  let fallback: string | null = null;
  const byLang: Record<string, string> = {};
  for (const element of elements) {
    const value = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (!value) continue;
    const lang = attr(element, "lang") ?? attr(element, "xml:lang");
    if (lang) byLang[lang] = value;
    else fallback ??= value;
  }
  const first = fallback ?? Object.values(byLang)[0];
  return first === undefined ? null : { fallback: first, byLang };
}

/** An inline <svg> child as a data URL; it is only ever shown through <img> or a CSS mask. */
function inlineSvg(element: Element): string | null {
  const svg = Array.from(element.children).find((node) => node.localName === "svg");
  if (!svg) return null;
  const copy = svg.cloneNode(true) as Element;
  for (const node of [copy, ...Array.from(copy.querySelectorAll("*"))]) {
    if (node.localName === "script" || node.localName === "foreignObject") {
      node.remove();
      continue;
    }
    for (const attribute of Array.from(node.attributes)) {
      if (/^on/i.test(attribute.name)) node.removeAttribute(attribute.name);
    }
  }
  let markup = new XMLSerializer().serializeToString(copy);
  // Serialized under the theme namespace the svg may lose its own; images need it.
  if (!/^<svg[^>]*\sxmlns=/.test(markup))
    markup = markup.replace(/^<svg/, `<svg xmlns="${SVG_NS}"`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

function source(element: Element): string | null {
  const src = attr(element, "src");
  if (src !== null) return isAllowedImageSource(src) ? src : null;
  return inlineSvg(element);
}

function iconsOf(root: Element): Record<string, ThemeIcon> {
  const icons: Record<string, ThemeIcon> = {};
  const group = child(root, "icons");
  const logo = child(root, "logo");
  const entries = group ? children(group, "icon").slice(0, MAX_ICONS) : [];
  if (logo) entries.push(logo);
  for (const element of entries) {
    const target = element === logo ? "logo" : attr(element, "for");
    if (
      target === null ||
      !(
        target === "logo" ||
        FILE_TARGET.test(target) ||
        RAIL_TARGET.test(target) ||
        APP_TARGET.test(target)
      )
    )
      continue;
    const src = source(element);
    if (src === null) continue;
    const mode: IconMode = attr(element, "mode") === "mask" ? "mask" : "image";
    icons[target] = { src, mode };
  }
  return icons;
}

function agentsOf(root: Element): ThemeAgent[] {
  const group = child(root, "agents");
  if (!group) return [];
  const agents: ThemeAgent[] = [];
  for (const element of children(group, "agent").slice(0, MAX_AGENTS)) {
    const src = source(element);
    const cast = CAST_IDS.find((id) => id === attr(element, "cast"));
    const states: NonNullable<ThemeAgent["states"]> = {};
    for (const entry of children(element, "state").slice(0, STATES.length)) {
      const name = STATES.find((id) => id === attr(entry, "name"));
      const image = name && source(entry);
      if (name && image) states[name] = image;
    }
    const hasStates = Object.keys(states).length > 0;
    if (!src && !cast && !hasStates) continue;
    agents.push({
      src,
      ...(cast ? { cast } : {}),
      ...(hasStates ? { states } : {}),
      name: attr(element, "name"),
      bot: attr(element, "bot"),
    });
  }
  return agents;
}

export function parseThemeXml(xml: string): ThemeParseResult {
  if (xml.length > MAX_THEME_BYTES || new Blob([xml]).size > MAX_THEME_BYTES)
    return { ok: false, problem: { code: "too-large" } };
  const document = new DOMParser().parseFromString(xml, "application/xml");
  const error = document.getElementsByTagName("parsererror")[0];
  if (error) {
    return {
      ok: false,
      problem: { code: "not-xml", detail: (error.textContent ?? "").trim().slice(0, 200) },
    };
  }
  const root = document.documentElement;
  if (root.localName !== "theme" && root.localName !== "pac-theme") {
    return { ok: false, problem: { code: "not-theme" } };
  }
  const format = attr(root, "format") ?? String(THEME_FORMAT);
  if (format !== String(THEME_FORMAT)) return { ok: false, problem: { code: "format", format } };
  const id = attr(root, "id");
  if (id === null) return { ok: false, problem: { code: "missing", what: "id" } };
  if (!THEME_ID.test(id)) return { ok: false, problem: { code: "bad-id", id } };
  const name = text(children(root, "name"));
  if (name === null) return { ok: false, problem: { code: "missing", what: "name" } };

  const accentText = child(root, "accent")?.textContent?.trim() ?? attr(root, "accent");
  const accent =
    accentText && ACCENTS.some((entry) => entry.id === accentText)
      ? (accentText as AccentId)
      : null;
  const widgets = child(root, "widgets");
  const widgetStyle = widgets ? attr(widgets, "style") : null;
  const previewElement = child(root, "preview");
  const base = attr(root, "base");
  const theme: PacTheme = {
    base: base === THEME_3D_ID ? base : "pac-default",
    tokens: readThemeTokens(root),
    id,
    version: attr(root, "version") ?? "1.0.0",
    name,
    description: text(children(root, "description")),
    author: child(root, "author")?.textContent?.trim().slice(0, 120) || null,
    preview: previewElement ? source(previewElement) : null,
    accent,
    widgetStyle:
      widgetStyle === "ceramic" || widgetStyle === "glass" || widgetStyle === "solid"
        ? widgetStyle
        : null,
    icons: iconsOf(root),
    agents: agentsOf(root),
  };
  if (
    base !== THEME_3D_ID &&
    base !== "pac-default" &&
    theme.tokens === null &&
    theme.accent === null &&
    theme.widgetStyle === null &&
    Object.keys(theme.icons).length === 0 &&
    theme.agents.length === 0
  ) {
    return { ok: false, problem: { code: "empty" } };
  }
  return { ok: true, theme };
}
