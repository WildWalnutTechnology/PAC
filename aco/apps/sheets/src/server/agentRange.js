// Agent 读取大表时按行分页。返回原表坐标，筛选结果不能直接当成连续写入的位置。
import { evaluateWorkbook, formatRange, indexToCol, isError, isFormulaCell, parseRef, refName, usedBounds } from "../shared/formula.js";
import { formatValue } from "../shared/format.js";
import { conditionAreas, formatOnly, intersects, MAX_COLS, MAX_ROWS, nonVisibleCols, nonVisibleRows, parseSelectionAddress, sheetById } from "../shared/model.js";
import { createCondStyleLookup } from "../shared/condition.js";
import { conditionInfo, conditionStyle } from "./conditionalInput.js";
import { validationsIn } from "./validation.js";

const PAGE_CELLS = 10000;
export const pageProperties = {
  offset: { type: "integer", minimum: 0, description: "跳过的结果行数。翻页沿用原范围，将 nextOffset 传回这里" },
  limit: { type: "integer", minimum: 1, maximum: PAGE_CELLS, description: "最多返回几行。每页至多一万格，含大段文字时可能提前换页" },
  skipEmpty: { type: "boolean", description: "跳过当前范围内没有内容和公式的行，返回原表行号 rowNumbers" },
  visibleOnly: { type: "boolean", description: "排除共享筛选、折叠和手动隐藏的行列，返回原表行号 rowNumbers 和列名 columns" },
  view: { type: "string", description: "按已保存的筛选视图 ID 或名称读取可见数据，不改变共享筛选" },
  withFormat: { type: "boolean", description: "返回 styles 单元格格式和 sparklines 迷你图，按原表地址索引，不含附件或提醒" },
  withConditional: { type: "boolean", description: "返回本页范围内条件格式 conditionalFormats（含 id、priority）及每格命中的叠加样式 conditionalStyles，不改变原单元格样式" },
};
export const readVersion = { type: "integer", minimum: 0, description: "可传上一页的 version。工作簿变更时返回 version_conflict，请从第一页重读" };

export function verifyRead(doc, version) {
  if (version === undefined) return;
  if (!Number.isSafeInteger(version) || version < 0) throw new Error("expectedVersion 应为非负整数");
  if (version !== doc.version) {
    throw Object.assign(new Error("工作簿已经更新，请从第一页重新读取"), { code: "version_conflict", status: 409 });
  }
}

export function viewByName(sheet, key) {
  if (!key || typeof key !== "string") throw new Error("请指定有效的筛选视图名称或 ID");
  const match = sheet.filterViews.find((v) => v.id === key);
  if (match) return match;
  const matches = sheet.filterViews.filter((v) => v.name === key);
  if (matches.length > 1) throw new Error("存在同名筛选视图，请传入视图 ID");
  if (!matches.length) throw new Error("找不到筛选视图，请通过 sheet.list 核对");
  return matches[0];
}

// 与打开该视图时的网格一致，先切换计算所用的筛选，再求 SUBTOTAL / AGGREGATE 等可见性相关公式。
export function evaluateView(doc, sheet, view, options) {
  const sheets = view ? doc.sheets.map((s) => s.id === sheet.id ? { ...s, filter: view } : s) : doc.sheets;
  let evaluate;
  const result = evaluateWorkbook(sheets, { ...options, onRules: (reader) => {
    evaluate = reader;
    options?.onRules?.(reader);
  } });
  return { ...result, evaluate };
}

export function boundsOf(range, sheet) {
  const b = typeof range === "string" && parseSelectionAddress(range, sheet);
  if (!b) throw new Error("请指定有效的单元格范围，最多 " + MAX_ROWS + " 行、" + MAX_COLS + " 列");
  return b;
}

export function checkMatrix(matrix, field, r0 = 0, c0 = 0) {
  if (!Array.isArray(matrix) || !matrix.length || matrix.length + r0 > MAX_ROWS) throw new Error(field + " 应为非空二维数组，且不能超出工作表行数上限");
  let width = 0;
  for (const row of matrix) {
    if (!Array.isArray(row) || row.length + c0 > MAX_COLS) throw new Error(field + " 应为二维数组，且不能超出工作表列数上限");
    if (row.some((v) => v != null && typeof v !== "string" && typeof v !== "boolean" && !Number.isFinite(v)))
      throw new Error("单元格只能使用文字、数字、布尔值或 null");
    width = Math.max(width, row.length);
  }
  if (!width) throw new Error("请提供至少一个要写入的单元格");
  return width;
}

function rowIndices(b, computed, sheet, hiddenRows, hiddenCols, skipEmpty) {
  if (!skipEmpty) {
    const rows = [];
    for (let r = b.r0; r <= b.r1; r++) if (!hiddenRows?.has(r)) rows.push(r);
    return rows;
  }
  const rows = new Set();
  for (const ref of Object.keys(computed)) {
    const { col, row } = parseRef(ref);
    if (row < b.r0 || row > b.r1 || col < b.c0 || col > b.c1 || hiddenRows?.has(row) || hiddenCols?.has(col)) continue;
    const v = computed[ref];
    if ((v != null && v !== "") || isFormulaCell(sheet.cells[ref], sheet.styles[ref])) rows.add(row);
  }
  for (const sp of sheet.sparklines ?? []) {
    const { col, row } = parseRef(sp.cell);
    if (row >= b.r0 && row <= b.r1 && col >= b.c0 && col <= b.c1 && !hiddenRows?.has(row) && !hiddenCols?.has(col)) rows.add(row);
  }
  return [...rows].sort((a, b) => a - b);
}

export function readRange(doc, sheetName, range, options = {}) {
  const { withText, withValidation, withFormat, skipEmpty, offset = 0, limit = PAGE_CELLS, opts = {} } = options;
  const sheet = typeof sheetName === "object" && sheetName ? sheetName :
    sheetName ? sheetById(doc, sheetName) : doc.sheets.find((s) => !s.hidden) ?? doc.sheets[0];
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_CELLS)
    throw new Error("请指定非负偏移量，每页 1 至 10000 行");
  const view = options.view === undefined ? null : viewByName(sheet, options.view);
  const visible = !!(options.visibleOnly || view);
  let b = range == null ? null : boundsOf(range, sheet);
  const { values: all, spills, evaluate } = evaluateView(doc, sheet, view, opts);
  const computed = spills[sheet.name] ? { ...spills[sheet.name], ...all[sheet.name] } : all[sheet.name];
  const lines = new Map((sheet.sparklines ?? []).map((sp) => [sp.cell, sp]));
  if (!b) {
    let { c1, r1 } = usedBounds(computed);
    for (const ref of lines.keys()) {
      const { col, row } = parseRef(ref);
      c1 = Math.max(c1, col);
      r1 = Math.max(r1, row);
    }
    b = { c0: 0, r0: 0, c1: Math.max(c1, 0), r1: Math.max(r1, 0) };
  }
  const hiddenRows = visible && nonVisibleRows(view ? { ...sheet, filter: view } : sheet, computed, undefined, evaluate);
  const hiddenCols = visible && nonVisibleCols(sheet);
  const columns = [];
  for (let col = b.c0; col <= b.c1; col++) if (!visible || !hiddenCols.has(col)) columns.push(col);
  const rows = columns.length ? rowIndices(b, computed, sheet, hiddenRows || null, hiddenCols || null, skipEmpty) : [];
  const pageSize = Math.min(limit, Math.floor(PAGE_CELLS / Math.max(1, columns.length)));
  const values = [], formulas = [], text = [], styles = {}, rowNumbers = [];
  const sparklines = {};
  const conditionalStyles = {}, conditionalFormats = [];
  const conditional = options.withConditional && createCondStyleLookup(sheet, computed, evaluate);
  let hasFormula = false, length = 0;
  for (let i = offset; i < Math.min(rows.length, offset + pageSize); i++) {
    const r = rows[i], row = [], frow = [], trow = [];
    for (const c of columns) {
      const ref = refName(c, r), st = sheet.styles[ref];
      const raw = sheet.cells[ref], v = computed[ref] ?? null;
      row.push(v);
      const isF = isFormulaCell(raw, st);
      frow.push(isF ? raw : null);
      if (isF) { hasFormula = true; length += raw.length; }
      if (typeof v === "string") length += v.length;
      if (withText) {
        const label = lines.has(ref) && v === null ? "[迷你图]" : st?.img && v === null ? "[图片]" : v === null ? "" : isError(v) ? v : formatValue(v, st?.nf);
        trow.push(label);
        length += label.length;
      }
      if (withFormat && lines.has(ref)) sparklines[ref] = lines.get(ref);
      if (conditional) {
        const rendered = conditionStyle(conditional(ref));
        if (rendered) {
          conditionalStyles[ref] = rendered;
          length += JSON.stringify(rendered).length;
        }
      }
      if (withFormat && st) {
        const style = formatOnly(st);
        if (style) styles[ref] = style;
      }
    }
    rowNumbers.push(r + 1);
    values.push(row);
    if (withText) text.push(trow);
    formulas.push(frow);
    if (!options.localOnly && length >= 1024 * 1024) break;
  }
  const page = rowNumbers.length ? { ...b, r0: rowNumbers[0] - 1, r1: rowNumbers.at(-1) - 1 } : b;
  if (conditional && values.length) {
    for (const [i, f] of sheet.condFormats.entries()) {
      if (!conditionAreas(f.range).some((a) => intersects(a, page))) continue;
      const info = conditionInfo(f, i + 1);
      if (info) conditionalFormats.push(info);
    }
  }
  const next = offset + values.length;
  const paged = next < rows.length || offset > 0 || visible || skipEmpty || options.limit != null;
  return {
    workbook: doc.id, sheet: sheet.name, sheetId: sheet.id, range: formatRange(page), version: doc.version, values,
    ...(paged ? { sourceRange: formatRange(b), offset, totalRows: rows.length } : {}),
    ...(next < rows.length ? { nextOffset: next } : {}),
    ...(visible || skipEmpty ? { rowNumbers, columns: columns.map(indexToCol) } : {}),
    ...(view ? { viewId: view.id } : {}),
    ...(withValidation ? { validations: values.length ? validationsIn(doc, sheet, page, { values: all, spills }) : [] } : {}),
    ...(withFormat ? { styles, sparklines } : {}),
    ...(conditional ? { conditionalStyles, conditionalFormats } : {}),
    ...(hasFormula ? { formulas } : {}),
    ...(withText ? { text } : {}),
  };
}
