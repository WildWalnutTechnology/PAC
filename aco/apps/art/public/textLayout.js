import { fontFamily } from "./typeFace.js";
import { fonts } from "./fontFamilies.js";
export { fonts };

export function textFont(n) {
  return (
    (n.italic ? "italic " : "") +
    (n.bold ? "700 " : "400 ") +
    (n.fontSize ?? 48) +
    "px " +
    fontFamily(n, fonts[n.font || "sans"])
  );
}

// A click creates point text. A dragged text box, or an explicitly set width,
// keeps the user's wrapping even as the contents and typography change.
let measurer;
export function pointTextSize(n, text = n.text) {
  const ctx = (measurer ??= document.createElement("canvas").getContext("2d"));
  ctx.font = textFont(n);
  const lines = text.split("\n");
  const size = n.fontSize ?? 48;
  let width = size;
  for (const line of lines) width = Math.max(width, ctx.measureText(line).width);
  return {
    w: Math.min(32768, Math.ceil(width) + 3),
    h: Math.min(32768, Math.ceil(size * (1.25 * lines.length + 0.25))),
  };
}

export function applyLayerChanges(n, changes) {
  if (n.autoWidth && changes.w != null && changes.w !== n.w) delete n.autoWidth;
  Object.assign(n, changes);
  if (
    n.kind === "text" &&
    n.autoWidth &&
    ["text", "fontSize", "font", "bold", "italic", "typeFace"].some((key) => key in changes)
  ) {
    const { w, h } = pointTextSize(n);
    n.w = w;
    n.h = Math.max(n.h, h);
  }
}

// Use the same widths for raster, SVG/HTML and editable slide text. Probe
// exponentially before bisecting to avoid remeasuring every long prefix.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function paragraphRows(ctx, paragraph, width) {
  if (!paragraph || ctx.measureText(paragraph).width <= width + 0.2) return [paragraph];
  const offsets = Array.from(graphemes.segment(paragraph), ({ index }) => index);
  const end = offsets.length;
  offsets.push(paragraph.length);
  const lines = [];
  for (let start = 0; start < end; ) {
    const fits = (stop) =>
      ctx.measureText(paragraph.slice(offsets[start], offsets[stop])).width <= width + 0.2;
    let low = start + 1,
      high = start + 2;
    while (high <= end && fits(high)) {
      low = high;
      high = start + 2 * (high - start);
    }
    high = Math.min(high, end + 1);
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (fits(mid)) low = mid;
      else high = mid;
    }
    lines.push(paragraph.slice(offsets[start], offsets[low]));
    start = low;
  }
  return lines;
}
