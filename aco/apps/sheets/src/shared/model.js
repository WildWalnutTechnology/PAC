// 表格数据模型与编辑操作。服务端（接口、MCP）和浏览器共用这一份：
// 界面先在本地套用操作（乐观更新），再把同样的操作发给服务端；服务端在最新版本上
// 重放，冲突时界面拿到最新版本再重放一次。所有函数都直接修改传入的 doc。
//
// 工作簿：
//   { id, title, starred?, sheets: Sheet[] , version, updatedAt, updatedBy }
// 工作表 Sheet：
//   id, name, color?, hidden?, gridlines (默认 true)
//   rows, cols                    行数、列数（飞书新表默认 200 × 20，可在底部加行）
//   cells   { A1: raw }           raw = number | string | boolean；"=" 开头为公式
//   styles  { A1: Style }         见 STYLE_KEYS
//   comments{ A1: Thread }        { id, resolved?, items:[{ id, author, text, at }] }
//   merges  ["A1:B2", ...]
//   colWidths { [col]: px }  rowHeights { [row]: px }
//   hiddenRows [r...]  hiddenCols [c...]
//   frozen  { rows, cols }
//   filter  { range, criteria: { [col]: { values?: string[] (隐藏的值), cond?: { op, a, b } } }, sort? } | null
//   validations [{ id, range, rule }]  rule = { kind:"list", options:[{ value, color }], multiple? }
//                                              | { kind:"checkbox" } | { kind:"date" } | { kind:"number", op, a, b }
//   condFormats [{ id, range, rule, style }]   见 condition.js
//   charts  [{ id, type, range, title, x, y, w, h, options }]
//   images  [{ id, src, x, y, w, h }]
//   protected [{ id, range, note }]
//   groups  { rows: [{ start, end, collapsed }], cols: [...] }   行列分组（可嵌套，最多 7 层）
//   sparklines [{ id, group, cell, range, type: line|column|winloss, color, markers: { high, low, first, last, negative } }]
//   filterViews [{ id, name, range, criteria }]   筛选视图：各人自己的筛选，不影响别人看到的内容
//   pivot   数据透视表配置（见 pivot.js）；有它的工作表内容由透视结果生成

import { calculationParts, computePivot, pivotOutputRange } from "./pivot.js";
import { MAX_ROWS, MAX_COLS } from "./gridLimits.js";
import { intersects, listSource, parseSelectionAddress } from "./addresses.js";
import { remapCellLinks } from "./links.js";
import { reminderProblem } from "./reminders.js";
import { sparklineItem } from "./sparklines.js";
import { CHART_LABELS, RANGE_HINT, chartOptionsProblem, chartRanges, normalizeChartRange, validChartSnapshot } from "./charts.js";
import { remapChartFields } from "./chartFields.js";
import { importsReady, networkTouches } from "./imports.js";
import { allows, isCreator } from "./permissions.js";
import { applyComment, mayDeleteThread } from "./comments.js";
import { MAX_NAMES, namePlan, namedEntries, validationSource } from "./namedRanges.js";
import { checkProtection, editsPivotResult } from "./protection.js";
import { imageSource, validImageSize } from "./imageSource.js";
import { dimensionMove, moveChartSource, movePivotSource, moveSheetData, remapPivotSource } from "./dimensions.js";
import { applyDedupe, eachPresent, movedBounds, reorderRows, rowStride } from "./rows.js";
import { formatValue } from "./format.js";
import { EditBudget, jsonBytes } from "./editSize.js";
import { coveredByBand, rowBands, subtractBands } from "./rangeIndex.js";
export { validationAt } from "./rangeIndex.js";
import { colorLookup } from "./condition.js";
import { filterEntries, matchesCriteria, prepareCondition } from "./filter.js";
export { matchesCriteria } from "./filter.js";
import {
  adjustFormula,
  evaluateWorkbook,
  formatRange,
  isFormulaCell,
  moveFormula,
  parseRange,
  parseRef,
  refName,
  renameSheetInFormula,
  shiftFormula,
} from "./formula.js";

export const DEFAULT_ROWS = 200;
export const DEFAULT_COLS = 20;
export const DEFAULT_COL_WIDTH = 100;
export const DEFAULT_ROW_HEIGHT = 24;
export { MAX_ROWS, MAX_COLS, intersects, listSource, parseSelectionAddress };

/**
 * 未设置纯文本的格子默认会计算以 = 开头的内容。保存计算结果、标签或文件中的文字时只允许常量字符串。
 * @template T
 * @param {T} value
 * @returns {T | string}
 */
export function literalCell(value) {
  return typeof value === "string" && value.startsWith("=") ? '="' + value.replaceAll('"', '""') + '"' : value;
}

/** 客户端刷新和工作簿导入都按行列顺序读取已格式化的选项，忽略空值和重复项。 */
export function listSourceValues(target, values, bounds) {
  const { c0, r0 } = bounds;
  const c1 = Math.min(bounds.c1, target.cols - 1);
  const r1 = Math.min(bounds.r1, target.rows - 1);
  const seen = new Set();
  const visit = (ref) => {
    const v = values[ref];
    if (v == null || v === "") return;
    const text = formatValue(v, target.styles[ref]?.nf).trim();
    if (text) seen.add(text);
  };
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 200000) {
    const used = Object.keys(values).map(parseRef).filter(({ col, row }) => col >= c0 && col <= c1 && row >= r0 && row <= r1);
    used.sort((a, b) => a.row - b.row || a.col - b.col);
    for (const { col, row } of used) visit(refName(col, row));
  } else {
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) visit(refName(c, r));
  }
  return [...seen];
}

/** 单元格样式字段。 */
export const STYLE_KEYS = [
  "ff", // 字体
  "fs", // 字号（pt）
  "b",
  "i",
  "u",
  "s", // 删除线
  "fc", // 文字颜色
  "bg", // 填充色
  "ha", // 水平对齐 left | center | right
  "va", // 垂直对齐 top | middle | bottom
  "wrap", // overflow | wrap | clip
  "nf", // 数字格式
  "quotePrefix", // 以等号开头的文本，恢复常规格式后需重新输入才计算
  "bt",
  "br",
  "bb",
  "bl", // 边框 { c, s }  s: thin | medium | thick | dashed | dotted | double
  "link", // 超链接
  "rot", // 文字旋转角度（-90..90）
  "vt", // 竖排文字
  "runs", // 单元格内局部格式 [{ start, end, b, i, u, s, fc }]
  "img", // 单元格图片（data URL 或地址）
  "imgSize", // 浮动图片与单元格图片互转时保留宽高
  "files", // 附件 [{ id, name, size, type }]
  "remind", // 日期提醒 { at, users, note, on, sentAt }
];

export function uid(prefix = "") {
  return prefix + Math.random().toString(36).slice(2, 10);
}

export function newSheet(name, id = uid("s")) {
  return {
    id,
    name,
    rows: DEFAULT_ROWS,
    cols: DEFAULT_COLS,
    cells: {},
    styles: {},
    comments: {},
    merges: [],
    colWidths: {},
    rowHeights: {},
    hiddenRows: [],
    hiddenCols: [],
    frozen: { rows: 0, cols: 0 },
    filter: null,
    validations: [],
    condFormats: [],
    charts: [],
    images: [],
    protected: [],
    groups: { rows: [], cols: [] },
    filterViews: [],
    sparklines: [],
    pivots: [],
    gridlines: true,
  };
}

export const workbookTag = (id, version) => `"workbook-${id}-${version}"`;

/** 补齐旧数据（0.1.x 只有 { name, cells }）缺的字段。 */
export function normalizeWorkbook(doc) {
  if (!doc) return doc;
  doc.sheets = (doc.sheets ?? []).map((s, i) => {
    const base = newSheet(s.name ?? `Sheet${i + 1}`, s.id ?? `s${i + 1}`);
    const sheet = { ...base, ...s };
    for (const key of Object.keys(base)) if (sheet[key] == null) sheet[key] = base[key];
    let maxR = 0;
    let maxC = 0;
    for (const ref of Object.keys(sheet.cells)) {
      try {
        const { col, row } = parseRef(ref);
        if (row + 1 > maxR) maxR = row + 1;
        if (col + 1 > maxC) maxC = col + 1;
      } catch {}
    }
    // 只限制预留空白行列，已有文件的实际数据不裁剪。
    sheet.rows = Math.max(sheet.rows, maxR, Math.min(MAX_ROWS, maxR + 20));
    sheet.cols = Math.max(sheet.cols, maxC, Math.min(MAX_COLS, maxC + 2));
    return sheet;
  });
  if (doc.sheets.length === 0) doc.sheets.push(newSheet("Sheet1"));
  return doc;
}

export function sheetById(doc, id) {
  const sheet = doc.sheets.find((s) => s.id === id) ?? doc.sheets.find((s) => s.name === id);
  if (!sheet) throw Object.assign(new Error(`没有这个工作表：${id}`), { status: 404, code: "not_found" });
  return sheet;
}

export function nextSheetName(doc, base = "Sheet") {
  const names = new Set(doc.sheets.map((s) => s.name));
  for (let i = doc.sheets.length + 1; ; i++) if (!names.has(`${base}${i}`)) return `${base}${i}`;
}

function bad(message) {
  return Object.assign(new Error(message), { status: 400, code: "bad_request" });
}

// ---------------------------------------------------------------- 区域工具

export function rangeCells(range, fn) {
  const { c0, r0, c1, r1 } = typeof range === "string" ? parseRange(range) : range;
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(refName(c, r), c, r);
}

/** 从一个矩形扣除选区。保留不相交的至多四块，不按单元格展开。 */
export function subtractRange(b, cut) {
  if (!intersects(b, cut)) return [b];
  const r0 = Math.max(b.r0, cut.r0), r1 = Math.min(b.r1, cut.r1);
  const parts = [];
  if (b.r0 < r0) parts.push({ ...b, r1: r0 - 1 });
  if (b.c0 < cut.c0) parts.push({ c0: b.c0, c1: cut.c0 - 1, r0, r1 });
  if (b.c1 > cut.c1) parts.push({ c0: cut.c1 + 1, c1: b.c1, r0, r1 });
  if (b.r1 > r1) parts.push({ ...b, r0: r1 + 1 });
  return parts;
}

/** 一个条件格式可以覆盖不连续区域，统计值和相对引用原点在整条规则内共用。 */
export function conditionAreas(range) {
  const areas = String(range).split(/[,，]/).map((text) => ruleArea(text, "条件格式"));
  if (areas.length < 2 || rowBands(areas)) return areas;
  const parts = [];
  for (const b of areas) {
    let pending = [b];
    for (const prev of parts) {
      if (!intersects(prev, b)) continue;
      pending = pending.flatMap((p) => subtractRange(p, prev));
      if (!pending.length) break;
    }
    parts.push(...pending);
  }
  return parts;
}

/** 整列应用规则默认保留首行标题。多选时只偏移整列区域，显式选中的局部区域照常生效。 */
export function validationAreas(sheet, text, includeHeader = false) {
  const ranges = String(text).split(/[,，]/).map((part) => {
    const b = parseSelectionAddress(part, sheet);
    if (!b || b.c0 < 0 || b.r0 < 0) throw bad("数据验证范围不正确");
    if (!includeHeader && b.r0 === 0 && b.r1 === sheet.rows - 1 && b.r1 > 0) b.r0++;
    return formatRange(b);
  });
  return conditionAreas(ranges.join(","));
}

function ruleArea(text, name) {
  const ref = typeof text === "string" ? text.trim().toUpperCase() : "";
  if (!/^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(:\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?$/.test(ref)) throw bad(name + "范围不正确");
  const b = parseRange(ref);
  if (b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS) throw bad(name + "超出工作表范围");
  return b;
}

function rebaseCondition(f, from, to) {
  if (f.rule?.kind !== "formula" || !f.rule.formula || (from.c0 === to.c0 && from.r0 === to.r0)) return f.rule;
  const raw = f.rule.formula.startsWith("=") ? f.rule.formula : "=" + f.rule.formula;
  return { ...f.rule, formula: shiftFormula(raw, to.r0 - from.r0, to.c0 - from.c0) };
}

function clearConditions(sheet, cuts) {
  const bands = rowBands(cuts);
  sheet.condFormats = sheet.condFormats.flatMap((f) => {
    let areas = conditionAreas(f.range);
    const anchor = areas[0];
    if (bands) areas = areas.flatMap((a) => subtractBands(a, bands));
    else for (const b of cuts) areas = areas.flatMap((a) => subtractRange(a, b));
    if (!areas.length) return [];
    return [{ ...f, range: areas.map(formatRange).join(","), rule: rebaseCondition(f, anchor, areas[0]) }];
  });
}

/** 插入/删除行列后，一个区域变成什么；整个被删掉时返回 null。 */
export function adjustBounds(b, axis, index, count) {
  const lo = axis === "row" ? "r0" : "c0";
  const hi = axis === "row" ? "r1" : "c1";
  const out = { ...b };
  if (count > 0) {
    if (out[lo] >= index) out[lo] += count;
    if (out[hi] >= index) out[hi] += count;
    return out;
  }
  const n = -count;
  const end = index + n - 1;
  if (out[lo] >= index && out[hi] <= end) return null;
  const newLo = out[lo] > end ? out[lo] - n : out[lo] >= index ? index : out[lo];
  const newHi = out[hi] > end ? out[hi] - n : out[hi] >= index ? index - 1 : out[hi];
  if (newHi < newLo) return null;
  out[lo] = newLo;
  out[hi] = newHi;
  return out;
}

function adjustRangeText(range, axis, index, count) {
  const b = adjustBounds(parseRange(range), axis, index, count);
  if (!b || b.r0 >= MAX_ROWS || b.c0 >= MAX_COLS) return null;
  return formatRange({ ...b, r1: Math.min(b.r1, MAX_ROWS - 1), c1: Math.min(b.c1, MAX_COLS - 1) });
}

function shiftKeyed(map, axis, index, count) {
  const out = {};
  for (const [ref, v] of Object.entries(map ?? {})) {
    const { col, row } = parseRef(ref);
    const pos = axis === "row" ? row : col;
    let next = pos;
    if (count > 0) {
      if (pos >= index) next = pos + count;
    } else {
      const n = -count;
      if (pos >= index && pos < index + n) continue;
      if (pos >= index + n) next = pos - n;
    }
    out[axis === "row" ? refName(col, next) : refName(next, row)] = v;
  }
  return out;
}

function shiftIndexMap(map, index, count) {
  const out = {};
  for (const [k, v] of Object.entries(map ?? {})) {
    const pos = Number(k);
    if (count > 0) out[pos >= index ? pos + count : pos] = v;
    else {
      const n = -count;
      if (pos >= index && pos < index + n) continue;
      out[pos >= index + n ? pos - n : pos] = v;
    }
  }
  return out;
}

function shiftIndexList(list, index, count) {
  const out = [];
  for (const pos of list ?? []) {
    if (count > 0) out.push(pos >= index ? pos + count : pos);
    else {
      const n = -count;
      if (pos >= index && pos < index + n) continue;
      out.push(pos >= index + n ? pos - n : pos);
    }
  }
  return out;
}

function eachFormula(doc, fn) {
  for (const sheet of doc.sheets) {
    for (const [ref, raw] of Object.entries(sheet.cells)) {
      if (isFormulaCell(raw, sheet.styles[ref])) {
        const next = fn(raw, sheet);
        if (next !== raw) sheet.cells[ref] = next;
      }
    }
    remapCellLinks(doc, sheet, fn);
    if (sheet.namedRanges?.length) sheet.namedRanges = sheet.namedRanges.map((entry) => ({
      ...entry, range: fn("=" + entry.range, sheet).slice(1),
    }));
    for (const v of sheet.validations ?? []) {
      if (v.rule?.kind !== "list" || !v.rule.source) continue;
      const source = validationSource(doc, sheet, v.rule.source);
      if (source) v.rule = { ...v.rule, source: fn("=" + source.source, sheet).slice(1) };
    }
    for (const f of sheet.condFormats ?? []) {
      if (f.rule?.kind !== "formula" || !f.rule.formula) continue;
      const raw = f.rule.formula.startsWith("=") ? f.rule.formula : "=" + f.rule.formula;
      f.rule = { ...f.rule, formula: fn(raw, sheet) };
    }
  }
}

function moveDimension(doc, sheet, op) {
  const move = dimensionMove(op, op.axis === "row" ? sheet.rows : sheet.cols);
  if (!move) return;
  // 先对独立副本计算。若移动会拆散引用或表头，其他表的公式也必须保持原样。
  const staged = doc.sheets.map((s) => {
    const next = {
      ...s, cells: { ...s.cells },
      validations: s.validations.map((v) => ({ ...v })),
      condFormats: s.condFormats.map((v) => ({ ...v })),
    };
    if (s.pivot) next.pivot = movePivotSource(s.pivot, sheet, move);
    if (s.pivots) next.pivots = s.pivots.map((p) => movePivotSource(p, sheet, move));
    if (s !== sheet && s.charts?.some((c) => c.sourceSheet === sheet.id))
      next.charts = s.charts.map((c) => c.sourceSheet === sheet.id ? moveChartSource(c, sheet, move) : c);
    return next;
  });
  eachFormula({ id: doc.id, sheets: staged }, (raw, s) => moveFormula(raw, s.name, sheet.name, move));
  const target = staged[doc.sheets.indexOf(sheet)];
  Object.assign(target, moveSheetData(target, move));
  for (const f of target.condFormats) {
    const areas = conditionAreas(f.range);
    const anchor = { ...areas[0], [move.lo]: move.index(areas[0][move.lo]) };
    const moved = areas.flatMap(move.areas);
    f.range = moved.map(formatRange).join(",");
    f.rule = rebaseCondition(f, anchor, moved[0]);
  }
  staged.forEach((next, i) => Object.assign(doc.sheets[i], next));
}

// 新行列仅继承显示格式。附件、图片、链接、提醒、富文本和文本标记属于原单元格。
function inheritedStyles(sheet, axis, index, count, inherit) {
  const entries = [];
  if (count <= 0 || !inherit) return entries;
  if (!["before", "after"].includes(inherit)) throw bad("格式来源不正确");
  const at = inherit === "before" ? index - 1 : index;
  const rows = axis === "row";
  if (at < 0 || at >= (rows ? sheet.rows : sheet.cols)) return entries;
  const source = rows ? { r0: at, r1: at, c0: 0, c1: sheet.cols - 1 } : { c0: at, c1: at, r0: 0, r1: sheet.rows - 1 };
  const budget = new EditBudget("插入行列");
  eachPresent(sheet.styles, source, (ref, c, r) => {
    const style = formatOnly(sheet.styles[ref]);
    if (!style) return;
    const last = index + count - 1;
    budget.add(count, jsonBytes(style) + 4 + (rows ? refName(c, last) : refName(last, r)).length);
    entries.push({ c, r, style });
  });
  return entries;
}

function checkInsertSpace(sheet, axis, index, count, band) {
  const rows = axis === "row";
  const limit = rows ? MAX_ROWS : MAX_COLS;
  const first = Math.max(index, limit - count);
  const tail = rows
    ? { r0: first, r1: Math.max(sheet.rows, limit) - 1, c0: band?.c0 ?? 0, c1: band?.c1 ?? MAX_COLS - 1 }
    : { c0: first, c1: Math.max(sheet.cols, limit) - 1, r0: band?.r0 ?? 0, r1: band?.r1 ?? MAX_ROWS - 1 };
  const fail = () => { throw bad("插入会将末尾的数据或格式移出工作表，请先清理末尾的" + (rows ? "行" : "列")); };
  for (const key of ["cells", "styles", "comments"]) eachPresent(sheet[key], tail, fail);
  if (sheet.merges.some((r) => intersects(parseRange(r), tail)) || sheet.sparklines?.some((v) => intersects(parseRange(v.cell), tail))) fail();
  if (!band && (Object.keys(rows ? sheet.rowHeights : sheet.colWidths).some((i) => Number(i) >= first) ||
    (rows ? sheet.hiddenRows : sheet.hiddenCols).some((i) => i >= first))) fail();
}

/** 先检查所有来源和输出，避免删除正在汇总的字段后按相同位置读到另一列。 */
function pivotChanges(doc, sheet, axis, index, count) {
  if (sheet.pivot) throw bad("不能在数据透视表的结果工作表中插入或删除行列");
  const deleted = (pos) => count < 0 && pos >= index && pos < index - count;
  const column = (col) => {
    if (deleted(col)) throw bad("该列已用于数据透视表，请先移除相应字段");
    const shifted = col >= index ? col + count : col;
    if (shifted >= MAX_COLS) throw bad("插入后数据透视表字段将超出工作表上限");
    return shifted;
  };
  const adjust = (range) => adjustRangeText(range, axis, index, count);
  const update = (host, pv) => {
    let next = pv;
    if ([sheet.id, sheet.name].includes(pv.source?.sheet)) {
      const b = parseRange(pv.source.range);
      if (axis === "row" && deleted(b.r0)) throw bad("不能删除数据透视表的源数据标题行");
      const range = adjust(pv.source.range);
      if (!range) throw bad("不能删除数据透视表的全部源数据");
      if (axis === "col" && count < 0 && pv.calc?.length) {
        const fields = new Set(pv.calc.flatMap((v) => calculationParts(v.formula).filter((p) => typeof p !== "string").map((p) => p.name)));
        for (let col = Math.max(b.c0, index); col <= b.c1 && deleted(col); col++) {
          const heading = sheet.cells[refName(col, b.r0)] ?? "列" + (col - b.c0 + 1);
          if (fields.has(String(heading))) throw bad("该列已用于数据透视表的计算字段，请先修改计算公式");
        }
      }
      next = remapPivotSource(pv, range, axis === "col" ? column : null);
    }
    if (host === sheet) {
      const b = parseRange(pv.out ?? pv.at ?? "A1");
      const [lo, hi, limit] = axis === "col" ? [b.c0, b.c1, MAX_COLS] : [b.r0, b.r1, MAX_ROWS];
      if (index <= hi && (count > 0 ? index > lo : index - count > lo)) {
        throw bad("不能拆分数据透视表的结果区域，请先移动或删除透视表");
      }
      if (index <= lo && hi + count >= limit) throw bad("插入后数据透视表将超出工作表上限");
      next = { ...next, at: adjust(pv.at ?? "A1"), ...(pv.out && { out: adjust(pv.out) }) };
    }
    return next;
  };
  return doc.sheets.map((host) => [host, {
    ...(host.pivot && { pivot: update(host, host.pivot) }),
    ...(host.pivots?.length && { pivots: host.pivots.map((p) => update(host, p)) }),
  }]);
}

function insertDelete(doc, sheet, axis, index, count, inherit) {
  const size = axis === "row" ? sheet.rows : sheet.cols;
  const limit = axis === "row" ? MAX_ROWS : MAX_COLS;
  if (!Number.isSafeInteger(index) || index < 0 || index > size) throw bad("行列位置超出工作表");
  if (!Number.isSafeInteger(count) || !count) throw bad("行列数量不正确");
  if (count > 0) {
    if (index + count > limit || size > limit) throw bad("插入位置超出工作表上限");
    checkInsertSpace(sheet, axis, index, count);
  } else if (-count >= size || index - count > size) {
    throw bad("删除范围超出工作表或未保留至少一行和一列");
  }
  const pivots = pivotChanges(doc, sheet, axis, index, count);
  const inherited = inheritedStyles(sheet, axis, index, count, inherit);
  // 若删除了相对公式的起始格，先把公式平移到第一个保留的格子，再调整删除造成的引用变化。
  sheet.condFormats = sheet.condFormats.flatMap((f) => {
    const areas = conditionAreas(f.range);
    const shifted = areas.map((b) => adjustBounds(b, axis, index, count))
      .filter((b) => b && b.c0 < MAX_COLS && b.r0 < MAX_ROWS)
      .map((b) => ({ ...b, r1: Math.min(MAX_ROWS - 1, b.r1), c1: Math.min(MAX_COLS - 1, b.c1) }));
    if (!shifted.length) return [];
    const first = { ...shifted[0] };
    const key = axis === "row" ? "r0" : "c0";
    if (count < 0 && first[key] >= index) first[key] -= count;
    const rule = count < 0 ? rebaseCondition(f, areas[0], first) : f.rule;
    return [{ ...f, range: shifted.map(formatRange).join(","), rule }];
  });
  // 公式先改（含其他表引用本表的公式），再挪单元格。
  eachFormula(doc, (raw, fs) =>
    adjustFormula(raw, { formulaSheet: fs.name, targetSheet: sheet.name, axis, index, count, limit }),
  );
  sheet.cells = shiftKeyed(sheet.cells, axis, index, count);
  sheet.styles = shiftKeyed(sheet.styles, axis, index, count);
  for (const { c, r, style } of inherited) for (let i = index; i < index + count; i++) {
    sheet.styles[axis === "row" ? refName(c, i) : refName(i, r)] = { ...style };
  }
  sheet.comments = shiftKeyed(sheet.comments, axis, index, count);
  sheet.merges = sheet.merges.map((m) => adjustRangeText(m, axis, index, count)).filter((m) => m && m.includes(":"));
  for (const key of ["validations", "protected"]) {
    sheet[key] = sheet[key]
      .map((v) => ({ ...v, range: adjustRangeText(v.range, axis, index, count) }))
      .filter((v) => v.range);
  }
  for (const host of doc.sheets) for (const chart of host.charts ?? []) {
    if (chart.snapshot || (chart.sourceSheet ?? host.id) !== sheet.id) continue;
    if (chart.options?.fields) {
      const shift = (pos) => pos < index ? pos : pos + count < index ? null : pos + count;
      chart.options = remapChartFields(chart.options, axis, shift, (ref) => adjustRangeText(ref, axis, index, count));
    }
    const blocks = chartRanges(chart.range, sheet);
    if (!blocks) continue;
    const parts = blocks
      .map((b) => adjustRangeText(formatRange(b), axis, index, count))
      .filter(Boolean);
    chart.range = parts.join(",");
  }
  for (const [host, patch] of pivots) Object.assign(host, patch);
  sheet.sparklines = (sheet.sparklines ?? [])
    .map((sp) => {
      const cell = adjustRangeText(sp.cell, axis, index, count);
      const range = adjustRangeText(sp.range, axis, index, count);
      return cell && range ? { ...sp, cell, range } : null;
    })
    .filter(Boolean);
  sheet.filterViews = (sheet.filterViews ?? [])
    .map((v) => {
      const r = adjustRangeText(v.range, axis, index, count);
      if (!r) return null;
      return { ...v, range: r, criteria: axis === "col" ? shiftIndexMap(v.criteria, index, count) : v.criteria };
    })
    .filter(Boolean);
  if (sheet.filter) {
    const r = adjustRangeText(sheet.filter.range, axis, index, count);
    if (!r) sheet.filter = null;
    else {
      if (axis === "col") sheet.filter.criteria = shiftIndexMap(sheet.filter.criteria, index, count);
      sheet.filter.range = r;
    }
  }
  const gkey = axis === "row" ? "rows" : "cols";
  sheet.groups[gkey] = sheet.groups[gkey]
    .map((g) => {
      const b = adjustBounds({ r0: g.start, r1: g.end, c0: 0, c1: 0 }, "row", index, count);
      return b ? { ...g, start: b.r0, end: b.r1 } : null;
    })
    .filter(Boolean);
  if (axis === "row") {
    sheet.rowHeights = shiftIndexMap(sheet.rowHeights, index, count);
    sheet.hiddenRows = shiftIndexList(sheet.hiddenRows, index, count);
    sheet.rows = Math.min(MAX_ROWS, Math.max(1, sheet.rows + count));
    if (sheet.frozen.rows > index) sheet.frozen.rows = Math.max(index, sheet.frozen.rows + count);
  } else {
    sheet.colWidths = shiftIndexMap(sheet.colWidths, index, count);
    sheet.hiddenCols = shiftIndexList(sheet.hiddenCols, index, count);
    sheet.cols = Math.min(MAX_COLS, Math.max(1, sheet.cols + count));
    if (sheet.frozen.cols > index) sheet.frozen.cols = Math.max(index, sheet.frozen.cols + count);
  }
}

// ---------------------------------------------------------------- 排序

function sortKey(v) {
  if (v === null || v === undefined || v === "") return [3, ""];
  if (typeof v === "number") return [0, v];
  if (typeof v === "boolean") return [2, v ? 1 : 0];
  return [1, String(v)];
}

const textCollator = new Intl.Collator("zh-Hans-CN", { numeric: true });
export function compareValues(a, b) {
  const [ta, va] = sortKey(a);
  const [tb, vb] = sortKey(b);
  if (ta !== tb) return ta - tb;
  if (ta === 1) return textCollator.compare(va, vb);
  return va < vb ? -1 : va > vb ? 1 : 0;
}

/**
 * 按列排序一块区域。values 是计算后的值（公式按结果排序）；不传时按原始值排。
 * col 为绝对列号，order 指定显示文本的顺序，color 按颜色分组，conditional 在排序前读取条件格式的颜色。
 */
function sortRange(sheet, range, keys, hasHeader, values, options, evaluate) {
  const b = parseRange(range);
  if (b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS) throw bad("排序范围超出工作表上限");
  if (!Array.isArray(keys) || !keys.length || keys.some((k) => !Number.isInteger(k?.col) || k.col < b.c0 || k.col > b.c1)) throw bad("排序关键字必须位于排序范围内");
  const r0 = hasHeader ? b.r0 + 1 : b.r0;
  if (r0 >= b.r1) return;
  if (rowStride(sheet, { ...b, r0 }) !== 1) throw bad("排序范围内有跨行合并，请先取消合并");
  let rendered;
  const comparisons = keys.map((k) => {
    if (k.color != null) {
      const { kind, value } = k.color;
      if (!["bg", "fc"].includes(kind) || typeof value !== "string" || (k.color.conditional != null && typeof k.color.conditional !== "boolean") || !/^(none|#[0-9a-f]{6})$/i.test(value) || k.order != null)
        throw bad("请选择有效的排序颜色");
      const color = value.toLowerCase();
      const styleAt = k.color.conditional === true ? (rendered ??= colorLookup(sheet, values, evaluate)) : (ref) => sheet.styles[ref];
      const ranks = new Map();
      const rank = (r) => {
        if (!ranks.has(r)) ranks.set(r, Number((styleAt(refName(k.col, r))?.[kind] ?? "none").toLowerCase() !== color));
        return ranks.get(r);
      };
      return (x, y) => (rank(x) - rank(y)) * (k.asc === false ? -1 : 1);
    }
    let order;
    if (k.order != null) {
      if (!Array.isArray(k.order) || !k.order.length || k.order.some((v) => typeof v !== "string" || !v.trim()))
        throw bad("请填写自定义排序顺序");
      order = new Map(k.order.map((v, i) => [v.trim(), i]));
      if (order.size !== k.order.length) throw bad("自定义排序值不能重复");
    }
    const ranks = new Map();
    const rank = (r, value) => {
      if (!ranks.has(r)) ranks.set(r, order.get(formatValue(value, sheet.styles[refName(k.col, r)]?.nf).trim()));
      return ranks.get(r);
    };
    return (x, y) => {
      const ax = valueAt(k.col, x);
      const ay = valueAt(k.col, y);
      const emptyX = ax == null || ax === "";
      const emptyY = ay == null || ay === "";
      if (emptyX !== emptyY) return emptyX ? 1 : -1;
      if (emptyX) return 0;
      if (!order) return compareValues(ax, ay) * (k.asc === false ? -1 : 1);
      const a = rank(x, ax), b = rank(y, ay);
      // 未列出的值始终排在自定义值之后，仍可使用次级关键字排序。
      if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined);
      return (a - b) * (k.asc === false ? -1 : 1);
    };
  });
  let targets;
  if (options.rows !== undefined) {
    if (!Array.isArray(options.rows) || options.rows.some((r, i) =>
      !Number.isInteger(r) || r < r0 || r > b.r1 || (i && r <= options.rows[i - 1]))) throw bad("排序行号无效或超出选区");
    targets = options.rows;
  } else {
    const hidden = options.visibleOnly ? nonVisibleRows(sheet, values, undefined, evaluate) : null;
    targets = [];
    for (let r = r0; r <= b.r1; r++) if (!hidden?.has(r)) targets.push(r);
  }
  if (targets.length < 2) throw bad("请至少选择两行可见数据进行排序");
  const valueAt = (c, r) => {
    const ref = refName(c, r);
    if (values && ref in values) return values[ref];
    const raw = sheet.cells[ref];
    return isFormulaCell(raw, sheet.styles[ref]) ? null : raw;
  };
  const rows = [...targets].sort((x, y) => {
    for (const compare of comparisons) {
      const d = compare(x, y);
      if (d) return d;
    }
    return x - y;
  });
  const destinations = new Map();
  rows.forEach((src, i) => {
    const dst = targets[i];
    if (dst !== src) destinations.set(src, dst);
  });
  reorderRows(sheet, { ...b, r0 }, destinations);
}

function setOrDelete(map, key, value) {
  if (value === undefined || value === null || value === "") delete map[key];
  else map[key] = value;
}

// ---------------------------------------------------------------- 样式

// 不随格式刷、仅格式填充或清除格式转移的内容。文本标记由 preserveText 根据实际值处理。
const CONTENT_KEYS = ["files", "img", "imgSize", "link", "remind", "runs"];
/**
 * @template T
 * @param {T | null | undefined} source
 * @param {T | null | undefined} [target]
 * @returns {T | null}
 */
export function formatOnly(source, target) {
  const out = { ...source };
  delete out.quotePrefix;
  for (const key of CONTENT_KEYS) {
    if (target?.[key] != null) out[key] = target[key];
    else delete out[key];
  }
  return Object.keys(out).length ? out : null;
}

/** 普通复制保留日期，不复制提醒任务。剪切则让提醒跟随原单元格。 */
export function withoutReminder(style) {
  if (!style?.remind) return style ?? null;
  const copy = { ...style };
  delete copy.remind;
  return Object.keys(copy).length ? copy : null;
}

// 只改格式不能激活一段等号文本，也不能把源单元格的文本标记带给目标。
export function preserveText(raw, cur, next) {
  if (next.nf !== "@" && (cur?.nf === "@" || cur?.quotePrefix) && isFormulaCell(raw)) next.quotePrefix = true;
  else delete next.quotePrefix;
}

function patchStyle(sheet, ref, patch, replace = false, valueWritten = false) {
  const cur = sheet.styles[ref] ?? {};
  const next = replace ? { ...patch } : { ...cur };
  if (!replace) for (const [k, v] of Object.entries(patch)) {
    if (!STYLE_KEYS.includes(k)) continue;
    if (v === null || v === undefined || v === false || v === "") delete next[k];
    else next[k] = v;
  }
  if (next.remind && next.remind !== cur.remind) {
    const problem = reminderProblem(next.remind, sheet.cells[ref]);
    if (problem) throw bad(problem);
  }
  if (next.img && next.img !== cur.img && !imageSource(next.img)) throw bad("图片格式或地址无效");
  if (!next.img || (patch.img && !patch.imgSize && patch.img !== cur.img)) delete next.imgSize;
  if (next.imgSize && !validImageSize(next.imgSize)) throw bad("图片尺寸无效");
  if (!valueWritten) preserveText(sheet.cells[ref], cur, next);
  setOrDelete(sheet.styles, ref, Object.keys(next).length ? next : null);
}

// 图片和附件可以没有原始值。清除内容也应移除这些项目，保留格式、评论和数据验证。
function clearContent(sheet, areas) {
  let detached = false;
  for (const area of areas) {
    eachPresent(sheet.cells, area, (ref) => delete sheet.cells[ref]);
    eachPresent(sheet.styles, area, (ref) => {
      const style = sheet.styles[ref];
      if (!style.quotePrefix && !CONTENT_KEYS.some((key) => style[key] != null)) return;
      // 值操作的客户端草稿最初与文档共用样式表，确实有内容要移除时才分离。
      if (!detached) sheet.styles = { ...sheet.styles };
      detached = true;
      const next = { ...style };
      for (const key of CONTENT_KEYS) delete next[key];
      delete next.quotePrefix;
      setOrDelete(sheet.styles, ref, Object.keys(next).length ? next : null);
    });
  }
}

// 清空整张稀疏表时只访问存在的项，避免为数千万个空格生成地址。
function clearRange(sheet, b, what) {
  const clearField = (field, remove) => eachPresent(sheet[field], b, remove);
  if (what === "all") clearField("cells", (ref) => delete sheet.cells[ref]);
  if (what === "all" || what === "comments") clearField("comments", (ref) => delete sheet.comments[ref]);
  if (what === "all") clearField("styles", (ref) => delete sheet.styles[ref]);
  if (what === "format") clearField("styles", (ref) => patchStyle(sheet, ref, formatOnly(null, sheet.styles[ref]) ?? {}, true));
}

function applyBorders(sheet, range, mode, line) {
  const b = parseRange(range);
  const { r0, c0, r1, c1 } = b;
  if (r1 >= MAX_ROWS || c1 >= MAX_COLS) throw bad("边框范围超出工作表上限");
  if (mode === "none") {
    // 清除共享边线时只检查相邻四条边和选区里已经存在的样式。
    const clear = (rect, patch) => eachPresent(sheet.styles, rect, (ref) => patchStyle(sheet, ref, patch));
    clear(b, { bt: null, bb: null, bl: null, br: null });
    if (r0) clear({ ...b, r0: r0 - 1, r1: r0 - 1 }, { bb: null });
    if (c0) clear({ ...b, c0: c0 - 1, c1: c0 - 1 }, { br: null });
    if (r1 + 1 < MAX_ROWS) clear({ ...b, r0: r1 + 1, r1: r1 + 1 }, { bt: null });
    if (c1 + 1 < MAX_COLS) clear({ ...b, c0: c1 + 1, c1: c1 + 1 }, { bl: null });
    return;
  }
  const ranges = [];
  const edge = (area, side) => {
    if (area.c0 <= area.c1 && area.r0 <= area.r1) ranges.push({ area, patch: { [side]: line } });
  };
  switch (mode) {
    case "all":
      ranges.push({ area: b, patch: { bt: line, bb: line, bl: line, br: line } });
      break;
    case "top": case "bottom": case "left": case "right": case "outer":
      if (mode === "outer" || mode === "top") edge({ ...b, r1: r0 }, "bt");
      if (mode === "outer" || mode === "bottom") edge({ ...b, r0: r1 }, "bb");
      if (mode === "outer" || mode === "left") edge({ ...b, c1: c0 }, "bl");
      if (mode === "outer" || mode === "right") edge({ ...b, c0: c1 }, "br");
      break;
    case "h": case "v": case "inner":
      if (mode !== "v") edge({ ...b, r1: r1 - 1 }, "bb");
      if (mode !== "h") edge({ ...b, c1: c1 - 1 }, "br");
      break;
    default:
      throw bad(`不认识的边框：${mode}`);
  }
  const budget = new EditBudget("边框");
  for (const { area, patch } of ranges) {
    budget.add((area.c1 - area.c0 + 1) * (area.r1 - area.r0 + 1), 6 + jsonBytes(patch));
  }
  for (const { area, patch } of ranges) rangeCells(area, (ref) => patchStyle(sheet, ref, patch));
}

// ---------------------------------------------------------------- 合并

function removeMergesIn(sheet, b) {
  sheet.merges = sheet.merges.filter((m) => !intersects(parseRange(m), b));
}

export function mergeAt(sheet, col, row) {
  for (const m of sheet.merges) {
    const b = parseRange(m);
    if (col >= b.c0 && col <= b.c1 && row >= b.r0 && row <= b.r1) return b;
  }
  return null;
}

function mergeRange(sheet, range, mode = "all") {
  const b = parseRange(range);
  if (b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS) throw bad("合并范围超出工作表上限");
  removeMergesIn(sheet, b);
  // 整行或整列合并都只需要检查有内容的格子一次。
  eachPresent(sheet.cells, b, (ref, c, r) => {
    if (mode === "rows" ? c === b.c0 : mode === "cols" ? r === b.r0 : c === b.c0 && r === b.r0) return;
    delete sheet.cells[ref];
  });
  const groups = [];
  if (mode === "rows") for (let r = b.r0; r <= b.r1; r++) groups.push({ ...b, r0: r, r1: r });
  else if (mode === "cols") for (let c = b.c0; c <= b.c1; c++) groups.push({ ...b, c0: c, c1: c });
  else groups.push(b);
  for (const g of groups) {
    if (g.c0 === g.c1 && g.r0 === g.r1) continue;
    sheet.merges.push(formatRange(g));
  }
}

// 拖动选区边框。先读出源区域的稀疏快照，再清目标区域，重叠拖动时空白也会覆盖目标。
function moveBlock(sheet, op) {
  const from = parseRange(op.from);
  const to = movedBounds(from, op.toCol, op.toRow);
  const copy = op.copy === true;
  if (to.c1 >= MAX_COLS || to.r1 >= MAX_ROWS) throw bad("目标区域超出工作表上限");
  const dr = to.r0 - from.r0, dc = to.c0 - from.c0;
  if (!dr && !dc) return;
  const contains = (b, m) => b.c0 <= m.c0 && m.c1 <= b.c1 && b.r0 <= m.r0 && m.r1 <= b.r1;
  const merges = [];
  for (const range of sheet.merges) {
    const m = parseRange(range);
    if (intersects(from, m)) {
      if (!contains(from, m) || (copy && intersects(to, m))) throw bad("不能只移动或覆盖合并单元格的一部分");
      if (copy) merges.push(range);
      merges.push(formatRange(movedBounds(m, m.c0 + dc, m.r0 + dr)));
    } else if (intersects(to, m)) {
      if (!contains(to, m)) throw bad("目标区域包含部分合并单元格，请调整位置");
    } else merges.push(range);
  }
  for (const field of copy ? ["cells", "styles"] : ["cells", "styles", "comments"]) {
    const map = sheet[field];
    const entries = [];
    eachPresent(map, from, (ref, c, r) => {
      let value = map[ref];
      if (copy && field === "cells" && isFormulaCell(value, sheet.styles[ref])) value = shiftFormula(value, dr, dc);
      if (copy && field === "styles") {
        value = withoutReminder(value);
        if (!value) return;
        value = { ...value };
      }
      entries.push([refName(c + dc, r + dr), value]);
      if (!copy) delete map[ref];
    });
    eachPresent(map, to, (ref) => delete map[ref]);
    for (const [ref, value] of entries) map[ref] = value;
  }
  sheet.merges = merges;
  sheet.rows = Math.max(sheet.rows, to.r1 + 1);
  sheet.cols = Math.max(sheet.cols, to.c1 + 1);
}

// 视图的筛选列用绝对列号保存，缩小范围时移除已不属于该视图的条件。
export function filterSettings(filter) {
  const b = ruleArea(filter?.range, "筛选");
  const criteria = {};
  for (const [key, rule] of Object.entries(filter.criteria ?? {})) {
    const col = Number(key);
    if (!Number.isInteger(col) || col < b.c0 || col > b.c1) continue;
    if (!rule || typeof rule !== "object" || Array.isArray(rule) ||
        (rule.values != null && (!Array.isArray(rule.values) || rule.values.some((v) => typeof v !== "string"))) ||
        (rule.cond != null && typeof rule.cond.op !== "string") ||
        (rule.color != null && (!["bg", "fc"].includes(rule.color.kind) || typeof rule.color.value !== "string" ||
          !/^(none|#[a-f0-9]{6})$/i.test(rule.color.value) || (rule.color.conditional != null && typeof rule.color.conditional !== "boolean")))) {
      throw bad("筛选条件不正确");
    }
    if (rule.cond) prepareCondition(rule.cond);
    criteria[col] = rule;
  }
  return { range: formatRange(b), criteria };
}

function filterView(view) {
  if (!view || typeof view.id !== "string" || !view.id || typeof view.name !== "string" || !view.name.trim()) throw bad("筛选视图名称或标识无效");
  return { id: view.id, name: view.name.trim(), ...filterSettings(view) };
}

function withCriterion(filter, col, rule) {
  const area = parseRange(filter.range);
  if (!Number.isInteger(col) || col < area.c0 || col > area.c1) throw bad("请选择筛选范围内的列");
  const criteria = { ...filter.criteria };
  if (rule) criteria[col] = rule;
  else delete criteria[col];
  return filterSettings({ range: filter.range, criteria });
}

// ---------------------------------------------------------------- 应用一个操作

// 先计算预计输出，再清除旧结果。扩展行列时绝不覆盖原结果以外的内容或其他透视表。
export function ensurePivotSpace(host, cfg, previous, src, spills) {
  const output = parseRange(cfg.out);
  if (host.sparklines?.some((sp) => intersects(output, parseRange(sp.cell)))) throw bad("此处已有迷你图，请更换放置位置");
  if (src.id === host.id && intersects(output, parseRange(cfg.source.range))) throw bad("数据透视表不能与源数据重叠，请更换放置位置");
  for (const other of host.pivots ?? []) {
    if (other !== previous && intersects(output, parseRange(other.out ?? other.at))) throw bad("此处已有数据透视表，请更换放置位置");
  }
  for (const range of host.merges) {
    if (intersects(output, parseRange(range))) throw bad(`数据透视表与合并单元格 ${range} 重叠，请先取消合并或更换位置`);
  }
  const prior = previous?.out && parseRange(previous.out);
  const occupied = (ref, col, row) => {
    if (prior && col >= prior.c0 && col <= prior.c1 && row >= prior.r0 && row <= prior.r1) return;
    throw bad(`数据透视表会覆盖 ${ref}，请先移走该处内容或更换放置位置`);
  };
  for (const map of [host.cells, host.styles, host.comments, spills ?? {}]) eachPresent(map, output, occupied);
}

function clearPivotOutput(sheet, range) {
  if (!range) return;
  const b = parseRange(range);
  for (const map of [sheet.cells, sheet.styles]) eachPresent(map, b, (ref) => delete map[ref]);
}

// 浏览器与服务端按相同的字宽估算，避免不同客户端的系统字体反复覆盖列宽。
function fitPivotColumns(sheet, pivot, out) {
  if (!pivot.display?.autoFit) return;
  const area = parseRange(pivot.out);
  const widths = {};
  for (const [ref, value] of Object.entries(out.cells)) {
    const { col } = parseRef(ref);
    if (widths[col] === 480) continue;
    const style = out.styles[ref];
    const text = typeof value === "number" ? formatValue(value, style?.nf) : String(value);
    let width = col < area.c0 + (pivot.rows?.length ?? 0) ? 32 : 16;
    for (const ch of text) {
      width += ch.charCodeAt(0) > 255 ? 14 : 8;
      if (width >= 480) break;
    }
    widths[col] = Math.max(widths[col] ?? 72, Math.min(width, 480));
  }
  sheet.colWidths = { ...sheet.colWidths, ...widths };
}

export function pivotSourceData(doc, pivot, src, ctx) {
  const area = parseRange(pivot.source.range);
  const sources = [];
  function netFetch(fn, args, origin) {
    const data = ctx.netFetch?.(fn, args);
    if (origin.sheet === src.id && networkTouches(origin, area, data)) sources.push({ cell: origin.cell, data });
    return data;
  }
  const { values, spills } = evaluateWorkbook(doc.sheets, { importRange: ctx.importRange, netFetch });
  const vals = { ...(spills[src.name] ?? {}), ...(values[src.name] ?? {}) };
  if (sources.some(({ cell, data }) => !Array.isArray(data) || vals[cell] === "#SPILL!")) {
    throw bad("网络数据尚未就绪，请先检查并更新数据");
  }
  if (!importsReady(src, area, vals, ctx.importSources)) {
    throw bad("数据源中还有未就绪的跨表引用，请检查引用状态");
  }
  return { vals, spills };
}

function generatePivot(doc, pivot, src, ctx, expectedHeaders) {
  // 仅本机确认写入时会重放响应中的结果，绝不能从用户提交的 op 读取。
  if (ctx.committedPivot) return { out: ctx.committedPivot(), spills: {} };
  const { vals, spills } = pivotSourceData(doc, pivot, src, ctx);
  const out = computePivot(pivot, src, vals, expectedHeaders);
  ctx.pivotResults?.push(out);
  return { out, spills };
}

/**
 * 在 doc 上执行一个操作。ctx: { visitor, now (ISO 字符串), values (sheetId -> 计算值，排序用) }
 */
export function applyOp(doc, op, ctx = {}) {
  if (!op || typeof op !== "object") throw bad("操作格式不对");
  const sheet = op.sheet !== undefined ? sheetById(doc, op.sheet) : null;
  const enforce = "visitor" in ctx && !ctx.automation;
  if (enforce) checkProtection(doc, sheet, op, ctx.visitor);
  if (sheet && editsPivotResult(sheet, op)) throw bad("数据透视表的内容由数据源生成，不能直接修改。请在右侧面板里调整字段");
  const need = () => {
    if (!sheet) throw bad("缺少 sheet");
    return sheet;
  };
  switch (op.type) {
    case "title":
      doc.title = String(op.title ?? "").slice(0, 200) || "未命名表格";
      return;
    case "star":
      doc.starred = !!op.starred;
      return;
    case "settings": {
      // 权限以服务端在写入时拿到的访问者为准，忽略老客户端提交的 by。
      if ("visitor" in ctx && !isCreator(doc, ctx.visitor)) throw bad("只有表格创建者可以修改权限");
      const settings = op.settings;
      if (!settings || typeof settings !== "object" || !Object.keys(settings).length ||
          Object.entries(settings).some(([k, v]) => !["copy", "export"].includes(k) || !["everyone", "owner"].includes(v))) {
        throw bad("无效的表格权限设置");
      }
      doc.settings = { ...doc.settings, ...settings };
      return;
    }

    case "setCells": {
      const s = need();
      let detached = false;
      const address = (ref) => {
        const pt = parseRef(ref);
        if (pt.col >= Math.max(MAX_COLS, s.cols) || pt.row >= Math.max(MAX_ROWS, s.rows)) throw bad("单元格超出工作表上限");
        return pt;
      };
      for (const [ref, raw] of Object.entries(op.cells ?? {})) {
        const { col, row } = address(ref);
        const key = refName(col, row);
        // 粘贴整个格子时可以明确移除旧图片，单独改值则不能把新内容藏在图片下方。
        if (s.styles[key]?.img && raw != null && raw !== s.cells[key]) {
          const patch = op.styles?.[ref];
          const clearing = patch === null || (patch && (op.replaceStyles || Object.hasOwn(patch, "img")) && !patch.img);
          if (!clearing) throw bad(key + " 有单元格图片，请先删除或转为浮动图片");
        }
        // 仅写值的客户端草稿共享未改动的样式表，直到确实需要移除文本标记。
        if (s.styles[key]?.quotePrefix || (s.styles[key]?.remind && raw !== s.cells[key])) {
          if (!detached) s.styles = { ...s.styles };
          detached = true;
          patchStyle(s, key, { quotePrefix: null, ...(raw !== s.cells[key] && { remind: null }) }, false, true);
        }
        setOrDelete(s.cells, key, raw);
        if (row + 1 > s.rows) s.rows = Math.min(MAX_ROWS, row + 1);
        if (col + 1 > s.cols) s.cols = Math.min(MAX_COLS, col + 1);
      }
      for (const [ref, patch] of Object.entries(op.styles ?? {})) {
        const { col, row } = address(ref);
        const key = refName(col, row);
        patchStyle(s, key, patch ?? {}, patch === null || op.replaceStyles, Object.hasOwn(op.cells ?? {}, ref));
      }
      return;
    }
    case "setStyle": {
      const s = need();
      const areas = (op.ranges ?? [op.range]).map((range) => parseRange(range));
      const patch = op.patch ?? {};
      const adds = !patch._clear && Object.entries(patch).some(([k, v]) => STYLE_KEYS.includes(k) && v != null && v !== false && v !== "");
      const budget = new EditBudget("格式设置");
      const size = adds ? 6 + jsonBytes(patch) : 0;
      for (const b of areas) {
        if (b.r1 >= MAX_ROWS || b.c1 >= MAX_COLS) throw bad("格式范围超出工作表上限");
        if (adds) budget.add((b.c1 - b.c0 + 1) * (b.r1 - b.r0 + 1), size);
      }
      for (const b of areas) {
        if (patch._clear) clearRange(s, b, "format");
        else if (!adds) eachPresent(s.styles, b, (ref) => patchStyle(s, ref, patch));
        else rangeCells(b, (ref) => patchStyle(s, ref, patch));
      }
      return;
    }
    case "border":
      applyBorders(need(), op.range, op.mode, op.line ?? { c: "#1f2329", s: "thin" });
      return;
    case "clear": {
      const s = need();
      const what = op.what ?? "content";
      const ranges = op.ranges ?? [op.range];
      const areas = ranges.map((range) => parseRange(range));
      if (what === "content") return clearContent(s, areas);
      if (enforce && (what === "comments" || what === "all")) {
        for (const area of areas) eachPresent(s.comments, area, (ref) => {
          if (!mayDeleteThread(doc, ctx.visitor, s.comments[ref])) {
            throw Object.assign(new Error("选区中包含其他人的评论，请联系表格创建者清除"), { status: 403, code: "forbidden" });
          }
        });
      }
      if (what === "all" && ranges.length) {
        if (s.sparklines?.length) s.sparklines = s.sparklines.filter((sp) => !areas.some((b) => intersects(parseRange(sp.cell), b)));
        if (s.validations.length) applyOp(doc, { type: "validation", sheet: s.id, ranges, rule: null }, ctx);
        if (s.condFormats.length) clearConditions(s, areas);
      }
      for (const bounds of areas) {
        clearRange(s, bounds, what);
        if (what === "all" || what === "format") removeMergesIn(s, bounds);
      }
      return;
    }
    case "merge":
      mergeRange(need(), op.range, op.mode);
      return;
    case "unmerge": {
      const s = need();
      for (const range of op.ranges ?? [op.range]) removeMergesIn(s, parseRange(range));
      return;
    }

    case "moveDimension":
      moveDimension(doc, need(), op);
      return;
    case "insertRows":
      insertDelete(doc, need(), "row", op.index, Math.abs(op.count ?? 1), op.inherit);
      return;
    case "deleteRows":
      insertDelete(doc, need(), "row", op.index, -Math.abs(op.count ?? 1));
      return;
    case "insertCols":
      insertDelete(doc, need(), "col", op.index, Math.abs(op.count ?? 1), op.inherit);
      return;
    case "deleteCols":
      insertDelete(doc, need(), "col", op.index, -Math.abs(op.count ?? 1));
      return;
    case "grow": {
      const s = need();
      if (op.rows) s.rows = Math.min(MAX_ROWS, Math.max(s.rows, op.rows));
      if (op.cols) s.cols = Math.min(MAX_COLS, Math.max(s.cols, op.cols));
      return;
    }
    case "resize": {
      const s = need();
      const map = op.axis === "row" ? s.rowHeights : s.colWidths;
      for (const i of op.indices ?? []) {
        if (op.size == null) delete map[i];
        else map[i] = Math.max(op.axis === "row" ? 4 : 8, Math.min(2000, Math.round(op.size)));
      }
      return;
    }
    case "hide":
    case "unhide": {
      const s = need();
      const key = op.axis === "row" ? "hiddenRows" : "hiddenCols";
      const set = new Set(s[key]);
      for (const i of op.indices ?? []) op.type === "hide" ? set.add(i) : set.delete(i);
      s[key] = [...set].sort((a, b) => a - b);
      return;
    }
    case "group": {
      // 新建分组：和已有分组完全相同时忽略；层数上限 7
      const s = need();
      const list = s.groups[op.axis === "col" ? "cols" : "rows"];
      const start = Math.min(op.start, op.end);
      const end = Math.max(op.start, op.end);
      if (list.some((g) => g.start === start && g.end === end)) return;
      const depth = list.filter((g) => g.start <= start && g.end >= end).length;
      if (depth >= 7) throw bad("分组最多 7 层");
      list.push({ start, end, collapsed: false });
      list.sort((a, b) => a.start - b.start || b.end - a.end);
      return;
    }
    case "ungroup": {
      // 取消分组：去掉与范围相交的最内层分组；all=true 时清除全部
      const s = need();
      const key = op.axis === "col" ? "cols" : "rows";
      if (op.all) {
        s.groups[key] = [];
        return;
      }
      const start = Math.min(op.start, op.end);
      const end = Math.max(op.start, op.end);
      const hits = s.groups[key].filter((g) => g.start <= end && start <= g.end);
      if (!hits.length) throw bad("所选范围没有分组");
      hits.sort((a, b) => a.end - a.start - (b.end - b.start));
      const inner = hits[0];
      s.groups[key] = s.groups[key].filter((g) => g !== inner);
      return;
    }
    case "groupToggle": {
      const s = need();
      const key = op.axis === "col" ? "cols" : "rows";
      for (const g of s.groups[key]) {
        if (op.level !== undefined) {
          // 按层级展开/折叠：level 以下全部展开，以上全部折叠
          const depth = s.groups[key].filter((x) => x !== g && x.start <= g.start && x.end >= g.end).length + 1;
          g.collapsed = depth >= op.level;
        } else if (g.start === op.start && g.end === op.end) g.collapsed = op.collapsed ?? !g.collapsed;
      }
      return;
    }
    case "pivot": {
      const s = need();
      if (op.id) {
        // 放在现有工作表里的透视表：只改它自己的区域
        if (s.pivot) throw bad("不能在透视表专用的工作表中插入另一张数据透视表");
        const i = (s.pivots ?? []).findIndex((x) => x.id === op.id);
        const old = i >= 0 ? s.pivots[i] : null;
        if (op.pivot === null) {
          if (op.keepValues !== true) clearPivotOutput(s, old?.out);
          if (i >= 0) s.pivots.splice(i, 1);
          return;
        }
        const cfg = { ...(old ?? {}), ...(op.pivot ?? {}), id: op.id };
        if (!cfg.source?.sheet) throw bad("找不到要更新的数据透视表");
        const src = sheetById(doc, cfg.source.sheet);
        cfg.source = { ...cfg.source, sheet: src.id };
        const { out, spills } = generatePivot(doc, cfg, src, ctx, op.expectedHeaders);
        cfg.out = pivotOutputRange(cfg, out);
        if (enforce) checkProtection(doc, s, { type: "clear", range: cfg.out, what: "content" }, ctx.visitor);
        ensurePivotSpace(s, cfg, old, src, spills[s.name]);
        clearPivotOutput(s, old?.out);
        Object.assign(s.cells, out.cells);
        Object.assign(s.styles, out.styles);
        fitPivotColumns(s, cfg, out);
        s.pivots ??= [];
        if (i >= 0) s.pivots[i] = cfg;
        else s.pivots.push(cfg);
        const ob = parseRange(cfg.out);
        s.rows = Math.max(s.rows, Math.min(MAX_ROWS, ob.r1 + 20));
        s.cols = Math.max(s.cols, Math.min(MAX_COLS, ob.c1 + 2));
        return;
      }
      // 独占一张工作表的透视表：按当前数据重新生成整张表的内容
      if (op.pivot === null) {
        delete s.pivot;
        return;
      }
      const pivot = op.pivot ?? s.pivot;
      if (!pivot?.source?.sheet) throw bad("这个工作表不是数据透视表");
      if (!s.pivot && (s.pivots?.length || s.merges.length || Object.keys(s.cells).length || Object.keys(s.styles).length)) {
        throw bad("目标工作表已有内容，请选择空白工作表或指定放置位置");
      }
      const src = sheetById(doc, pivot.source.sheet);
      if (src === s) throw bad("数据源不能是透视表自己");
      const { out } = generatePivot(doc, pivot, src, ctx, op.expectedHeaders);
      s.pivot = { ...pivot, source: { ...pivot.source, sheet: src.id }, out: pivotOutputRange(pivot, out) };
      s.cells = out.cells;
      s.styles = out.styles;
      fitPivotColumns(s, s.pivot, out);
      s.merges = [];
      const ob = parseRange(s.pivot.out);
      s.rows = Math.max(s.rows, Math.min(MAX_ROWS, ob.r1 + 21));
      s.cols = Math.max(s.cols, Math.min(MAX_COLS, ob.c1 + 3));
      return;
    }
    case "freeze": {
      const s = need();
      s.frozen = { rows: Math.max(0, op.rows | 0), cols: Math.max(0, op.cols | 0) };
      return;
    }

    case "nameRange": {
      const target = need();
      const { error, previous, next } = namePlan(doc.sheets, target, op);
      if (error) throw bad(error);
      if ("visitor" in ctx) {
        // 名称可以跨表改指向。原区域和新区域都需要权限，不能只检查当前页。
        for (const entry of [previous, next && { sheet: target, item: next }]) {
          if (!entry) continue;
          const area = parseSelectionAddress(entry.item.range, entry.sheet);
          checkProtection(doc, entry.sheet, area ? { type: "validation", range: formatRange(area) } : op, ctx.visitor);
        }
        if (op.scope) checkProtection(doc, sheetById(doc, op.scope), op, ctx.visitor);
      }
      if (previous) {
        const { sheet: origin, item } = previous;
        origin.namedRanges = origin.namedRanges.filter((n) => n !== item);
        if (!origin.namedRanges.length) delete origin.namedRanges;
      }
      if (next) (target.namedRanges ??= []).push(next);
      return;
    }
    case "addSheet": {
      const name = String(op.name ?? "").trim() || nextSheetName(doc);
      if (op.id && doc.sheets.some((s) => s.id === op.id)) throw bad("工作表 ID 重复");
      if (doc.sheets.some((x) => x.name === name)) throw bad(`已经有叫「${name}」的工作表`);
      const created = newSheet(name, op.id ?? uid("s"));
      const index = op.index ?? doc.sheets.length;
      doc.sheets.splice(index, 0, created);
      return created;
    }
    case "renameSheet": {
      const s = need();
      const name = String(op.name ?? "").trim();
      if (!name) throw bad("工作表名称不能为空");
      if (/[\\/?*[\]:]/.test(name)) throw bad("工作表名称不能包含 \\ / ? * [ ] :");
      if (doc.sheets.some((x) => x !== s && x.name === name)) throw bad(`已经有叫「${name}」的工作表`);
      const old = s.name;
      eachFormula(doc, (raw) => renameSheetInFormula(raw, old, name));
      s.name = name;
      return;
    }
    case "deleteSheet": {
      const s = need();
      if (doc.sheets.filter((x) => !x.hidden).length <= 1 && !s.hidden) throw bad("至少要保留一个工作表");
      doc.sheets = doc.sheets.filter((x) => x !== s);
      // 工作表级名称跟随作用域销毁。删除来源留下 #REF!，避免误用同名的全簿定义。
      for (const other of doc.sheets) if (other.namedRanges)
        other.namedRanges = other.namedRanges.filter((n) => n.scope !== s.id);
      for (const entry of s.namedRanges ?? []) {
        if (entry.scope === s.id) continue;
        const owner = doc.sheets.find((other) => other.id === entry.scope) ?? doc.sheets[0];
        (owner.namedRanges ??= []).push({ ...entry, range: "#REF!" });
      }
      // 明细表删除后必须断开引用，不能把原地址解释成报表上的同名区域。
      for (const host of doc.sheets) for (const chart of host.charts ?? []) {
        if (chart.sourceSheet !== s.id) continue;
        delete chart.sourceSheet;
        chart.range = "";
      }
      return;
    }
    case "moveSheet": {
      const s = need();
      const rest = doc.sheets.filter((x) => x !== s);
      rest.splice(Math.max(0, Math.min(rest.length, op.index)), 0, s);
      doc.sheets = rest;
      return;
    }
    case "duplicateSheet": {
      const s = need();
      if (op.id && doc.sheets.some((x) => x.id === op.id)) throw bad("工作表 ID 重复");
      let name = String(op.name ?? "").trim();
      if (name && doc.sheets.some((x) => x.name === name)) throw bad(`已经有叫「${name}」的工作表`);
      if (!name) {
        const base = `${s.name} 副本`;
        name = base;
        for (let i = 2; doc.sheets.some((x) => x.name === name); i++) name = `${base}${i}`;
      }
      const copy = JSON.parse(JSON.stringify(s));
      copy.id = op.id ?? uid("s");
      copy.name = name;
      copy.hidden = false;
      // 复制工作表时保留它的局部名称。全簿名称仍指向原始工作表。
      const definitions = namedEntries(doc.sheets);
      if (definitions.length + definitions.filter((e) => e.item.scope === s.id).length > MAX_NAMES) throw bad("复制后名称数量将超出上限");
      delete copy.namedRanges;
      for (const source of doc.sheets) {
        const locals = source.namedRanges?.filter((n) => n.scope === s.id);
        if (!locals?.length) continue;
        const target = source === s ? copy : source;
        (target.namedRanges ??= []).push(...locals.map((n) => ({ ...n, scope: copy.id })));
      }
      for (const pivot of copy.pivots ?? []) {
        if ([s.id, s.name].includes(pivot.source?.sheet)) pivot.source.sheet = copy.id;
      }
      // 同一个复制命令会在本地、服务端和重连时执行。浮动对象必须始终取得相同的新 ID，
      // 否则后续拖动会在服务端插入第二个对象，删除操作也找不到原对象。
      for (const [i, chart] of copy.charts.entries()) chart.id = `c_${copy.id}_${i}`;
      for (const [i, image] of copy.images.entries()) image.id = `i_${copy.id}_${i}`;
      doc.sheets.splice(doc.sheets.indexOf(s) + 1, 0, copy);
      return copy;
    }
    case "sheetProps": {
      const s = need();
      const p = op.props ?? {};
      if ("color" in p) s.color = p.color || undefined;
      if ("hidden" in p) {
        if (p.hidden && doc.sheets.filter((x) => !x.hidden && x !== s).length === 0)
          throw bad("至少要显示一个工作表");
        s.hidden = !!p.hidden;
      }
      if ("gridlines" in p) s.gridlines = !!p.gridlines;
      return;
    }
    case "restoreSheet": {
      // 撤销用：把整张表换回某个快照。
      const idx = doc.sheets.findIndex((x) => x.id === op.data?.id);
      if (idx >= 0) doc.sheets[idx] = JSON.parse(JSON.stringify(op.data));
      else doc.sheets.splice(op.index ?? doc.sheets.length, 0, JSON.parse(JSON.stringify(op.data)));
      return;
    }
    case "restoreWorkbook": {
      if (!Array.isArray(op.sheets) || !op.sheets.length || new Set(op.sheets.map((s) => s.id)).size !== op.sheets.length) throw bad("无法还原工作表");
      doc.sheets = JSON.parse(JSON.stringify(op.sheets));
      if (op.title) doc.title = op.title;
      return;
    }

    case "dedupe": {
      const s = need();
      const b = parseRange(op.range);
      if (b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS) throw bad("检测范围超出工作表上限");
      applyDedupe(s, b, op.rows, op.duplicates);
      return;
    }
    case "sort": {
      const s = need();
      // 按计算后的值排序（公式按结果排），在同一批操作里先写的值也要算进去
      let evaluate;
      const { values, spills } = evaluateWorkbook(doc.sheets, { onRules: (reader) => { evaluate = reader; } });
      const vals = { ...(spills[s.name] ?? {}), ...(values[s.name] ?? {}) };
      sortRange(s, op.range, op.keys ?? [{ col: parseRange(op.range).c0, asc: true }], !!op.hasHeader, vals, op, evaluate);
      return;
    }
    case "filter": {
      const s = need();
      s.filter = op.filter ? filterSettings(op.filter) : null;
      return;
    }
    case "sparkline": {
      const s = need();
      const all = s.sparklines ?? [];
      const key = (v) => typeof v === "string" && v.length > 0;
      if (op.action === "remove" && key(op.group ?? op.id)) {
        s.sparklines = all.filter((x) => (op.group ? x.group !== op.group : x.id !== op.id));
        return;
      }
      if (op.action !== "set" || !key(op.group) || !Array.isArray(op.items) || !op.items.length) throw bad("迷你图设置无效");
      const rest = all.filter((x) => x.group !== op.group);
      const previous = new Set(all.filter((x) => x.group === op.group).map((x) => x.cell));
      const occupied = new Set(rest.map((x) => x.cell));
      const ids = new Set(rest.map((x) => x.id));
      let rows = s.rows, cols = s.cols;
      for (const input of op.items) {
        const item = sparklineItem(input, op.group, input?.id ?? uid("sp"));
        if (!key(item.id) || ids.has(item.id)) throw bad("迷你图标识无效或重复");
        if (occupied.has(item.cell)) throw bad(item.cell + " 已有迷你图，请更换放置位置");
        const style = s.styles[item.cell];
        if (!previous.has(item.cell) && (s.cells[item.cell] != null || style?.img || style?.files?.length)) throw bad(item.cell + " 已有内容，请选择空白位置");
        const { col, row } = parseRef(item.cell);
        const b = parseRange(item.range);
        rows = Math.max(rows, row + 1, b.r1 + 1);
        cols = Math.max(cols, col + 1, b.c1 + 1);
        occupied.add(item.cell);
        ids.add(item.id);
        rest.push(item);
      }
      s.sparklines = rest;
      s.rows = rows;
      s.cols = cols;
      return;
    }
    case "filterView": {
      const s = need();
      const list = s.filterViews;
      const id = op.view?.id ?? op.id;
      const i = list.findIndex((v) => v.id === id);
      switch (op.action) {
        case "add":
          if (i >= 0) throw bad("该筛选视图已存在");
          list.push(filterView({ ...op.view, id: id ?? uid("fv"), name: op.view?.name ?? `筛选视图 ${list.length + 1}` }));
          return;
        case "update":
          if (i < 0) throw bad("没有这个筛选视图");
          list[i] = filterView({ ...list[i], ...op.view });
          return;
        case "criteria":
          if (i < 0) throw bad("没有这个筛选视图");
          list[i] = { ...list[i], ...withCriterion(list[i], op.col, op.criteria) };
          return;
        case "restore": {
          const view = op.view ? filterView(op.view) : null;
          if (i >= 0) list.splice(i, 1);
          if (view) list.splice(Math.max(0, Math.min(list.length, op.index)), 0, view);
          return;
        }
        case "remove":
          if (i >= 0) list.splice(i, 1);
          return;
        default:
          throw bad("筛选视图操作不对");
      }
    }
    case "filterCriteria": {
      const s = need();
      if (!s.filter) throw bad("这个工作表还没有筛选");
      s.filter = withCriterion(s.filter, op.col, op.criteria);
      return;
    }
    case "restoreRules": {
      const s = need();
      if (!["condFormats", "validations"].includes(op.field) || !Array.isArray(op.items)) throw bad("规则类型不正确");
      for (const item of op.items) {
        if (!item?.rule || typeof item.rule.kind !== "string" || typeof item.id !== "string") throw bad("规则内容不正确");
        if (typeof item.range !== "string") throw bad("规则范围不正确");
        const areas = conditionAreas(item.range);
        if (op.field === "validations" && (areas.length !== 1 || /[,，]/.test(item.range))) throw bad("数据验证范围不正确");
        if (item.rule.kind === "list" && !Array.isArray(item.rule.options)) throw bad("下拉列表选项不正确");
      }
      s[op.field] = structuredClone(op.items);
      return;
    }
    case "validation": {
      const s = need();
      const ranges = op.ranges ?? [op.range];
      if (!Array.isArray(ranges) || !ranges.length || (op.id != null && typeof op.id !== "string")) throw bad("数据验证范围不正确");
      const areas = ranges.map((range) => ruleArea(range, "数据验证"));
      const budget = new EditBudget("数据验证");
      if (op.rule) {
        if (!["list", "checkbox", "date", "number", "textLength"].includes(op.rule.kind)) throw bad("数据验证规则不正确");
        if (op.rule.kind === "list" && (!Array.isArray(op.rule.options) ||
            op.rule.options.some((o) => typeof o?.value !== "string"))) throw bad("下拉列表选项不正确");
        // 一条带很多选项的下拉规则会写入每个可见段，按展开后的数据量检查。
        budget.add(areas.length, 48 + (op.id ? jsonBytes(op.id) : 12) + jsonBytes(op.rule));
      }
      if (op.action === "update") {
        // 仅允许命中已核验的 id 和范围。源数据刷新或批量修改同设置列表不能改变规则的层级。
        if (!Array.isArray(op.ids) || op.ids.length !== ranges.length || op.ids.some((v) => typeof v !== "string")) throw bad("缺少对应的数据验证规则");
        const targets = new Map(op.ids.map((id, i) => [id, ranges[i]]));
        if (targets.size !== ranges.length) throw bad("数据验证规则重复");
        const next = s.validations.flatMap((v) => {
          if (!targets.has(v.id) || targets.get(v.id) !== v.range) return [v];
          targets.delete(v.id);
          return op.rule ? [{ ...v, rule: op.rule }] : [];
        });
        if (targets.size) throw bad("数据验证范围已变化，请重新核对");
        s.validations = next;
        return;
      }
      // 引用数据更新时只替换对应规则，保留区域内单独覆盖的规则和原优先级。
      if (op.id && ranges.length === 1) {
        const i = s.validations.findIndex((v) => v.id === op.id && v.range === ranges[0]);
        if (i >= 0) {
          if (op.rule) s.validations[i] = { ...s.validations[i], rule: op.rule };
          else s.validations.splice(i, 1);
          return;
        }
      }
      const bands = rowBands(areas);
      if (!op.rule) {
        // 清除时在所有层上挖掉选区。按可见行批量清除时只遍历一次旧规则。
        const ids = new Set(s.validations.map((v) => v.id));
        s.validations = s.validations.flatMap((v) => {
          const b = parseRange(v.range);
          const parts = bands ? subtractBands(b, bands)
            : areas.reduce((remaining, cut) => remaining.flatMap((part) => subtractRange(part, cut)), [b]);
          if (parts.length === 1 && parts[0] === b) return [v];
          if (parts.length > 1) budget.add(parts.length - 1, 60 + jsonBytes(v));
          return parts.map((part, j) => {
            let id = v.id;
            if (j) {
              id += "_" + refName(part.c0, part.r0);
              while (ids.has(id)) id += "_";
              ids.add(id);
            }
            return { ...v, id, range: formatRange(part) };
          });
        });
        return;
      }
      // 新规则允许局部覆盖。隔行筛选时对旧规则做二分查找，避免每加入一条都扫描全部旧规则。
      const additions = areas.map((b, i) => ({
        id: op.id && i ? op.id + "_" + i : op.id ?? uid("v"), range: formatRange(b), rule: op.rule,
      }));
      if (bands) {
        s.validations = s.validations.filter((v) => !coveredByBand(parseRange(v.range), bands)).concat(additions);
      } else {
        let items = s.validations.map((v) => ({ v, b: parseRange(v.range) }));
        for (const [i, b] of areas.entries()) {
          items = items.filter(({ b: vb }) => !(vb.c0 >= b.c0 && vb.c1 <= b.c1 && vb.r0 >= b.r0 && vb.r1 <= b.r1));
          items.push({ v: additions[i], b });
        }
        s.validations = items.map(({ v }) => v);
      }
      return;
    }
    case "condFormat": {
      const s = need();
      if (op.action === "remove") s.condFormats = s.condFormats.filter((f) => f.id !== op.id);
      else if (op.action === "clear") {
        clearConditions(s, conditionAreas(op.range));
      } else if (op.action === "move") {
        const i = s.condFormats.findIndex((f) => f.id === op.id);
        if (i >= 0) {
          const [f] = s.condFormats.splice(i, 1);
          s.condFormats.splice(Math.max(0, Math.min(s.condFormats.length, op.index)), 0, f);
        }
      } else {
        const range = conditionAreas(op.format?.range).map(formatRange).join(",");
        const f = { id: op.format?.id ?? uid("f"), range, rule: op.format.rule, style: op.format.style ?? {} };
        const i = s.condFormats.findIndex((x) => x.id === f.id);
        if (i >= 0) s.condFormats[i] = f;
        else s.condFormats.push(f);
      }
      return;
    }
    case "comment": {
      const s = need();
      const pos = typeof op.cell === "string" && /^\$?[A-Z]{1,3}\$?[1-9]\d{0,5}$/i.test(op.cell) ? parseRef(op.cell.replaceAll("$", "")) : null;
      if (!pos || pos.col >= Math.max(MAX_COLS, s.cols) || pos.row >= Math.max(MAX_ROWS, s.rows)) throw bad("评论的单元格位置无效");
      return applyComment(doc, s, refName(pos.col, pos.row), op, ctx, uid);
    }
    case "chart":
    case "image": {
      const s = need();
      const key = op.type === "chart" ? "charts" : "images";
      if (op.action === "remove") s[key] = s[key].filter((c) => c.id !== op.id);
      else {
        if (!op.item || typeof op.item !== "object" || Array.isArray(op.item)) throw bad("缺少对象信息");
        const i = s[key].findIndex((c) => c.id === op.item.id);
        if (op.action === "update" && i < 0) throw bad("该对象已被删除，无法更新");
        if (op.action === "add" && i >= 0) throw bad("对象 ID 重复");
        const restore = op.action === "restore";
        const item = { ...(restore ? undefined : s[key][i]), ...op.item, id: op.item.id ?? uid(key[0]) };
        if (typeof item.id !== "string" || !item.id) throw bad("对象 ID 无效");
        if (op.type === "chart") {
          const source = item.sourceSheet == null ? s : doc.sheets.find((v) => v.id === item.sourceSheet);
          if (!source) throw bad("找不到图表的来源工作表，请重新选择");
          if (source === s) delete item.sourceSheet;
          if ((i < 0 || restore || "type" in op.item) && (typeof item.type !== "string" || !Object.hasOwn(CHART_LABELS, item.type))) throw bad("不支持的图表类型");
          if (item.snapshot && item.range === "") {
            if (item.sourceSheet) throw bad("请同时选择来源工作表中的数据范围");
            if (!validChartSnapshot(item.snapshot)) throw bad("图表内嵌数据无效");
          } else if (!(restore && item.range === "") && (i < 0 || restore || item.sourceSheet !== s[key][i].sourceSheet || item.range !== s[key][i].range)) {
            item.range = normalizeChartRange(item.range, source);
            if (!item.range) throw bad(RANGE_HINT);
            if (i >= 0 && !restore && item.sourceSheet !== s[key][i].sourceSheet && !op.item.options && item.options?.fields)
              item.options = { ...item.options, fields: undefined };
          }
          if (item.range && item.snapshot) {
            delete item.snapshot;
            // 静态系列按顺序编号，重新选择数据后不可把编号当成实际列号。
            if (item.options?.fields) item.options = { ...item.options, fields: undefined };
          }
          if (i < 0 || restore) Object.assign(item, { x: item.x ?? 60, y: item.y ?? 60, w: item.w ?? 480, h: item.h ?? 300, title: item.title ?? "" });
          if (item.title !== undefined && typeof item.title !== "string") throw bad("图表标题无效");
          for (const prop of ["x", "y", "w", "h"]) {
            if (i >= 0 && !(prop in op.item)) continue;
            const size = prop === "w" || prop === "h";
            if (!Number.isFinite(item[prop]) || item[prop] < (size ? 1 : 0) || item[prop] > (size ? 32768 : 1e9)) throw bad("图表位置或大小无效");
          }
          const problem = chartOptionsProblem(item.options ?? {});
          if (problem) throw bad(problem);
        } else {
          const prior = s.images[i];
          if ((!prior || prior.src !== item.src) && !imageSource(item.src)) throw bad("图片格式或地址无效");
          for (const prop of ["x", "y", "w", "h"]) {
            if (prior && item[prop] === prior[prop]) continue;
            const size = prop === "w" || prop === "h";
            if (!Number.isFinite(item[prop]) || item[prop] < (size ? 1 : 0) || item[prop] > (size ? 32768 : 1e9)) throw bad("图片位置或大小无效");
          }
        }
        if (i >= 0) s[key][i] = item;
        else if (restore && Number.isInteger(op.index) && op.index >= 0) s[key].splice(op.index, 0, item);
        else s[key].push(item);
      }
      return;
    }
    case "protect": {
      const s = need();
      const prior = op.action === "sheet" ? s.protectSheet : s.protected.find((p) => p.id === op.id);
      if (op.action === "remove") {
        s.protected = s.protected.filter((p) => p.id !== op.id);
        return;
      }
      if (op.action === "sheet" && op.off) {
        delete s.protectSheet;
        return;
      }
      if (op.action === "update" && !prior) throw bad("该保护范围已被删除");
      if (prior && op.action !== "update" && op.action !== "sheet") throw bad("保护范围 ID 重复");
      const input = op.action === "update" ? op.patch ?? {} : op;
      const editors = input.editors ?? prior?.editors ?? [];
      const accounts = input.editorAccounts ?? prior?.editorAccounts ?? [];
      if (!Array.isArray(editors) || editors.some((v) => typeof v !== "string" || !v.trim())) throw bad("协作者名称不正确");
      if (!Array.isArray(accounts) || accounts.some((v) => !v || typeof v.id !== "string" || !v.id || typeof v.kind !== "string" || typeof v.label !== "string")) throw bad("协作者信息不正确");
      const account = ({ id, kind, label }) => ({ id, kind, label });
      const editorAccounts = accounts.filter((v) => editors.includes(v.label)).map(account);
      const ownerIdentity = prior ? prior.ownerIdentity : ctx.visitor?.id ? account(ctx.visitor) : undefined;
      const protection = {
        owner: prior?.owner ?? ctx.visitor?.label ?? "我",
        ...(ownerIdentity && { ownerIdentity }),
        note: String(input.note ?? prior?.note ?? "").trim(),
        editors: [...new Set(editors)],
        ...(editorAccounts.length > 0 && { editorAccounts }),
      };
      if (op.action === "sheet") s.protectSheet = protection;
      else {
        const range = String(input.range ?? prior?.range ?? "").trim();
        if (!/^\$?[a-z]{1,3}\$?[1-9]\d{0,5}(:\$?[a-z]{1,3}\$?[1-9]\d{0,5})?$/i.test(range) || !parseSelectionAddress(range, s)) throw bad("保护范围不正确或超出工作表上限");
        const item = { id: prior?.id ?? op.id ?? uid("p"), range: formatRange(parseRange(range)), ...protection };
        if (prior) s.protected[s.protected.indexOf(prior)] = item;
        else s.protected.push(item);
      }
      return;
    }
    case "insertCells":
    case "deleteCells": {
      // 插入单元格（现有单元格右移/下移）或删除单元格（右侧左移/下方上移）
      const s = need();
      const b = parseRange(op.range);
      const h = b.r1 - b.r0 + 1;
      const w = b.c1 - b.c0 + 1;
      const ins = op.type === "insertCells";
      if (!(ins ? ["down", "right"] : ["up", "left"]).includes(op.shift)) throw bad("单元格移动方向不正确");
      if (b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS) throw bad("单元格超出工作表上限");
      const down = op.shift === "down" || op.shift === "up";
      const axis = down ? "row" : "col", index = down ? b.r0 : b.c0;
      const count = (ins ? 1 : -1) * (down ? h : w);
      const limit = down ? MAX_ROWS : MAX_COLS;
      if (ins) checkInsertSpace(s, axis, index, count, b);
      const affected = down ? { ...b, r1: MAX_ROWS - 1 } : { ...b, c1: MAX_COLS - 1 };
      if (s.pivot || s.pivots?.some((p) => intersects(parseRange(p.out ?? p.at ?? "A1"), affected))) throw bad("不能移动数据透视表的结果区域");
      const merges = s.merges.flatMap((range) => {
        const rect = parseRange(range);
        if (!intersects(rect, affected)) return [range];
        const partial = down ? rect.c0 < b.c0 || rect.c1 > b.c1 : rect.r0 < b.r0 || rect.r1 > b.r1;
        if (partial) throw bad("不能只移动合并单元格的一部分");
        const next = adjustRangeText(range, axis, index, count);
        return next?.includes(":") ? [next] : [];
      });
      eachFormula(doc, (raw, fs) => adjustFormula(raw, {
        formulaSheet: fs.name, targetSheet: s.name, axis, index, count, limit, band: b,
      }));
      const remap = (map) => {
        const out = {};
        for (const [ref, v] of Object.entries(map ?? {})) {
          const { col, row } = parseRef(ref);
          let c = col;
          let r = row;
          if (down && col >= b.c0 && col <= b.c1) {
            if (ins && row >= b.r0) r = row + h;
            if (!ins) {
              if (row >= b.r0 && row <= b.r1) continue;
              if (row > b.r1) r = row - h;
            }
          } else if (!down && row >= b.r0 && row <= b.r1) {
            if (ins && col >= b.c0) c = col + w;
            if (!ins) {
              if (col >= b.c0 && col <= b.c1) continue;
              if (col > b.c1) c = col - w;
            }
          }
          out[refName(c, r)] = v;
        }
        return out;
      };
      s.cells = remap(s.cells);
      s.styles = remap(s.styles);
      s.comments = remap(s.comments);
      s.merges = merges;
      if (ins && down) s.rows = Math.min(MAX_ROWS, s.rows + h);
      if (ins && !down) s.cols = Math.min(MAX_COLS, s.cols + w);
      return;
    }
    case "moveRange":
      if (op.copy === true && enforce && !allows(doc, ctx.visitor, "copy")) throw bad("表格创建者已关闭复制权限");
      moveBlock(need(), op);
      return;
    default:
      throw bad(`不认识的操作：${op.type}`);
  }
}

export function applyOps(doc, ops, ctx) {
  for (const op of ops) applyOp(doc, op, ctx);
  return doc;
}

// ---------------------------------------------------------------- 只读辅助

export function colWidth(sheet, c) {
  return sheet.colWidths[c] ?? DEFAULT_COL_WIDTH;
}
export function rowHeight(sheet, r) {
  return sheet.rowHeights[r] ?? DEFAULT_ROW_HEIGHT;
}

/** 筛选隐藏的行号集合。values: 本表计算后的值。 */
export function filterHiddenRows(sheet, values, displayText = (v) => (v == null ? "" : String(v)), evaluate) {
  const hidden = new Set();
  const f = sheet.filter;
  if (!f) return hidden;
  const b = parseRange(f.range);
  // 按值筛选保存的是排除列表。一次编译为集合，避免每行都扫描整份列表。
  const entries = filterEntries(f, b);
  if (!entries.length) return hidden;
  let rendered;
  const end = Math.min(b.r1, (sheet.rows ?? b.r1 + 1) - 1);
  for (let r = b.r0 + 1; r <= end; r++) {
    for (const { col, crit } of entries) {
      const ref = refName(col, r);
      const v = values?.[ref] ?? null;
      const style = crit.color?.conditional === true ? (rendered ??= colorLookup(sheet, values, evaluate))(ref) : sheet.styles?.[ref];
      if (!matchesCriteria(v, crit, displayText(v, ref), style)) {
        hidden.add(r);
        break;
      }
    }
  }
  return hidden;
}

/**
 * 包含隐藏行、折叠分组和当前筛选结果，用于仅对可见数据执行的操作。
 * @param {((sheet: string, formula: string, col: number, row: number) => boolean) | undefined} [evaluate]
 */
export function nonVisibleRows(sheet, values, display = (v, ref) => formatValue(v, sheet.styles[ref]?.nf), evaluate = undefined) {
  const rows = filterHiddenRows(sheet, values, display, evaluate);
  for (const r of sheet.hiddenRows) rows.add(r);
  for (const g of sheet.groups?.rows ?? []) if (g.collapsed)
    for (let r = Math.max(0, g.start); r <= Math.min(g.end, sheet.rows - 1); r++) rows.add(r);
  return rows;
}

export function nonVisibleCols(sheet) {
  const cols = new Set(sheet.hiddenCols);
  for (const group of sheet.groups?.cols ?? []) if (group.collapsed)
    for (let c = Math.max(0, group.start); c <= Math.min(group.end, sheet.cols - 1); c++) cols.add(c);
  return cols;
}

// 选项数组按不可变方式更新，绘制标签、验证输入和批量转换共享同一份索引。
const listIndexes = new WeakMap();
export function listIndex(options) {
  let index = listIndexes.get(options);
  if (!index) {
    index = new Map(options.map((option) => [option.value, option]));
    listIndexes.set(options, index);
  }
  return index;
}

// 旧工作簿用布尔值，新勾选写入可以参与 SUM 的数字。无效内容不能显示成未勾选。
export function checkboxState(value) {
  if (value == null || value === "" || value === false || value === 0 || value === "0") return false;
  if (value === true || value === 1 || value === "1") return true;
  if (typeof value === "string" && /^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  return null;
}

/**
 * 数据验证：值是否符合规则。空值总是有效。strict 仅决定调用方是否拒绝写入。
 * rule.kind: list（strict 时只能选选项）| checkbox | number | date | textLength
 * number/date/textLength 带 op: between|notBetween|eq|neq|gt|gte|lt|lte 和 a、b
 */
export function checkValidation(rule, v) {
  if (v === null || v === undefined || v === "") return true;
  const cmp = (x, op, a, b) => {
    const A = Number(a);
    const B = Number(b);
    switch (op) {
      case "between":
        return x >= Math.min(A, B) && x <= Math.max(A, B);
      case "notBetween":
        return !(x >= Math.min(A, B) && x <= Math.max(A, B));
      case "eq":
        return x === A;
      case "neq":
        return x !== A;
      case "gt":
        return x > A;
      case "gte":
        return x >= A;
      case "lt":
        return x < A;
      case "lte":
        return x <= A;
      default:
        return true;
    }
  };
  switch (rule?.kind) {
    case "list": {
      const index = listIndex(rule.options);
      return rule.multiple ? String(v).split(",").every((x) => index.has(x.trim())) : index.has(String(v).trim());
    }
    case "checkbox":
      return checkboxState(v) !== null;
    case "number":
      if (typeof v !== "number") return false;
      if (rule.integer && !Number.isInteger(v)) return false;
      return rule.op === "valid" || cmp(v, rule.op, rule.a, rule.b);
    case "date":
      return typeof v === "number" && (rule.op === "valid" || cmp(Math.floor(v), rule.op, rule.a, rule.b));
    case "textLength":
      return cmp(String(v).length, rule.op, rule.a, rule.b);
    default:
      return true;
  }
}

export { mentionsIn } from "./comments.js";

/** 文字改动后调整局部格式：按前后公共部分把区间挪到新位置 */
export function shiftRuns(runs, before, after) {
  if (!runs?.length) return runs ?? [];
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let sfx = 0;
  while (sfx < before.length - p && sfx < after.length - p && before[before.length - 1 - sfx] === after[after.length - 1 - sfx]) sfx++;
  const delEnd = before.length - sfx; // 旧文本里被替换的是 [p, delEnd)
  const delta = after.length - before.length;
  const out = [];
  for (const r of runs) {
    let { start, end } = r;
    // 在一段格式的末尾接着打字时，新字沿用这段格式
    const map = (x, isEnd) =>
      isEnd && x === p && delEnd === p && delta > 0 && r.start < p ? x + delta : x <= p ? x : x >= delEnd ? x + delta : isEnd ? after.length - sfx : p;
    start = map(start, false);
    end = map(end, true);
    if (end > start) out.push({ ...r, start, end });
  }
  return normalizeRuns(out, after.length);
}

/** 合并相邻同样式的区间、去掉空区间和越界部分 */
export function normalizeRuns(runs, len) {
  const keys = ["b", "i", "u", "s", "fc"];
  const styleAt = new Array(len).fill(null).map(() => ({}));
  for (const r of runs ?? []) {
    for (let k = Math.max(0, r.start); k < Math.min(len, r.end); k++) {
      for (const key of keys) if (key in r) {
        if (r[key]) styleAt[k][key] = r[key];
        else delete styleAt[k][key];
      }
    }
  }
  const out = [];
  let cur = null;
  for (let k = 0; k < len; k++) {
    const st = styleAt[k];
    const sig = JSON.stringify(st);
    if (cur && cur.sig === sig) cur.end = k + 1;
    else {
      if (cur && cur.sig !== "{}") out.push({ start: cur.start, end: cur.end, ...JSON.parse(cur.sig) });
      cur = { start: k, end: k + 1, sig };
    }
  }
  if (cur && cur.sig !== "{}") out.push({ start: cur.start, end: cur.end, ...JSON.parse(cur.sig) });
  return out;
}
