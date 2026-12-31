// ACO accepts a model-specific ratio and resolution. Arbitrary pixel dimensions
// and compression are applied to a copy after download, never as gateway fields.
export const outputPresets = [
  ["1:1", 1024, 1024],
  ["3:2", 1536, 1024],
  ["2:3", 1024, 1536],
  ["4:3", 1360, 1020],
  ["3:4", 1020, 1360],
  ["9:16", 720, 1280],
  ["1:1(2K)", 2048, 2048],
  ["16:9(2K)", 2048, 1152],
  ["9:16(2K)", 1152, 2048],
  ["16:9(4K)", 3840, 2160],
  ["9:16(4K)", 2160, 3840],
  ["智能匹配", 0, 0],
];
export const qualities = ["自动", "高", "中", "低"];
export function validOutput(output) {
  return (
    !!output &&
    Object.keys(output).every((k) => ["w", "h", "quality"].includes(k)) &&
    qualities.includes(output.quality) &&
    ((output.w === 0 && output.h === 0) ||
      [output.w, output.h].every((n) => Number.isInteger(n) && n >= 64 && n <= 4096))
  );
}
export function aspectFor(w, h, ratios) {
  let nearest = "",
    distance = Infinity;
  if (!w || !h) return nearest;
  for (const ratio of ratios) {
    const [a, b] = ratio.split(":").map(Number);
    const delta = Math.abs(Math.log(w / h / (a / b)));
    if (delta < distance) {
      distance = delta;
      nearest = ratio;
    }
  }
  return nearest;
}
export function outputLabel(d) {
  if (d.kind === "video")
    return [d.resolution, d.ratio || "自动", d.duration && d.duration + " 秒"].filter(Boolean).join(" · ");
  const o = d.output;
  const label = o?.w
    ? outputPresets.find(([, w, h]) => w === o.w && h === o.h)?.[0] || o.w + "×" + o.h
    : d.ratio || "自动";
  return [o?.quality || "自动", label, (d.count || 1) + " 张"].join(" · ");
}
export async function renderOutput(blob, output) {
  if (!output) return blob;
  if (!validOutput(output)) throw Error("输出尺寸无效。");
  if (!output.w && output.quality === "自动") return blob;
  const image = await createImageBitmap(blob);
  try {
    const width = output.w || image.width,
      height = output.h || image.height;
    if (width * height > 16777216 || Math.max(width, height) > 8192) throw Error("输出分辨率过高。");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const s = Math.max(width / image.width, height / image.height);
    const w = image.width * s,
      h = image.height * s;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
    const quality = { 自动: 0.96, 高: 1, 中: 0.9, 低: 0.72 }[output.quality];
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(Error("无法处理输出图片。"))), "image/webp", quality),
    );
  } finally {
    image.close();
  }
}
