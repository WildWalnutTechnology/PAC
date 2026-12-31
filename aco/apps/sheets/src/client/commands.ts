import { ui, uiLocale, sheetError } from "./i18n";
// 编辑命令：工具栏、右键菜单、快捷键都调这里，保证行为一致。

import { inputLink } from "../shared/links.js";
import { adjustDecimals, dateToSerial, parseInput } from "../shared/format.js";
import { formatRange, indexToCol, isFormulaCell, refName, shiftFormula } from "../shared/formula.js";
import { checkboxState, checkValidation, mentionsIn, uid, validationAt } from "../shared/model.js";
import { eachPresent } from "../shared/rows.js";
import { EditBudget } from "../shared/editSize.js";
import type { SheetLayout } from "./layout";
import type { FileRef, MentionTarget, Op, Raw, Rect, Run, Selection, Sheet, Style, Value } from "./types";
import type { WorkbookController } from "./workbook";
import { confirmDialog, toast, type MenuItem } from "./ui";
import { getVisitor } from "./Mention";
import { allows } from "../shared/permissions.js";
import { inputChanged } from "./inputChanges";

export type Ctx = {
  ctl: WorkbookController;
  sheet: Sheet;
  sel: Selection;
  layout: SheetLayout;
  closeFilterView?: () => void;
  gridSize: () => { width: number; height: number } | null;
  setSel: (s: Selection, opts?: { scroll?: boolean }) => void;
};

export const fmt = (b: Rect) => formatRange(b);
export const primary = (sel: Selection) => sel.ranges[sel.ranges.length - 1];
export const single = (c: number, r: number): Selection => ({ ranges: [{ c0: c, r0: r, c1: c, r1: r }], active: { c, r } });

/** 选区里实际有效的范围（整行/整列选中时截到已用区域，避免巨量单元格）。 */
export function clampToSheet(sheet: Sheet, b: Rect): Rect {
  return { c0: b.c0, r0: b.r0, c1: Math.min(b.c1, sheet.cols - 1), r1: Math.min(b.r1, sheet.rows - 1) };
}

export function selectedAreas(ctx: Ctx) {
  return ctx.sel.ranges.map((b) => fmt(clampToSheet(ctx.sheet, b))).join(",");
}

export function dispatch(ctx: Ctx, ops: Op[], options: { label?: string; undoable?: boolean; requireUnchanged?: boolean } = {}) {
  // 数据透视表、保护范围和跨表批次统一由共享模型在草稿上校验，再一次提交。
  try {
    ctx.ctl.dispatch(ops, { selection: ctx.sel, sheetId: ctx.sheet.id, ...options });
    return true;
  } catch (e: any) {
    toast(sheetError(e.message ?? String(e)), "error");
    return false;
  }
}

// ------------------------------------------------------------ 样式

export function activeStyle(ctx: Ctx): Style {
  return ctx.sheet.styles[refName(ctx.sel.active.c, ctx.sel.active.r)] ?? {};
}

/** 编辑单元格时选中了部分文字：格式只作用在选中的字上（由编辑器注册） */
let richHandler: ((patch: Record<string, unknown>, toggleKey?: string) => boolean) | null = null;
export function setRichHandler(fn: typeof richHandler) {
  richHandler = fn;
}

export function setStyle(ctx: Ctx, patch: Partial<Style> | { _clear: true }) {
  if (richHandler && !("_clear" in patch)) {
    const keys = Object.keys(patch);
    if (keys.every((k) => ["b", "i", "u", "s", "fc"].includes(k)) && richHandler(patch)) return true;
  }
  const ranges = selectedRanges(ctx);
  return !!ranges.length && dispatch(ctx, [{ type: "setStyle", sheet: ctx.sheet.id, ranges, patch }]);
}

export function toggleStyle(ctx: Ctx, key: "b" | "i" | "u" | "s") {
  if (richHandler && richHandler({}, key)) return;
  const cur = !!activeStyle(ctx)[key];
  setStyle(ctx, { [key]: !cur });
}

export function changeDecimals(ctx: Ctx, delta: number) {
  const ops: Op[] = [];
  const styles: Record<string, Partial<Style>> = {};
  const values = ctx.ctl.valuesOf(ctx.sheet.id);
  const active = refName(ctx.sel.active.c, ctx.sel.active.r);
  const format = (ref: string) => {
    const v = values[ref];
    styles[ref] = { nf: adjustDecimals(ctx.sheet.styles[ref]?.nf, delta, typeof v === "number" ? v : undefined) };
  };
  if (!ctx.layout.filterHidden.has(ctx.sel.active.r)) format(active);
  for (const b of ctx.sel.ranges) eachPresent(values, clampToSheet(ctx.sheet, b), (ref: string, _c: number, r: number) => {
    if (typeof values[ref] === "number" && !ctx.layout.filterHidden.has(r)) format(ref);
  });
  if (!Object.keys(styles).length) return;
  ops.push({ type: "setCells", sheet: ctx.sheet.id, cells: {}, styles });
  dispatch(ctx, ops);
}

export function setBorder(ctx: Ctx, mode: string, line: { c: string; s: string }) {
  dispatch(
    ctx,
    ctx.sel.ranges.map((b) => ({ type: "border", sheet: ctx.sheet.id, range: fmt(clampToSheet(ctx.sheet, b)), mode, line })),
  );
}

export function isMerged(ctx: Ctx) {
  const b = primary(ctx.sel);
  return ctx.layout.merges.some((m) => m.c0 <= b.c1 && b.c0 <= m.c1 && m.r0 <= b.r1 && b.r0 <= m.r1);
}

export async function merge(ctx: Ctx, mode: "all" | "rows" | "cols" | "unmerge") {
  const b = ctx.layout.expand(clampToSheet(ctx.sheet, primary(ctx.sel)));
  if (mode === "unmerge") return dispatch(ctx, [{ type: "unmerge", sheet: ctx.sheet.id, ranges: ctx.sel.ranges.map((x) => fmt(x)) }]);
  if (b.c0 === b.c1 && b.r0 === b.r1) return toast(ui("请选择多个单元格后再合并"), "info");
  let lost = 0;
  eachPresent(ctx.sheet.cells, b, (_ref: string, c: number, r: number) => {
    if (mode === "rows" ? c !== b.c0 : mode === "cols" ? r !== b.r0 : c !== b.c0 || r !== b.r0) lost++;
  });
  if (lost) {
    const keep = mode === "rows" ? ui("每行最左侧") : mode === "cols" ? ui("每列顶部") : ui("左上角");
    if (!await confirmDialog({ title: ui("合并单元格"), message: ui("合并后只保留{0}的内容，将清除另外 {1} 个单元格的内容。确定合并吗？", keep, lost), okText: ui("合并") })) return;
    if (ctx.ctl.sheet(ctx.sheet.id)?.cells !== ctx.sheet.cells) return toast(ui("数据已变化，请核对后重新合并"), "info");
  }
  if (!dispatch(ctx, [{ type: "merge", sheet: ctx.sheet.id, range: fmt(b), mode }], { requireUnchanged: true })) return;
  ctx.setSel({ ranges: [b], active: { c: b.c0, r: b.r0 } });
}

// ------------------------------------------------------------ 内容

/** 筛选结果中批量操作只影响显示的行。连续可见行合成一个范围，便于保护检查和一次撤销。 */
export function selectedRanges(ctx: Ctx) {
  return visibleRanges(ctx.sel.ranges.map((range) => clampToSheet(ctx.sheet, range)), ctx.layout.filterHidden);
}

export function visibleRanges(areas: Rect[], hidden: Set<number>) {
  const out: string[] = [];
  for (const b of areas) {
    if (!hidden.size) {
      out.push(fmt(b));
      continue;
    }
    let start = b.r0;
    for (let r = b.r0; r <= b.r1; r++) {
      if (!hidden.has(r)) continue;
      if (start < r) out.push(fmt({ ...b, r0: start, r1: r - 1 }));
      start = r + 1;
    }
    if (start <= b.r1) out.push(fmt({ ...b, r0: start }));
  }
  return out;
}

export function clear(ctx: Ctx, what: "content" | "format" | "all" | "comments" = "content") {
  const ranges = selectedRanges(ctx);
  if (ranges.length) dispatch(ctx, [{ type: "clear", sheet: ctx.sheet.id, ranges, what }]);
}

export function clearConditions(ctx: Ctx) {
  const range = selectedRanges(ctx).join(",");
  if (range) dispatch(ctx, [{ type: "condFormat", sheet: ctx.sheet.id, action: "clear", range }], { requireUnchanged: true });
}

/** 单击切换一个，空格以活动格为准统一选区。只对可见、可编辑的复选框生效。 */
export function toggleCheckbox(ctx: Ctx, col: number, row: number, selection = false) {
  const { sheet, layout } = ctx;
  const active = refName(col, row);
  if (ctx.ctl.readOnly || validationAt(sheet, col, row)?.rule.kind !== "checkbox") return;
  const state = checkboxState(layout.values[active]);
  if (state === null) return toast(ui("请先输入 1 或 0 修正复选框的内容"), "info");
  const cells: Record<string, number | boolean> = {};
  const budget = new EditBudget(ui("切换复选框"));
  let skipped = false;
  try {
    for (const range of selection ? ctx.sel.ranges : single(col, row).ranges) {
      const b = clampToSheet(sheet, range);
      budget.check((b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1));
      for (let r = b.r0; r <= b.r1; r++) {
        if (!layout.rows.visible(r)) continue;
        for (let c = b.c0; c <= b.c1; c++) {
          if (!layout.cols.visible(c)) continue;
          const rule = validationAt(sheet, c, r)?.rule;
          if (rule?.kind !== "checkbox") continue;
          const target = rule.valueType === "boolean" ? !state : state ? 0 : 1;
          const ref = refName(c, r);
          const merge = layout.mergeAt(c, r);
          if (merge && (merge.c0 !== c || merge.r0 !== r)) continue;
          const value = layout.values[ref], raw = sheet.cells[ref];
          if (isFormulaCell(raw, sheet.styles[ref]) || (raw === undefined && value != null) ||
              checkboxState(value) === null || sheet.styles[ref]?.img || sheet.styles[ref]?.files?.length) {
            skipped = true;
            continue;
          }
          if (raw === target || ref in cells) continue;
          budget.cell(ref, target, undefined);
          cells[ref] = target;
        }
      }
    }
  } catch (e) {
    return toast(e instanceof Error ? e.message : ui("无法切换复选框"), "error");
  }
  if (Object.keys(cells).length && !dispatch(ctx, [{ type: "setCells", sheet: sheet.id, cells }],
    { requireUnchanged: true, label: state ? ui("取消勾选") : ui("勾选复选框") })) return;
  if (skipped) toast(ui("已跳过公式、附件或内容无效的复选框"), "info");
}

/** 用户在格子里输入的文字 -> 写入（数字/百分比/日期识别，下拉多选等） */
export function commitInput(ctx: Ctx, c: number, r: number, text: string, extraCells?: Record<string, Raw | null>, runs?: Run[], requireUnchanged = false) {
  const ref = refName(c, r);
  const st = ctx.sheet.styles[ref];
  let value: Raw | null;
  let nf: string | undefined;
  if (st?.nf === "@") value = text === "" ? null : text;
  else {
    const p = parseInput(text);
    value = p.value ?? null;
    nf = p.nf;
  }
  const formula = st?.nf !== "@" && text.startsWith("=");
  if (formula) value = normalizeFormula(text);
  const cells: Record<string, Raw | null> = { [ref]: value, ...(extraCells ?? {}) };
  const styles: Record<string, Partial<Style>> = {};
  if (st?.nf !== "@" && text.startsWith("'=")) styles[ref] = { quotePrefix: true };
  // 已经设过格式的格子保留原格式；只有常规格式才用识别出的格式
  if (nf && !st?.nf) styles[ref] = { nf };
  // 输入网址自动变成链接
  const link = st?.nf !== "@" && !text.startsWith("'") && inputLink(value);
  if (link && (!st?.link || st.link === ctx.sheet.cells[ref])) styles[ref] = { ...(styles[ref] ?? {}), link };
  else if (!link && st?.link && st.link === ctx.sheet.cells[ref]) styles[ref] = { ...(styles[ref] ?? {}), link: null as any };
  // 局部格式只对纯文本有效
  const hadRuns = !!st?.runs?.length;
  if (typeof value === "string" && !formula && runs?.length) styles[ref] = { ...(styles[ref] ?? {}), runs };
  else if (hadRuns) styles[ref] = { ...(styles[ref] ?? {}), runs: null as any };
  const cur = ctx.sheet.cells[ref];
  if (!st?.quotePrefix && cur === (value ?? undefined) && !Object.keys(styles).length && !extraCells) return true;
  if (!st?.quotePrefix && hadRuns && JSON.stringify(st?.runs) === JSON.stringify(runs) && cur === value && Object.keys(styles).length === 1 && !extraCells) return true;
  return dispatch(ctx, [{ type: "setCells", sheet: ctx.sheet.id, cells, styles }], { requireUnchanged });
}

/** 补全括号、函数名大写（飞书输入公式后的自动修正）。 */
export function normalizeFormula(f: string) {
  let out = "";
  let quote = "";
  let start = 0;
  let depth = 0;
  // 文件 ID、字符串和带引号的表名必须原样保留，括号和双写的引号也属于内容。
  const identifiers = (s: string) => s
    .replace(/(^|[^A-Za-z0-9_.])([a-z][a-z0-9.]*)(?=\()/gi, (_m, prefix, name) => prefix + name.toUpperCase())
    .replace(/(^|[^A-Za-z0-9_.])(\$?[a-z]{1,3}\$?\d+)(?![A-Za-z0-9_.!(])/gi, (_m, prefix, ref) => prefix + ref.toUpperCase());
  for (let i = 0; i < f.length; i++) {
    const ch = f[i];
    if (quote) {
      if (ch !== quote) continue;
      if (f[i + 1] === quote) { i++; continue; }
      out += f.slice(start, i + 1);
      start = i + 1;
      quote = "";
    } else if (ch === '"' || ch === "'") {
      out += identifiers(f.slice(start, i));
      start = i;
      quote = ch;
    } else if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  out += quote ? f.slice(start) + quote : identifiers(f.slice(start));
  return out + ")".repeat(Math.max(0, depth));
}

export function fillSelectionWith(ctx: Ctx, text: string, before?: Sheet) {
  try {
    return fillSelected(ctx, text, before);
  } catch (e) {
    toast(e instanceof Error ? sheetError(e.message) : ui("填充失败"), "error");
    return false;
  }
}

function fillSelected(ctx: Ctx, text: string, before?: Sheet) {
  // Ctrl+Enter：所有选中的格子写同一个值（公式按位置平移）
  const cells: Record<string, Raw | null> = {};
  const styles: Record<string, Partial<Style>> = {};
  const { value, nf } = parseInput(text);
  const a = ctx.sel.active;
  const formula = text.startsWith("=") ? normalizeFormula(text) : null;
  const budget = new EditBudget(ui("填充"));
  if (before && before.merges !== ctx.sheet.merges && JSON.stringify(before.merges) !== JSON.stringify(ctx.sheet.merges)) {
    toast(ui("合并区域已变化，请重新选择后再填充"), "error");
    return false;
  }
  for (const range of selectedRanges(ctx)) {
    const cb = parseR(range);
    budget.check((cb.r1 - cb.r0 + 1) * (cb.c1 - cb.c0 + 1));
    for (let r = cb.r0; r <= cb.r1; r++) {
      for (let c = cb.c0; c <= cb.c1; c++) {
        const merge = ctx.layout.mergeAt(c, r);
        if (merge && (merge.r0 !== r || merge.c0 !== c)) continue;
        const ref = refName(c, r);
        if (before && inputChanged(before, ctx.sheet, ref, false)) {
          toast(ui("{0} 已被修改，未批量填充。按回车仅写入当前单元格", ref), "error");
          return false;
        }
        const plain = ctx.sheet.styles[ref]?.nf === "@";
        const v = plain ? text || null : formula ? shiftFormula(formula, r - a.r, c - a.c) : value ?? null;
        const rule = validationAt(ctx.sheet, c, r)?.rule;
        if (rule?.strict && (plain || !formula) && !checkValidation(rule, v)) {
          toast(ui("{0} 不符合数据验证要求，本次填充未写入", ref), "error");
          return false;
        }
        cells[ref] = v;
        if (!plain && text.startsWith("'=")) styles[ref] = { quotePrefix: true };
        if (nf && !ctx.sheet.styles[ref]?.nf) styles[ref] = { nf };
        budget.cell(ref, v, styles[ref]);
      }
    }
  }
  if (!Object.keys(cells).length) return true;
  return dispatch(ctx, [{ type: "setCells", sheet: ctx.sheet.id, cells, styles }], { requireUnchanged: true });
}

export function insertNow(ctx: Ctx, kind: "date" | "time") {
  const now = new Date();
  const serial = dateToSerial(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds())));
  const { c, r } = ctx.sel.active;
  const ref = refName(c, r);
  const v = kind === "date" ? Math.floor(serial) : serial - Math.floor(serial);
  dispatch(ctx, [{ type: "setCells", sheet: ctx.sheet.id, cells: { [ref]: v }, styles: { [ref]: { nf: kind === "date" ? "yyyy/mm/dd" : "hh:mm:ss" } } }]);
}

// ------------------------------------------------------------ 行列

export function selectedRows(sel: Selection) {
  const b = primary(sel);
  return { index: b.r0, count: b.r1 - b.r0 + 1 };
}
export function selectedCols(sel: Selection) {
  const b = primary(sel);
  return { index: b.c0, count: b.c1 - b.c0 + 1 };
}

export function insertRows(ctx: Ctx, where: "above" | "below", count?: number) {
  const { index, count: n } = selectedRows(ctx.sel);
  const cnt = Math.min(1000, count ?? n);
  const at = where === "above" ? index : primary(ctx.sel).r1 + 1;
  const inherit = where === "above" ? "after" : "before";
  if (dispatch(ctx, [{ type: "insertRows", sheet: ctx.sheet.id, index: at, count: cnt, inherit }], { requireUnchanged: true })) {
    const b = { c0: 0, r0: at, c1: ctx.sheet.cols - 1, r1: at + cnt - 1 };
    ctx.setSel({ ranges: [b], active: { c: ctx.sel.active.c, r: at } });
  }
}

export function insertCols(ctx: Ctx, where: "left" | "right", count?: number) {
  const { index, count: n } = selectedCols(ctx.sel);
  const cnt = Math.min(200, count ?? n);
  const at = where === "left" ? index : primary(ctx.sel).c1 + 1;
  const inherit = where === "left" ? "after" : "before";
  if (dispatch(ctx, [{ type: "insertCols", sheet: ctx.sheet.id, index: at, count: cnt, inherit }], { requireUnchanged: true })) {
    const b = { c0: at, r0: 0, c1: at + cnt - 1, r1: ctx.sheet.rows - 1 };
    ctx.setSel({ ranges: [b], active: { c: at, r: ctx.sel.active.r } });
  }
}

/** 把多个选区（⌘/Ctrl 点选的不连续行列）合并成从后往前的删除操作 */
function spans(ranges: Rect[], axis: "row" | "col", limit: number) {
  const set = new Set<number>();
  for (const b of ranges) for (let i = axis === "row" ? b.r0 : b.c0; i <= Math.min(axis === "row" ? b.r1 : b.c1, limit - 1); i++) set.add(i);
  const list = [...set].sort((a, b) => b - a);
  const out: { index: number; count: number }[] = [];
  for (const i of list) {
    const last = out[out.length - 1];
    if (last && last.index === i + 1) {
      last.index = i;
      last.count++;
    } else out.push({ index: i, count: 1 });
  }
  return { out, total: set.size };
}

export function deleteRows(ctx: Ctx) {
  const { out, total } = spans(ctx.sel.ranges, "row", ctx.sheet.rows);
  if (total >= ctx.sheet.rows) return toast(ui("不能删除全部行"), "error");
  const ops = out.map((x) => ({ type: "deleteRows", sheet: ctx.sheet.id, ...x }));
  if (out.length && dispatch(ctx, ops, { requireUnchanged: true })) {
    ctx.setSel(single(ctx.sel.active.c, Math.min(out[out.length - 1].index, ctx.sheet.rows - total - 1)));
  }
}

export function deleteCols(ctx: Ctx) {
  const { out, total } = spans(ctx.sel.ranges, "col", ctx.sheet.cols);
  if (total >= ctx.sheet.cols) return toast(ui("不能删除全部列"), "error");
  const ops = out.map((x) => ({ type: "deleteCols", sheet: ctx.sheet.id, ...x }));
  if (out.length && dispatch(ctx, ops, { requireUnchanged: true })) {
    ctx.setSel(single(Math.min(out[out.length - 1].index, ctx.sheet.cols - total - 1), ctx.sel.active.r));
  }
}

export function hide(ctx: Ctx, axis: "row" | "col", unhide = false) {
  const b = primary(ctx.sel);
  const indices: number[] = [];
  if (axis === "row") for (let r = b.r0; r <= Math.min(b.r1, ctx.sheet.rows - 1); r++) indices.push(r);
  else for (let c = b.c0; c <= Math.min(b.c1, ctx.sheet.cols - 1); c++) indices.push(c);
  if (unhide) {
    // 取消隐藏：选中范围内以及紧邻的隐藏行列
    const list = axis === "row" ? ctx.sheet.hiddenRows : ctx.sheet.hiddenCols;
    const lo = Math.min(...indices) - 1;
    const hi = Math.max(...indices) + 1;
    const hit = list.filter((i) => i >= lo && i <= hi);
    const all = hit.length ? hit : list;
    return dispatch(ctx, [{ type: "unhide", sheet: ctx.sheet.id, axis, indices: all }]);
  }
  const total = axis === "row" ? ctx.sheet.rows : ctx.sheet.cols;
  if (indices.length >= total) return toast(axis === "row" ? ui("不能隐藏全部行") : ui("不能隐藏全部列"), "error");
  dispatch(ctx, [{ type: "hide", sheet: ctx.sheet.id, axis, indices }]);
}

export function resize(ctx: Ctx, axis: "row" | "col", size: number | null) {
  const indices = ctx.layout.resizeIndices(ctx.sel.ranges, axis);
  dispatch(ctx, [{ type: "resize", sheet: ctx.sheet.id, axis, indices, size }]);
}

export function freeze(ctx: Ctx, rows: number, cols: number) {
  const size = ctx.gridSize();
  const { layout, sheet } = ctx;
  if (
    (rows > sheet.frozen.rows && (rows >= sheet.rows || (size && layout.rows.pos(rows) >= size.height))) ||
    (cols > sheet.frozen.cols && (cols >= sheet.cols || (size && layout.cols.pos(cols) >= size.width)))
  ) {
    toast(ui("冻结范围过大，请减小选择范围或缩小显示比例"), "info");
    return;
  }
  dispatch(ctx, [{ type: "freeze", sheet: sheet.id, rows, cols }]);
}

/** 行列选择以末端为准，整行、整列选择不应顺带冻结另一条轴。 */
export function freezeOptions(ctx: Ctx): MenuItem[] {
  const { sheet, sel } = ctx;
  const { rows, cols } = sheet.frozen;
  const b = primary(sel);
  const r = b.r1 + 1;
  const c = b.c1 + 1;
  const column = indexToCol(b.c1);
  const items: MenuItem[] = [];
  if (rows || cols) items.push({ label: ui("取消冻结"), onClick: () => freeze(ctx, 0, 0) }, "-");
  if (r < sheet.rows) items.push({ label: r === 1 ? ui("冻结首行") : ui("冻结 1-{0} 行", r), checked: rows === r, onClick: () => freeze(ctx, r, cols) });
  if (c < sheet.cols) items.push({ label: c === 1 ? ui("冻结首列") : ui("冻结 A-{0} 列", column), checked: cols === c, onClick: () => freeze(ctx, rows, c) });
  if (r < sheet.rows && c < sheet.cols) {
    items.push({ label: ui("冻结至 {0} 行 {1} 列", r, column), checked: rows === r && cols === c, onClick: () => freeze(ctx, r, c) });
  }
  const presets: MenuItem[] = [];
  if (r !== 1) presets.push({ label: ui("冻结首行"), checked: rows === 1, onClick: () => freeze(ctx, 1, cols) });
  if (r !== 2 && sheet.rows > 2) presets.push({ label: ui("冻结前两行"), checked: rows === 2, onClick: () => freeze(ctx, 2, cols) });
  if (c !== 1) presets.push({ label: ui("冻结首列"), checked: cols === 1, onClick: () => freeze(ctx, rows, 1) });
  if (c !== 2 && sheet.cols > 2) presets.push({ label: ui("冻结前两列"), checked: cols === 2, onClick: () => freeze(ctx, rows, 2) });
  if (items.length && items.at(-1) !== "-" && presets.length) items.push("-");
  return items.concat(presets);
}

// ------------------------------------------------------------ 数据区域

/** 当前单元格所在的连续数据区域（Ctrl+A、筛选、排序默认用它）。 */
export function currentRegion(layout: SheetLayout, c: number, r: number): Rect {
  const b = { c0: c, r0: r, c1: c, r1: r };
  const { rows, cols } = layout.sheet;
  const filledCol = (col: number) => {
    for (let row = Math.max(0, b.r0 - 1); row <= Math.min(b.r1 + 1, rows - 1); row++) {
      if (!layout.isEmpty(col, row)) return true;
    }
    return false;
  };
  const filledRow = (row: number) => {
    for (let col = Math.max(0, b.c0 - 1); col <= Math.min(b.c1 + 1, cols - 1); col++) {
      if (!layout.isEmpty(col, row)) return true;
    }
    return false;
  };
  // 沿一条轴一次扩到空白边界。另一条轴扩展后，再检查是否出现新的相邻数据。
  for (;;) {
    while (b.c0 > 0 && filledCol(b.c0 - 1)) b.c0--;
    while (b.c1 + 1 < cols && filledCol(b.c1 + 1)) b.c1++;
    const height = b.r1 - b.r0;
    while (b.r0 > 0 && filledRow(b.r0 - 1)) b.r0--;
    while (b.r1 + 1 < rows && filledRow(b.r1 + 1)) b.r1++;
    if (b.r1 - b.r0 === height) break;
  }
  return layout.expand(b);
}

export function filterLabel(ctx: Ctx) {
  if (ctx.closeFilterView) return ui("退出当前视图");
  return ctx.sheet.filter ? ui("取消筛选") : ui("筛选");
}

export function selectedFilter(ctx: Ctx) {
  let b = clampToSheet(ctx.sheet, primary(ctx.sel));
  if (b.c0 === b.c1 && b.r0 === b.r1) b = currentRegion(ctx.layout, b.c0, b.r0);
  if (b.r0 === b.r1 && b.c0 === b.c1 && ctx.layout.isEmpty(b.c0, b.r0)) {
    toast(ui("请先选择要筛选的数据区域"), "info");
    return null;
  }
  return { range: fmt(b), criteria: {} };
}

export function toggleFilter(ctx: Ctx) {
  if (ctx.closeFilterView) return ctx.closeFilterView();
  if (ctx.sheet.filter) return dispatch(ctx, [{ type: "filter", sheet: ctx.sheet.id, filter: null }]);
  const filter = selectedFilter(ctx);
  if (filter) dispatch(ctx, [{ type: "filter", sheet: ctx.sheet.id, filter }]);
}

// 临时筛选和命名视图只改变本人的显示。工具栏排序会改写工作表，不能静默作用于协作者。
export type SortKey = { col: number; asc: boolean; order?: string[]; color?: { kind: "bg" | "fc"; value: string; conditional?: boolean } };

export async function sortData(ctx: Ctx, area: Rect, keys: SortKey[], hasHeader: boolean, visibleOnly = false) {
  const rows = visibleOnly ? [] as number[] : undefined;
  if (rows) {
    for (let r = area.r0 + Number(hasHeader); r <= area.r1; r++) if (ctx.layout.rows.visible(r)) rows.push(r);
    if (rows.length < 2) {
      toast(ui("请至少选择两行可见数据进行排序"), "info");
      return false;
    }
  }
  if (ctx.closeFilterView) {
    if (!await confirmDialog({
      title: ui("排序会更改共享工作表"),
      message: rows ? ui("将调整 {0} 内的 {1} 行可见数据，隐藏行的位置保持不变。其他协作者也会看到新的顺序。", fmt(area), rows.length) :
        ui("当前筛选结果仅在此视图中显示。排序会调整 {0} 内的所有行，包括被筛选隐藏的数据，其他协作者也会看到新的顺序。", fmt(area)),
      okText: ui("继续排序"),
    })) return false;
    if (ctx.ctl.displaySheet(ctx.sheet.id) !== ctx.sheet) {
      toast(ui("数据已变化，请重新确认排序范围"), "info");
      return false;
    }
  }
  return dispatch(ctx, [{ type: "sort", sheet: ctx.sheet.id, range: fmt(area), keys, hasHeader, ...(rows && { rows }) }], { label: ui("排序"), requireUnchanged: true });
}

/** 按当前列排序当前数据区域（自动判断表头） */
export async function quickSort(ctx: Ctx, asc: boolean) {
  let b = clampToSheet(ctx.sheet, primary(ctx.sel));
  let hasHeader = false;
  const filter = ctx.layout.filterBounds;
  if (filter && ctx.sel.active.c >= filter.c0 && ctx.sel.active.c <= filter.c1 && ctx.sel.active.r >= filter.r0 && ctx.sel.active.r <= filter.r1) {
    b = filter;
    hasHeader = true;
  } else if (b.c0 === b.c1 && b.r0 === b.r1) {
    b = currentRegion(ctx.layout, b.c0, b.r0);
    hasHeader = guessHeader(ctx, b);
  } else if (b.r0 === 0 && b.r1 >= ctx.sheet.rows - 1) {
    // 整列：排已用区域
    b = { ...b, r1: Math.max(0, lastRowOf(ctx.layout.values)) };
    hasHeader = guessHeader(ctx, b);
  }
  if (b.r1 - b.r0 < 1) return;
  if (ctx.layout.merges.some((m) => m.r0 >= b.r0 && m.r1 <= b.r1 && m.c0 >= b.c0 && m.c1 <= b.c1 && m.r0 !== m.r1)) return toast(ui("区域内有合并单元格，无法排序"), "error");
  if (!await sortData(ctx, b, [{ col: ctx.sel.active.c, asc }], hasHeader)) return;
  toast(ui("已按{0}列{1}排序", indexToCol(ctx.sel.active.c), asc ? ui("升序") : ui("降序")));
}

export function guessHeader(ctx: Ctx, b: Rect) {
  const filter = ctx.layout.filterBounds;
  if (filter && b.r0 === filter.r0 && b.c0 <= filter.c1 && filter.c0 <= b.c1) return true;
  // 第一行全是文字、第二行有数字 → 有表头；有加粗/填充也算
  const values = ctx.ctl.valuesOf(ctx.sheet.id);
  let firstText = true;
  let styled = false;
  for (let c = b.c0; c <= b.c1; c++) {
    const v = values[refName(c, b.r0)];
    if (v !== null && v !== undefined && typeof v !== "string") firstText = false;
    const st = ctx.sheet.styles[refName(c, b.r0)];
    if (st?.b || st?.bg) styled = true;
  }
  if (styled) return true;
  if (!firstText) return false;
  for (let c = b.c0; c <= b.c1; c++) if (typeof values[refName(c, b.r0 + 1)] === "number") return true;
  return false;
}

export function lastRowOf(values: Record<string, Value>) {
  let r1 = -1;
  for (const ref of Object.keys(values)) {
    const m = /\d+$/.exec(ref);
    if (m) r1 = Math.max(r1, Number(m[0]) - 1);
  }
  return r1;
}

export function parseR(range: string): Rect {
  const [a, z] = range.split(":");
  const p = (s: string) => {
    const m = /^\$?([A-Z]+)\$?(\d+)$/i.exec(s.trim())!;
    return { c: [...m[1].toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1, r: Number(m[2]) - 1 };
  };
  const s = p(a);
  const e = z ? p(z) : s;
  return { c0: Math.min(s.c, e.c), r0: Math.min(s.r, e.r), c1: Math.max(s.c, e.c), r1: Math.max(s.r, e.r) };
}

// ------------------------------------------------------------ 其他

export function addComment(ctx: Ctx, text: string, cell?: { c: number; r: number }, images?: FileRef[], sheetId = ctx.sheet.id, targets?: MentionTarget[]) {
  const { c, r } = cell ?? ctx.sel.active;
  return dispatch(ctx, [{ type: "comment", sheet: sheetId, action: "add", cell: refName(c, r), text, images, targets, mentions: mentionsIn(text, targets), id: uid("t"), itemId: uid("m"), at: new Date().toISOString() }]);
}

export function autoSum(ctx: Ctx, fn: string) {
  // 选中一个格子：对上方（或左侧）连续数字求和；选中区域：在区域下方一行写合计
  const values = ctx.ctl.valuesOf(ctx.sheet.id);
  const b = clampToSheet(ctx.sheet, primary(ctx.sel));
  const isNum = (c: number, r: number) => typeof values[refName(c, r)] === "number";
  if (b.c0 === b.c1 && b.r0 === b.r1) {
    const { c, r } = ctx.sel.active;
    let r0 = r - 1;
    while (r0 >= 0 && isNum(c, r0)) r0--;
    let range = "";
    if (r0 < r - 1) range = `${refName(c, r0 + 1)}:${refName(c, r - 1)}`;
    else {
      let c0 = c - 1;
      while (c0 >= 0 && isNum(c0, r)) c0--;
      if (c0 < c - 1) range = `${refName(c0 + 1, r)}:${refName(c - 1, r)}`;
    }
    return { edit: `=${fn}(${range})`, caret: range ? undefined : fn.length + 2 };
  }
  const cells: Record<string, Raw> = {};
  const target = b.r1 + 1;
  for (let c = b.c0; c <= b.c1; c++) cells[refName(c, target)] = `=${fn}(${refName(c, b.r0)}:${refName(c, b.r1)})`;
  dispatch(ctx, [{ type: "setCells", sheet: ctx.sheet.id, cells }]);
  return null;
}

export function valueAt(values: Record<string, Value>, c: number, r: number) {
  return values[refName(c, r)] ?? null;
}

// ------------------------------------------------------------ 行列分组

/** 选中整列时按列分组，否则按行分组 */
export function groupAxis(ctx: Ctx): "row" | "col" {
  const b = primary(ctx.sel);
  return b.r0 === 0 && b.r1 >= ctx.sheet.rows - 1 && !(b.c0 === 0 && b.c1 >= ctx.sheet.cols - 1) ? "col" : "row";
}

export function group(ctx: Ctx, axis = groupAxis(ctx)) {
  const b = clampToSheet(ctx.sheet, primary(ctx.sel));
  const [start, end] = axis === "row" ? [b.r0, b.r1] : [b.c0, b.c1];
  if (dispatch(ctx, [{ type: "group", sheet: ctx.sheet.id, axis, start, end }])) toast(axis === "row" ? ui("已创建第 {0}–{1} 行的分组", start + 1, end + 1) : ui("已创建列分组"));
}

export function ungroup(ctx: Ctx, axis = groupAxis(ctx), all = false) {
  const b = clampToSheet(ctx.sheet, primary(ctx.sel));
  const [start, end] = axis === "row" ? [b.r0, b.r1] : [b.c0, b.c1];
  dispatch(ctx, [{ type: "ungroup", sheet: ctx.sheet.id, axis, start, end, all }]);
}

// ------------------------------------------------------------ 数据透视表

/** 源表、放置位置与打开对话框时所在的表可以不同。撤销时回到最初的选区。 */
export function insertPivot(ctx: Ctx, source: { sheet: string; range: string }, target: { sheet: string; at: string } | null,
  onCreated: (sheetId: string, id?: string) => void) {
  const ops: Op[] = [];
  const id = target ? uid("pv") : undefined;
  const sheet = target?.sheet ?? uid("s");
  if (!target) {
    const names = new Set(ctx.ctl.doc.sheets.map((s) => s.name));
    let name = ui("数据透视表");
    for (let i = 1; names.has(name); i++) name = ui("数据透视表{0}", i);
    const index = ctx.ctl.doc.sheets.findIndex((s) => s.id === ctx.sheet.id) + 1;
    ops.push({ type: "addSheet", id: sheet, name, index });
  }
  const pivot = { source, locale: uiLocale, rows: [], cols: [], values: [], filters: {}, display: { stacked: true }, ...(target && { at: target.at }) };
  ops.push({ type: "pivot", sheet, id, pivot });
  if (dispatch(ctx, ops, { label: ui("创建数据透视表"), requireUnchanged: true })) onCreated(sheet, id);
}

/** 转换为文本（⌘⇧S）：设为纯文本格式，数字按当前显示保存成文字 */
export function convertToText(ctx: Ctx) {
  const cells: Record<string, Raw | null> = {};
  const styles: Record<string, Partial<Style>> = {};
  const values = ctx.ctl.valuesOf(ctx.sheet.id);
  for (const b of ctx.sel.ranges) {
    const cb = clampToSheet(ctx.sheet, b);
    for (let r = cb.r0; r <= cb.r1; r++)
      for (let c = cb.c0; c <= cb.c1; c++) {
        const ref = refName(c, r);
        styles[ref] = { nf: "@" };
        const raw = ctx.sheet.cells[ref];
        if (typeof raw === "number" || typeof raw === "boolean") cells[ref] = ctx.layout.text(ref, values[ref] ?? raw);
      }
  }
  dispatch(ctx, [{ type: "setCells", sheet: ctx.sheet.id, cells, styles }]);
}

/** 绿标单元格（以文本形式存储的数字）转成数字 */
export function convertToNumber(ctx: Ctx) {
  const cells: Record<string, Raw | null> = {};
  const styles: Record<string, Partial<Style>> = {};
  for (const b of ctx.sel.ranges) {
    const cb = clampToSheet(ctx.sheet, b);
    eachPresent(ctx.sheet.cells, cb, (ref: string, _c: number, r: number) => {
      const raw = ctx.sheet.cells[ref];
      if (!ctx.layout.filterHidden.has(r) && typeof raw === "string" && isNumericText(raw)) {
        cells[ref] = Number(raw.replace(/,/g, ""));
        if (ctx.sheet.styles[ref]?.nf === "@") styles[ref] = { nf: null as any };
      }
    });
  }
  if (Object.keys(cells).length) dispatch(ctx, [{ type: "setCells", sheet: ctx.sheet.id, cells, styles }]);
}

export function isNumericText(s: string) {
  const t = s.trim();
  return t !== "" && /^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?([eE][-+]?\d+)?$/.test(t) && t.replace(/\D/g, "").length <= 15;
}

export function canCopy(ctl: WorkbookController) {
  return allows(ctl.doc, getVisitor(), "copy");
}

export function canExport(ctl: WorkbookController) {
  return allows(ctl.doc, getVisitor(), "export");
}

export function canCreateImage(ctl: WorkbookController) {
  return canCopy(ctl) && canExport(ctl);
}
