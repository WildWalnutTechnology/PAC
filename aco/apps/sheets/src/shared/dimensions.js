// 整行、整列按原坐标移动。to 是放置处的间隙（允许在最后一行/列之后）。
// 只有选中段和被挤开的段改变位置。空白、整列引用和百万格范围均不需要展开。
import { formatRange, parseRange, parseRef, refName } from "./formula.js";
import { chartRanges } from "./charts.js";
import { remapChartFields } from "./chartFields.js";

function bad(message) {
  throw Object.assign(new Error(message), { status: 400, code: "bad_request" });
}

export function dimensionMove({ axis, from, count, to }, size) {
  if (!["row", "col"].includes(axis) || ![from, count, to].every(Number.isSafeInteger) ||
      from < 0 || count < 1 || from + count > size || to < 0 || to > size) bad("移动范围超出工作表");
  if (to >= from && to <= from + count) return null;
  const first = Math.min(from, to), last = Math.max(from + count, to) - 1;
  const start = to < from ? to : to - count;
  const split = to < from ? from : from + count;
  const index = (i) => {
    if (i < first || i > last) return i;
    if (i >= from && i < from + count) return start + i - from;
    return i + (to < from ? count : -count);
  };
  function intervals(lo, hi) {
    if (hi < first || lo > last || (lo <= first && last <= hi)) return [[lo, hi]];
    let at = lo;
    const pieces = [];
    for (const end of [first, split, last + 1]) {
      if (end <= lo || end > hi) continue;
      pieces.push([index(at), index(end - 1)]);
      at = end;
    }
    pieces.push([index(at), index(hi)]);
    const out = [];
    for (const part of pieces.sort(([a], [b]) => a - b)) {
      const prev = out.at(-1);
      if (prev && prev[1] + 1 === part[0]) prev[1] = part[1];
      else out.push(part);
    }
    return out;
  }
  const one = (lo, hi, name) => {
    const ranges = intervals(lo, hi);
    if (ranges.length !== 1) bad("移动后" + name + "将不再连续，请调整范围");
    return ranges[0];
  };
  const lo = axis === "row" ? "r0" : "c0", hi = axis === "row" ? "r1" : "c1";
  const areas = (b) => intervals(b[lo], b[hi]).map(([a, z]) => ({ ...b, [lo]: a, [hi]: z }));
  const ref = (key) => {
    const pt = parseRef(key);
    pt[axis] = index(pt[axis]);
    return refName(pt.col, pt.row);
  };
  return { axis, first, last, start, split, index, intervals, one, lo, hi, areas, ref };
}

function mapFields(map, index) {
  return Object.fromEntries(Object.entries(map ?? {}).map(([key, value]) => [/^\d+$/.test(key) ? index(Number(key)) : key, value]));
}

/** 表头不能移动到数据中间，筛选记录的列号是绝对列号。 */
function tableRange(range, move, name) {
  const b = parseRange(range);
  const [start, end] = move.one(b[move.lo], b[move.hi], name + "范围");
  if (move.axis === "row" && move.index(b.r0) !== start) bad("无法将" + name + "的表头移入数据行");
  return formatRange({ ...b, [move.lo]: start, [move.hi]: end });
}

export function moveFilter(filter, move) {
  if (!filter) return filter;
  const range = tableRange(filter.range, move, "筛选");
  return { ...filter, range, criteria: move.axis === "col" ? mapFields(filter.criteria, move.index) : filter.criteria };
}

export function movePivotSource(pivot, sheet, move) {
  if (!pivot || ![sheet.id, sheet.name].includes(pivot.source?.sheet)) return pivot;
  const range = tableRange(pivot.source.range, move, "透视表数据源");
  return remapPivotSource(pivot, range, move.axis === "col" ? move.index : null);
}

// 所有字段、筛选器和分组配置都以源工作表绝对列号保存。计算字段名保持原样。
export function remapPivotSource(pivot, range, mapColumn) {
  const result = { ...pivot, source: { ...pivot.source, range } };
  if (mapColumn) {
    const field = (col) => /^\d+$/.test(col) ? mapColumn(Number(col)) : col;
    for (const key of ["rows", "cols"]) if (pivot[key]) result[key] = pivot[key].map(field);
    if (pivot.values) result.values = pivot.values.map((v) => ({ ...v, col: field(v.col) }));
    for (const key of ["filters", "conds", "fieldOpts"]) if (pivot[key]) result[key] = mapFields(pivot[key], mapColumn);
    for (const [key, opt] of Object.entries(result.fieldOpts ?? {})) {
      if (Number(key) < 0) result.fieldOpts[key] = { ...opt, sourceCol: mapColumn(opt.sourceCol) };
    }
  }
  return result;
}

export function moveChartSource(v, sheet, move) {
  if (v.snapshot) return v;
  const { axis, index, areas } = move;
  const mapped = v.options?.fields ? { ...v, options: remapChartFields(v.options, axis, index, move.ref) } : v;
  const blocks = chartRanges(v.range, sheet);
  if (!blocks) return mapped;
  const range = blocks.flatMap(areas).map(formatRange).join(",");
  if (!chartRanges(range, sheet)) bad("移动后图表数据范围过于分散，请先调整图表");
  return { ...mapped, range };
}

export function moveSheetData(sheet, move) {
  const { axis, first, last, lo, hi, index, split, one, areas, ref } = move;
  const touches = (range) => {
    const b = parseRange(range);
    return first <= b[hi] && b[lo] <= last;
  };
  if (sheet.pivot || sheet.pivots?.some((p) => touches(p.out ?? p.at ?? "A1"))) bad("不能移动数据透视表的结果区域");
  const result = {};
  result.merges = sheet.merges.map((range) => {
    const b = parseRange(range);
    // 即使整个区间仍然连续，调换合并单元格的首格也会隐藏其内容。
    if ([first, split, last + 1].some((i) => i > b[lo] && i <= b[hi]) ||
        index(b[hi]) - index(b[lo]) !== b[hi] - b[lo]) bad("无法移动合并单元格的一部分，请先取消合并");
    return formatRange({ ...b, [lo]: index(b[lo]), [hi]: index(b[hi]) });
  });
  result.filter = moveFilter(sheet.filter, move);
  result.filterViews = (sheet.filterViews ?? []).map((v) => moveFilter(v, move));
  const groupKey = axis === "row" ? "rows" : "cols";
  result.groups = { ...sheet.groups, [groupKey]: sheet.groups[groupKey].map((g) => {
    const [start, end] = one(g.start, g.end, "行列分组");
    return { ...g, start, end };
  }) };
  const sizes = axis === "row" ? "rowHeights" : "colWidths";
  const hidden = axis === "row" ? "hiddenRows" : "hiddenCols";
  result[sizes] = mapFields(sheet[sizes], index);
  result[hidden] = sheet[hidden].map(index).sort((a, b) => a - b);
  for (const key of ["validations", "protected"]) {
    const ids = new Set(sheet[key].map((v) => v.id));
    result[key] = sheet[key].flatMap((v) => areas(parseRange(v.range)).map((b, i) => {
      let id = v.id;
      if (i) {
        id = v.id + "_" + refName(b.c0, b.r0);
        while (ids.has(id)) id += "_";
        ids.add(id);
      }
      return { ...v, id, range: formatRange(b) };
    }));
  }
  result.charts = sheet.charts.map((v) => v.sourceSheet ? v : moveChartSource(v, sheet, move));
  result.sparklines = (sheet.sparklines ?? []).map((v) => {
    const b = parseRange(v.range);
    const [a, z] = one(b[lo], b[hi], "迷你图数据范围");
    return { ...v, cell: ref(v.cell), range: formatRange({ ...b, [lo]: a, [hi]: z }) };
  });
  for (const key of ["cells", "styles", "comments"]) {
    const out = {};
    for (const [addr, value] of Object.entries(sheet[key])) out[ref(addr)] = value;
    result[key] = out;
  }
  return result;
}
