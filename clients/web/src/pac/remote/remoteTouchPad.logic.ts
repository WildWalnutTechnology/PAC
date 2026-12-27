import type { ScreenInput } from "../connection/remoteScreenSession";
import {
  gamepadInput,
  PAD_LAYOUTS,
  type PadCursor,
  type PadLayout,
  parsePadLayout,
} from "./remoteGamepad.logic";

export function touchPadLayout(deviceId: string, layout?: PadLayout): PadLayout {
  try {
    return parsePadLayout(
      layout ? JSON.stringify(layout) : window.localStorage.getItem(`pac:gamepad:v1:${deviceId}`),
    );
  } catch {
    return PAD_LAYOUTS.wasd;
  }
}

// Match the left stick in the physical controller layout, including diagonal movement.
export const STICK = { up: 16, down: 17, left: 18, right: 19 };

function directions(x: number, y: number): number[] {
  const radius = Math.hypot(x, y);
  if (radius < 0.2) return [];
  const result = [];
  if (Math.abs(y) > radius * 0.45) result.push(y < 0 ? STICK.up : STICK.down);
  if (Math.abs(x) > radius * 0.45) result.push(x < 0 ? STICK.left : STICK.right);
  return result;
}

export function touchPadInput(
  layout: PadLayout,
  send: (input: ScreenInput) => void,
  cursor: (point: PadCursor | null) => void,
  highlight: (pressed: ReadonlySet<number>) => void,
  showStick: (point: PadCursor | null) => void,
) {
  const input = gamepadInput(layout, send, cursor);
  const touches = new Map<number, readonly number[]>();
  let aiming: { id: number; x: number; y: number } | null = null;
  let last = 0;
  let animation: number | undefined;
  const arm = () => input.sample({ buttons: [], axes: [] }, 0);
  arm();

  function update() {
    const pressed = new Set(Array.from(touches.values()).flat());
    const axis = (positive: number, negative: number) =>
      Number(pressed.has(positive)) - Number(pressed.has(negative));
    input.sample(
      {
        buttons: layout.slice(0, 16).map((_, index) => ({ pressed: pressed.has(index) })),
        axes: [axis(STICK.right, STICK.left), axis(STICK.down, STICK.up)],
      },
      0,
    );
    highlight(pressed);
  }

  function stopAim() {
    if (animation !== undefined) cancelAnimationFrame(animation);
    animation = undefined;
    if (aiming) showStick(null);
    aiming = null;
  }

  function reset() {
    stopAim();
    touches.clear();
    input.reset();
    arm();
    highlight(new Set());
  }

  function move(time: number) {
    animation = undefined;
    if (!aiming) return;
    if (document.hidden || !document.hasFocus()) return reset();
    input.moveStick(aiming.x, aiming.y, time - last);
    last = time;
    if (aiming) animation = requestAnimationFrame(move);
  }

  return {
    aim(id: number, x: number, y: number, start = false) {
      if (touches.has(id) || (aiming ? aiming.id !== id : !start)) return;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const scale = Math.max(1, Math.hypot(x, y));
      aiming = { id, x: x / scale, y: y / scale };
      showStick(aiming);
      if (Math.abs(aiming.x) <= 0.2 && Math.abs(aiming.y) <= 0.2) {
        if (animation !== undefined) cancelAnimationFrame(animation);
        animation = undefined;
      } else if (animation === undefined) {
        last = performance.now();
        animation = requestAnimationFrame(move);
      }
    },
    press(id: number, control: number) {
      if (touches.has(id) || id === aiming?.id) return;
      touches.set(id, [control]);
      update();
    },
    slide(id: number, x: number, y: number) {
      const last = touches.get(id);
      if (!last || last.some((index) => index < STICK.up)) return;
      const next = directions(x, y);
      if (last.length === next.length && last.every((value, index) => value === next[index]))
        return;
      touches.set(id, next);
      update();
    },
    release(id: number) {
      if (id === aiming?.id) {
        stopAim();
        if (!touches.size) reset();
        return;
      }
      if (!touches.delete(id)) return;
      if (touches.size || aiming) update();
      else reset();
    },
    reset,
  };
}
