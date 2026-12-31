import type { ScreenInput } from "../connection/remoteScreenSession";
import { KEY_GROUPS, MODIFIERS } from "./remoteKeyboardDeck.logic";

const keys = new Set([
  ...Object.values(KEY_GROUPS).flat(),
  ...MODIFIERS,
  ...MODIFIERS.map((code) => code.replace("Left", "Right")),
  "Escape",
  "CapsLock",
  "NumLock",
  "IntlBackslash",
  "IntlYen",
  "IntlRo",
  ...Array.from({ length: 8 }, (_, i) => "F" + (i + 13)),
  ...Array.from({ length: 10 }, (_, i) => "Numpad" + i),
  "NumpadDecimal",
  "NumpadMultiply",
  "NumpadAdd",
  "NumpadDivide",
  "NumpadEnter",
  "NumpadSubtract",
  "NumpadEqual",
]);

const coordinate = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
const integer = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;

/** Only a new object built from the permitted fields crosses the input boundary. */
export function assistanceInput(input: unknown): ScreenInput | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const fields = Object.keys(input);
  if (!fields.includes("kind")) return null;
  const { kind, code, x, y, button, clicks, dx, dy } = input as Record<string, unknown>;
  if (kind === "reset" && fields.length === 1) return { kind };
  if (
    (kind === "keydown" || kind === "keyup") &&
    fields.length === 2 &&
    fields.includes("code") &&
    typeof code === "string" &&
    keys.has(code)
  ) {
    return { kind, code };
  }
  if (!fields.includes("x") || !fields.includes("y") || !coordinate(x) || !coordinate(y))
    return null;
  if (kind === "move" && fields.length === 3) return { kind, x, y };
  if (fields.length !== 5) return null;
  if (
    (kind === "down" || kind === "up") &&
    fields.includes("button") &&
    fields.includes("clicks") &&
    integer(button, 0, 2) &&
    integer(clicks, 1, 3)
  ) {
    return { kind, x, y, button, clicks };
  }
  if (
    kind === "scroll" &&
    fields.includes("dx") &&
    fields.includes("dy") &&
    integer(dx, -120, 120) &&
    integer(dy, -120, 120)
  ) {
    return { kind, x, y, dx, dy };
  }
  return null;
}
