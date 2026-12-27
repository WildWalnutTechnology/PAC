// 画布和 Excel 静态图形共用词频和排布。只放入互不遮挡且位于图框内的高频词。
export function cloudWords(data, width, height) {
  const freq = new Map();
  data.texts.forEach((word, i) => {
    if (!word) return;
    const weight = data.series[0]?.values[i];
    freq.set(word, (freq.get(word) ?? 0) + (Number.isFinite(weight) ? weight : 1));
  });
  const words = [...freq].filter(([, weight]) => weight > 0 && Number.isFinite(weight))
    .sort((a, b) => b[1] - a[1]).slice(0, 60);
  const max = words[0]?.[1] ?? 1;
  const placed = [];
  for (const [word, weight] of words) {
    const units = [...word].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 1 : 0.61), 0);
    const size = Math.min(11 + (weight / max) * 26, (width - 4) / Math.max(1, units), height * 0.44);
    if (size < 8) continue;
    const w = units * size + 3, h = size * 1.15;
    for (let t = 0; t < 800; t++) {
      const angle = t * 0.35;
      const radius = 2 + t * 0.9;
      const x = (width - w) / 2 + radius * Math.cos(angle);
      const y = (height - h) / 2 + radius * Math.sin(angle) * 0.6;
      if (x < 0 || x + w > width || y < 0 || y + h > height) continue;
      if (placed.some((q) => x < q.x + q.w && x + w > q.x && y < q.y + q.h && y + h > q.y)) continue;
      placed.push({ word, weight, size, x, y, w, h, bold: weight / max > 0.6 });
      break;
    }
  }
  return placed;
}
