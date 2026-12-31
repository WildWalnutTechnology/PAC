// Explicit dimensions are sent to the model. Canvas export presets, which
// accept arbitrary pixel counts, are independent of the original file.
const gptDefault = {
  "1:1": "1024x1024",
  "16:9": "1344x768",
  "9:16": "768x1344",
  "4:3": "1152x864",
  "3:4": "864x1152",
};
export const gptDimensions = (d) => d.size || gptDefault[d.ratio] || "1024x1024";
export const nativePresets = [
  ["1:1", "1024x1024"],
  ["3:2", "1536x1024"],
  ["2:3", "1024x1536"],
  ["4:3", "1152x864"],
  ["3:4", "864x1152"],
  ["9:16", "720x1280"],
  ["1:1 (2K)", "2048x2048"],
  ["16:9 (2K)", "2048x1152"],
  ["9:16 (2K)", "1152x2048"],
  ["16:9 (4K)", "3840x2160"],
  ["9:16 (4K)", "2160x3840"],
  ["智能匹配", "auto"],
];
export function pixelError(w, h, gpt) {
  const max = gpt ? 3840 : 14142;
  if (![w, h].every((n) => Number.isInteger(n) && n > 0 && n <= max && n % 16 === 0))
    return "宽高须为 16 的倍数，每边最多 " + max + " 像素。";
  const ratio = gpt ? 3 : 4;
  if (Math.max(w, h) > Math.min(w, h) * ratio) return "长边不能超过短边的 " + ratio + " 倍。";
  const min = gpt ? 655360 : 262144,
    limit = gpt ? 8294400 : 4608000;
  if (w * h < min || w * h > limit)
    return "总像素须在 " + min.toLocaleString("zh-CN") + " 到 " + limit.toLocaleString("zh-CN") + " 之间。";
  return "";
}
export function nativeSizeError(size, model) {
  if (!size || model?.sizes?.includes(size) || (model?.qualities && size === "auto")) return "";
  if ((!model?.qualities && !model?.sizes) || !/^\d{1,5}x\d{1,5}$/.test(size))
    return "当前模型不支持该尺寸。";
  const [w, h] = size.split("x").map(Number);
  return pixelError(w, h, !!model.qualities);
}
