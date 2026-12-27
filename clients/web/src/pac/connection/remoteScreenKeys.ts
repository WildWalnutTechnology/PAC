// oxlint-disable t3code/no-untranslated-copy -- key glyphs and key names read the same in every language
import type { PacLinkedDevice } from "@t3tools/pac-contracts";

import type { ScreenInput } from "./remoteScreenSession";

export interface KeyCombo {
  readonly id: string;
  /** Key glyphs and names, the same in every language. */
  readonly label: string;
  /** `KeyboardEvent.code`s, pressed in this order and released in reverse. */
  readonly codes: readonly string[];
}

const MAC: readonly KeyCombo[] = [
  { id: "app-switcher", label: "⌘ Tab", codes: ["MetaLeft", "Tab"] },
  { id: "spotlight", label: "⌘ Space", codes: ["MetaLeft", "Space"] },
  { id: "quit", label: "⌘ Q", codes: ["MetaLeft", "KeyQ"] },
  { id: "close-window", label: "⌘ W", codes: ["MetaLeft", "KeyW"] },
  { id: "force-quit", label: "⌥ ⌘ Esc", codes: ["AltLeft", "MetaLeft", "Escape"] },
  { id: "lock", label: "⌃ ⌘ Q", codes: ["ControlLeft", "MetaLeft", "KeyQ"] },
];

const WINDOWS: readonly KeyCombo[] = [
  // The attended Windows host can send ordinary shortcuts, not secure attention.
  { id: "start", label: "Win", codes: ["MetaLeft"] },
  { id: "explorer", label: "Win + E", codes: ["MetaLeft", "KeyE"] },
  { id: "app-switcher", label: "Alt + Tab", codes: ["AltLeft", "Tab"] },
  { id: "close-window", label: "Alt + F4", codes: ["AltLeft", "F4"] },
  {
    id: "task-manager",
    label: "Ctrl + Shift + Esc",
    codes: ["ControlLeft", "ShiftLeft", "Escape"],
  },
  { id: "desktop", label: "Win + D", codes: ["MetaLeft", "KeyD"] },
  { id: "lock", label: "Win + L", codes: ["MetaLeft", "KeyL"] },
];

const LINUX: readonly KeyCombo[] = [
  {
    id: "secure-attention",
    label: "Ctrl + Alt + Del",
    codes: ["ControlLeft", "AltLeft", "Delete"],
  },
  { id: "start", label: "Super", codes: ["MetaLeft"] },
  { id: "app-switcher", label: "Alt + Tab", codes: ["AltLeft", "Tab"] },
  { id: "close-window", label: "Alt + F4", codes: ["AltLeft", "F4"] },
];

/** The shortcuts this computer would take for itself, for the controlled system. */
export function keyCombos(os: PacLinkedDevice["os"]): readonly KeyCombo[] {
  return os === "darwin" ? MAC : os === "windows" ? WINDOWS : LINUX;
}

export function comboInputs(codes: readonly string[]): ScreenInput[] {
  return [
    ...codes.map((code): ScreenInput => ({ kind: "keydown", code })),
    ...codes.toReversed().map((code): ScreenInput => ({ kind: "keyup", code })),
  ];
}
