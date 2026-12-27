export const MODIFIERS = ["ControlLeft", "AltLeft", "ShiftLeft", "MetaLeft"];
export const MAX_SHORTCUTS = 8;
export const MAX_CHORDS = 4;

export type Shortcut = readonly (readonly string[])[];

const symbols: Record<string, string> = {
  Digit1: "1!",
  Digit2: "2@",
  Digit3: "3#",
  Digit4: "4$",
  Digit5: "5%",
  Digit6: "6^",
  Digit7: "7&",
  Digit8: "8*",
  Digit9: "9(",
  Digit0: "0)",
  Backquote: "`~",
  Minus: "-_",
  Equal: "=+",
  BracketLeft: "[{",
  BracketRight: "]}",
  Backslash: "\\|",
  Semicolon: ";:",
  Quote: "'\"",
  Comma: ",<",
  Period: ".>",
  Slash: "/?",
};

const letters = (row: string) => Array.from(row, (letter) => `Key${letter}`);
export const KEY_GROUPS = {
  ABC: [
    ...letters("QWERTYUIOP"),
    ...letters("ASDFGHJKL"),
    "Backspace",
    ...letters("ZXCVBNM"),
    "Tab",
    "Space",
    "Enter",
  ],
  "123": [...Object.keys(symbols), "Backspace", "Tab", "Space", "Enter"],
  Fn: [
    ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
    "Insert",
    "Delete",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "ArrowLeft",
    "ArrowUp",
    "ArrowDown",
    "ArrowRight",
    "Backspace",
    "Tab",
    "Space",
    "Enter",
  ],
};

const legends: Record<string, string> = {
  Escape: "Esc",
  ControlLeft: "Ctrl",
  MetaLeft: "Win",
  ShiftLeft: "Shift",
  AltLeft: "Alt",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backspace: "⌫",
  Enter: "↵",
  Space: "␣",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Insert: "Ins",
  Delete: "Del",
};

export function keyLegend(code: string, mac: boolean, shifted = false) {
  if (mac && code === "MetaLeft") return "⌘";
  if (mac && code === "AltLeft") return "⌥";
  return symbols[code]?.[shifted ? 1 : 0] ?? legends[code] ?? code.replace(/^Key/u, "");
}

export function shortcutLabel(shortcut: Shortcut, mac: boolean) {
  return shortcut.map((chord) => chord.map((key) => keyLegend(key, mac)).join(" + ")).join(" → ");
}

// Store shortcuts only, never runs of typed characters or an arbitrary stream of remote events.
const allowedKeys = new Set(["Escape", ...Object.values(KEY_GROUPS).flat()]);
export function validChord(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || !value.length || value.length > 5 || !allowedKeys.has(value.at(-1)))
    return false;
  const modifiers = value.slice(0, -1);
  return (
    modifiers.every((key) => MODIFIERS.includes(key)) &&
    new Set(modifiers).size === modifiers.length &&
    (modifiers.some((key) => key !== "ShiftLeft") || /^F([1-9]|1[0-2])$/u.test(value.at(-1)))
  );
}

export function readShortcuts(raw: string | null): readonly Shortcut[] {
  if (!raw || raw.length > 8192) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > MAX_SHORTCUTS) return [];
    const unique = new Map<string, Shortcut>();
    for (const shortcut of parsed) {
      if (
        Array.isArray(shortcut) &&
        shortcut.length &&
        shortcut.length <= MAX_CHORDS &&
        shortcut.every(validChord)
      )
        unique.set(JSON.stringify(shortcut), shortcut);
    }
    return Array.from(unique.values());
  } catch {
    return [];
  }
}
