import { borderSample } from "./photoPixels.js";

const rectangle = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
export function validSurface(points) {
  return (
    points.length === 4 &&
    points.every(([x, y], i) => {
      if (!Number.isFinite(x) || x < 0 || x > 1 || !Number.isFinite(y) || y < 0 || y > 1) return false;
      const [a, b] = points[(i + 1) % 4],
        [c, d] = points[(i + 2) % 4];
      return (a - x) * (d - b) - (b - y) * (c - a) > 0.0025;
    })
  );
}

// Use a small edge-color sample to locate the product, then compare the
// left and right silhouettes near its top and bottom. The proposed corners
// remain editable for patterned backgrounds, curved products and occlusion.
export function guessSurface(rgb, w, h) {
  const fallback = rectangle(0.19, 0.21, 0.62, 0.58);
  const back = borderSample(rgb, w, h);
  const foreground = new Uint8Array(w * h);
  for (let i = 0; i < foreground.length; i++) {
    const j = 4 * i;
    if (rgb[j + 3] > 127 && Math.hypot(rgb[j] - back[0], rgb[j + 1] - back[1], rgb[j + 2] - back[2]) > 42)
      foreground[i] = 1;
  }
  let best = null,
    score = 0;
  const rows = new Map(),
    queue = new Uint32Array(w * h);
  for (let start = 0; start < foreground.length; start++) {
    if (!foreground[start]) continue;
    rows.clear();
    let end = 1,
      center = 0;
    queue[0] = start;
    foreground[start] = 0;
    for (let p = 0; p < end; p++) {
      const i = queue[p],
        x = i % w,
        y = Math.floor(i / w);
      const row = rows.get(y) ?? [x, x];
      row[0] = Math.min(row[0], x);
      row[1] = Math.max(row[1], x);
      rows.set(y, row);
      if (Math.abs(x / w - 0.5) < 0.25 && Math.abs(y / h - 0.5) < 0.3) center++;
      for (const j of [i - w, i + w, x ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (foreground[j]) {
          foreground[j] = 0;
          queue[end++] = j;
        }
      }
    }
    if (end < w * h * 0.055 || rows.size < h * 0.15 || end > w * h * 0.92) continue;
    const weight = end + center * 3;
    if (weight <= score) continue;
    const ys = [...rows.keys()].sort((a, b) => a - b);
    const lineAt = (f) => {
      const mid = Math.floor(f * ys.length);
      const band = ys.slice(Math.max(0, mid - 2), mid + 3).map((y) => rows.get(y));
      const median = (k) => band.map((row) => row[k]).sort((a, b) => a - b)[Math.floor(band.length / 2)];
      const left = median(0),
        right = median(1) + 1,
        margin = (right - left) * 0.15;
      return [(left + margin) / w, (right - margin) / w, (ys[mid] + 0.5) / h];
    };
    const [a, b, y] = lineAt(0.19),
      [c, d, z] = lineAt(0.81);
    const candidate = [
      [a, y],
      [b, y],
      [d, z],
      [c, z],
    ];
    if (validSurface(candidate)) {
      score = weight;
      best = candidate;
    }
  }
  return best || fallback;
}

// Map the unit square to a convex quadrilateral using a single homography.
// Its inverse samples every destination pixel once, without triangle seams.
export function surfaceMatrix(q) {
  if (!validSurface(q)) throw Error("请把四角调整到同一块实物表面，边线不能交叉。");
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2,
    dx2 = x3 - x2,
    dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2,
    dy2 = y3 - y2,
    dy3 = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det,
    h = (dx1 * dy3 - dx3 * dy1) / det;
  const a = x1 - x0 + g * x1,
    b = x3 - x0 + h * x3,
    c = x0,
    d = y1 - y0 + g * y1,
    e = y3 - y0 + h * y3,
    f = y0;
  return [
    e - f * h,
    c * h - b,
    b * f - c * e,
    f * g - d,
    a - c * g,
    c * d - a * f,
    d * h - e * g,
    b * g - a * h,
    a * e - b * d,
  ];
}
export function surfacePoint(matrix, x, y) {
  const [a, b, c, d, e, f, g, h, i] = matrix,
    k = g * x + h * y + i;
  return [(a * x + b * y + c) / k, (d * x + e * y + f) / k];
}

export function transferPrint(dest, w, h, design, q, params) {
  const { width: sw, height: sh, data: src } = design;
  const [a, b, c, d, e, f, g, j, k] = surfaceMatrix(q);
  const length = (s, t) => Math.hypot((q[t][0] - q[s][0]) * w, (q[t][1] - q[s][1]) * h);
  const pw = (length(0, 1) + length(2, 3)) / 2,
    ph = (length(1, 2) + length(3, 0)) / 2;
  const scale = (Math.min(pw / sw, ph / sh) * params.scale) / 100;
  const angle = (params.rotation * Math.PI) / 180;
  const cos = Math.cos(angle) / scale,
    sin = Math.sin(angle) / scale;
  const xs = q.map((p) => p[0] * w),
    ys = q.map((p) => p[1] * h);
  const left = Math.floor(Math.min(...xs)),
    right = Math.ceil(Math.max(...xs));
  const top = Math.floor(Math.min(...ys)),
    bottom = Math.ceil(Math.max(...ys));
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      const m = (x + 0.5) / w,
        n = (y + 0.5) / h,
        denom = g * m + j * n + k;
      const u = (a * m + b * n + c) / denom,
        v = (d * m + e * n + f) / denom;
      if (!Number.isFinite(u + v)) continue;
      const limit = Math.min(Math.min(u, 1 - u) * pw, Math.min(v, 1 - v) * ph);
      if (limit <= -0.5) continue;
      const sx = (u - 0.5 - params.x / 100) * pw,
        sy = (v - 0.5 - params.y / 100) * ph;
      const dx = sx * cos + sy * sin + sw / 2,
        dy = sy * cos - sx * sin + sh / 2;
      // Estimate the fraction of a destination pixel covered by the design
      // at its tilted edges, before compositing the premultiplied sample.
      const coverage = Math.min(1, 0.5 + Math.min(limit, Math.min(dx, sw - dx, dy, sh - dy) * scale));
      if (coverage <= 0) continue;
      const tx = Math.min(sw - 1, Math.max(0, dx - 0.5)),
        ty = Math.min(sh - 1, Math.max(0, dy - 0.5));
      const x0 = Math.floor(tx),
        y0 = Math.floor(ty),
        x1 = Math.min(sw - 1, x0 + 1),
        y1 = Math.min(sh - 1, y0 + 1);
      const fx = tx - x0,
        fy = ty - y0;
      const ul = (y0 * sw + x0) * 4,
        ur = (y0 * sw + x1) * 4,
        bl = (y1 * sw + x0) * 4,
        br = (y1 * sw + x1) * 4;
      const aa = (1 - fx) * (1 - fy) * src[ul + 3],
        ab = fx * (1 - fy) * src[ur + 3],
        ac = (1 - fx) * fy * src[bl + 3],
        ad = fx * fy * src[br + 3];
      const alpha = aa + ab + ac + ad;
      if (!alpha) continue;
      const offset = (y * w + x) * 4;
      dest[offset + 3] = alpha * coverage;
      for (let t = 0; t < 3; t++)
        dest[offset + t] =
          (src[ul + t] * aa + src[ur + t] * ab + src[bl + t] * ac + src[br + t] * ad) / alpha;
    }
}
