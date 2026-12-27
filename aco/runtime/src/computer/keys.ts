// oxlint-disable effecttsgo/extends-native-error -- Plain errors outside Effect, like util.ts PacHttpError.
/**
 * X keysyms for pac_computer_input: key combos like "ctrl+shift+t", names
 * like "Return" / "enter" / "F5", and text typed character by character.
 */

const NAMED: Record<string, number> = {
  backspace: 0xff08,
  tab: 0xff09,
  return: 0xff0d,
  enter: 0xff0d,
  escape: 0xff1b,
  esc: 0xff1b,
  delete: 0xffff,
  del: 0xffff,
  insert: 0xff63,
  home: 0xff50,
  end: 0xff57,
  pageup: 0xff55,
  page_up: 0xff55,
  prior: 0xff55,
  pagedown: 0xff56,
  page_down: 0xff56,
  next: 0xff56,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  arrowleft: 0xff51,
  arrowup: 0xff52,
  arrowright: 0xff53,
  arrowdown: 0xff54,
  space: 0x20,
  menu: 0xff67,
  print: 0xff61,
  printscreen: 0xff61,
  capslock: 0xffe5,
  shift: 0xffe1,
  shift_l: 0xffe1,
  shift_r: 0xffe2,
  ctrl: 0xffe3,
  control: 0xffe3,
  control_l: 0xffe3,
  control_r: 0xffe4,
  alt: 0xffe9,
  alt_l: 0xffe9,
  alt_r: 0xffea,
  option: 0xffe9,
  super: 0xffeb,
  super_l: 0xffeb,
  meta: 0xffeb,
  win: 0xffeb,
  cmd: 0xffe3, // the desktop is Linux: Cmd shortcuts are Ctrl ones
  command: 0xffe3,
  plus: 0x2b,
  minus: 0x2d,
  comma: 0x2c,
  period: 0x2e,
  slash: 0x2f,
};

export const MODIFIER_KEYSYMS = [0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe9, 0xffea, 0xffeb, 0xffec];

/** Keysym of one printable character (Latin-1 directly, the rest as Unicode keysyms). */
export function charKeysym(char: string): number {
  const code = char.codePointAt(0)!;
  if (char === "\n") return 0xff0d;
  if (char === "\t") return 0xff09;
  if (char === "\b") return 0xff08;
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) return code;
  return (0x01000000 | code) >>> 0;
}

export class KeyParseError extends Error {}

/** One key name: "a", "Return", "F5", "0xff0d". */
export function keyNameToKeysym(name: string): number {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new KeyParseError("Empty key name.");
  if ([...trimmed].length === 1) return charKeysym(trimmed);
  const lower = trimmed.toLowerCase();
  if (NAMED[lower] !== undefined) return NAMED[lower]!;
  const fn = /^f(\d{1,2})$/.exec(lower);
  if (fn && Number(fn[1]) >= 1 && Number(fn[1]) <= 24) return 0xffbe + Number(fn[1]) - 1;
  if (/^0x[0-9a-f]+$/.test(lower)) return Number.parseInt(lower.slice(2), 16);
  throw new KeyParseError(
    `Unknown key "${name}". Use names like Return, Tab, Escape, Up, F5, ctrl+c.`,
  );
}

/** "ctrl+shift+t" -> [ctrl, shift, t] (pressed in order, released in reverse). "+" alone is the plus key. */
export function parseCombo(combo: string): number[] {
  const trimmed = combo.trim();
  if (trimmed === "+") return [0x2b];
  const parts = trimmed.split("+");
  // "ctrl++" means ctrl and plus
  const names: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (part === "" && index === parts.length - 1 && names.length > 0) {
      names.push("+");
      continue;
    }
    if (part === "") continue;
    names.push(part);
  }
  if (names.length === 0) throw new KeyParseError("Empty key combination.");
  return names.map(keyNameToKeysym);
}
