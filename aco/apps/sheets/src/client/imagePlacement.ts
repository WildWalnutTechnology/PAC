import { ui } from "./i18n";
import { parseRef, refName } from "../shared/formula.js";
import { embeddedSize, fitImage, imageSource, pictureSize, validImageSize } from "../shared/imageSource.js";
import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT, uid, validationAt } from "../shared/model.js";
import { checkProtection, editsPivotResult } from "../shared/protection.js";
import type { Ctx } from "./commands";
import { getVisitor } from "./Mention";
import type { Picture } from "./imageFiles";
import type { Img, Op } from "./types";

export type GridPoint = { c: number; r: number };
export type ImagePlan = {
  ref: string;
  point: GridPoint;
  picture: Picture;
  originId?: string;
  blocked?: string;
  occupied?: string;
};

export function imageCell(ctx: Ctx, point: GridPoint): GridPoint {
  const m = ctx.layout.mergeAt(point.c, point.r);
  return m ? { c: m.c0, r: m.r0 } : point;
}

function blockedCell(ctx: Ctx, point: GridPoint, insert: boolean) {
  const { layout, sheet, ctl } = ctx;
  const { c, r } = point;
  const ref = refName(c, r);
  const op = { type: "setCells", cells: { [ref]: null } };
  try { checkProtection(ctl.doc, sheet, op, getVisitor()); }
  catch { return ui("此处受保护"); }
  if (editsPivotResult(sheet, op)) return ui("透视表结果");
  if (layout.cols.size(c) <= 0 || layout.rows.size(r) <= 0) return ui("所在行列已隐藏");
  if (!insert) return;
  if (layout.values[ref] != null && sheet.cells[ref] == null) return ui("数组公式的结果");
  if (layout.sparkAt.has(ref)) return ui("已有迷你图");
  const rule = validationAt(sheet, c, r)?.rule;
  if (rule?.kind === "checkbox" || rule?.kind === "list") return ui("已有复选框或下拉列表");
}

export function prepareCellPicture(ctx: Ctx, target: GridPoint, picture: Picture, originId?: string): ImagePlan {
  const point = imageCell(ctx, target);
  const ref = refName(point.c, point.r);
  const style = ctx.sheet.styles[ref];
  const blocked = !imageSource(picture.src) || !validImageSize(picture) ? ui("图片不可用") : blockedCell(ctx, point, true);
  const occupied = style?.files?.length ? ui("已有附件") : style?.img ? ui("已有图片")
    : ctx.sheet.cells[ref] != null || style?.link || style?.remind ? ui("已有内容") : undefined;
  return { ref, point, picture, originId, blocked, occupied };
}

export function toCellPlans(ctx: Ctx, items: Img[]) {
  const { cols, rows } = ctx.layout;
  const targets = new Set<string>();
  return items.map((item) => {
    const point = { c: cols.indexAt(item.x), r: rows.indexAt(item.y) };
    const plan = prepareCellPicture(ctx, point, item, item.id);
    if (item.x < 0 || item.y < 0 || item.x >= cols.total || item.y >= rows.total) plan.blocked = ui("超出表格范围");
    if (!plan.blocked && targets.has(plan.ref)) plan.blocked = ui("与其他图片位置重叠");
    if (!plan.blocked) targets.add(plan.ref);
    return plan;
  });
}

export function cellImageRefs(ctx: Ctx, all: boolean) {
  const result: string[] = [];
  for (const [ref, style] of Object.entries(ctx.sheet.styles)) {
    if (!style.img) continue;
    if (!all) {
      const { col: c, row: r } = parseRef(ref);
      if (!ctx.sel.ranges.some((b) => c >= b.c0 && c <= b.c1 && r >= b.r0 && r <= b.r1)) continue;
    }
    result.push(ref);
  }
  return result;
}

export function floatingPlans(ctx: Ctx, refs: string[]) {
  return refs.map((ref): ImagePlan => {
    const { col: c, row: r } = parseRef(ref);
    const { img: src, imgSize } = ctx.sheet.styles[ref];
    const rect = ctx.layout.cellRect(c, r);
    const original = validImageSize(imgSize) ? null : embeddedSize(src);
    const size = imgSize && validImageSize(imgSize) ? imgSize : original ? pictureSize(original.w, original.h)
      : { w: Math.max(1, rect.w - 6), h: Math.max(1, rect.h - 6) };
    const blocked = !imageSource(src) ? ui("图片不可用") : blockedCell(ctx, { c, r }, false);
    return { ref, point: { c, r }, picture: { src: src!, w: size.w, h: size.h }, blocked };
  });
}

export function floatingImage(ctx: Ctx, point: GridPoint, picture: Picture): Img {
  const { x, y, w, h } = ctx.layout.cellRect(point.c, point.r);
  return { id: uid("i"), src: picture.src, x: x + Math.min(4, w / 4), y: y + Math.min(4, h / 4), w: picture.w, h: picture.h };
}

// 统一计算所有落点后才调整行高和列宽，防止前一张图片撑大的格子改变后面图片的归属。
export function placeInCells(ctx: Ctx, plans: ImagePlan[]): Op[] {
  const { sheet, layout } = ctx;
  const ops: Op[] = [];
  const cells: Record<string, null> = {};
  const styles: Record<string, unknown> = {};
  const rows = new Map<number, number>();
  const cols = new Map<number, number>();
  for (const { point: { c, r }, picture } of plans) {
    if (layout.mergeAt(c, r) || sheet.colWidths[c] != null) continue;
    const fit = fitImage(picture);
    if (fit.w > DEFAULT_COL_WIDTH) cols.set(c, Math.max(cols.get(c) ?? 0, fit.w));
  }
  for (const { ref, picture, point: { c, r }, originId } of plans) {
    if (originId) ops.push({ type: "image", sheet: sheet.id, action: "remove", id: originId });
    cells[ref] = null;
    styles[ref] = { img: picture.src, imgSize: { w: picture.w, h: picture.h }, files: null, link: null, runs: null, remind: null };
    if (sheet.rowHeights[r] != null) continue;
    const m = layout.mergeAt(c, r);
    const rect = layout.cellRect(c, r);
    const fit = fitImage(picture, cols.get(c) ?? rect.w);
    const extra = fit.h - rect.h;
    if (extra > 0) rows.set(r, Math.max(rows.get(r) ?? DEFAULT_ROW_HEIGHT, m ? layout.rows.size(r) + extra : fit.h));
  }
  ops.push({ type: "setCells", sheet: sheet.id, cells, styles });
  for (const [axis, sizes] of [["col", cols], ["row", rows]] as const) {
    const groups = new Map<number, number[]>();
    for (const [index, size] of sizes) {
      const group = groups.get(size) ?? [];
      group.push(index);
      groups.set(size, group);
    }
    for (const [size, indices] of groups) ops.push({ type: "resize", sheet: sheet.id, axis, indices, size });
  }
  return ops;
}

export function placeAsFloating(ctx: Ctx, plans: ImagePlan[]) {
  const styles: Record<string, unknown> = {};
  const images = plans.map(({ ref, point, picture }) => {
    styles[ref] = { img: null };
    return floatingImage(ctx, point, picture);
  });
  const ops: Op[] = [
    { type: "setCells", sheet: ctx.sheet.id, cells: {}, styles },
    ...images.map((item) => ({ type: "image", sheet: ctx.sheet.id, action: "add", item })),
  ];
  return { images, ops };
}
