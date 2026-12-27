import type { ScreenInput } from "../connection/remoteScreenSession";

// Standard Gamepad buttons 0–15, followed by the four directions of the left stick.
export const PAD_CONTROLS = [
  "A",
  "B",
  "X",
  "Y",
  "LB",
  "RB",
  "LT",
  "RT",
  "Back",
  "Start",
  "L3",
  "R3",
  "↑",
  "↓",
  "←",
  "→",
  "L↑",
  "L↓",
  "L←",
  "L→",
];

export const PAD_ACTIONS = [
  "None",
  "MouseLeft",
  "MouseRight",
  "MouseMiddle",
  "Space",
  "Enter",
  "Escape",
  "Tab",
  "Backspace",
  "ShiftLeft",
  "ControlLeft",
  "AltLeft",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  ...Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (key) => `Key${key}`),
  ...Array.from("0123456789", (key) => `Digit${key}`),
  ...Array.from({ length: 12 }, (_, offset) => `F${offset + 1}`),
];

const arrows = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
export const PAD_LAYOUTS = {
  wasd: [
    "Space",
    "Escape",
    "KeyR",
    "KeyE",
    "KeyQ",
    "KeyF",
    "MouseRight",
    "MouseLeft",
    "Tab",
    "Enter",
    "ShiftLeft",
    "ControlLeft",
    ...arrows,
    "KeyW",
    "KeyS",
    "KeyA",
    "KeyD",
  ],
  arrows: [
    "Enter",
    "Escape",
    "Space",
    "Tab",
    "KeyZ",
    "KeyX",
    "MouseRight",
    "MouseLeft",
    "Backspace",
    "Enter",
    "ShiftLeft",
    "MouseMiddle",
    ...arrows,
    ...arrows,
  ],
};

export type PadLayout = readonly string[];

export const PAD_PROFILE_SLOTS = [1, 2, 3, 4] as const;
export const PAD_PROFILE_NAME_LIMIT = 24;

export type PadProfiles = {
  readonly active: number;
  readonly profiles: readonly { readonly name: string; readonly layout: PadLayout }[];
};

function validLayout(value: unknown): value is PadLayout {
  return (
    Array.isArray(value) &&
    value.length === PAD_CONTROLS.length &&
    value.every((entry: unknown) => typeof entry === "string" && PAD_ACTIONS.includes(entry))
  );
}

export function parsePadProfiles(value: string | null): PadProfiles {
  const profiles = PAD_PROFILE_SLOTS.map((slot) => ({
    name: "",
    layout: (slot === 2 ? PAD_LAYOUTS.arrows : PAD_LAYOUTS.wasd) as PadLayout,
  }));
  const defaults = { active: 0, profiles };
  try {
    if (!value || value.length > 8192) return defaults;
    const saved: unknown = JSON.parse(value);
    if (validLayout(saved)) {
      // Keep previously customized single maps in the first slot.
      profiles[0] = { name: "", layout: saved };
      return defaults;
    }
    if (!saved || typeof saved !== "object" || !("profiles" in saved) || !("active" in saved))
      return defaults;
    const { active, profiles: list } = saved;
    if (!Array.isArray(list) || list.length !== profiles.length) return defaults;
    for (const [index, entry] of list.entries()) {
      if (!entry || !validLayout(entry.layout)) continue;
      const name =
        typeof entry.name === "string" &&
        entry.name.length <= PAD_PROFILE_NAME_LIMIT &&
        !/[\p{Cc}\p{Bidi_Control}]/u.test(entry.name)
          ? entry.name
          : "";
      profiles[index] = { name, layout: entry.layout };
    }
    if (
      typeof active === "number" &&
      Number.isInteger(active) &&
      active >= 0 &&
      active < profiles.length
    )
      return { active, profiles };
  } catch {
    // Malformed preferences fall back to the built-in layouts.
  }
  return defaults;
}

export function parsePadLayout(value: string | null): PadLayout {
  const { active, profiles } = parsePadProfiles(value);
  return profiles[active]!.layout;
}

export type PadCursor = { readonly x: number; readonly y: number };
type PadReading = {
  readonly buttons: readonly { readonly pressed: boolean }[];
  readonly axes: readonly number[];
};

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const mouseButtons = new Map([
  ["MouseLeft", 0],
  ["MouseMiddle", 1],
  ["MouseRight", 2],
]);

function stick(value = 0): number {
  if (!Number.isFinite(value)) return 0;
  const travel = clamp((Math.abs(value) - 0.2) / 0.8);
  return Math.sign(value) * travel * travel;
}

export function gamepadInput(
  layout: PadLayout,
  send: (input: ScreenInput) => void,
  onCursor: (point: PadCursor | null) => void,
) {
  const held = new Set<string>();
  const down = new Set<string>();
  let pointer = { x: 0.5, y: 0.5 };
  let visible = false;
  let armed = false;
  let last = 0;

  const moveStick = (x: number, y: number, elapsedMs: number) => {
    const elapsed = Math.max(0, Math.min(50, elapsedMs));
    const next = {
      x: clamp(pointer.x + stick(x) * elapsed * 0.00065),
      y: clamp(pointer.y + stick(y) * elapsed * 0.001),
    };
    if (next.x === pointer.x && next.y === pointer.y) return;
    pointer = next;
    send({ kind: "move", ...pointer });
    onCursor(pointer);
    visible = true;
  };

  const toggle = (action: string, pressed: boolean) => {
    const button = mouseButtons.get(action);
    if (button === undefined) {
      send({ kind: pressed ? "keydown" : "keyup", code: action });
    } else {
      send({ kind: pressed ? "down" : "up", ...pointer, button, clicks: 1 });
      if (pressed && !visible) {
        onCursor(pointer);
        visible = true;
      }
    }
  };
  return {
    moveStick,
    reset() {
      for (const action of held) toggle(action, false);
      held.clear();
      if (visible) onCursor(null);
      visible = false;
      armed = false;
    },
    sample(pad: PadReading, timestamp: number) {
      down.clear();
      const x = pad.axes[0] ?? 0;
      const y = pad.axes[1] ?? 0;
      const dx = pad.axes[2] ?? 0;
      const dy = pad.axes[3] ?? 0;
      const directions = [y < -0.45, y > 0.45, x < -0.45, x > 0.45];
      for (const [index, action] of layout.entries()) {
        if (action === "None") continue;
        if (index < 16 ? pad.buttons[index]?.pressed : directions[index - 16]) down.add(action);
      }
      const elapsed = timestamp - last;
      last = timestamp;
      // A key used to wake the controller or held across a focus change must never click remotely.
      if (!armed) {
        armed = !down.size && !stick(dx) && !stick(dy);
        return;
      }
      if (dx || dy) moveStick(dx, dy, elapsed);
      for (const action of held) {
        if (!down.has(action)) {
          toggle(action, false);
          held.delete(action);
        }
      }
      for (const action of down) {
        if (!held.has(action)) {
          toggle(action, true);
          held.add(action);
        }
      }
    },
  };
}
