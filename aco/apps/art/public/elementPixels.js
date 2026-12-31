import { fillMask } from "./imagePixels.js";
import { borderSample, matteImage } from "./photoPixels.js";
import { pixelBox } from "./textPatches.js";

// Use the alpha channel itself on a transparent canvas. Sampling RGB at
// transparent edges would otherwise erase white subjects on a clear backing.
function foreground({ data, width, height }, tolerance) {
  let transparent = 0;
  for (let x = 0; x < width; x++) {
    if (data[x * 4 + 3] < 16) transparent++;
    if (data[(width * (height - 1) + x) * 4 + 3] < 16) transparent++;
  }
  for (let y = 0; y < height; y++) {
    if (data[y * width * 4 + 3] < 16) transparent++;
    if (data[((y + 1) * width - 1) * 4 + 3] < 16) transparent++;
  }
  if (transparent > width + height) return data;
  return matteImage(data, width, height, borderSample(data, width, height), tolerance, 4);
}

// Only offer editable shapes on a strong match. Photographs, gradient fills,
// outlines and holes remain raster layers even when they fill a rectangle.
function shapeOf(image, labels, box) {
  const { x, y, w, h, key, count } = box;
  if (w < 8 || h < 8 || count < w * h * 0.7) return;
  const { data, width } = image;
  const isRect = count === w * h;
  const center = ((y + Math.floor(h / 2)) * width + x + Math.floor(w / 2)) * 4;
  const rgb = data.slice(center, center + 3);
  let different = 0,
    outside = 0;
  const mismatch = Math.max(1, Math.min((w + h) * 1.1, count * 0.03));
  for (let py = 0; py < h; py++)
    for (let px = 0; px < w; px++) {
      const p = (y + py) * width + x + px;
      const hit = labels[p] === key;
      const radius = isRect ? 0 : ((2 * px + 1) / w - 1) ** 2 + ((2 * py + 1) / h - 1) ** 2;
      const inside = radius <= 1;
      if (hit !== inside && ++outside > mismatch) return;
      // The outer pixel may be blended with the backdrop by anti-aliasing.
      if (!hit || (!isRect && radius > (1 - 2.6 / Math.min(w, h)) ** 2)) continue;
      const i = p * 4;
      if (
        data[i + 3] < 250 ||
        Math.abs(data[i] - rgb[0]) > 3 ||
        Math.abs(data[i + 1] - rgb[1]) > 3 ||
        Math.abs(data[i + 2] - rgb[2]) > 3
      ) {
        if (++different > mismatch) return;
      }
    }
  return {
    kind: isRect ? "rect" : "ellipse",
    color: "#" + Array.from(rgb, (c) => c.toString(16).padStart(2, "0")).join(""),
  };
}

export function detectElements(image, { tolerance = 18, boxes = [], portrait } = {}) {
  const { width, height, data } = image;
  const size = width * height;
  const marked = portrait ?? foreground(image, tolerance);
  const transparent = !portrait && marked === data;
  const labels = new Int32Array(size);
  const queue = new Uint32Array(size);
  for (let p = 0; p < size; p++) if (marked[p * 4 + 3] > 8) labels[p] = -1;

  // Newer drawn boxes take precedence. They remove pixels from the automatic
  // selections so dragging one layer never reveals an identical patch below.
  const manual = boxes.slice(0, 12).map((box, index) => {
    const region = pixelBox(box, width, height);
    const key = index + 1;
    for (let y = region.y; y < region.y + region.h; y++) {
      for (let p = y * width + region.x; p < y * width + region.x + region.w; p++)
        labels[p] = data[p * 4 + 3] ? key : 0;
    }
    return { ...region, count: 0, key, manual: true };
  });
  const parts = [];
  const min = Math.max(12, Math.floor(size / 1400));
  let key = manual.length;
  for (let seed = 0; seed < size; seed++) {
    if (labels[seed] > 0 && labels[seed] <= manual.length) manual[labels[seed] - 1].count++;
    if (labels[seed] !== -1) continue;
    let x = width,
      y = height,
      right = 0,
      bottom = 0;
    let count = 1;
    queue[0] = seed;
    labels[seed] = ++key;
    for (let j = 0; j < count; j++) {
      const p = queue[j],
        px = p % width,
        py = Math.floor(p / width);
      x = Math.min(px, x);
      y = Math.min(py, y);
      right = Math.max(px, right);
      bottom = Math.max(py, bottom);
      if (px && labels[p - 1] === -1) {
        labels[p - 1] = key;
        queue[count++] = p - 1;
      }
      if (px + 1 < width && labels[p + 1] === -1) {
        labels[p + 1] = key;
        queue[count++] = p + 1;
      }
      if (py && labels[p - width] === -1) {
        labels[p - width] = key;
        queue[count++] = p - width;
      }
      if (py + 1 < height && labels[p + width] === -1) {
        labels[p + width] = key;
        queue[count++] = p + width;
      }
    }
    const w = right - x + 1,
      h = bottom - y + 1;
    if (
      count < min ||
      w < 3 ||
      h < 3 ||
      count > size * 0.94 ||
      (!portrait && w > width * 0.92 && h > height * 0.92)
    )
      continue;
    // Keep one ring of faint pixels on transparent sheets. Never enqueue
    // those pixels or count them as a solid fill for shape recognition.
    if (transparent) {
      const includeEdge = (p) => {
        if (labels[p] !== 0 || !data[p * 4 + 3]) return;
        labels[p] = key;
        const px = p % width;
        const py = Math.floor(p / width);
        x = Math.min(x, px);
        y = Math.min(y, py);
        right = Math.max(right, px);
        bottom = Math.max(bottom, py);
      };
      for (let j = 0; j < count; j++) {
        const p = queue[j];
        if (p % width) includeEdge(p - 1);
        if ((p + 1) % width) includeEdge(p + 1);
        if (p >= width) includeEdge(p - width);
        if (p + width < size) includeEdge(p + width);
      }
    }
    parts.push({ key, x, y, w: right - x + 1, h: bottom - y + 1, count });
    if (parts.length > 16) {
      parts.sort((a, b) => b.count - a.count);
      parts.pop();
    }
  }
  parts.sort((a, b) => a.y - b.y || a.x - b.x);
  parts.push(...manual.filter((m) => m.count));
  for (const part of parts) {
    if (transparent) part.transparent = true;
    if (!portrait && !part.manual) part.shape = shapeOf(image, labels, part);
  }
  return { parts, labels };
}

export function extractElement({ width, data }, labels, { x, y, w, h, key }, portrait) {
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const p = (row + y) * width + x + col;
      if (labels[p] !== key) continue;
      const i = (row * w + col) * 4;
      for (let ch = 0; ch < 4; ch++) pixels[i + ch] = data[p * 4 + ch];
      if (portrait) pixels[i + 3] = Math.min(pixels[i + 3], portrait[p * 4 + 3]);
    }
  }
  return pixels;
}

export function repairElements({ width, height, data }, labels, parts) {
  if (!parts.length) return data;
  const selected = new Set(parts.map((p) => p.key));
  // There is no backdrop to inpaint on a transparent sheet. Sampling a
  // neighboring sticker here can duplicate it or erase its faint edges.
  if (parts.every((part) => part.transparent)) {
    const plate = data.slice();
    for (let p = 0; p < labels.length; p++) {
      if (selected.has(labels[p])) plate.fill(0, p * 4, p * 4 + 4);
    }
    return plate;
  }
  const mask = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    if (!selected.has(labels[i])) continue;
    mask[i] = 1;
    // Skip the antialiased edge when finding clean fill samples. Never
    // consume a neighbor belonging to a different component.
    if (i % width && labels[i - 1] === 0) mask[i - 1] = 1;
    if ((i + 1) % width && labels[i + 1] === 0) mask[i + 1] = 1;
    if (i >= width && labels[i - width] === 0) mask[i - width] = 1;
    if (i + width < labels.length && labels[i + width] === 0) mask[i + width] = 1;
  }
  if (!mask.includes(0)) for (let i = 0; i < labels.length; i++) if (!labels[i]) mask[i] = 0;
  return fillMask(data, width, height, mask);
}

// Sparse-text OCR sometimes reads a row of large, solid graphics as a
// single glyph. Respect strong shape matches instead of erasing both.
export function textCandidate(row, parts, width, height) {
  if (!/[\p{L}\p{N}]/u.test(row.value) || row.w * row.h >= 0.65) return false;
  const b = pixelBox(row, width, height);
  let area = 0;
  for (const p of parts) {
    if (!p.shape) continue;
    const dx = Math.max(0, Math.min(p.x + p.w, b.x + b.w) - Math.max(p.x, b.x));
    const dy = Math.max(0, Math.min(p.y + p.h, b.y + b.h) - Math.max(p.y, b.y));
    if (dx * dy >= 0.8 * p.w * p.h) area += p.count;
  }
  return area < 0.42 * b.w * b.h;
}
