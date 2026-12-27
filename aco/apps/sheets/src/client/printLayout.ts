import { ui } from "./i18n";
// 页面的尺寸按 CSS 像素计算。预览和打印共用分段结果，生成第 N 页无需遍历前 N-1 页的单元格。
import { clipRange } from "./clipboard";
import type { Axis, SheetLayout } from "./layout";
import type { Rect } from "./types";

export const papers = { A4: [210, 297], A3: [297, 420], A5: [148, 210], Letter: [215.9, 279.4] };
export type PrintSettings = {
  paper: keyof typeof papers;
  landscape: boolean;
  margin: number;
  scale: "fit" | number;
  grid: boolean;
  title: boolean;
  pageNumber: boolean;
  repeat: boolean;
};

export function outputRange(layout: SheetLayout, selection?: Rect) {
  const { sheet, values } = layout;
  const bounds = clipRange(sheet, values, selection ?? { c0: 0, r0: 0, c1: sheet.cols - 1, r1: sheet.rows - 1 });
  if (selection) return bounds;
  for (const obj of [...sheet.images, ...sheet.charts]) {
    bounds.c1 = Math.max(bounds.c1, layout.cols.indexAt(obj.x + obj.w, true));
    bounds.r1 = Math.max(bounds.r1, layout.rows.indexAt(obj.y + obj.h, true));
  }
  return bounds;
}

export type Band = { first: number; last: number; size: number; count: number };

function bands(axis: Axis, start: number, end: number, limit: number, reserved: number, spans: [number, number][]) {
  const parts: Band[] = [];
  const visible = [...axis.visibleIn(start, end)];
  let i = 0;
  while (i < visible.length) {
    const first = visible[i];
    const available = limit - (i ? reserved : 0);
    let j = i + 1;
    const top = axis.pos(first);
    while (j < visible.length && axis.pos(visible[j] + 1) - top <= available + 1e-6) j++;
    // 如果完整的合并单元格能在下一页放下，尽量不在中间分页。
    if (j < visible.length) {
      const split = visible[j];
      let stop = split;
      for (const [a, b] of spans) {
        if (a > first && a < split && b >= split && axis.pos(b + 1) - axis.pos(a) <= limit - reserved) stop = Math.min(a, stop);
      }
      while (j > i + 1 && visible[j - 1] >= stop) j--;
    }
    const last = visible[j - 1];
    parts.push({ first, last, size: axis.pos(last + 1) - top, count: j - i });
    i = j;
  }
  return parts;
}

export function planPrint(layout: SheetLayout, range: Rect, settings: PrintSettings) {
  const dims = papers[settings.paper];
  const mm = 96 / 25.4;
  const width = Math.floor(dims[settings.landscape ? 1 : 0] * mm);
  const height = Math.floor(dims[settings.landscape ? 0 : 1] * mm);
  const margin = Math.round(settings.margin * mm);
  const innerWidth = width - 2 * margin;
  const innerHeight = height - 2 * margin - (settings.title ? 36 : 0) - (settings.pageNumber ? 26 : 0);
  const { rows, cols } = layout;
  const { r0, r1, c0, c1 } = range;
  const dataWidth = cols.pos(c1 + 1) - cols.pos(c0);
  const wanted = settings.scale === "fit" ? Math.min(1, Math.max(0.25, innerWidth / (dataWidth || 1))) : settings.scale;
  // 单格超过纸张宽高时缩小到能容纳该格，避免剪掉大行/列。
  let scale = wanted;
  for (const c of cols.visibleIn(c0, c1)) scale = Math.min(scale, innerWidth / cols.size(c));
  for (const r of rows.visibleIn(r0, r1)) scale = Math.min(scale, innerHeight / rows.size(r));
  const headerEnd = Math.min(layout.sheet.frozen.rows, r1 + 1);
  const headerSize = rows.pos(headerEnd) - rows.pos(r0);
  const header = settings.repeat && headerSize > 0 && headerSize * scale < innerHeight / 2
    ? { first: r0, last: headerEnd - 1, size: headerSize, count: [...rows.visibleIn(r0, headerEnd - 1)].length }
    : null;
  const within = layout.merges.filter((b) => b.c0 <= c1 && b.c1 >= c0 && b.r0 <= r1 && b.r1 >= r0);
  const across = bands(cols, c0, c1, innerWidth / scale, 0, within.filter((b) => b.c1 > b.c0).map((b) => [b.c0, b.c1]));
  const down = bands(rows, r0, r1, innerHeight / scale, header?.size ?? 0, within.filter((b) => b.r1 > b.r0).map((b) => [b.r0, b.r1]));
  return {
    width, height, margin, scale, settings, count: across.length * down.length, header,
    page(index: number) {
      const col = across[index % across.length];
      const row = down[Math.floor(index / across.length)];
      return { col, row, repeat: header && row.first > header.last ? header : null };
    },
  };
}

export type PrintPlan = ReturnType<typeof planPrint>;

// 输出 0 起始页码。先验证范围与页数，再创建数组，防止输入极大页码导致长时间占用主线程。
export function pageIndices(input: string, count: number, limit: number) {
  if (!count) return { error: ui("范围内没有可见单元格") };
  const result = new Set<number>();
  for (const part of input.trim() ? input.split(/[,，]/) : [`1-${count}`]) {
    const m = /^\s*(\d+)\s*(?:[-–]\s*(\d+)\s*)?$/.exec(part);
    const first = Number(m?.[1]);
    const last = Number(m?.[2] ?? first);
    if (!m || first < 1 || first > last || last > count) return { error: ui("请输入 1 至 {0} 之间的页码", count) };
    for (let i = first; i <= last; i++) {
      result.add(i - 1);
      if (result.size > limit) return { error: ui("请按每次最多 {0} 页分批打印", limit) };
    }
  }
  return { pages: [...result].sort((a, b) => a - b) };
}
