import { ui, presenceName } from "./i18n";
// 画布绘制：飞书表格的视觉——浅灰表头、淡网格线、蓝色选区与填充柄、冻结线、
// 下拉标签、复选框、数据条、评论角标、筛选按钮、协作者选区。

import { indexToCol, isError, isFormulaCell, refName } from "../shared/formula.js";
import { LIGHT, colors, readableOn } from "./theme";
import { formulaIssues, formulaLinks, imageAt } from "./formulaFeedback";
import { fileColor, fileTags } from "./attachmentLayout";
import { embeddedFormat } from "../shared/imageSource.js";
import { resolvePicture } from "./SheetPicture";
import { checkboxState, checkValidation, listIndex, validationAt } from "../shared/model.js";
import { paintSparkline } from "./sparkline";
import { conditionIcon } from "../shared/condition.js";
import { COL_HEADER_H, DEFAULT_FS, REMINDER_PADDING, REMINDER_WIDTH, ROW_HEADER_W, SheetLayout, fitLabel, fontOf, ptToPx, reminderLines, wrapLines } from "./layout";
import type { DuplicatePreview, Presence, Rect, Selection, Style, Validation, Value } from "./types";

export const C = { ...LIGHT };
const GREEN_RE = /^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?([eE][-+]?\d+)?$/;

export type CondStyle = Partial<Style> & { bar?: { from: number; to: number; color: string; solid?: boolean; only?: boolean }; icon?: { set: string; idx: number; only?: boolean } };
export type CondStyles = (ref: string) => CondStyle | undefined;

export type View = {
  layout: SheetLayout;
  zoom: number;
  scrollX: number; // 未冻结区域滚动了多少（表内坐标）
  scrollY: number;
  width: number;
  height: number;
  selection: Selection;
  condStyles: CondStyles;
  highlights: { rect: Rect; color: string; outline?: boolean }[];
  copyRange: Rect | null;
  dash: number;
  presence: Presence[];
  findMatches: { c: number; r: number }[];
  findCurrent: { c: number; r: number } | null;
  hover: { c: number; r: number } | null;
  editing: { c: number; r: number } | null;
  fillPreview: Rect | null;
  movePreview: Rect | null;
  showFillHandle: boolean;
  showDateButton?: boolean;
  dropTarget?: { axis: "row" | "col"; index: number } | null;
  /** 受保护区域的显示标记 */
  locked?: Rect[];
  duplicates?: DuplicatePreview | null;
  /** 高亮所在行列：十字高亮颜色 */
  crosshair?: string | null;
  /** 导出时只画可见数据，图片已加载完毕。 */
  outputImages?: ReadonlyMap<string, HTMLImageElement>;
};

export function frozenSize(l: SheetLayout) {
  return { fw: l.cols.pos(l.sheet.frozen.cols), fh: l.rows.pos(l.sheet.frozen.rows) };
}

/** 表内 x -> 画布 x */
export function screenX(v: View, x: number) {
  const { fw } = frozenSize(v.layout);
  if (x <= fw) return ROW_HEADER_W + x * v.zoom;
  return ROW_HEADER_W + (fw + Math.max(0, x - fw - v.scrollX)) * v.zoom;
}
export function screenY(v: View, y: number) {
  const { fh } = frozenSize(v.layout);
  if (y <= fh) return COL_HEADER_H + y * v.zoom;
  return COL_HEADER_H + (fh + Math.max(0, y - fh - v.scrollY)) * v.zoom;
}
/** 不做「滚出冻结区就贴边」处理的版本，用来判断是否可见 */
function rawX(v: View, x: number) {
  const { fw } = frozenSize(v.layout);
  return x < fw ? ROW_HEADER_W + x * v.zoom : ROW_HEADER_W + (x - v.scrollX) * v.zoom;
}
function rawY(v: View, y: number) {
  const { fh } = frozenSize(v.layout);
  return y < fh ? COL_HEADER_H + y * v.zoom : COL_HEADER_H + (y - v.scrollY) * v.zoom;
}

/** 画布坐标 -> 单元格 */
export function hitCell(v: View, sx: number, sy: number) {
  const { fw, fh } = frozenSize(v.layout);
  let x = (sx - ROW_HEADER_W) / v.zoom;
  let y = (sy - COL_HEADER_H) / v.zoom;
  if (x >= fw) x += v.scrollX;
  if (y >= fh) y += v.scrollY;
  return { c: v.layout.cols.indexAt(x), r: v.layout.rows.indexAt(y), x, y };
}

/** 区域在画布上的矩形（跨冻结线时分别映射两端）。 */
export function screenRect(v: View, b: Rect) {
  const l = v.layout;
  const { fw, fh } = frozenSize(l);
  const x0c = l.cols.pos(b.c0);
  const x1c = l.cols.pos(b.c1 + 1);
  const y0c = l.rows.pos(b.r0);
  const y1c = l.rows.pos(b.r1 + 1);
  const mapX = (x: number, end: boolean) => {
    if (x < fw || (end && x <= fw)) return ROW_HEADER_W + x * v.zoom;
    const s = ROW_HEADER_W + (x - v.scrollX) * v.zoom;
    return Math.max(s, ROW_HEADER_W + fw * v.zoom);
  };
  const mapY = (y: number, end: boolean) => {
    if (y < fh || (end && y <= fh)) return COL_HEADER_H + y * v.zoom;
    const s = COL_HEADER_H + (y - v.scrollY) * v.zoom;
    return Math.max(s, COL_HEADER_H + fh * v.zoom);
  };
  const x = mapX(x0c, false);
  const y = mapY(y0c, false);
  return { x, y, w: mapX(x1c, true) - x, h: mapY(y1c, true) - y };
}

function lineDash(ctx: CanvasRenderingContext2D, s: string, z: number) {
  if (s === "dashed") ctx.setLineDash([4 * z, 2 * z]);
  else if (s === "dotted") ctx.setLineDash([1 * z, 1.5 * z]);
  else ctx.setLineDash([]);
}
function lineWidth(s: string) {
  return s === "thick" ? 3 : s === "medium" ? 2 : 1;
}

function isNumberish(v: Value) {
  return typeof v === "number";
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ------------------------------------------------------------ 单个区域（冻结拆成最多四块）

type Pane = { c0: number; c1: number; r0: number; r1: number; clip: { x: number; y: number; w: number; h: number } };

function panes(v: View): Pane[] {
  const l = v.layout;
  const fc = l.sheet.frozen.cols;
  const fr = l.sheet.frozen.rows;
  const { fw, fh } = frozenSize(l);
  const gx = ROW_HEADER_W + fw * v.zoom;
  const gy = COL_HEADER_H + fh * v.zoom;
  const visW = (v.width - gx) / v.zoom;
  const visH = (v.height - gy) / v.zoom;
  const cStart = l.cols.indexAt(fw + v.scrollX);
  const cEnd = l.cols.indexAt(fw + v.scrollX + visW);
  const rStart = l.rows.indexAt(fh + v.scrollY);
  const rEnd = l.rows.indexAt(fh + v.scrollY + visH);
  const out: Pane[] = [];
  const frozenEndCol = Math.min(fc - 1, l.cols.indexAt((v.width - ROW_HEADER_W) / v.zoom));
  const frozenEndRow = Math.min(fr - 1, l.rows.indexAt((v.height - COL_HEADER_H) / v.zoom));
  const main = { x: gx, y: gy, w: v.width - gx, h: v.height - gy };
  if (visW > 0 && visH > 0) out.push({ c0: Math.max(fc, cStart), c1: cEnd, r0: Math.max(fr, rStart), r1: rEnd, clip: main });
  if (fr > 0 && visW > 0) out.push({ c0: Math.max(fc, cStart), c1: cEnd, r0: 0, r1: frozenEndRow, clip: { x: gx, y: COL_HEADER_H, w: v.width - gx, h: fh * v.zoom } });
  if (fc > 0 && visH > 0) out.push({ c0: 0, c1: frozenEndCol, r0: Math.max(fr, rStart), r1: rEnd, clip: { x: ROW_HEADER_W, y: gy, w: fw * v.zoom, h: v.height - gy } });
  if (fr > 0 && fc > 0) out.push({ c0: 0, c1: frozenEndCol, r0: 0, r1: frozenEndRow, clip: { x: ROW_HEADER_W, y: COL_HEADER_H, w: fw * v.zoom, h: fh * v.zoom } });
  return out;
}

function paintPane(ctx: CanvasRenderingContext2D, v: View, p: Pane) {
  const l = v.layout;
  const s = l.sheet;
  const z = v.zoom;
  ctx.save();
  ctx.beginPath();
  ctx.rect(p.clip.x, p.clip.y, p.clip.w, p.clip.h);
  ctx.clip();
  ctx.fillStyle = C.surface;
  ctx.fillRect(p.clip.x, p.clip.y, p.clip.w, p.clip.h);

  // 冻结线既是固定区的末端，也是滚动区的起点。一个分区的两端必须用同一个滚动偏移。
  const dx = !v.outputImages && p.c0 < s.frozen.cols ? 0 : v.scrollX;
  const dy = !v.outputImages && p.r0 < s.frozen.rows ? 0 : v.scrollY;
  const X = (c: number) => ROW_HEADER_W + (l.cols.pos(c) - dx) * z;
  const Y = (r: number) => COL_HEADER_H + (l.rows.pos(r) - dy) * z;
  const rows = [...l.rows.visibleIn(p.r0, p.r1)];
  const cols = [...l.cols.visibleIn(p.c0, p.c1)];

  // 网格线
  if (s.gridlines !== false) {
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const c of [p.c0, ...cols.map((col) => col + 1)]) {
      const x = Math.round(X(c)) - 0.5;
      ctx.moveTo(x, Y(p.r0));
      ctx.lineTo(x, Y(p.r1 + 1));
    }
    for (const r of [p.r0, ...rows.map((row) => row + 1)]) {
      const y = Math.round(Y(r)) - 0.5;
      ctx.moveTo(X(p.c0), y);
      ctx.lineTo(X(p.c1 + 1), y);
    }
    ctx.stroke();
  }

  const drawnMerges = new Set<string>();
  const cellsToText: { c: number; r: number; rect: { x: number; y: number; w: number; h: number }; merged: boolean }[] = [];

  // 背景（含合并单元格：盖住内部网格线）
  for (const r of rows) {
    for (const c of cols) {
      const m = l.mergeAt(c, r);
      let rect;
      let ac = c;
      let ar = r;
      if (m) {
        const key = `${m.c0},${m.r0}`;
        if (drawnMerges.has(key)) continue;
        drawnMerges.add(key);
        ac = m.c0;
        ar = m.r0;
        rect = { x: X(m.c0), y: Y(m.r0), w: X(m.c1 + 1) - X(m.c0), h: Y(m.r1 + 1) - Y(m.r0) };
      } else rect = { x: X(c), y: Y(r), w: X(c + 1) - X(c), h: Y(r + 1) - Y(r) };
      const ref = refName(ac, ar);
      const st = s.styles[ref];
      const cs = v.condStyles(ref);
      const bg = cs?.bg ?? st?.bg;
      if (bg) {
        ctx.fillStyle = bg;
        ctx.fillRect(rect.x, rect.y, rect.w - 1, rect.h - 1);
        if (!m) {
          // 同色相邻填充之间不显示网格线（与飞书一致）
          ctx.fillRect(rect.x - 1, rect.y, 1, rect.h - 1);
        }
      } else if (m) {
        ctx.fillStyle = C.surface;
        ctx.fillRect(rect.x, rect.y, rect.w - 1, rect.h - 1);
      }
      if (cs?.bar) {
        const pad = 2 * z;
        const bw = rect.w - pad * 2 - 1;
        const x0 = rect.x + pad + bw * Math.min(cs.bar.from, cs.bar.to);
        const x1 = rect.x + pad + bw * Math.max(cs.bar.from, cs.bar.to);
        if (cs.bar.solid) ctx.fillStyle = cs.bar.color + "b3";
        else {
          const neg = cs.bar.to < cs.bar.from;
          const grad = ctx.createLinearGradient(neg ? x1 : x0, 0, neg ? x0 : x1, 0);
          grad.addColorStop(0, cs.bar.color + "cc");
          grad.addColorStop(1, cs.bar.color + "33");
          ctx.fillStyle = grad;
        }
        ctx.fillRect(x0, rect.y + pad + 1, Math.max(1, x1 - x0), rect.h - pad * 2 - 2);
      }
      cellsToText.push({ c: ac, r: ar, rect, merged: !!m });
    }
  }

  if (v.duplicates) {
    const { bounds: range, rows: duplicateRows } = v.duplicates;
    const left = Math.max(p.c0, range.c0), right = Math.min(p.c1, range.c1);
    ctx.fillStyle = "rgba(245,74,69,.18)";
    if (left <= right) for (const r of rows) {
      if (duplicateRows.has(r)) ctx.fillRect(X(left), Y(r), X(right + 1) - X(left), Y(r + 1) - Y(r));
    }
  }

  // 查找结果按行列排序，只画当前区域内的命中。
  let lo = 0;
  let hi = v.findMatches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (v.findMatches[mid].r < p.r0) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < v.findMatches.length; i++) {
    const hit = v.findMatches[i];
    if (hit.r > p.r1) break;
    if (hit.c < p.c0 || hit.c > p.c1 || !l.rows.visible(hit.r) || !l.cols.visible(hit.c)) continue;
    const isCur = v.findCurrent && v.findCurrent.c === hit.c && v.findCurrent.r === hit.r;
    ctx.fillStyle = isCur ? "rgba(255,198,10,0.75)" : "rgba(255,198,10,0.32)";
    const rc = l.cellRect(hit.c, hit.r);
    ctx.fillRect(X(hit.c), Y(hit.r), rc.w * z - 1, rc.h * z - 1);
  }

  // 文字（向左多看几列，处理从左边溢出进来的文字）
  const extraLeft: typeof cellsToText = [];
  for (const r of rows) {
    for (let c = v.outputImages ? p.c0 : Math.max(s.frozen.cols, p.c0 - 12); c < p.c0; c++) {
      if (!l.cols.visible(c) || l.mergeAt(c, r)) continue;
      if (l.isEmpty(c, r)) continue;
      extraLeft.push({ c, r, rect: { x: X(c), y: Y(r), w: X(c + 1) - X(c), h: Y(r + 1) - Y(r) }, merged: false });
    }
  }
  for (const cell of [...extraLeft, ...cellsToText]) paintCellContent(ctx, v, cell, p);

  // 边框
  for (const r of rows) {
    for (const c of cols) {
      const st = s.styles[refName(c, r)];
      if (!st || !(st.bt || st.bb || st.bl || st.br)) continue;
      const x0 = Math.round(X(c)) - 0.5;
      const x1 = Math.round(X(c + 1)) - 0.5;
      const y0 = Math.round(Y(r)) - 0.5;
      const y1 = Math.round(Y(r + 1)) - 0.5;
      const side = (ln: { c: string; s: string } | undefined, ax: number, ay: number, bx: number, by: number) => {
        if (!ln) return;
        ctx.strokeStyle = ln.c || C.text;
        ctx.lineWidth = lineWidth(ln.s);
        lineDash(ctx, ln.s, z);
        ctx.beginPath();
        if (ln.s === "double") {
          const horiz = ay === by;
          ctx.lineWidth = 1;
          ctx.moveTo(ax - (horiz ? 0 : 1), ay - (horiz ? 1 : 0));
          ctx.lineTo(bx - (horiz ? 0 : 1), by - (horiz ? 1 : 0));
          ctx.moveTo(ax + (horiz ? 0 : 1), ay + (horiz ? 1 : 0));
          ctx.lineTo(bx + (horiz ? 0 : 1), by + (horiz ? 1 : 0));
        } else {
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
        }
        ctx.stroke();
      };
      // 格子之间的分界线与网格线在同一像素上，相邻格子的上下/左右边框会重合成一条
      side(st.bt, x0 - 0.5, y0, x1 + 0.5, y0);
      side(st.bb, x0 - 0.5, y1, x1 + 0.5, y1);
      side(st.bl, x0, y0 - 0.5, x0, y1 + 0.5);
      side(st.br, x1, y0 - 0.5, x1, y1 + 0.5);
    }
  }
  ctx.setLineDash([]);

  // 保护标记仅控制灰色斜线。实际编辑权限由工作表和身份共同决定。
  for (const pr of v.locked ?? []) {
    if (pr.c1 < p.c0 || pr.c0 > p.c1 || pr.r1 < p.r0 || pr.r0 > p.r1) continue;
    const rr = { x: X(Math.max(pr.c0, p.c0)), y: Y(Math.max(pr.r0, p.r0)) };
    const w = X(Math.min(pr.c1, p.c1) + 1) - rr.x;
    const h = Y(Math.min(pr.r1, p.r1) + 1) - rr.y;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rr.x, rr.y, w, h);
    ctx.clip();
    ctx.strokeStyle = "rgba(143,149,158,0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let d = -h; d < w; d += 8) {
      ctx.moveTo(rr.x + d, rr.y + h);
      ctx.lineTo(rr.x + d + h, rr.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  const fb = l.filterBounds;
  if (!v.outputImages && fb && fb.c1 >= p.c0 && fb.c0 <= p.c1 && fb.r1 >= p.r0 && fb.r0 <= p.r1) {
    const left = Math.round(X(fb.c0)) + 0.5;
    const top = Math.round(Y(fb.r0)) + 0.5;
    ctx.strokeStyle = C.blue;
    ctx.lineWidth = 1;
    ctx.strokeRect(left, top, Math.round(X(fb.c1 + 1)) - left - 0.5, Math.round(Y(fb.r1 + 1)) - top - 0.5);
    if (fb.r0 >= p.r0 && fb.r0 <= p.r1 && l.rows.visible(fb.r0)) {
      for (let c = Math.max(fb.c0, p.c0); c <= Math.min(fb.c1, p.c1); c++) {
        const b = filterButtonRect(v, c, fb.r0);
        if (b.w < 6) continue;
        const active = !!l.filter?.criteria[c];
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.scale(b.w / 16, b.h / 16);
        ctx.fillStyle = C.surface;
        roundRect(ctx, 0, 0, 16, 16, 3);
        ctx.fill();
        ctx.fillStyle = C.blue;
        if (active) {
          ctx.beginPath();
          ctx.moveTo(2.5, 3);
          ctx.lineTo(13.5, 3);
          ctx.lineTo(9.5, 8);
          ctx.lineTo(9.5, 13);
          ctx.lineTo(6.5, 11.5);
          ctx.lineTo(6.5, 8);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillRect(3, 4, 10, 1.5);
          ctx.fillRect(4.5, 7.5, 7, 1.5);
          ctx.fillRect(6, 11, 4, 1.5);
        }
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

export function filterButtonRect(v: View, c: number, r: number) {
  const l = v.layout;
  const x1 = rawX(v, l.cols.pos(c)) + l.cols.size(c) * v.zoom;
  const y1 = rawY(v, l.rows.pos(r)) + l.rows.size(r) * v.zoom;
  const size = Math.max(0, Math.min(16 * v.zoom, l.rows.size(r) * v.zoom - 4, l.cols.size(c) * v.zoom - 4));
  return { x: Math.round(x1 - size - 3), y: Math.round(y1 - size - 3), w: size, h: size };
}

export function dropdownRect(v: View, rect: { x: number; y: number; w: number; h: number }) {
  const size = 16 * v.zoom;
  return { x: rect.x + rect.w - size - 4, y: rect.y + (rect.h - size) / 2, w: size, h: size };
}

export function contentRect(v: View, c: number, r: number, rect: { x: number; y: number; w: number; h: number }) {
  const { filterBounds: fb, pivotHeaders } = v.layout;
  const header = !v.outputImages && ((fb && fb.r0 === r && c >= fb.c0 && c <= fb.c1) ||
    (pivotHeaders.size && pivotHeaders.has(refName(c, r))));
  return header ? { ...rect, w: Math.max(1, rect.w - filterButtonRect(v, c, r).w - 3) } : rect;
}

/** 单元格里的文字保持可见。较高的行把附件放到下方，普通行左右并排。 */
export function cellFiles(ctx: CanvasRenderingContext2D, v: View, ref: string, rect: { x: number; y: number; w: number; h: number }) {
  const style = v.layout.sheet.styles[ref];
  const text = v.layout.text(ref).replace(/[\r\n]+/g, " ");
  const z = v.zoom;
  const font = fontOf({ ...style, ...v.condStyles(ref) }, z);
  let area = rect;
  let label = "";
  let y = rect.y + rect.h / 2;
  if (text && rect.w > 52 * z) {
    ctx.save();
    ctx.font = font;
    const stacked = rect.h >= 44 * z;
    const width = stacked ? rect.w : Math.min(rect.w * 0.47, ctx.measureText(text).width + 7 * z);
    label = fitLabel(ctx, text, width - 6 * z);
    if (stacked) {
      area = { ...rect, y: rect.y + rect.h - 24 * z, h: 24 * z };
      y -= 12 * z;
    } else if (label) {
      area = { ...rect, x: rect.x + width, w: rect.w - width };
    }
    ctx.restore();
  }
  const tags = fileTags(ctx, style.files!, area, z);
  return { tags, label, y, font };
}

function paintCellContent(ctx: CanvasRenderingContext2D, v: View, cell: { c: number; r: number; rect: { x: number; y: number; w: number; h: number }; merged: boolean }, p: Pane) {
  const l = v.layout;
  const s = l.sheet;
  const z = v.zoom;
  const { c, r } = cell;
  let rect = contentRect(v, c, r, cell.rect);
  const filterHeader = rect !== cell.rect;
  const ref = refName(c, r);
  if (v.editing && v.editing.c === c && v.editing.r === r) return;
  const value = l.values[ref] ?? null;
  const st = s.styles[ref] ?? {};
  const cs = v.condStyles(ref);
  const comment = s.comments[ref];
  const val = validationAt(s, c, r) as Validation | null;

  // 评论角标
  if (!v.outputImages && comment && !comment.resolved) {
    ctx.fillStyle = C.comment;
    ctx.beginPath();
    ctx.moveTo(rect.x + rect.w - 1 - 7 * z, rect.y);
    ctx.lineTo(rect.x + rect.w - 1, rect.y);
    ctx.lineTo(rect.x + rect.w - 1, rect.y + 7 * z);
    ctx.closePath();
    ctx.fill();
  }

  // 无效数据在右上角提示。有评论时错开到左上角，避免两个角标相互遮盖。
  const list = val?.rule.kind === "list" ? val.rule : null;
  const labels = list && value != null && value !== ""
    ? list.multiple ? String(value).split(",").map((x) => x.trim()).filter(Boolean) : [String(value)]
    : [];
  const invalid = val && !checkValidation(val.rule, value);
  if (!v.outputImages && (invalid || (isError(value) && formulaIssues.get(l.values)?.has(ref)))) {
    ctx.fillStyle = "#f54a45";
    ctx.beginPath();
    const left = comment && !comment.resolved;
    const x = left ? rect.x : rect.x + rect.w - 1;
    ctx.moveTo(x, rect.y);
    ctx.lineTo(x + (left ? 7 : -7) * z, rect.y);
    ctx.lineTo(x, rect.y + 7 * z);
    ctx.closePath();
    ctx.fill();
  }

  // 绿标：以文本形式存储的数字
  const rawCell = s.cells[ref];
  if (!invalid && !v.outputImages && val?.rule.kind !== "list" && val?.rule.kind !== "checkbox" && typeof rawCell === "string" && GREEN_RE.test(rawCell.trim()) && rawCell.replace(/\D/g, "").length <= 15) {
    ctx.fillStyle = "#2ea121";
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x + 6 * z, rect.y);
    ctx.lineTo(rect.x, rect.y + 6 * z);
    ctx.closePath();
    ctx.fill();
  }

if (Array.isArray(st.files) && st.files.length) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w - 1, rect.h - 1);
    ctx.clip();
    const attachments = cellFiles(ctx, v, ref, rect);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    if (attachments.label) {
      ctx.font = attachments.font;
      ctx.fillStyle = st.link ? C.link : cs?.fc ?? l.cellDisplay(ref).color ?? st.fc ?? C.text;
      ctx.fillText(attachments.label, rect.x + 3 * z, attachments.y + 0.5);
    }
    ctx.font = fontOf({ fs: 9 }, z);
    ctx.lineWidth = 1;
    for (const { file, label, x, y, w, h } of attachments.tags) {
      const cy = y + h / 2;
      roundRect(ctx, x, y, w, h, 4 * z);
      ctx.fillStyle = C.headerBg;
      ctx.fill();
      ctx.strokeStyle = C.headerLine;
      ctx.stroke();
      if (file) {
        ctx.save();
        ctx.translate(x + 5 * z, cy);
        ctx.scale(z, Math.min(z, h / 14));
        ctx.fillStyle = fileColor(file);
        ctx.beginPath();
        ctx.moveTo(0, -6);
        ctx.lineTo(6, -6);
        ctx.lineTo(9, -3);
        ctx.lineTo(9, 6);
        ctx.lineTo(0, 6);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,.65)";
        ctx.fillRect(6, -6, 3, 3);
        ctx.fillStyle = "#fff";
        ctx.fillRect(2, -1, 5, 1);
        ctx.fillRect(2, 1.5, 4, 1);
        ctx.restore();
      }
      ctx.textAlign = file ? "left" : "center";
      ctx.fillStyle = file ? C.text : C.textSub;
      ctx.fillText(label, x + (file ? 18 * z : w / 2), cy + 0.5);
    }
    ctx.restore();
    return;
  }

  // 复选框
  if (val?.rule.kind === "checkbox" && !invalid) {
    const size = 14 * z;
    const x = rect.x + (rect.w - size) / 2;
    const y = rect.y + (rect.h - size) / 2;
    const on = checkboxState(value);
    const color = cs?.fc ?? st.fc;
    roundRect(ctx, x + 0.5, y + 0.5, size - 1, size - 1, 3 * z);
    ctx.fillStyle = on ? color ?? C.blue : C.surface;
    ctx.fill();
    ctx.strokeStyle = color ?? (on ? C.blue : C.checkboxBorder);
    ctx.lineWidth = 1;
    ctx.stroke();
    if (on) {
      ctx.strokeStyle = color ? readableOn(color) ?? "#fff" : "#fff";
      ctx.lineWidth = 1.6 * z;
      ctx.beginPath();
      ctx.moveTo(x + size * 0.24, y + size * 0.52);
      ctx.lineTo(x + size * 0.43, y + size * 0.7);
      ctx.lineTo(x + size * 0.77, y + size * 0.32);
      ctx.stroke();
    }
    return;
  }

  // 下拉列表的箭头按验证规则显示，区域与命中测试一致。
  if (!v.outputImages && val?.rule.kind === "list" && !val.rule.hideArrow) {
    const d = dropdownRect(v, rect);
    ctx.fillStyle = isActive(v, c, r) ? C.headerBg : "transparent";
    roundRect(ctx, d.x, d.y, d.w, d.h, 3);
    ctx.fill();
    ctx.strokeStyle = C.textSub;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(d.x + d.w * 0.3, d.y + d.h * 0.42);
    ctx.lineTo(d.x + d.w * 0.5, d.y + d.h * 0.62);
    ctx.lineTo(d.x + d.w * 0.7, d.y + d.h * 0.42);
    ctx.stroke();
  }

  // 多选时为剩余项数留出宽度，避免标签伸入箭头下方。
  if (list && labels.length && !(l.showFormulas && isFormulaCell(rawCell, st))) {
    const left = rect.x + 4 * z;
    const right = rect.x + rect.w - (list.hideArrow || v.outputImages ? 4 * z : 22 * z);
    const chipH = Math.min(rect.h - 4 * z, 18 * z);
    if (right <= left || chipH <= 0) return;
    const cy = rect.y + rect.h / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, rect.y, right - left, rect.h - 1);
    ctx.clip();
    ctx.font = fontOf({ fs: st.fs ?? DEFAULT_FS, ff: st.ff }, z);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const gap = 4 * z;
    const options = listIndex(list.options);
    let x = left;
    for (const [i, item] of labels.entries()) {
      const opt = options.get(item);
      const bg = opt && !list.noColor ? opt.color || "#f0f1f2" : null;
      const pad = bg ? 5 * z : 0;
      const more = labels.length - i - 1;
      const reserve = more ? ctx.measureText(`+${more}`).width + gap : 0;
      const label = fitLabel(ctx, item, right - x - 2 * pad - reserve);
      if (!label || (i > 0 && label !== item)) {
        ctx.fillStyle = C.textSub;
        ctx.fillText(`+${more + 1}`, x, cy + 0.5);
        break;
      }
      const w = ctx.measureText(label).width + 2 * pad;
      if (bg) {
        roundRect(ctx, x, cy - chipH / 2, w, chipH, chipH / 2);
        ctx.fillStyle = bg;
        ctx.fill();
      }
      ctx.fillStyle = bg ? readableOn(bg) ?? C.chipText : st.fc ?? C.text;
      ctx.fillText(label, x + pad, cy + 0.5);
      x += w + gap;
    }
    ctx.restore();
    return;
  }

  // 迷你图
  const spark = l.sparkAt.get(ref);
  if (spark) {
    paintSparkline(ctx, l, v.zoom, rect, spark);
    return;
  }

  // 日期提醒：右侧小闹钟
  const remind = st.remind;
  if (v.showDateButton && v.selection.active.c === c && v.selection.active.r === r &&
      val?.rule.kind === "date" && val.rule.picker !== false && !remind) {
    rect = { ...rect, w: Math.max(1, rect.w - 22) };
  }
  if (remind) {
    const bx = rect.x + rect.w - 14 * z;
    const by = rect.y + rect.h / 2;
    ctx.save();
    ctx.strokeStyle = remind.on && !remind.sentAt ? C.blue : C.textSub;
    ctx.lineWidth = 1.2 * z;
    ctx.beginPath();
    ctx.arc(bx, by, 4.5 * z, 0, Math.PI * 2);
    ctx.moveTo(bx, by - 2.5 * z);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + 2 * z, by + 1 * z);
    ctx.stroke();
    ctx.restore();
    rect = { ...rect, w: Math.max(1, rect.w - REMINDER_WIDTH * z) };
  }

  // 插入的图片等比缩放。IMAGE 还可填满、按原尺寸或指定宽高绘制。
  const fnImg = imageAt(l.values, ref);
  if (st.img || fnImg) {
    const src = (st.img ?? fnImg?.src)!;
    const img = v.outputImages ? v.outputImages.get(src) : loadImage(src);
    if (img && img.naturalWidth) {
      const pad = 3 * z;
      const bw = rect.w - pad * 2 - 1;
      const bh = rect.h - pad * 2 - 1;
      if (bw <= 0 || bh <= 0) return;
      const k = Math.min(bw / img.naturalWidth, bh / img.naturalHeight);
      const mode = st.img ? 1 : fnImg?.mode;
      const w = mode === 2 ? bw : mode === 4 ? fnImg!.w! * z : img.naturalWidth * (mode === 3 ? z : k);
      const h = mode === 2 ? bh : mode === 4 ? fnImg!.h! * z : img.naturalHeight * (mode === 3 ? z : k);
      const ha0 = st.ha ?? "center";
      const x = ha0 === "left" ? rect.x + pad : ha0 === "right" ? rect.x + rect.w - pad - 1 - w : rect.x + (rect.w - 1 - w) / 2;
      const y = st.va === "top" ? rect.y + pad : st.va === "bottom" ? rect.y + rect.h - pad - 1 - h : rect.y + (rect.h - 1 - h) / 2;
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x + pad, rect.y + pad, bw, bh);
      ctx.clip();
      ctx.drawImage(img, x, y, w, h);
      ctx.restore();
    } else if (!v.outputImages && img?.complete && rect.w > 16 * z && rect.h > 12 * z) {
      ctx.save();
      ctx.font = fontOf({ fs: 9 }, z);
      ctx.fillStyle = C.textSub;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(fitLabel(ctx, ui("图片不可用"), rect.w - 6 * z), rect.x + rect.w / 2, rect.y + rect.h / 2);
      ctx.restore();
    }
    return;
  }

  // 旋转、竖排文字
  if ((st.rot || st.vt) && value !== null && value !== "") {
    paintRotated(ctx, v, rect, l.cellDisplay(ref, value).text, { ...st, ...(cs ?? {}) }, value);
    return;
  }

  // 单元格内局部格式（富文本）
  if (st.runs?.length && typeof value === "string" && typeof s.cells[ref] === "string") {
    paintRich(ctx, v, rect, value, { ...st, ...(cs ?? {}) }, st.runs, cell.merged, c, r, p);
    return;
  }

  // 图标集
  let iconPad = 0;
  if (cs?.icon) {
    const { glyph, color } = conditionIcon(cs.icon.set, cs.icon.idx, C.blue);
    ctx.save();
    ctx.font = `${12 * z}px ${"PingFang SC, -apple-system, sans-serif"}`;
    ctx.fillStyle = color;
    ctx.textBaseline = "middle";
    ctx.fillText(glyph, rect.x + 4 * z, rect.y + rect.h / 2);
    ctx.restore();
    iconPad = 16 * z;
    if (cs.icon.only) return;
  }
  if (cs?.bar?.only) return;
  const disp = l.cellDisplay(ref, value);
  const text = disp.text;
  if (!text) return;
  const err = isError(value);
  const fs = st.fs ?? DEFAULT_FS;
  const style = { ...st, ...(cs ?? {}) };
  ctx.font = fontOf(style, z);
  const bgNow = cs?.bg ?? st.bg;
  const linked = st.link || formulaLinks.get(l.values)?.has(ref);
  const color = linked ? C.link : cs?.fc ?? disp.color ?? st.fc ?? (bgNow && C.surface !== LIGHT.surface ? readableOn(bgNow) ?? C.text : C.text);
  let ha = st.ha ?? (err || typeof value === "boolean" ? "center" : isNumberish(value) ? "right" : "left");
  const va = st.va ?? "middle";
  const wrap = st.wrap ?? "overflow";
  const pad = (remind ? REMINDER_PADDING : 3) * z;
  const lineH = ptToPx(fs) * 1.45 * z;
  const innerW = rect.w - pad * 2 - 1;

  let lines: string[];
  let clipX = rect.x;
  let clipW = rect.w - 1;
  if (wrap === "wrap") lines = wrapLines(ctx, text, innerW);
  else {
    const split = remind && wrap === "overflow" && !cell.merged && rect.h >= lineH * 2
      ? reminderLines(ctx, text, innerW) : undefined;
    lines = split ?? text.split("\n");
    const tw = Math.max(...lines.map((t) => ctx.measureText(t).width));
    if (tw > innerW) {
      if (isNumberish(value) && !cell.merged) {
        // 数字放不下显示 ###
        const hw = ctx.measureText("#").width;
        lines = ["#".repeat(Math.max(1, Math.floor(innerW / hw)))];
        ha = "center";
      } else if (wrap === "overflow" && !cell.merged && !filterHeader) {
        // 溢出到旁边的空格子
        let right = rect.x + rect.w;
        let left = rect.x;
        const need = tw + pad * 2;
        if (ha === "left" || ha === "center") {
          let cc = c + 1;
          const lim = ha === "center" ? (need - rect.w) / 2 : need - rect.w;
          while (right - (rect.x + rect.w) < lim && cc < l.sheet.cols && l.isEmpty(cc, r) && !l.mergeAt(cc, r)) {
            right += l.cols.size(cc) * z;
            cc++;
          }
        }
        if (ha === "right" || ha === "center") {
          let cc = c - 1;
          const lim = ha === "center" ? (need - rect.w) / 2 : need - rect.w;
          while (rect.x - left < lim && cc >= 0 && l.isEmpty(cc, r) && !l.mergeAt(cc, r)) {
            left -= l.cols.size(cc) * z;
            cc--;
          }
        }
        clipX = left;
        clipW = right - left - 1;
      }
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(Math.max(clipX, p.clip.x - 2000), rect.y, clipW, rect.h - 1);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  const totalH = lines.length * lineH;
  let y0: number;
  if (va === "top") y0 = rect.y + pad + lineH / 2;
  else if (va === "bottom") y0 = rect.y + rect.h - pad - totalH + lineH / 2 - 1;
  else y0 = rect.y + (rect.h - totalH) / 2 + lineH / 2;
  const centerX = clipX !== rect.x || clipW !== rect.w - 1 ? clipX + clipW / 2 : rect.x + rect.w / 2;
  const rightX = clipX !== rect.x && ha === "right" ? rect.x + rect.w - pad - 1 : rect.x + rect.w - pad - 1;
  lines.forEach((line, i) => {
    const w = ctx.measureText(line).width;
    let x = rect.x + pad + iconPad;
    if (ha === "center") x = (ha === "center" && clipW > rect.w ? centerX : rect.x + rect.w / 2) - w / 2;
    else if (ha === "right") x = rightX - w;
    const y = y0 + i * lineH;
    ctx.fillText(line, x, y + 0.5);
    if (style.u || linked) {
      ctx.fillRect(x, y + lineH * 0.32, w, Math.max(1, z));
    }
    if (style.s) ctx.fillRect(x, y, w, Math.max(1, z));
  });
  ctx.restore();
}

function isActive(v: View, c: number, r: number) {
  return v.selection.active.c === c && v.selection.active.r === r;
}

// ------------------------------------------------------------ 表头

function paintHeaders(ctx: CanvasRenderingContext2D, v: View) {
  const l = v.layout;
  const z = v.zoom;
  const { fw, fh } = frozenSize(l);
  const sel = v.selection;
  // 只查询屏幕上可见的表头，整列选中时不逐帧展开十万行。
  const headerSelection = (i: number, col: boolean) => {
    let selected: boolean | undefined;
    for (const b of sel.ranges) {
      if (col ? i < b.c0 || i > b.c1 : i < b.r0 || i > b.r1) continue;
      if (col ? b.r0 === 0 && b.r1 >= l.sheet.rows - 1 : b.c0 === 0 && b.c1 >= l.sheet.cols - 1) return true;
      selected = false;
    }
    return selected;
  };
  ctx.font = `${12}px ${"PingFang SC, -apple-system, 'Helvetica Neue', Arial, sans-serif"}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";

  // 列表头
  ctx.save();
  ctx.beginPath();
  ctx.rect(ROW_HEADER_W, 0, v.width - ROW_HEADER_W, COL_HEADER_H);
  ctx.clip();
  ctx.fillStyle = C.headerBg;
  ctx.fillRect(ROW_HEADER_W, 0, v.width, COL_HEADER_H);
  const colRanges: [number, number, boolean][] = [];
  if (l.sheet.frozen.cols) colRanges.push([0, Math.min(l.sheet.frozen.cols - 1, l.cols.indexAt((v.width - ROW_HEADER_W) / z)), true]);
  colRanges.push([Math.max(l.sheet.frozen.cols, l.cols.indexAt(fw + v.scrollX)), l.cols.indexAt(fw + v.scrollX + (v.width - ROW_HEADER_W) / z), false]);
  for (const [a, b, frozen] of colRanges) {
    ctx.save();
    ctx.beginPath();
    if (frozen) ctx.rect(ROW_HEADER_W, 0, fw * z, COL_HEADER_H);
    else ctx.rect(ROW_HEADER_W + fw * z, 0, v.width, COL_HEADER_H);
    ctx.clip();
    for (const c of l.cols.visibleIn(a, b)) {
      const x = rawX(v, l.cols.pos(c));
      const w = l.cols.size(c) * z;
      const s = headerSelection(c, true);
      if (s !== undefined) {
        ctx.fillStyle = s ? C.headerFullBg : C.headerSelBg;
        ctx.fillRect(x, 0, w, COL_HEADER_H);
        ctx.fillStyle = C.blue;
        ctx.fillRect(x, COL_HEADER_H - 2, w, 2);
      }
      ctx.fillStyle = s !== undefined ? C.blue : C.textSub;
      ctx.fillText(indexToCol(c), x + w / 2, COL_HEADER_H / 2 + 0.5);
      ctx.fillStyle = C.headerLine;
      ctx.fillRect(Math.round(x + w) - 1, 0, 1, COL_HEADER_H);
      // 隐藏列的标记
      if (c + 1 < l.sheet.cols && !l.cols.visible(c + 1)) drawHiddenMark(ctx, x + w, COL_HEADER_H / 2, "col");
    }
    ctx.restore();
  }
  ctx.fillStyle = C.headerLine;
  ctx.fillRect(ROW_HEADER_W, COL_HEADER_H - 1, v.width, 1);
  ctx.restore();

  // 行表头
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, COL_HEADER_H, ROW_HEADER_W, v.height - COL_HEADER_H);
  ctx.clip();
  ctx.fillStyle = C.headerBg;
  ctx.fillRect(0, COL_HEADER_H, ROW_HEADER_W, v.height);
  const rowRanges: [number, number, boolean][] = [];
  if (l.sheet.frozen.rows) rowRanges.push([0, Math.min(l.sheet.frozen.rows - 1, l.rows.indexAt((v.height - COL_HEADER_H) / z)), true]);
  rowRanges.push([Math.max(l.sheet.frozen.rows, l.rows.indexAt(fh + v.scrollY)), l.rows.indexAt(fh + v.scrollY + (v.height - COL_HEADER_H) / z), false]);
  for (const [a, b, frozen] of rowRanges) {
    ctx.save();
    ctx.beginPath();
    if (frozen) ctx.rect(0, COL_HEADER_H, ROW_HEADER_W, fh * z);
    else ctx.rect(0, COL_HEADER_H + fh * z, ROW_HEADER_W, v.height);
    ctx.clip();
    for (const r of l.rows.visibleIn(a, b)) {
      const y = rawY(v, l.rows.pos(r));
      const h = l.rows.size(r) * z;
      const s = headerSelection(r, false);
      if (s !== undefined) {
        ctx.fillStyle = s ? C.headerFullBg : C.headerSelBg;
        ctx.fillRect(0, y, ROW_HEADER_W, h);
        ctx.fillStyle = C.blue;
        ctx.fillRect(ROW_HEADER_W - 2, y, 2, h);
      }
      ctx.fillStyle = s !== undefined ? C.blue : l.filterHidden.size && isFilterRow(l, r) ? C.blue : C.textSub;
      ctx.fillText(String(r + 1), ROW_HEADER_W / 2, y + h / 2 + 0.5, ROW_HEADER_W - 5);
      ctx.fillStyle = C.headerLine;
      ctx.fillRect(0, Math.round(y + h) - 1, ROW_HEADER_W, 1);
      if (r + 1 < l.sheet.rows && !l.rows.visible(r + 1) && !l.filterHidden.has(r + 1)) drawHiddenMark(ctx, ROW_HEADER_W / 2, y + h, "row");
    }
    ctx.restore();
  }
  ctx.fillStyle = C.headerLine;
  ctx.fillRect(ROW_HEADER_W - 1, COL_HEADER_H, 1, v.height);
  ctx.restore();

  // 左上角
  ctx.fillStyle = C.headerBg;
  ctx.fillRect(0, 0, ROW_HEADER_W, COL_HEADER_H);
  ctx.fillStyle = C.headerLine;
  ctx.fillRect(ROW_HEADER_W - 1, 0, 1, COL_HEADER_H);
  ctx.fillRect(0, COL_HEADER_H - 1, ROW_HEADER_W, 1);
  ctx.fillStyle = C.freeze;
  ctx.beginPath();
  ctx.moveTo(ROW_HEADER_W - 5, COL_HEADER_H - 12);
  ctx.lineTo(ROW_HEADER_W - 5, COL_HEADER_H - 5);
  ctx.lineTo(ROW_HEADER_W - 12, COL_HEADER_H - 5);
  ctx.closePath();
  ctx.fill();
  ctx.textAlign = "start";
}

function isFilterRow(l: SheetLayout, r: number) {
  const b = l.filterBounds;
  return !!b && r > b.r0 && r <= b.r1;
}

function drawHiddenMark(ctx: CanvasRenderingContext2D, x: number, y: number, axis: "row" | "col") {
  ctx.save();
  ctx.fillStyle = C.textSub;
  ctx.beginPath();
  if (axis === "col") {
    ctx.moveTo(x - 1, y - 3);
    ctx.lineTo(x - 4, y);
    ctx.lineTo(x - 1, y + 3);
    ctx.moveTo(x + 1, y - 3);
    ctx.lineTo(x + 4, y);
    ctx.lineTo(x + 1, y + 3);
  } else {
    ctx.moveTo(x - 3, y - 1);
    ctx.lineTo(x, y - 4);
    ctx.lineTo(x + 3, y - 1);
    ctx.moveTo(x - 3, y + 1);
    ctx.lineTo(x, y + 4);
    ctx.lineTo(x + 3, y + 1);
  }
  ctx.fill();
  ctx.restore();
}

// ------------------------------------------------------------ 选区与其他覆盖层

function clipGrid(ctx: CanvasRenderingContext2D, v: View) {
  ctx.beginPath();
  ctx.rect(ROW_HEADER_W, COL_HEADER_H, v.width - ROW_HEADER_W, v.height - COL_HEADER_H);
  ctx.clip();
}

function paintSelection(ctx: CanvasRenderingContext2D, v: View) {
  const l = v.layout;
  const sel = v.selection;
  ctx.save();
  clipGrid(ctx, v);
  const activeRect = screenRect(v, l.expand({ c0: sel.active.c, r0: sel.active.r, c1: sel.active.c, r1: sel.active.r }));
  ctx.fillStyle = C.selFill;
  for (const b of sel.ranges) {
    const rr = screenRect(v, l.expand(b));
    if (rr.w <= 0 || rr.h <= 0) continue;
    ctx.beginPath();
    ctx.rect(rr.x, rr.y, rr.w, rr.h);
    if (sel.active.c >= b.c0 && sel.active.c <= b.c1 && sel.active.r >= b.r0 && sel.active.r <= b.r1) {
      ctx.rect(activeRect.x + activeRect.w, activeRect.y, -activeRect.w, activeRect.h);
    }
    ctx.fill("evenodd");
  }
  const primary = sel.ranges[sel.ranges.length - 1];
  const pr = primary && screenRect(v, l.expand(primary));
  if (pr && pr.w > 0 && pr.h > 0) {
    ctx.strokeStyle = C.blue;
    ctx.lineWidth = 2;
    ctx.strokeRect(Math.round(pr.x) + 1, Math.round(pr.y) + 1, Math.max(0, Math.round(pr.w) - 2), Math.max(0, Math.round(pr.h) - 2));
    if ((primary.c0 !== primary.c1 || primary.r0 !== primary.r1) && activeRect.w > 1 && activeRect.h > 1) {
      ctx.lineWidth = 1;
      ctx.strokeRect(activeRect.x + 0.5, activeRect.y + 0.5, activeRect.w - 2, activeRect.h - 2);
    }
    if (v.showFillHandle && !v.editing) {
      ctx.fillStyle = C.surface;
      ctx.fillRect(pr.x + pr.w - 5, pr.y + pr.h - 5, 8, 8);
      ctx.fillStyle = C.blue;
      ctx.fillRect(pr.x + pr.w - 4, pr.y + pr.h - 4, 6, 6);
    }
  }
  if (v.fillPreview) {
    const fr = screenRect(v, v.fillPreview);
    ctx.strokeStyle = "#8f959e";
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.strokeRect(fr.x + 0.5, fr.y + 0.5, fr.w - 1, fr.h - 1);
    ctx.setLineDash([]);
  }
  if (v.movePreview) {
    const fr = screenRect(v, v.movePreview);
    ctx.strokeStyle = C.blue;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 2;
    ctx.strokeRect(fr.x, fr.y, fr.w - 1, fr.h - 1);
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function paintOverlays(ctx: CanvasRenderingContext2D, v: View) {
  const l = v.layout;
  ctx.save();
  clipGrid(ctx, v);
  // 编辑公式时被引用的区域
  for (const h of v.highlights) {
    const rr = screenRect(v, h.rect);
    if (rr.w <= 0 || rr.h <= 0) continue;
    if (!h.outline) {
      ctx.fillStyle = h.color + "1f";
      ctx.fillRect(rr.x, rr.y, rr.w, rr.h);
    }
    ctx.strokeStyle = h.color;
    ctx.lineWidth = h.outline ? 1 : 2;
    ctx.setLineDash(h.outline ? [4, 3] : []);
    const inset = h.outline ? 0.5 : 0;
    ctx.strokeRect(rr.x + inset, rr.y + inset, rr.w - 1, rr.h - 1);
    if (h.outline) ctx.setLineDash([]);
  }
  // 协作者的选区
  for (const p of v.presence) {
    if (!p.sel || p.sheet !== l.sheet.id) continue;
    const rr = screenRect(v, p.sel);
    if (rr.w <= 0 || rr.h <= 0) continue;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(rr.x, rr.y, rr.w - 1, rr.h - 1);
    ctx.font = "11px PingFang SC, -apple-system, sans-serif";
    const name = presenceName(p);
    const tw = ctx.measureText(name).width + 8;
    ctx.fillStyle = p.color;
    ctx.fillRect(rr.x - 1, rr.y - 15, tw, 15);
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "middle";
    ctx.fillText(name, rr.x + 3, rr.y - 7);
  }
  // 复制后的蚂蚁线
  const rr = v.copyRange && screenRect(v, v.copyRange);
  if (rr && rr.w > 2 && rr.h > 2) {
    ctx.strokeStyle = C.blue;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.lineDashOffset = -v.dash;
    ctx.strokeRect(rr.x + 1, rr.y + 1, rr.w - 3, rr.h - 3);
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function paintFreezeLines(ctx: CanvasRenderingContext2D, v: View) {
  const l = v.layout;
  const { fw, fh } = frozenSize(l);
  ctx.fillStyle = C.freeze;
  if (l.sheet.frozen.cols) ctx.fillRect(ROW_HEADER_W + fw * v.zoom - 1, 0, 2, v.height);
  if (l.sheet.frozen.rows) ctx.fillRect(0, COL_HEADER_H + fh * v.zoom - 1, v.width, 2);
}

function paintDropTarget(ctx: CanvasRenderingContext2D, v: View) {
  const t = v.dropTarget;
  if (!t) return;
  const l = v.layout;
  ctx.fillStyle = C.blue;
  if (t.axis === "col") {
    const x = screenX(v, l.cols.pos(t.index));
    ctx.fillRect(x - 1, 0, 3, v.height);
  } else {
    const y = screenY(v, l.rows.pos(t.index));
    ctx.fillRect(0, y - 1, v.width, 3);
  }
}

export function paint(ctx: CanvasRenderingContext2D, v: View) {
  Object.assign(C, colors());
  ctx.clearRect(0, 0, v.width, v.height);
  for (const p of panes(v)) paintPane(ctx, v, p);
  if (v.crosshair) {
    const l = v.layout;
    const a = v.selection.active;
    const p = v.selection.ranges[v.selection.ranges.length - 1] ?? { c0: a.c, r0: a.r, c1: a.c, r1: a.r };
    ctx.save();
    clipGrid(ctx, v);
    ctx.fillStyle = v.crosshair;
    ctx.globalAlpha = 0.16;
    const rowR = screenRect(v, { c0: 0, r0: p.r0, c1: l.sheet.cols - 1, r1: p.r1 });
    const colR = screenRect(v, { c0: p.c0, r0: 0, c1: p.c1, r1: l.sheet.rows - 1 });
    ctx.fillRect(rowR.x, rowR.y, rowR.w, rowR.h);
    ctx.fillRect(colR.x, colR.y, colR.w, colR.h);
    ctx.restore();
  }
  paintOverlays(ctx, v);
  paintSelection(ctx, v);
  paintHeaders(ctx, v);
  paintFreezeLines(ctx, v);
  paintDropTarget(ctx, v);
}


// ------------------------------------------------------------ 图片缓存（加载完成后通知重画）

const images = new Map<string, HTMLImageElement>();
const imageListeners = new Set<() => void>();
export function onImageLoad(fn: () => void) {
  imageListeners.add(fn);
  return () => {
    imageListeners.delete(fn);
    if (!imageListeners.size) images.clear();
  };
}
function loadImage(src: string) {
  let img = images.get(src);
  if (!img) {
    img = new Image();
    img.onload = img.onerror = () => imageListeners.forEach((f) => f());
    img.referrerPolicy = "no-referrer";
    images.set(src, img);
    if (embeddedFormat(src)) img.src = src;
    else {
      const target = img;
      const set = (value: string) => { if (images.get(src) === target) target.src = value; };
      void resolvePicture(src).then(set, () => set("data:,"));
    }
  }
  return img.src && img.complete ? img : null;
}

// ------------------------------------------------------------ 旋转/竖排

function paintRotated(ctx: CanvasRenderingContext2D, v: View, rect: { x: number; y: number; w: number; h: number }, text: string, st: Style, value: Value) {
  const z = v.zoom;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w - 1, rect.h - 1);
  ctx.clip();
  ctx.font = fontOf(st, z);
  ctx.fillStyle = st.fc ?? C.text;
  ctx.textBaseline = "middle";
  const fs = ptToPx(st.fs ?? DEFAULT_FS) * z;
  if (st.vt) {
    // 竖排：一个字一行，整体居中
    const chars = [...text];
    const lineH = fs * 1.2;
    const total = chars.length * lineH;
    const va = st.va ?? "middle";
    let y = va === "top" ? rect.y + 4 * z + lineH / 2 : va === "bottom" ? rect.y + rect.h - 4 * z - total + lineH / 2 : rect.y + (rect.h - total) / 2 + lineH / 2;
    ctx.textAlign = "center";
    const x = st.ha === "left" ? rect.x + fs / 2 + 4 * z : st.ha === "right" ? rect.x + rect.w - fs / 2 - 4 * z : rect.x + rect.w / 2;
    for (const ch of chars) {
      ctx.fillText(ch, x, y);
      y += lineH;
    }
  } else {
    const ang = (-(st.rot ?? 0) * Math.PI) / 180;
    const w = ctx.measureText(text).width;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    ctx.translate(cx, cy);
    ctx.rotate(ang);
    ctx.textAlign = "center";
    ctx.fillText(text, 0, 0);
    if (st.u) ctx.fillRect(-w / 2, fs * 0.55, w, Math.max(1, z));
    if (st.s) ctx.fillRect(-w / 2, 0, w, Math.max(1, z));
  }
  ctx.restore();
  void value;
}

// ------------------------------------------------------------ 富文本

type Run = { start: number; end: number; b?: boolean; i?: boolean; u?: boolean; s?: boolean; fc?: string };

function paintRich(ctx: CanvasRenderingContext2D, v: View, rect: { x: number; y: number; w: number; h: number }, text: string, st: Style, runs: Run[], merged: boolean, c: number, r: number, p: Pane) {
  const z = v.zoom;
  const pad = 3 * z;
  const lineH = ptToPx(st.fs ?? DEFAULT_FS) * 1.45 * z;
  const chars = [...text];
  // 每个字的样式
  const styleOf = (k: number) => {
    let out: Run | null = null;
    for (const run of runs) if (k >= run.start && k < run.end) out = { ...(out ?? {}), ...run } as Run;
    return out;
  };
  type Piece = { t: string; font: string; color: string; u: boolean; s: boolean; w: number };
  const lines: Piece[][] = [[]];
  const width: number[] = [0];
  const maxW = rect.w - pad * 2 - 1;
  const wrap = st.wrap === "wrap";
  let k = 0;
  for (const ch of chars) {
    const run = styleOf(k);
    k += ch.length > 1 ? 2 : 1;
    if (ch === "\n") {
      lines.push([]);
      width.push(0);
      continue;
    }
    const font = fontOf({ ...st, b: run?.b ?? st.b, i: run?.i ?? st.i }, z);
    ctx.font = font;
    const w = ctx.measureText(ch).width;
    if (wrap && width[width.length - 1] + w > maxW && lines[lines.length - 1].length) {
      lines.push([]);
      width.push(0);
    }
    const line = lines[lines.length - 1];
    const color = run?.fc ?? st.fc ?? C.text;
    const last = line[line.length - 1];
    const u = !!(run?.u ?? st.u);
    const s = !!(run?.s ?? st.s);
    if (last && last.font === font && last.color === color && last.u === u && last.s === s) {
      last.t += ch;
      last.w += w;
    } else line.push({ t: ch, font, color, u, s, w });
    width[width.length - 1] += w;
  }
  const ha = st.ha ?? "left";
  const va = st.va ?? "middle";
  const total = lines.length * lineH;
  let y = va === "top" ? rect.y + pad + lineH / 2 : va === "bottom" ? rect.y + rect.h - pad - total + lineH / 2 - 1 : rect.y + (rect.h - total) / 2 + lineH / 2;
  // 不换行时可以溢出到右边的空格子
  let clipW = rect.w - 1;
  if (!wrap && !merged && ha === "left") {
    const need = Math.max(...width) + pad * 2;
    let cc = c + 1;
    while (clipW < need && cc < v.layout.sheet.cols && v.layout.isEmpty(cc, r) && !v.layout.mergeAt(cc, r)) {
      clipW += v.layout.cols.size(cc) * z;
      cc++;
    }
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(Math.max(rect.x, p.clip.x - 2000), rect.y, clipW, rect.h - 1);
  ctx.clip();
  ctx.textBaseline = "middle";
  lines.forEach((line, li) => {
    let x = ha === "center" ? rect.x + (rect.w - width[li]) / 2 : ha === "right" ? rect.x + rect.w - pad - 1 - width[li] : rect.x + pad;
    for (const piece of line) {
      ctx.font = piece.font;
      ctx.fillStyle = piece.color;
      ctx.fillText(piece.t, x, y + 0.5);
      if (piece.u) ctx.fillRect(x, y + lineH * 0.32, piece.w, Math.max(1, z));
      if (piece.s) ctx.fillRect(x, y, piece.w, Math.max(1, z));
      x += piece.w;
    }
    y += lineH;
  });
  ctx.restore();
}


// ------------------------------------------------------------ 复制为图片 / 导出为图片

/** 在目标画布直接渲染选区。只创建一个分区，不引入表头、冻结线和邻格溢出的文字。 */
export function paintOutput(
  ctx: CanvasRenderingContext2D,
  layout: SheetLayout,
  b: Rect,
  condStyles: CondStyles,
  outputImages: ReadonlyMap<string, HTMLImageElement>,
) {
  const x = ROW_HEADER_W;
  const y = COL_HEADER_H;
  const w = layout.cols.pos(b.c1 + 1) - layout.cols.pos(b.c0);
  const h = layout.rows.pos(b.r1 + 1) - layout.rows.pos(b.r0);
  const view: View = {
    layout, zoom: 1, scrollX: layout.cols.pos(b.c0), scrollY: layout.rows.pos(b.r0),
    width: w + x, height: h + y, selection: { ranges: [], active: { c: -1, r: -1 } },
    condStyles, outputImages, highlights: [], copyRange: null, dash: 0, presence: [],
    findMatches: [], findCurrent: null, hover: null, editing: null,
    fillPreview: null, movePreview: null, showFillHandle: false,
  };
  ctx.save();
  try {
    Object.assign(C, LIGHT);
    ctx.translate(-x, -y);
    paintPane(ctx, view, { ...b, clip: { x, y, w, h } });
  } finally {
    Object.assign(C, colors());
    ctx.restore();
  }
}
