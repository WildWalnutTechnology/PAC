// UIKit reports coordinates relative to the WebView, in points. No screen
// dimensions, device names or inferred hinge positions enter the client.
interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PhoneWindow {
  width: number;
  height: number;
  regular: boolean;
  edge: "left" | "right" | "bottom";
  safe: { left: number; right: number; top: number; bottom: number };
  bar?: Region;
  division?: Region;
  occlusions: Region[];
}

function visible(frame: Region | undefined): frame is Region {
  return !!frame && frame.width > 0 && frame.height > 0;
}

export function duoLayout(layout: PhoneWindow | undefined) {
  if (!layout || (!layout.regular && layout.edge === "bottom")) return null;
  const { width, height, safe, bar, division, edge, regular } = layout;
  if (width <= 0 || height <= 0) return null;
  const side = edge !== "bottom";
  const guide = visible(bar) ? bar : null;
  // Reserve only the union of the physical inset and the bar. The bar guide
  // already excludes the status area. Compact controls need at least 44pt.
  const rail = side ? Math.max(56, guide?.width ?? 68) : 0;
  let left = edge === "left" ? Math.max(safe.left, (guide?.x ?? 0) + rail) : safe.left;
  let right = edge === "right" ? Math.max(safe.right, guide ? width - guide.x : rail) : safe.right;
  const bottom = side ? safe.bottom : Math.max(safe.bottom + 60, guide ? height - guide.y : 0);
  let top = safe.top;
  let barTop = guide?.y ?? safe.top;
  let barBottom = guide ? height - guide.y - guide.height : safe.bottom;
  let contentBottom = safe.bottom;
  for (const area of layout.occlusions) {
    if (!visible(area)) continue;
    const xEnd = area.x + area.width;
    const yEnd = area.y + area.height;
    if (area.x >= width || area.y >= height || xEnd <= 0 || yEnd <= 0) continue;
    if (side && (edge === "left" ? area.x < left : xEnd > width - right)) {
      if (area.y < height / 2) barTop = Math.max(barTop, area.y + area.height);
      else barBottom = Math.max(barBottom, height - area.y);
    }
    if (area.x >= width - right || xEnd <= left || area.y >= height - contentBottom || yEnd <= top)
      continue;
    // On rotation the inner camera can be on a long edge. Inset the nearest
    // edge instead of losing the entire strip from the camera to the top.
    const nearest = Math.min(area.x, area.y, width - xEnd, height - yEnd);
    if (nearest === area.y) top = Math.max(top, yEnd);
    else if (nearest === area.x) left = Math.max(left, xEnd);
    else if (nearest === width - xEnd) right = Math.max(right, width - area.x);
    else contentBottom = Math.max(contentBottom, height - area.y);
  }
  top = Math.max(10, top);
  const usable = width - left - right;
  const fold = visible(division) ? division : null;
  const horizontal = fold && fold.width > fold.height;
  const gap = fold ? (horizontal ? fold.height : fold.width) : 1;
  const first = fold
    ? horizontal
      ? fold.y - top
      : fold.x - left
    : Math.min(360, Math.max(274, Math.round(usable * 0.37)));
  // Keep room for the list and the composer. A compact landscape phone is
  // still a stack, even when it is as wide as the portrait inner display.
  const split = !regular
    ? null
    : horizontal
      ? first >= 240 && height - Math.max(bottom, contentBottom) - top - first - gap >= 260
        ? "rows"
        : null
      : first >= 252 && usable - first - gap >= 318
        ? "columns"
        : null;
  return {
    edge,
    split,
    folded: !!fold,
    insets: {
      left,
      right,
      top,
      bottom: Math.max(bottom, contentBottom),
      "safe-bottom": contentBottom,
      "bar-top": barTop,
      "bar-bottom": barBottom,
      "bar-size": side ? rail : Math.max(52, guide?.height ?? 56),
      "bar-offset":
        edge === "left"
          ? (guide?.x ?? 0)
          : edge === "right"
            ? guide
              ? width - guide.x - guide.width
              : 0
            : 0,
      first,
      gap,
      "home-column": fold && !horizontal ? first : Math.round(usable * 0.47),
    },
  } as const;
}

export type DuoLayout = NonNullable<ReturnType<typeof duoLayout>>;
