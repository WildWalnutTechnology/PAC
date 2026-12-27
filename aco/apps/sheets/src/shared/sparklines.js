// 迷你图是一维数据与一个放置格的对应关系。不会在工作表里写入计算结果。
import { formatRange, parseRange, parseRef, refName } from "./formula.js";
import { MAX_COLS, MAX_ROWS } from "./gridLimits.js";

/** @returns {never} */
function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: "bad_request" });
}

function bounds(text) {
  let b;
  try { if (typeof text === "string") b = parseRange(text); } catch { /* 统一提示 */ }
  if (!b || b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS) invalid("迷你图范围无效或超出工作表上限");
  return b;
}

export function sparklinePairs(data, location) {
  const d = bounds(data), a = bounds(location);
  if (a.r0 === a.r1 && a.c0 === a.c1) {
    if (d.r0 !== d.r1 && d.c0 !== d.c1) invalid("单个迷你图的数据必须是单行或单列");
    return [{ cell: formatRange(a), range: formatRange(d) }];
  }
  if (a.c0 === a.c1 && d.r1 - d.r0 === a.r1 - a.r0) {
    return Array.from({ length: a.r1 - a.r0 + 1 }, (_, i) => ({
      cell: refName(a.c0, a.r0 + i), range: formatRange({ ...d, r0: d.r0 + i, r1: d.r0 + i }),
    }));
  }
  if (a.r0 === a.r1 && d.c1 - d.c0 === a.c1 - a.c0) {
    return Array.from({ length: a.c1 - a.c0 + 1 }, (_, i) => ({
      cell: refName(a.c0 + i, a.r0), range: formatRange({ ...d, c0: d.c0 + i, c1: d.c0 + i }),
    }));
  }
  invalid("迷你图组的每一行或每一列数据都需要一个对应的放置格");
}

const color = (value) => typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);
const axis = (value) => value === "auto" || value === "group" || Number.isFinite(value);
export const sparkMarkers = ["high", "low", "first", "last", "negative", "all"];

export function sparklineOptions(item) {
  const { type, color: line, markers, blanks, min, max, weight } = item;
  if (!["line", "column", "winloss"].includes(type) || !color(line)) invalid("迷你图类型或颜色无效");
  const options = { type, color: line, markers: {} };
  for (const key of sparkMarkers) {
    if (markers?.[key] == null) continue;
    if (!color(markers[key])) invalid("标记颜色无效");
    options.markers[key] = markers[key];
  }
  for (const key of ["showHidden", "reverse", "axis"]) {
    if (item[key] == null) continue;
    if (typeof item[key] !== "boolean") invalid("迷你图显示设置无效");
    options[key] = item[key];
  }
  if (item.axisColor != null) {
    if (!color(item.axisColor)) invalid("坐标轴颜色无效");
    options.axisColor = item.axisColor;
  }
  if (blanks != null) {
    if (!["gap", "zero", "span"].includes(blanks)) invalid("请选择空白单元格的显示方式");
    options.blanks = blanks;
  }
  if (min != null) {
    if (!axis(min)) invalid("最小值无效");
    options.min = min;
  }
  if (max != null) {
    if (!axis(max)) invalid("最大值无效");
    options.max = max;
  }
  if (Number.isFinite(min) && Number.isFinite(max) && min >= max) invalid("最大值应大于最小值");
  if (weight != null) {
    if (!Number.isFinite(weight) || weight <= 0 || weight > 1584) invalid("折线宽度无效");
    options.weight = weight;
  }
  return options;
}

export function sparklineItem(item, group, id) {
  const cell = bounds(item?.cell), b = bounds(item?.range);
  if (cell.c0 !== cell.c1 || cell.r0 !== cell.r1 || (b.c0 !== b.c1 && b.r0 !== b.r1))
    invalid("每个迷你图需要单行或单列数据和一个放置格");
  return { id, group, cell: formatRange(cell), range: formatRange(b), ...sparklineOptions(item) };
}

// 旧工作簿默认跨过空格连线、绘制隐藏数据，用零点作为显示基线。
export function sparkSeries(sp, values, hidden) {
  const b = bounds(sp.range);
  return lineData(sp, b, values, hidden);
}

function lineData(sp, b, values, hidden, keepPoints = true) {
  const points = [];
  let low = Infinity, high = -Infinity, first = -1, last = -1;
  const n = Math.max(b.r1 - b.r0, b.c1 - b.c0);
  for (let i = 0; i <= n; i++) {
    const r = b.r0 === b.r1 ? b.r0 : b.r0 + i, c = b.c0 === b.c1 ? b.c0 : b.c0 + i;
    if (sp.showHidden === false && hidden?.(c, r)) continue;
    const v = values[refName(c, r)];
    const value = Number.isFinite(v) ? v : (v == null || v === "") && sp.blanks === "zero" ? 0 : null;
    if (value != null) {
      low = Math.min(low, value);
      high = Math.max(high, value);
      if (first < 0) first = points.length;
      last = points.length;
    }
    if (keepPoints) points.push(value);
  }
  return { points, low, high, first, last };
}

export function sparkLimits(sp, data, group) {
  const from = (key, field) => {
    if (Number.isFinite(sp[key])) return sp[key];
    const v = sp[key] === "group" && Number.isFinite(group?.[field]) ? group[field] : data[field];
    if (sp.type === "line" && sp[key] != null) return v;
    return key === "min" ? Math.min(0, v) : Math.max(0, v);
  };
  let min = from("min", "low"), max = from("max", "high");
  if (min >= max) {
    if (Number.isFinite(sp.min)) max = min + 1;
    else if (Number.isFinite(sp.max)) min = max - 1;
    else { min--; max++; }
  }
  return { min, max };
}

// 布局在数值、筛选或分组变化时重建。整列图共用稀疏索引，组轴只算极值，不生成组内所有图的数据点。
function lineOf(sp) {
  const b = bounds(sp.range), column = b.c0 === b.c1;
  return { column, fixed: column ? b.c0 : b.r0, lo: column ? b.r0 : b.c0, hi: column ? b.r1 : b.c1,
    visible: sp.showHidden === false, zero: sp.blanks === "zero" };
}

function mergeLines(items) {
  const groups = new Map();
  for (const sp of items) {
    const line = lineOf(sp);
    const key = [line.column, line.fixed, line.visible, line.zero].join("/");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(line);
  }
  const lines = [];
  for (const parts of groups.values()) {
    let last;
    for (const line of parts.sort((a, b) => a.lo - b.lo)) {
      if (last && line.lo <= last.hi + 1) last.hi = Math.max(last.hi, line.hi);
      else lines.push(last = line);
    }
  }
  return lines;
}

// 同一像素最多保留首尾、最高和最低四个点。仍用原下标定位，分段之间不能跨过空白连线。
function drawingPoints(data, width, gaps) {
  const src = data.points, length = src.length;
  if (length <= width * 4) return { ...data, length, positions: null };
  const points = [], positions = [];
  let previous = -1;
  for (let x = 0; x < width; x++) {
    const end = Math.floor((x + 1) * length / width);
    let first = -1, last = -1, low = -1, high = -1;
    for (let i = Math.floor(x * length / width); i < end; i++) {
      if (src[i] === null) continue;
      if (first < 0) first = i;
      if (low < 0 || src[i] < src[low]) low = i;
      if (high < 0 || src[i] > src[high]) high = i;
      last = i;
    }
    if (first < 0) continue;
    for (const i of [first, Math.min(low, high), Math.max(low, high), last]) {
      if (previous === i) continue;
      if (gaps && previous >= 0) {
        for (let j = previous + 1; j < i; j++) {
          if (src[j] !== null) continue;
          points.push(null);
          positions.push(-1);
          break;
        }
      }
      points.push(src[i]);
      positions.push(i);
      previous = i;
    }
  }
  return { ...data, points, positions, length };
}

export class SparkSource {
  constructor(values, hiddenCol, hiddenRow) {
    this.values = values;
    this.hiddenCol = hiddenCol;
    this.hiddenRow = hiddenRow;
    this.indices = new Map();
    this.positions = new Map();
    this.drawings = new Map();
    this.drawnPoints = 0;
  }

  index(column) {
    if (this.indices.has(column)) return this.indices.get(column);
    const byLine = new Map();
    for (const ref of Object.keys(this.values)) {
      const v = this.values[ref];
      if (v == null || v === "") continue;
      const { col, row } = parseRef(ref);
      const key = column ? col : row;
      if (!byLine.has(key)) byLine.set(key, []);
      byLine.get(key).push([column ? row : col, Number.isFinite(v) ? v : null]);
    }
    for (const entries of byLine.values()) entries.sort((a, b) => a[0] - b[0]);
    this.indices.set(column, byLine);
    return byLine;
  }

  // 隐藏行列不占横轴位置，非空文字仍然占位，但不能当数字零。
  position(column) {
    if (this.positions.has(column)) return this.positions.get(column);
    const hidden = column ? this.hiddenRow : this.hiddenCol;
    const prefix = new Uint32Array((column ? MAX_ROWS : MAX_COLS) + 1);
    for (let i = 1; i < prefix.length; i++) prefix[i] = prefix[i - 1] + (hidden(i - 1) ? 0 : 1);
    this.positions.set(column, prefix);
    return prefix;
  }

  scan({ column, fixed, lo, hi, visible, zero }, scale, points = undefined) {
    if (visible && (column ? this.hiddenCol : this.hiddenRow)(fixed)) return;
    const pos = visible ? this.position(column) : null;
    const size = pos ? pos[hi + 1] - pos[lo] : hi - lo + 1;
    if (!size) return;
    if (points) { points.length = size; points.fill(zero ? 0 : null); }
    const entries = this.index(column).get(fixed) ?? [];
    let start = 0, end = entries.length, occupied = 0;
    while (start < end) {
      const i = (start + end) >>> 1;
      if (entries[i][0] < lo) start = i + 1;
      else end = i;
    }
    for (let i = start; i < entries.length && entries[i][0] <= hi; i++) {
      const [at, value] = entries[i];
      if (pos && pos[at] === pos[at + 1]) continue;
      occupied++;
      if (points) points[pos ? pos[at] - pos[lo] : at - lo] = value;
      if (value === null) continue;
      scale.low = Math.min(value, scale.low);
      scale.high = Math.max(value, scale.high);
    }
    if (zero && occupied < size) {
      scale.low = Math.min(0, scale.low);
      scale.high = Math.max(0, scale.high);
    }
  }

  series(sp) {
    const line = lineOf(sp);
    if (line.hi - line.lo < 4096) return sparkSeries(sp, this.values, (c, r) => this.hiddenCol(c) || this.hiddenRow(r));
    const scale = { low: Infinity, high: -Infinity };
    const points = [];
    this.scan(line, scale, points);
    const isPoint = (v) => v !== null;
    return { ...scale, points, first: points.findIndex(isPoint), last: points.findLastIndex(isPoint) };
  }

  drawing(sp, pixels) {
    const width = Math.max(1, Math.ceil(pixels));
    const key = [sp.range, sp.showHidden === false, sp.blanks, width].join("/");
    if (this.drawings.has(key)) return this.drawings.get(key);
    const data = drawingPoints(this.series(sp), width, sp.blanks === "gap");
    if (data.points.length <= 50000) {
      while (this.drawings.size >= 256 || this.drawnPoints + data.points.length > 50000) {
        const oldest = this.drawings.keys().next().value;
        this.drawnPoints -= this.drawings.get(oldest).points.length;
        this.drawings.delete(oldest);
      }
      this.drawings.set(key, data);
      this.drawnPoints += data.points.length;
    }
    return data;
  }

  scale(items) {
    const scale = { low: Infinity, high: -Infinity };
    // 小选区直接访问，避免为几个点建立整张表的索引。
    const ranges = [];
    let size = 0;
    for (const sp of items) {
      const b = bounds(sp.range);
      size += Math.max(b.r1 - b.r0, b.c1 - b.c0) + 1;
      ranges.push(b);
      if (size > 16384) {
        for (const part of mergeLines(items)) this.scan(part, scale);
        return scale;
      }
    }
    const hidden = (c, r) => this.hiddenCol(c) || this.hiddenRow(r);
    for (const [i, sp] of items.entries()) {
      const data = lineData(sp, ranges[i], this.values, hidden, false);
      scale.low = Math.min(scale.low, data.low);
      scale.high = Math.max(scale.high, data.high);
    }
    return scale;
  }
}
