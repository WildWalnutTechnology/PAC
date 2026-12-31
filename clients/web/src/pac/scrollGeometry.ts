/** Distances are in CSS pixels. Clamp WebKit's rubber-band offsets at both ends. */
export function scrollAxis(size: number, extent: number, offset: number, limit: number) {
  const range = Math.max(0, extent - size);
  const position = Math.max(0, Math.min(range, offset));
  const cap = Math.min(limit, size * 0.35);
  return { range, position, start: Math.min(position, cap), end: Math.min(range - position, cap) };
}

export function scrollThumb(track: number, { range, position }: ReturnType<typeof scrollAxis>) {
  if (range === 0 || track < 6) return null;
  const length = Math.min(track, Math.max(24, Math.round((track * track) / (track + range))));
  return { length, offset: Math.round(((track - length) * position) / range) };
}

function px(n: number) {
  return Math.round(n) + "px";
}

// Ease into full opacity so the first complete line stays readable. Fixed
// toolbars at either edge remain opaque, even when the content is moving.
export function edgeGradient(
  direction: "right" | "bottom",
  start: number,
  end: number,
  before = 0,
  after = 0,
  pinnedAfter = true,
) {
  const stops = [];
  if (before) stops.push("black " + px(before));
  if (start) {
    stops.push(
      "transparent " + px(before),
      "#0009 " + px(before + start * 0.38),
      "#000e " + px(before + start * 0.7),
    );
  }
  stops.push("black " + px(before + start), "black calc(100% - " + px(after + end) + ")");
  if (end) {
    stops.push(
      "#000e calc(100% - " + px(after + end * 0.7) + ")",
      "#0009 calc(100% - " + px(after + end * 0.38) + ")",
      "transparent calc(100% - " + px(after) + ")",
    );
  }
  if (after && pinnedAfter) stops.push("black calc(100% - " + px(after) + ")");
  return "linear-gradient(to " + direction + ", " + stops.join(", ") + ")";
}
