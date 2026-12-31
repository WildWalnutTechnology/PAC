import { borderSample } from "./photoPixels.js";
import { inkColor } from "./textPatches.js";
import { fonts, textFont } from "./textLayout.js";

// Estimate ink coverage along the line between paper color and foreground.
// Treating a red headline as grayscale would lose the shape on a dark photo.
function silhouette({ data, width, height }, color) {
  const bg = borderSample(data, width, height);
  const [r, g, b] = bg.map((v, i) => parseInt(color.slice(i * 2 + 1, i * 2 + 3), 16) - v);
  const range = r * r + g * g + b * b;
  if (range < 650) return;
  const mask = new Uint8ClampedArray(width * height);
  let left = width,
    top = height,
    right = 0,
    bottom = 0;
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    const d = r * (data[i] - bg[0]) + g * (data[i + 1] - bg[1]) + b * (data[i + 2] - bg[2]);
    mask[p] = (data[i + 3] * d) / range;
    if (mask[p] < 128) continue;
    const x = p % width,
      y = Math.floor(p / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const w = right - left + 1,
    h = bottom - top + 1;
  if (w < 5 || h < 8) return;
  // Bound the amount of work per candidate regardless of the scan size.
  const cols = Math.min(384, Math.max(16, Math.round((44 * w) / h)));
  const rows = 44,
    count = new Uint32Array(cols * rows),
    pixels = new Float32Array(cols * rows);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const pos = Math.floor((y * rows) / h) * cols + Math.floor((x * cols) / w);
      count[pos]++;
      pixels[pos] += mask[(y + top) * width + x + left];
    }
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = count[i]
      ? pixels[i] / count[i]
      : mask[
          (top + Math.floor(((Math.floor(i / cols) + 0.5) * h) / rows)) * width +
            left +
            Math.floor((((i % cols) + 0.5) * w) / cols)
        ];
  return { w, h, cols, rows, pixels };
}

// OCR returns a region and text, not a typeface. Compare the stroke masks
// of the actual detected line in the font choices that the editor can use.
export function matchTextStyle(image, text) {
  const color = inkColor(image);
  const fallback = { color, font: "sans", bold: false, italic: false };
  if (!text || text.length > 120 || image.height < 10) return fallback;
  const target = silhouette(image, color);
  if (!target) return fallback;
  const { cols, rows, w, h, pixels } = target;
  const surface = document.createElement("canvas");
  surface.width = cols;
  surface.height = rows;
  const ctx = surface.getContext("2d", { willReadFrequently: true });
  let best = 0.22,
    style = fallback;
  for (const font of Object.keys(fonts))
    for (const bold of [false, true])
      for (const italic of [false, true]) {
        ctx.resetTransform();
        ctx.clearRect(0, 0, cols, rows);
        ctx.font = textFont({ font, fontSize: 100, bold, italic });
        const m = ctx.measureText(text);
        const ascent = m.actualBoundingBoxAscent;
        const lineH = ascent + m.actualBoundingBoxDescent;
        const lineW = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
        if (lineH < 1 || lineW < 1) continue;
        ctx.scale(cols / lineW, rows / lineH);
        ctx.fillText(text, m.actualBoundingBoxLeft, ascent);
        const sample = ctx.getImageData(0, 0, cols, rows).data;
        let intersection = 0,
          total = 0;
        for (let i = 0; i < pixels.length; i++) {
          const a = pixels[i],
            b = sample[4 * i + 3];
          intersection += Math.min(a, b);
          total += Math.max(a, b);
        }
        const penalty = Math.abs(Math.log(w / h / (lineW / lineH))) * 0.18;
        const score = intersection / Math.max(1, total) - penalty;
        if (score > best) {
          style = {
            color,
            font,
            bold,
            italic,
            sizeRatio: Math.max(0.65, Math.min(1.6, (100 * h) / (image.height * lineH))),
          };
          best = score;
        }
      }
  return style;
}
