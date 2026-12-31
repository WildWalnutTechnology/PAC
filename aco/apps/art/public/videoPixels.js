import { sharpen } from "./photoPixels.js";

export const videoEdges = { "720p": 1280, "1080p": 1920, "2K": 2560, "4K": 3840 };
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
export function clipSize(w, h, scale) {
  if (![w, h].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) || w * h > 16777216) return;
  const ratio = Object.hasOwn(videoEdges, scale)
    ? videoEdges[scale] / Math.max(w, h)
    : ["1", "2", "4"].includes(scale)
      ? Number(scale)
      : 0;
  if (!ratio || (ratio < 1 && scale !== "1")) return;
  const width = even(w * ratio),
    height = even(h * ratio);
  if (Math.max(width, height) > 4096 || width * height > 16777216) return;
  return { width, height };
}
export function clipScales(w, h) {
  const scales = ["1", "2", "4", ...Object.keys(videoEdges)];
  return scales.filter((s) => clipSize(w, h, s));
}
export function colorRGB(hex) {
  if (!/^#[a-f0-9]{6}$/i.test(hex)) throw Error("请选择有效的颜色。");
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// Unmix the key color on partially covered pixels. A straight replacement
// of alpha leaves the original background tinted around the moving subject.
export function removeKey(data, key, tolerance, feather) {
  const [r, g, b] = key;
  const low = tolerance * 2.55;
  const range = Math.max(1, feather * 1.8);
  const cut = low * low,
    keep = (low + range) ** 2;
  let visible = 0;
  for (let i = 0; i < data.length; i += 4) {
    const dist = (data[i] - r) ** 2 + (data[i + 1] - g) ** 2 + (data[i + 2] - b) ** 2;
    if (dist <= cut) {
      data[i + 3] = 0;
      continue;
    }
    if (dist < keep) {
      const a = smooth((Math.sqrt(dist) - low) / range);
      const factor = Math.min(2, (1 - a) / Math.max(0.01, a));
      for (let k = 0; k < 3; k++) data[i + k] += (data[i + k] - key[k]) * factor;
      data[i + 3] *= a;
    }
    if (data[i + 3] > 128) visible++;
  }
  return visible;
}

// Only average close confidences. A moving boundary should replace the old
// silhouette immediately instead of leaving a trail.
export function smoothPortraitMask(mask, previous) {
  if (!previous || previous.length !== mask.length) return mask;
  for (let i = 0; i < mask.length; i++) {
    const next = mask[i];
    const diff = Math.abs(previous[i] - next);
    if (diff < 40) mask[i] = Math.round(next + (previous[i] - next) * 0.4 * (1 - diff / 40));
  }
  return mask;
}

export function sharpenFrame(pixels, amount) {
  if (!amount) return;
  const { data, width, height } = pixels;
  const detail = sharpen(data, width, height, amount);
  // Limit contrast at strong light/dark transitions and suppress codec noise.
  for (let i = 0; i < data.length; i += 4) {
    for (let j = i; j < i + 3; j++) {
      const delta = detail[j] - data[j];
      if (Math.abs(delta) > 1) data[j] += Math.max(-24, Math.min(24, delta));
    }
  }
}
