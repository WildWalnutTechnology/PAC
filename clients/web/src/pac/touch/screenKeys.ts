import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import type RFB from "@novnc/novnc";
import { comboInputs } from "../connection/remoteScreenKeys";
import type { ScreenSession } from "../connection/remoteScreenSession";

export function desktopKeys(os: PacLinkedDevice["os"]) {
  switch (os) {
    case "darwin":
      return { desktop: ["F11"], windows: ["ControlLeft", "ArrowUp"] };
    case "windows":
      return { desktop: ["MetaLeft", "KeyD"], windows: ["MetaLeft", "Tab"] };
    default:
      return { desktop: ["ControlLeft", "AltLeft", "KeyD"], windows: ["AltLeft", "Tab"] };
  }
}

export function sendScreenKeys(session: ScreenSession | null, codes: readonly string[]) {
  for (const input of comboInputs(codes)) session?.send(input);
}

export function pasteScreenText(session: ScreenSession | null, text: string, mac: boolean) {
  if (!session?.sendClipboard(text)) return false;
  sendScreenKeys(session, [mac ? "MetaLeft" : "ControlLeft", "KeyV"]);
  return true;
}

const symbols: Readonly<Record<string, number>> = {
  Escape: 0xff1b,
  Tab: 0xff09,
  Backspace: 0xff08,
  Enter: 0xff0d,
  Space: 32,
  ShiftLeft: 0xffe1,
  ControlLeft: 0xffe3,
  AltLeft: 0xffe9,
  MetaLeft: 0xffeb,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  Period: 46,
  Comma: 44,
  Slash: 47,
  Minus: 45,
  Equal: 61,
  Semicolon: 59,
  Quote: 39,
  BracketLeft: 91,
  BracketRight: 93,
  Backslash: 92,
  Backquote: 96,
  Delete: 0xffff,
  Home: 0xff50,
  End: 0xff57,
  PageUp: 0xff55,
  PageDown: 0xff56,
};

export function vncKey(code: string, shift: boolean) {
  if (/^Key[A-Z]$/.test(code)) return (shift ? code : code.toLowerCase()).charCodeAt(3);
  if (/^Digit[0-9]$/.test(code))
    return (shift ? ")!@#$%^&*(" : "0123456789").charCodeAt(Number(code[5]));
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return 0xffbd + Number(code.slice(1));
  const punctuation = symbols[code];
  if (shift && punctuation) {
    const index = ",./-=;'[]\\`".indexOf(String.fromCharCode(punctuation));
    if (index !== -1) return '<>?_+:"{}|~'.charCodeAt(index);
  }
  return punctuation;
}

/** VNC also checks its view-only flag at dispatch. Release in reverse order even
 * when several modifiers are latched and a touch keyboard closes immediately. */
export function sendVncKeys(remote: RFB | null, codes: readonly string[]) {
  if (!remote || remote.viewOnly) return;
  const keys = codes.map((code) => ({ code, sym: vncKey(code, codes.includes("ShiftLeft")) }));
  if (keys.some((key) => key.sym === undefined)) return;
  for (const { code, sym } of keys) remote.sendKey(sym!, code, true);
  for (const { code, sym } of keys.toReversed()) remote.sendKey(sym!, code, false);
}
