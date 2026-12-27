/** Names in a theme file are semantic roles. Neither CSS property names nor rules come from XML. */
export const COLOR_VARIABLES = {
  background: [
    "background",
    "app-chrome-background",
    "app-theme-canvas",
    "app-theme-chrome",
    "color-pac-base",
  ],
  foreground: [
    "foreground",
    "card-foreground",
    "popover-foreground",
    "accent-foreground",
    "secondary-foreground",
    "toolbar-foreground",
    "app-theme-text",
    "color-pac-fg",
  ],
  muted: ["muted", "secondary", "toolbar-control"],
  "muted-foreground": [
    "muted-foreground",
    "placeholder",
    "secondary-label",
    "icon-muted",
    "color-pac-muted",
    "color-pac-dim",
  ],
  card: [
    "card",
    "surface-raised",
    "app-theme-surface",
    "app-theme-surface-raised",
    "color-pac-card",
  ],
  popover: ["popover", "app-theme-surface-overlay"],
  sidebar: ["sidebar", "sidebar-stage-fade", "sidebar-control-surface", "app-theme-sidebar"],
  "sidebar-foreground": ["sidebar-foreground"],
  "sidebar-muted-foreground": ["sidebar-muted-foreground"],
  hover: ["accent", "toolbar-control-hover", "sidebar-row-hover"],
  selection: ["sidebar-row-active", "sidebar-row-selected"],
  primary: ["primary", "message-action", "message-action-hover", "color-pac-action"],
  "primary-foreground": ["primary-foreground", "message-action-foreground", "color-pac-ink"],
  focus: ["ring", "color-pac-focus"],
  border: ["border", "sidebar-border", "toolbar-border"],
  input: ["input"],
  message: ["message-surface"],
  "message-foreground": ["message-foreground"],
  toolbar: ["toolbar-background", "app-theme-toolbar"],
  code: ["code-background"],
  "code-foreground": ["code-foreground"],
} as const;

type ColorRole = keyof typeof COLOR_VARIABLES;
type Palette = {
  readonly color: Partial<Record<ColorRole, string>>;
  readonly radius: Partial<Record<"control" | "card" | "popup", string>>;
  readonly shadow: Partial<Record<"card" | "popup", string>>;
};
export type ThemeTokens = Readonly<Record<"light" | "dark", Palette>> | null;

const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
const LENGTH = /^(?:0|(-?\d{1,2})px)$/;

/** One outer shadow. In particular, do not allow CSS functions, escapes or multiple layers. */
function validShadow(value: string): boolean {
  if (value === "none") return true;
  const lengths = value.split(/\s+/);
  const color = lengths.pop();
  if (!color || !HEX.test(color) || (lengths.length !== 3 && lengths.length !== 4)) return false;
  return lengths.every((length, index) => {
    const match = LENGTH.exec(length);
    if (!match) return false;
    const pixels = Number(match[1] ?? 0);
    return Math.abs(pixels) <= 64 && (index !== 2 || pixels >= 0);
  });
}

function readToken(palette: Palette, element: Element): boolean {
  const name = element.getAttribute("name")?.trim();
  const value = element.getAttribute("value")?.trim();
  if (!name || !value || value.length > 64) return false;
  switch (element.localName) {
    case "color":
      if (!Object.hasOwn(COLOR_VARIABLES, name) || !HEX.test(value)) return false;
      palette.color[name as ColorRole] = value;
      return true;
    case "radius": {
      if (name !== "control" && name !== "card" && name !== "popup") return false;
      const radius = /^(\d{1,2})(?:px)?$/.exec(value);
      if (!radius || Number(radius[1]) > 40) return false;
      palette.radius[name] = Number(radius[1]) + "px";
      return true;
    }
    case "shadow":
      if ((name !== "card" && name !== "popup") || !validShadow(value)) return false;
      palette.shadow[name] = value;
      return true;
    default:
      return false;
  }
}

export function readThemeTokens(root: Element): ThemeTokens {
  const tokens: NonNullable<ThemeTokens> = {
    light: { color: {}, radius: {}, shadow: {} },
    dark: { color: {}, radius: {}, shadow: {} },
  };
  let found = false;
  for (const group of root.children) {
    if (group.localName !== "tokens") continue;
    const mode = group.getAttribute("mode")?.trim();
    if (mode !== "light" && mode !== "dark") continue;
    for (const token of group.children) {
      if (readToken(tokens[mode], token)) found = true;
    }
  }
  return found ? tokens : null;
}
