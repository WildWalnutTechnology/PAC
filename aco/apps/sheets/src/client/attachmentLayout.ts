import { ui } from "./i18n";
import { fileFormat } from "../shared/fileFormats.js";
import { fitLabel, fontOf } from "./layout";
import type { FileRef } from "./types";

type Rect = { x: number; y: number; w: number; h: number };
type Tag = Rect & { label: string; file?: FileRef };

export function gridFile(f: FileRef) {
  const format = fileFormat(f?.name);
  return /sheet|excel|csv|tab-separated/.test(f?.type) || (!!format && format !== "txt");
}

export function fileColor(f: FileRef) {
  const type = String(f?.type ?? "");
  const name = String(f?.name ?? "");
  if (type.startsWith("image/")) return "#14b8a6";
  if (type === "application/pdf" || /\.pdf$/i.test(name)) return "#e55549";
  if (/^(video|audio)\//.test(type)) return "#8861d9";
  if (gridFile(f)) return "#22a475";
  if (/zip|rar|7z|tar/.test(type) || /\.zip$/i.test(name)) return "#db8a2d";
  return "#3977ee";
}

export function isFile(f: FileRef) {
  return /^f[a-z0-9]{1,64}$/.test(f?.id) && typeof f.name === "string" && typeof f.type === "string" &&
    Number.isSafeInteger(f.size) && f.size >= 0;
}

// 画布绘制与指针命中使用同一组矩形。只有最后一个标签可以缩短，右侧始终给剩余数量留位。
export function fileTags(ctx: CanvasRenderingContext2D, files: FileRef[], rect: Rect, zoom: number) {
  const tags: Tag[] = [];
  const gap = 4 * zoom, pad = 23 * zoom;
  const right = rect.x + rect.w - gap;
  let x = rect.x + gap;
  const h = Math.min(rect.h - 4 * zoom, 19 * zoom);
  if (!Array.isArray(files) || !files.length || h < 8 * zoom || right <= x) return tags;
  const y = rect.y + (rect.h - h) / 2;
  ctx.save();
  ctx.font = fontOf({ fs: 9 }, zoom);
  const countWidth = (n: number) => ctx.measureText("+" + n).width + 9 * zoom;
  for (const [index, file] of files.entries()) {
    const remaining = files.length - index - 1;
    const width = right - x - (remaining ? countWidth(remaining) + gap : 0);
    if (width < (index ? 46 : 19) * zoom) break;
    const label = fitLabel(ctx, String(file?.name ?? ui("无效附件")).slice(0, 200), Math.min(width - pad, 150 * zoom));
    const w = label ? ctx.measureText(label).width + pad : 19 * zoom;
    tags.push({ x, y, w, h, file, label });
    x += w + gap;
    if (!remaining) break;
  }
  const left = files.length - tags.length;
  if (left && x < right) {
    const w = Math.min(countWidth(left), right - x);
    tags.push({ x, y, w, h, label: fitLabel(ctx, "+" + left, w - 2 * zoom) });
  }
  ctx.restore();
  return tags;
}
