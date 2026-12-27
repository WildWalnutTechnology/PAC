export const WINDOW_SLOTS = [
  "left",
  "right",
  "top",
  "bottom",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
] as const;

export type WindowSlot = (typeof WINDOW_SLOTS)[number];
export type DesktopWindowPlacement = WindowSlot | "maximized" | null;

const areas: Record<WindowSlot, readonly [number, number, number, number]> = {
  left: [0, 0, 50, 100],
  right: [50, 0, 50, 100],
  top: [0, 0, 100, 50],
  bottom: [0, 50, 100, 50],
  "top-left": [0, 0, 50, 50],
  "top-right": [50, 0, 50, 50],
  "bottom-left": [0, 50, 50, 50],
  "bottom-right": [50, 50, 50, 50],
};

export function desktopSlotArea(slot: NonNullable<DesktopWindowPlacement>, split = 50) {
  const [left, top, width, height] =
    slot === "maximized"
      ? [0, 0, 100, 100]
      : slot === "left"
        ? [0, 0, split, 100]
        : slot === "right"
          ? [split, 0, 100 - split, 100]
          : areas[slot];
  return { left: left + "%", top: top + "%", width: width + "%", height: height + "%" };
}

export const WINDOW_ARRANGEMENTS = {
  columns: ["left", "right"],
  rows: ["top", "bottom"],
  three: ["left", "top-right", "bottom-right"],
  quarters: ["top-left", "top-right", "bottom-left", "bottom-right"],
} as const satisfies Record<string, readonly WindowSlot[]>;

export type WindowArrangement = keyof typeof WINDOW_ARRANGEMENTS;

export function windowSnapTarget(
  x: number,
  y: number,
  width: number,
  height: number,
  option: boolean,
): DesktopWindowPlacement {
  if (!width || !height) return null;
  const edge = option ? 32 : 8;
  if (x < -edge || y < -edge || x > width + edge || y > height + edge) return null;
  const cornerX = Math.min(48, width / 4);
  const cornerY = Math.min(48, height / 4);
  const left = x <= edge;
  const right = x >= width - edge;
  const top = y <= edge;
  const bottom = y >= height - edge;

  if ((left && y <= cornerY) || (top && x <= cornerX)) return "top-left";
  if ((right && y <= cornerY) || (top && x >= width - cornerX)) return "top-right";
  if ((left && y >= height - cornerY) || (bottom && x <= cornerX)) return "bottom-left";
  if ((right && y >= height - cornerY) || (bottom && x >= width - cornerX)) return "bottom-right";
  if (left) return "left";
  if (right) return "right";
  if (top) return option && y > 8 ? "top" : "maximized";
  return bottom ? "bottom" : null;
}
