const code = (rgb) => "#" + rgb.map((c) => c.toString(16).padStart(2, "0")).join("");
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Printed values take precedence over antialiased pixels. Only explicit
// typeface labels become font names. PDF resource IDs are not family names.
export function brandText(text) {
  const clean = text
    .slice(0, 24000)
    .replace(/\p{Cc}/gu, (char) => (char === "\n" || char === "\t" ? char : " "))
    .trim();
  const colors = new Set(),
    fonts = new Set();
  for (const m of clean.matchAll(/(?:#|\bhex\s*[:：]?\s*)([a-f0-9]{6})(?![a-f\d])/gi)) {
    colors.add("#" + m[1].toLowerCase());
    if (colors.size >= 24) break;
  }
  for (const m of clean.matchAll(
    /\brgb\s*[:：]?\s*\(?\s*(\d{1,3})[,、，\s]+(\d{1,3})[,、，\s]+(\d{1,3})\s*\)?/gi,
  )) {
    const rgb = m.slice(1, 4).map(Number);
    if (rgb.every((n) => n < 256)) colors.add(code(rgb));
    if (colors.size >= 24) break;
  }
  for (const m of clean.matchAll(
    /(?:\b(?:font(?:\s+family)?s?|typeface|typography)\b|字体(?:名称)?|字型)\s*[:：=]\s*([^\n;；。|#]{1,100})/gi,
  )) {
    for (const raw of m[1].split(/[,，、/]/)) {
      const font = raw.trim().replace(/^["“']|["”']$/g, "");
      if (
        !/^F\d+$/i.test(font) &&
        /^[\p{L}][\p{L}\p{N}.() -]{0,47}$/u.test(font) &&
        font.split(/\s+/).length <= 7
      )
        fonts.add(font);
      if (fonts.size >= 12) break;
    }
    if (fonts.size >= 12) break;
  }
  return { text: clean, colors: [...colors], fonts: [...fonts] };
}

export function brandPixels(data, w, h) {
  const total = w * h;
  const rgb = (i) => [data[4 * i], data[4 * i + 1], data[4 * i + 2]];
  const corners = [0, w - 1, total - w, total - 1].map(rgb);
  const backdrop = corners.reduce((best, c) =>
    corners.filter((p) => distance(c, p) < 22).length > corners.filter((p) => distance(best, p) < 22).length
      ? c
      : best,
  );
  const bins = new Map();
  let x1 = w,
    y1 = h,
    x2 = -1,
    y2 = -1;
  for (let i = 0; i < total; i++) {
    if (data[i * 4 + 3] < 192) continue;
    const c = rgb(i);
    if (distance(c, backdrop) < 34) continue;
    const x = i % w,
      y = Math.floor(i / w);
    x1 = Math.min(x1, x);
    x2 = Math.max(x2, x);
    y1 = Math.min(y1, y);
    y2 = Math.max(y2, y);
    // Drop text fringes. Thin, antialiased strokes are not swatches.
    if (
      x === 0 ||
      x >= w - 1 ||
      y === 0 ||
      y >= h - 1 ||
      [i - 1, i + 1, i - w, i + w].some((j) => distance(c, rgb(j)) > 12)
    )
      continue;
    // Quantize only for grouping. Keep an actual page sample as each representative.
    const k = ((c[0] >> 3) << 10) | ((c[1] >> 3) << 5) | (c[2] >> 3);
    const bucket = bins.get(k) || { color: c, count: 0 };
    bucket.count++;
    bins.set(k, bucket);
  }
  const colors = [];
  for (const { color, count } of [...bins.values()].sort((a, b) => b.count - a.count)) {
    if (count < total * 0.002) break;
    if (colors.every((other) => distance(color, channels(other)) > 38)) colors.push(code(color));
    if (colors.length === 6) break;
  }
  const pad = 2;
  const box =
    x2 < 0
      ? [0, 0, 1, 1]
      : [
          Math.max(0, (x1 - pad) / w),
          Math.max(0, (y1 - pad) / h),
          Math.min(1, (x2 + pad + 1) / w),
          Math.min(1, (y2 + pad + 1) / h),
        ];
  return { colors, box };
}

export function brandSuggestions(pages) {
  const colors = new Set(),
    fonts = new Set(),
    lines = new Set();
  for (const page of pages) {
    if (!page) continue;
    page.colors.forEach((c) => colors.add(c));
    page.fonts.forEach((f) => fonts.add(f));
    if (lines.size < 300)
      for (const value of page.text.split("\n")) {
        const line = value.trim();
        if (line && !/^\d{1,4}$/.test(line)) lines.add(line);
        if (lines.size >= 300) break;
      }
  }
  const declared = new Set(colors);
  for (const page of pages) {
    if (!page) continue;
    for (const c of page.sampled) {
      if (colors.size >= 12) break;
      if ([...colors].every((k) => distance(channels(k), channels(c)) > 34)) colors.add(c);
    }
  }
  return {
    declared,
    colors: [...colors].slice(0, 18),
    fonts: [...fonts].slice(0, 16),
    guide: [...lines].join("\n").slice(0, 3500),
  };
}
