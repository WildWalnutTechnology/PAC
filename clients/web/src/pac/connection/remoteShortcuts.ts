/** Shortcuts of the remote screen window itself. They act here and never reach the device. */
export const REMOTE_SHORTCUTS = [
  "control",
  "view",
  "previousDisplay",
  "nextDisplay",
  "center",
  "mini",
  "stats",
  "files",
  "muteAudio",
  "nextWindow",
  "disconnect",
  "boss",
] as const;
export type RemoteShortcut = (typeof REMOTE_SHORTCUTS)[number];
/** `Control+Alt+KeyG`: modifiers in a fixed order, then one `KeyboardEvent.code`. Null is unset. */
export type RemoteShortcuts = Readonly<Record<RemoteShortcut, string | null>>;

type KeyPress = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

const UNSET = {
  stats: null,
  files: null,
  muteAudio: null,
  nextWindow: null,
  disconnect: null,
  boss: null,
};

export const defaultRemoteShortcuts = (mac: boolean): RemoteShortcuts => ({
  ...UNSET,
  control: "Control+Alt+Enter",
  view: mac ? "Shift+Meta+KeyV" : "Control+Shift+KeyV",
  previousDisplay: mac ? "Alt+Meta+KeyB" : "Control+Alt+ArrowLeft",
  nextDisplay: mac ? "Alt+Meta+KeyN" : "Control+Alt+ArrowRight",
  center: "Control+Alt+KeyG",
  mini: "Control+Alt+KeyU",
});

const MODIFIER_CODE = /^(?:Control|Alt|Shift|Meta)(?:Left|Right)$/u;
const FUNCTION_KEY = /^F(?:[1-9]|1[0-2])$/u;
const NAMES: Readonly<Record<string, readonly [label: string, electron: string]>> = {
  Enter: ["↩", "Return"],
  Tab: ["Tab", "Tab"],
  Space: ["Space", "Space"],
  Backspace: ["⌫", "Backspace"],
  Delete: ["Del", "Delete"],
  Insert: ["Ins", "Insert"],
  ArrowUp: ["↑", "Up"],
  ArrowDown: ["↓", "Down"],
  ArrowLeft: ["←", "Left"],
  ArrowRight: ["→", "Right"],
  Home: ["Home", "Home"],
  End: ["End", "End"],
  PageUp: ["PgUp", "PageUp"],
  PageDown: ["PgDn", "PageDown"],
  Minus: ["-", "-"],
  Equal: ["=", "="],
  BracketLeft: ["[", "["],
  BracketRight: ["]", "]"],
  Backslash: ["\\", "\\"],
  Semicolon: [";", ";"],
  Quote: ["'", "'"],
  Comma: [",", ","],
  Period: [".", "."],
  Slash: ["/", "/"],
  Backquote: ["`", "`"],
};

function keyName(code: string): readonly [string, string] | null {
  const plain = /^(?:Key([A-Z])|Digit([0-9]))$/u.exec(code);
  const character = plain?.[1] ?? plain?.[2];
  if (character) return [character, character];
  if (FUNCTION_KEY.test(code)) return [code, code];
  return NAMES[code] ?? null;
}

const pressed = (event: KeyPress) =>
  [
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Meta",
    event.code,
  ]
    .filter(Boolean)
    .join("+");

/**
 * The shortcut a key press records. `null` while only modifiers are down; `invalid` for a plain
 * key without a modifier, which would swallow ordinary typing.
 */
export function recordRemoteShortcut(event: KeyPress): string | "invalid" | null {
  if (MODIFIER_CODE.test(event.code)) return null;
  if (!keyName(event.code)) return "invalid";
  const typing = !event.ctrlKey && !event.altKey && !event.metaKey;
  return typing && !FUNCTION_KEY.test(event.code) ? "invalid" : pressed(event);
}

export function matchRemoteShortcut(
  shortcuts: RemoteShortcuts,
  event: KeyPress,
): RemoteShortcut | null {
  const value = pressed(event);
  // The desktop App owns the boss key system-wide; here it would hide nothing.
  return REMOTE_SHORTCUTS.find((id) => id !== "boss" && shortcuts[id] === value) ?? null;
}

const parts = (value: string) => {
  const keys = value.split("+");
  return { code: keys.at(-1)!, modifiers: keys.slice(0, -1) };
};

export function formatRemoteShortcut(value: string, mac: boolean): string {
  const { code, modifiers } = parts(value);
  const names: Record<string, string> = mac
    ? { Control: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" }
    : { Control: "Ctrl", Alt: "Alt", Shift: "Shift", Meta: "Win" };
  return [...modifiers.map((name) => names[name]), keyName(code)?.[0] ?? code].join(
    mac ? " " : " + ",
  );
}

/** The same shortcut for Electron's `globalShortcut`. */
export function shortcutAccelerator(value: string, mac: boolean): string | null {
  const { code, modifiers } = parts(value);
  const key = keyName(code)?.[1];
  if (!key) return null;
  return [
    ...modifiers.map((name) => (name === "Meta" ? (mac ? "Command" : "Super") : name)),
    key,
  ].join("+");
}

const isShortcut = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const { code, modifiers } = parts(value);
  const has = (name: string) => modifiers.includes(name);
  const event = {
    code,
    ctrlKey: has("Control"),
    altKey: has("Alt"),
    shiftKey: has("Shift"),
    metaKey: has("Meta"),
  };
  return recordRemoteShortcut(event) === value;
};

export function parseRemoteShortcuts(raw: string | null, mac: boolean): RemoteShortcuts {
  const defaults = defaultRemoteShortcuts(mac);
  let saved: Record<string, unknown> = {};
  try {
    const value: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof value === "object" && value !== null) saved = value as Record<string, unknown>;
  } catch {
    return defaults;
  }
  const out: Record<RemoteShortcut, string | null> = { ...defaults };
  for (const id of REMOTE_SHORTCUTS)
    if (saved[id] === null || isShortcut(saved[id])) out[id] = saved[id];
  return out;
}

/** One set for every device, as they belong to this keyboard. */
const STORAGE_KEY = "pac:remote-shortcuts:v1";

export function readRemoteShortcuts(mac: boolean): RemoteShortcuts {
  try {
    return parseRemoteShortcuts(window.localStorage.getItem(STORAGE_KEY), mac);
  } catch {
    return defaultRemoteShortcuts(mac);
  }
}

export function writeRemoteShortcuts(shortcuts: RemoteShortcuts): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(shortcuts));
  } catch {
    // Storage can be blocked; the choice still holds while the window is open.
  }
}
