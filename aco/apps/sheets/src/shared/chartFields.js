// 图表的系列和类别引用实际行列。标题内容会变，不能把显示文字用作唯一标识。
import { parseSelectionAddress } from "./addresses.js";
import { chartRanges, chartSpans, indices, MAX_CHART_RANGES } from "./chartRanges.js";
import { isDateFormat } from "./format.js";
import { formatRange, refName } from "./formula.js";
import { MAX_COLS, MAX_ROWS } from "./gridLimits.js";

const slotOf = (rows, field) => (rows ? "row:" : "col:") + field;
const limit = (axis) => axis === "row" ? MAX_ROWS : MAX_COLS;

export function chartNameCell(input, sheet) {
  if (typeof input !== "string" || !/^\$?[A-Z]{1,3}\$?[1-9]\d{0,5}$/i.test(input.trim())) return "";
  const b = parseSelectionAddress(input, sheet);
  return b ? formatRange(b) : "";
}

export function chartFieldProblem(fields) {
  if (fields == null) return "";
  if (typeof fields !== "object" || Array.isArray(fields)) return "系列设置无效";
  for (const [slot, style] of Object.entries(fields)) {
    const match = /^(row|col):(0|[1-9]\d{0,5})$/.exec(slot);
    if (!match || Number(match[2]) >= limit(match[1])) return "图表系列位置无效";
    if (style?.nameRef != null && (!style.nameRef || chartNameCell(style.nameRef) !== style.nameRef)) {
      return "图表名称需要引用本表的单个单元格";
    }
  }
  return "";
}

// 兼容旧文档中按标题保存的系列设置。首次编辑时写入位置，随后源标题更名不会丢失颜色与左右轴。
export function fieldStyle(options, slot, key) {
  const current = options?.fields;
  if (current && Object.hasOwn(current, slot)) return current[slot];
  const legacy = options?.series;
  return legacy && Object.hasOwn(legacy, key) ? legacy[key] : {};
}

export function remapChartFields(options, axis, moveIndex, moveRef) {
  if (!options?.fields) return options;
  const fields = {};
  for (const [slot, style] of Object.entries(options.fields)) {
    const [direction, index] = slot.split(":");
    const moved = direction === axis ? moveIndex(Number(index)) : Number(index);
    if (moved == null || moved < 0 || moved >= limit(direction)) continue;
    const next = { ...style };
    if (next.nameRef) {
      const nameRef = moveRef(next.nameRef);
      if (nameRef) next.nameRef = nameRef;
      else delete next.nameRef;
    }
    fields[direction + ":" + moved] = next;
  }
  return { ...options, fields };
}

function compact(spans) {
  const result = [];
  for (const [lo, hi] of spans) {
    const last = result.at(-1);
    if (last && last[1] + 1 === lo) last[1] = hi;
    else result.push([lo, hi]);
  }
  return result;
}

function pointSpans(blocks, rows, header) {
  const spans = [];
  for (const [lo, hi] of chartSpans(blocks, rows ? "c" : "r")) {
    if (header == null || header < lo || header > hi) spans.push([lo, hi]);
    else {
      if (lo < header) spans.push([lo, header - 1]);
      if (hi > header) spans.push([header + 1, hi]);
    }
  }
  return compact(spans);
}

function blockOf(rows, [start, end], [lo, hi]) {
  return rows ? { c0: lo, c1: hi, r0: start, r1: end } : { c0: start, c1: end, r0: lo, r1: hi };
}

// 面板要能编辑原始数据，不能把隐藏、筛选、汇总或截断后的点位当作源范围。
export function fieldSource(blocks, options, index, header) {
  const rows = !!options?.seriesInRows;
  const slot = slotOf(rows, index);
  const autoName = header == null ? "" : rows ? refName(header, index) : refName(index, header);
  const nameCell = options?.fields?.[slot]?.nameRef ?? autoName;
  const valueRange = pointSpans(blocks, rows, header)
    .map((span) => formatRange(blockOf(rows, [index, index], span))).join(",");
  return { slot, index, autoName, nameCell, valueRange };
}

function sameSpans(a, b) {
  return a.length === b.length && a.every(([lo, hi], i) => lo === b[i][0] && hi === b[i][1]);
}

// 只在新建时推断。后续增删数据不会把用户已经选好的横轴换掉。
export function suggestChartSource(range, type, sheet, values) {
  const plain = { range, seriesInRows: false };
  if (["scatter", "bubble", "wordcloud"].includes(type)) return plain;
  const blocks = chartRanges(range, sheet);
  if (!blocks) return plain;
  const sample = (axis) => {
    const result = [];
    for (const i of indices(blocks, axis)) {
      result.push(i);
      if (result.length >= 16) break;
    }
    return result;
  };
  const cols = sample("c"), rows = sample("r");
  if (cols.length < 2 || rows.length < 2) return plain;
  const kind = (ref) => {
    if (values[ref] == null || values[ref] === "") return "";
    if (!Number.isFinite(values[ref])) return "text";
    return isDateFormat(sheet.styles?.[ref]?.nf) ? "date" : "number";
  };
  const dates = (list) => list.filter((v) => v === "date").length > 1 && list.every((v) => !v || v === "date");
  const horizontal = (r) => cols.map((c) => kind(refName(c, r)));
  const vertical = (c) => rows.map((r) => kind(refName(c, r)));
  const head = horizontal(rows[0]);
  const first = vertical(cols[0]);
  if (dates(head.slice(head[0] === "text" ? 1 : 0)) && !dates(first.slice(1)) &&
      rows.slice(1).some((r) => horizontal(r).includes("number"))) return { range, seriesInRows: true };
  if (!first.slice(1).includes("number") || first.slice(1).includes("text")) return plain;
  const candidates = cols.slice(1).filter((c) => {
    const column = vertical(c);
    return dates(column.slice(column[0] === "text" ? 1 : 0));
  });
  if (candidates.length !== 1) return plain;
  const after = { index: candidates[0] };
  const { patch } = chartFieldPatch({ range }, sheet, {}, { category: true, after });
  return patch ? { range: patch.range, seriesInRows: false } : plain;
}

// 新的值列必须与图表的点逐行对应（按行画图时逐列对应），不能悄悄把错行的数据配到同一天。
export function matchChartField(chart, sheet, header, input) {
  const blocks = chartRanges(chart.range, sheet);
  const rows = !!chart.options?.seriesInRows;
  const selected = chartRanges(input, sheet);
  if (!blocks || !selected) return { problem: "请选择本表内的有效范围" };
  const axis = rows ? "r" : "c";
  const index = selected[0][axis + "0"];
  if (selected.some((b) => b[axis + "0"] !== index || b[axis + "1"] !== index)) {
    return { problem: rows ? "值只能选择一行" : "值只能选择一列" };
  }
  const points = pointSpans(selected, rows, null);
  if (!sameSpans(points, pointSpans(blocks, rows, header)) &&
      !sameSpans(points, pointSpans(blocks, rows, null))) {
    return { problem: rows ? "值的列需与图表数据对齐" : "值的行需与图表数据对齐" };
  }
  return { source: fieldSource(blocks, chart.options, index, header) };
}

// 重新拼合整张图的选区。相邻向量合并成一个矩形，调整顺序后仍保持原有点顺序。
export function chartFieldPatch(chart, sheet, data, edit) {
  const blocks = chartRanges(chart.range, sheet);
  if (!blocks) return { problem: "请先选择有效的图表数据范围" };
  const options = { ...chart.options };
  const rows = !!options.seriesInRows;
  const order = Array.from(indices(blocks, rows ? "r" : "c"));
  const { before, after, category, name, offset } = edit;
  const at = order.indexOf(before?.index);
  if (before && at < 0) return { problem: "该系列已变更，请重新选择" };
  const existing = order.indexOf(after?.index);
  const previousCategory = data.category?.index;
  let hasCategory = previousCategory != null;
  if (offset != null) {
    const other = at + offset;
    if (![-1, 1].includes(offset) || at < 0 || other < 0 || other >= order.length ||
        order[other] === previousCategory || category) return { problem: "无法继续移动该系列" };
    [order[at], order[other]] = [order[other], order[at]];
  } else if (!after) {
    if (at < 0) return { problem: "请选择要移除的字段" };
    order.splice(at, 1);
    if (category) {
      hasCategory = false;
      options.aggregate = false;
    }
  } else if (!before) {
    if (existing >= 0 && !category) return { problem: "数据范围已包含该系列" };
    if (category) {
      if (existing >= 0) order.splice(existing, 1);
      order.unshift(after.index);
      hasCategory = true;
    } else order.push(after.index);
  } else if (existing >= 0) {
    [order[at], order[existing]] = [order[existing], order[at]];
  } else order[at] = after.index;
  if (order.length <= Number(hasCategory)) return { problem: "至少需要保留一个数值系列" };
  if (after && name !== undefined) {
    const nameRef = name ? chartNameCell(name, sheet) : "";
    if (name && !nameRef) return { problem: "名称只能引用一个单元格" };
    const key = data.fields?.find((s) => s.slot === after.slot)?.key;
    const style = { ...fieldStyle(options, after.slot, key) };
    delete style.label;
    if (nameRef && nameRef !== after.autoName) style.nameRef = nameRef;
    else delete style.nameRef;
    options.fields = { ...options.fields, [after.slot]: style };
  }
  options.headerRow = rows ? hasCategory : data.headerRow;
  options.categoryColumn = rows ? data.categoryColumn : hasCategory;
  const spans = compact(order.map((i) => [i, i]));
  const points = pointSpans(blocks, rows, null);
  if (spans.length * points.length > MAX_CHART_RANGES) return { problem: "范围过于分散，请先合并部分选区" };
  const range = spans.flatMap((span) => points.map((p) => formatRange(blockOf(rows, span, p)))).join(",");
  if (!chartRanges(range, sheet)) return { problem: "无法使用该数据范围" };
  return { patch: { options, range } };
}
