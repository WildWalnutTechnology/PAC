import { borderSample } from "./photoPixels.js";
import { fillMask } from "./imagePixels.js";

// Sample the dominant high contrast ink on a line, disregarding a plain
// background and transparent pixels. This remains a user-editable guess.
export function inkColor({ data, width, height }) {
  const bg = borderSample(data, width, height);
  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 144) continue;
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    const d = (r - bg[0]) ** 2 + (g - bg[1]) ** 2 + (b - bg[2]) ** 2;
    if (d < 24 ** 2) continue;
    const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
    const bin = bins.get(key) ?? { r: 0, g: 0, b: 0, n: 0, score: 0 };
    bin.r += r;
    bin.g += g;
    bin.b += b;
    bin.n++;
    bin.score += d;
    bins.set(key, bin);
  }
  const top = [...bins.values()].sort((a, b) => b.score - a.score)[0];
  if (!top) return bg[0] + bg[1] + bg[2] > 382 ? "#161619" : "#ffffff";
  return (
    "#" +
    [top.r, top.g, top.b]
      .map((v) =>
        Math.round(v / top.n)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
export function pixelBox(box, width, height) {
  const x = Math.max(0, Math.min(width - 1, Math.floor(box.x * width)));
  const y = Math.max(0, Math.min(height - 1, Math.floor(box.y * height)));
  return {
    x,
    y,
    w: Math.max(1, Math.min(width, Math.ceil((box.x + box.w) * width)) - x),
    h: Math.max(1, Math.min(height, Math.ceil((box.y + box.h) * height)) - y),
  };
}
export function cleanLines({ data, width, height }, boxes) {
  const mask = new Uint8Array(width * height);
  for (const region of boxes) {
    const { x, y, w, h } = pixelBox(region, width, height);
    for (let i = y; i < y + h; i++) mask.fill(1, i * width + x, i * width + x + w);
  }
  return fillMask(data, width, height, mask);
}
