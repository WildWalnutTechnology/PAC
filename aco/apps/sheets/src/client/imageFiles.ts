import { ui } from "./i18n";
import { bitmapType, embeddedFormat, imageSource, pictureSize } from "../shared/imageSource.js";
import { resolvePicture } from "./SheetPicture";
import { canCreateImage, canExport } from "./commands";
import { toast } from "./ui";
import type { WorkbookController } from "./workbook";

export type Picture = { src: string; w: number; h: number; compressed?: boolean };
type Report = (...args: Parameters<typeof toast>) => void;
const MIB = 1024 * 1024;
const MAX_INLINE = 14 * MIB; // base64 编码后仍须放进一次 20 MiB 的编辑
export const acceptImages = "image/png,image/jpeg,image/gif,image/webp,image/bmp";

async function formatOf(file: File) {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const bytes = String.fromCharCode(...head);
  const type = bitmapType(bytes);
  if (type) return type;
  throw new Error(ui("请选择 PNG、JPEG、GIF、WebP 或 BMP 图片"));
}

const asData = (file: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error(ui("没有读到图片，请重新选择")));
  reader.readAsDataURL(file);
});

async function load(src: string) {
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  img.src = src.startsWith("blob:") ? src : await resolvePicture(src);
  const timer = window.setTimeout(() => img.removeAttribute("src"), 20000);
  try {
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) throw new Error();
    return img;
  } catch {
    throw new Error(ui("图片未能加载，请检查文件内容或图片访问权限"));
  } finally {
    window.clearTimeout(timer);
  }
}

const draw = async (img: HTMLImageElement, type: "image/png" | "image/jpeg", ratio: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(ui("浏览器当前无法处理这张图片"));
  try {
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.94));
    if (!blob) throw new Error(ui("图片分辨率过高，请先缩小尺寸"));
    return blob;
  } finally {
    canvas.width = canvas.height = 1;
  }
};

export async function readPicture(file: File): Promise<Picture> {
  if (file.size > 20 * MIB) throw new Error(ui("图片不能超过 20 MB"));
  const type = await formatOf(file);
  const data = file.slice(0, file.size, type);
  const url = URL.createObjectURL(data);
  try {
    const img = await load(url);
    const width = img.naturalWidth, height = img.naturalHeight;
    const size = pictureSize(width, height);
    if (file.size <= MAX_INLINE && ["image/png", "image/jpeg", "image/gif"].includes(type)) {
      return { ...size, src: await asData(data) };
    }
    if (type === "image/gif") throw new Error(ui("此动图过大，请改为附件以保留动画"));
    // WebP 和 BMP 转为兼容 Excel 的 PNG。大文件按比例压缩，保留透明背景。
    let scale = Math.min(1, 4096 / Math.max(width, height));
    while (scale * Math.max(width, height) >= 1) {
      const blob = await draw(img, type === "image/jpeg" ? type : "image/png", scale);
      if (blob.size <= MAX_INLINE) return { ...size, src: await asData(blob), compressed: scale < 1 || type === "image/jpeg" };
      scale *= 0.75;
    }
    throw new Error(ui("图片过大，请改为附件"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function requireSource(src: string) {
  if (!imageSource(src)) throw new Error(ui("图片格式或地址无效"));
}

async function png(src: string) {
  requireSource(src);
  if (embeddedFormat(src) === "png") return (await fetch(src)).blob();
  const img = await load(src);
  if (img.naturalHeight * img.naturalWidth > 24_000_000) throw new Error(ui("图片分辨率过高，请下载原图"));
  return draw(img, "image/png", 1);
}

export async function copyPicture(ctl: WorkbookController, src: string, report: Report = toast) {
  if (!canCreateImage(ctl)) return report(ui("表格创建者已关闭复制或下载权限"), "error");
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return report(ui("当前环境不支持写入图片剪贴板"), "info");
  try {
    const item = new ClipboardItem({ "image/png": png(src).then((data) => {
      if (!canCreateImage(ctl)) throw new Error(ui("复制或下载权限已更改"));
      return data;
    }) });
    await navigator.clipboard.write([item]);
    report(ui("已复制图片"));
  } catch (error) {
    report(error instanceof Error && !(error instanceof DOMException) ? error.message : ui("无法复制图片，请检查剪贴板权限"), "error");
  }
}

export async function downloadPicture(ctl: WorkbookController, src: string, report: Report = toast) {
  if (!canExport(ctl)) return report(ui("表格创建者已关闭下载权限"), "error");
  try {
    requireSource(src);
    const type = embeddedFormat(src);
    const anchor = document.createElement("a");
    anchor.download = ui("图片.{0}", (type ?? "png"));
    if (type) anchor.href = src;
    else {
      // 外部地址只另存经校验的位图，不能直接作为页面链接。
      const blob = await png(src);
      if (!canExport(ctl)) throw new Error(ui("下载权限已更改"));
      const url = URL.createObjectURL(blob);
      anchor.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    anchor.click();
  } catch (error) {
    report(error instanceof Error ? error.message : ui("无法下载图片"), "error");
  }
}
