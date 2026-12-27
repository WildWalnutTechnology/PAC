import { ui } from "./i18n";
import { parseRef, refName } from "../shared/formula.js";
import { imageAt } from "./formulaFeedback";
import { imageSource } from "../shared/imageSource.js";
import { resolvePicture } from "./SheetPicture";
import type { SheetLayout } from "./layout";
import { outputRange } from "./printLayout";
import { paintOutput, type CondStyles } from "./render";
import type { Chart, Rect } from "./types";

// 对整张表裁掉数据外的空白，单格或明确选区直接沿用原范围。
export function imageArea(layout: SheetLayout, selection?: Rect, chart?: Chart) {
  // 单独导出图表时不读取覆盖范围内的单元格或图片。
  if (chart) return { b: null, x: chart.x, y: chart.y, w: chart.w, h: chart.h, charts: [chart], pictures: [] };
  const b = outputRange(layout, selection);
  if (!selection) {
    let c0 = b.c1, r0 = b.r1;
    const include = (c: number, r: number) => {
      c0 = Math.min(c, c0);
      r0 = Math.min(r, r0);
    };
    for (const map of [layout.values, layout.sheet.styles]) for (const ref of Object.keys(map)) {
      const cell = parseRef(ref);
      include(cell.col, cell.row);
    }
    for (const m of layout.merges) include(m.c0, m.r0);
    for (const obj of [...layout.sheet.images, ...layout.sheet.charts]) {
      include(layout.cols.indexAt(obj.x), layout.rows.indexAt(obj.y));
    }
    b.c0 = c0;
    b.r0 = r0;
  }
  const x = layout.cols.pos(b.c0), y = layout.rows.pos(b.r0);
  const w = layout.cols.pos(b.c1 + 1) - x, h = layout.rows.pos(b.r1 + 1) - y;
  const inArea = (obj: { x: number; y: number; w: number; h: number }) =>
    obj.x < x + w && obj.x + obj.w > x && obj.y < y + h && obj.y + obj.h > y;
  return { b, x, y, w, h, charts: layout.sheet.charts.filter(inArea), pictures: layout.sheet.images.filter(inArea) };
}

type Area = ReturnType<typeof imageArea>;

export function imageSize(area: Pick<Area, "w" | "h">, background: boolean) {
  const { w, h } = area;
  if (!w || !h) throw new Error(ui("当前范围没有可见单元格"));
  const margin = background ? 32 : 0;
  const width = w + 2 * margin, height = h + 2 * margin;
  // 每次只需一张画布。长表适当降低分辨率，不让浏览器静默返回空白图片。
  const scale = Math.min(2, 16384 / Math.max(width, height), Math.sqrt(24000000 / (width * height)));
  if (scale < 0.5 || !Number.isFinite(scale)) throw new Error(ui("图片过大，请选择较小的区域后复制为图片，或使用分页打印"));
  return { width: Math.ceil(width * scale), height: Math.ceil(height * scale), scale, margin };
}

async function decode(src: string, signal: AbortSignal) {
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  const stop = () => img.removeAttribute("src");
  signal.throwIfAborted();
  signal.addEventListener("abort", stop);
  try {
    const local = src.startsWith("blob:") ? src : await resolvePicture(src);
    signal.throwIfAborted();
    img.src = local;
    await img.decode();
    signal.throwIfAborted();
    return img;
  } catch {
    throw new Error(ui("图片未能加载，请检查源图片或跨域访问权限"));
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

async function chartImage(chart: Chart, node: Element, scale: number, signal: AbortSignal) {
  const svg = node.querySelector("svg")?.cloneNode(true) as SVGSVGElement | undefined;
  if (!svg) throw new Error(ui("无法加载图表"));
  svg.setAttribute("width", String(Math.ceil(chart.w * scale)));
  svg.setAttribute("height", String(Math.ceil(chart.h * scale)));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
  try {
    return await decode(url, signal);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function renderImage(
  layout: SheetLayout, area: Area, styles: CondStyles, background: boolean, chartContainer: HTMLElement, signal: AbortSignal,
) {
  const { width, height, margin, scale } = imageSize(area, background);
  const { b, x, y, w, h } = area;
  const sources = new Set(area.pictures.map((img) => img.src));
  const cols = b ? [...layout.cols.visibleIn(b.c0, b.c1)] : [];
  if (b) for (const r of layout.rows.visibleIn(b.r0, b.r1)) for (const c of cols) {
    const merge = layout.mergeAt(c, r);
    const ref = merge ? refName(merge.c0, merge.r0) : refName(c, r);
    const src = layout.sheet.styles[ref]?.img || imageAt(layout.values, ref)?.src;
    if (src) sources.add(src);
  }
  const images = new Map<string, HTMLImageElement>();
  const pending = [...sources];
  const load = async () => {
    while (pending.length) {
      const src = pending.pop()!;
      if (!imageSource(src)) throw new Error(ui("图片格式或地址无效，无法导出"));
      images.set(src, await decode(src, signal));
    }
  };
  await Promise.all([document.fonts.ready, ...Array.from({ length: Math.min(6, pending.length) }, load)]);
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(ui("无法创建图片，请缩小选区再试"));
  try {
    ctx.scale(scale, scale);
    ctx.fillStyle = background ? "#e8f0ff" : "#ffffff";
    ctx.fillRect(0, 0, width / scale, height / scale);
    ctx.translate(margin, margin);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    if (b) paintOutput(ctx, layout, b, styles, images);
    for (const [i, chart] of area.charts.entries()) {
      const img = await chartImage(chart, chartContainer.children[i], scale, signal);
      ctx.drawImage(img, chart.x - x, chart.y - y, chart.w, chart.h);
    }
    for (const picture of area.pictures) {
      ctx.drawImage(images.get(picture.src)!, picture.x - x, picture.y - y, picture.w, picture.h);
    }
    signal.throwIfAborted();
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => out ? resolve(out) : reject(new Error(ui("生成图片失败，请缩小选区后再试"))), "image/png");
    });
    return { blob, width, height };
  } finally {
    canvas.width = canvas.height = 0;
  }
}
