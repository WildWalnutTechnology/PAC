// BIFF 和 Numbers 工作簿只在导入线程中解析。只保留显式匹配的工作表元素，不执行宏或读取外部文件。
import { read, set_cptable, utils } from "xlsx";
import * as codepages from "xlsx/dist/cpexcel.full.mjs";
import { isDateFormat } from "../shared/format.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { formatRange, parseRange } from "../shared/formula.js";
import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT, literalCell, newSheet, normalizeWorkbook, uid } from "../shared/model.js";

set_cptable(codepages);

const values = new Map([
  [0, "#NULL!"], [7, "#DIV/0!"], [15, "#VALUE!"], [23, "#REF!"], [29, "#NAME?"], [36, "#NUM!"], [42, "#N/A"],
]);

function cellValue(cell, date1904) {
  // 工作簿外部引用使用文件内最后一次保存的计算值。普通表内、跨表公式保留为可编辑公式。
  if (cell.f && !/\[[^\]]+\][^!]*!/.test(cell.f)) return "=" + cell.f;
  if (cell.t === "e") return values.get(cell.v) ?? "#VALUE!";
  if (cell.t === "z" || cell.v == null) return;
  if (cell.t === "b") return !!cell.v;
  if (cell.t === "n" && Number.isFinite(cell.v)) {
    if (date1904 && isDateFormat(cell.z) && /[yd]/i.test(cell.z.replace(/"[^"]*"/g, ""))) return cell.v + 1462;
    return cell.v;
  }
  const text = String(cell.v);
  return cell.z === "@" ? text : literalCell(text);
}

function cellStyle(cell) {
  const style = {};
  if (typeof cell.z === "string" && cell.z && cell.z !== "General") style.nf = cell.z;
  const rgb = cell.s?.fgColor?.rgb;
  if (cell.s?.patternType === "solid" && /^[a-f0-9]{6}$/i.test(rgb)) style.bg = "#" + rgb.toLowerCase();
  const link = cell.l?.Target;
  if (typeof link === "string" && /^(?:https?:\/\/|mailto:|#)/i.test(link)) style.link = link;
  return style;
}

function convertSheet(name, source, hidden, date1904, numbers) {
  const sheet = newSheet(name, uid("s"));
  if (hidden) sheet.hidden = true;
  source["!cols"]?.forEach((column, i) => {
    if (column?.hidden) sheet.hiddenCols.push(i);
    const width = Math.round(column?.width * 7.5);
    if (width > 0 && width !== DEFAULT_COL_WIDTH) sheet.colWidths[i] = width;
  });
  source["!rows"]?.forEach((row, i) => {
    if (row?.hidden) sheet.hiddenRows.push(i);
    const height = Math.round(row?.hpt / 0.75);
    if (height > 0 && height !== DEFAULT_ROW_HEIGHT) sheet.rowHeights[i] = height;
  });
  const at = new Date().toISOString();
  for (const ref of Object.keys(source)) {
    if (!/^[A-Z]+[1-9]\d*$/.test(ref)) continue;
    const { r, c } = utils.decode_cell(ref);
    if (r >= MAX_ROWS || c >= MAX_COLS) throw new RangeError("数据超过单张工作表的 " + MAX_ROWS + " 行或 " + MAX_COLS + " 列，请拆分文件后导入");
    const cell = source[ref];
    let value = cellValue(cell, date1904);
    // Numbers 十进制尾数解码可能落在相邻的双精度值上，只还原距安全整数一步以内的偏差。
    if (numbers && typeof value === "number" && !Number.isInteger(value) && Math.abs(value) < Number.MAX_SAFE_INTEGER &&
      Math.abs(value - Math.round(value)) <= Number.EPSILON * Math.abs(value)) value = Math.round(value);
    if (value !== undefined && value !== "") sheet.cells[ref] = value;
    const style = cellStyle(cell);
    if (Object.keys(style).length) sheet.styles[ref] = style;
    if (cell.c?.length) {
      const items = cell.c.map((c) => ({
        id: uid("m"), author: c.a || "导入", text: String(c.t ?? "").replace(/[\u0000-\u0008]+$/g, ""), at,
      })).filter((c) => c.text);
      if (items.length) sheet.comments[ref] = { id: uid("t"), items };
    }
  }
  sheet.merges = (source["!merges"] ?? []).map((m) => utils.encode_range(m)).filter((m) => m.includes(":"));
  const range = source["!autofilter"]?.ref;
  if (range && /^[A-Z]{1,3}\d+:[A-Z]{1,3}\d+$/.test(range)) sheet.filter = { range: formatRange(parseRange(range)), criteria: {} };
  return sheet;
}

export function fromBinaryBook(bytes, numbers = false) {
  const book = read(bytes, {
    type: "buffer", cellStyles: true, cellFormula: !numbers, cellNF: true,
    cellHTML: false, cellText: false, cellDates: false, bookVBA: false, bookFiles: false,
  });
  const { SheetNames: names, Sheets, Workbook } = book;
  if (!names.length) throw new Error("No worksheets");
  const sheets = names.flatMap((name, i) => {
    const source = Sheets[name];
    if (!source || ["macro", "dialog", "chart"].includes(source["!type"])) return [];
    return [convertSheet(name, source, Workbook?.Sheets?.[i]?.Hidden, Workbook?.WBProps?.date1904, numbers)];
  });
  if (!sheets.length) throw new Error("No worksheets");
  if (sheets.every((s) => s.hidden)) sheets[0].hidden = false;
  return normalizeWorkbook({ sheets }).sheets;
}
