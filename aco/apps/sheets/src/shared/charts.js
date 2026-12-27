// 画布、打印和 XLSX 使用相同的分类、系列、过滤与汇总规则。
import { chartRanges, indices, RANGE_HINT } from "./chartRanges.js";
import { chartFieldProblem, fieldSource, fieldStyle } from "./chartFields.js";
import { chartShares, chartStacks } from "./chartScale.js";
import { formatCell, isDateFormat } from "./format.js";
import { refName, usedBounds } from "./formula.js";
import { MAX_COLS, MAX_ROWS } from "./gridLimits.js";

export { chartRanges, chartSourceRange, MAX_CHART_RANGES, normalizeChartRange, RANGE_HINT } from "./chartRanges.js";

export const SERIES_COLORS = ["#3370ff", "#de7802", "#009c8a", "#7f3bf5", "#d83931", "#0a93c4", "#2ea121", "#b02ab0"];
export const CHART_LABELS = {
  column: "柱状图", bar: "条形图", line: "折线图", area: "面积图", pie: "饼图", donut: "环形图",
  scatter: "散点图", bubble: "气泡图", combo: "组合图", radar: "雷达图", wordcloud: "词云图",
  funnel: "漏斗图", pareto: "排列图", waterfall: "瀑布图",
};
export const MAX_POINTS = 1000;
export const MAX_SERIES = 12;
export const MARKER_SHAPES = { circle: "圆形", square: "方形", diamond: "菱形", triangle: "三角形" };
export const DEFAULT_GAP = 43;
export const CHART_THEMES = {
  standard: { name: "经典", colors: SERIES_COLORS },
  bright: { name: "明亮", colors: ["#4e7fff", "#43b5e8", "#9061f9", "#f9c04e", "#ff855a", "#48b785", "#ff75a1", "#7567e9"] },
  sea: { name: "海洋", colors: ["#2866df", "#04aaae", "#72bbef", "#124696", "#43cec2", "#9875ee"] },
  garden: { name: "自然", colors: ["#17875e", "#78b338", "#ffc043", "#047879", "#c4c838", "#54c39e"] },
  sunset: { name: "暖阳", colors: ["#f08032", "#eb4f66", "#fdc949", "#af5292", "#8c5cdc", "#ffd19c"] },
  blue: { name: "蓝色", colors: ["#245bdb", "#4792fc", "#85c1ff", "#173c84", "#3079ce", "#86b4df"] },
};
export const AGGREGATIONS = { sum: "求和", average: "平均值", count: "计数", max: "最大值", min: "最小值", median: "中位数" };

export function chartColors(theme) {
  return (typeof theme === "string" && Object.hasOwn(CHART_THEMES, theme) ? CHART_THEMES[theme] : CHART_THEMES.standard).colors;
}

export function chartTitle(chart, data, untitled = "未命名图表") {
  if (chart.options?.showTitle === false) return "";
  if (chart.title) return chart.title;
  return data.series.length === 1 && data.series[0].nameRef ? data.series[0].name : untitled;
}

export function chartOptionsProblem(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return "图表设置无效";
  const option = (value, allowed) => value == null || allowed.includes(value);
  const validColor = (c) => c == null || (typeof c === "string" && /^#[\da-f]{6}$/i.test(c));
  const switches = ["labels", "seriesInRows", "headerRow", "categoryColumn", "showTitle", "gridlines",
    "axes", "markers", "showXLabels", "showYLabels", "reverse", "showHidden", "aggregate", "labelAsText"];
  if (switches.some((key) => o[key] != null && typeof o[key] !== "boolean")) return "图表开关设置无效";
  if (!option(o.legend, ["top", "bottom", "right", "none"]) || !option(o.stacked, ["normal", "percent", "none", true, false]) ||
      !option(o.lineType, ["step", "smooth", "straight"]) || !option(o.empty, ["zero", "gap", "connect"]) ||
      !option(o.theme, Object.keys(CHART_THEMES))) return "图表样式无效";
  if ([o.yMin, o.yMax].some((n) => n != null && !Number.isFinite(n))) return "坐标轴范围需要填写有效数字";
  if (o.yMax != null && o.yMin != null && o.yMax <= o.yMin) return "最大值需要大于最小值";
  if ([o.xTitle, o.yTitle, o.subtitle].some((t) => t != null && typeof t !== "string")) return "图表标题无效";
  if (![o.background, o.textColor, o.paretoColor].every(validColor)) return "颜色设置无效";
  if (!option(o.markerShape, Object.keys(MARKER_SHAPES))) return "数据点形状无效";
  if (o.markerSize != null && (!Number.isInteger(o.markerSize) || o.markerSize < 3 || o.markerSize > 18)) return "数据点大小无效";
  if (o.lineWidth != null && (!Number.isFinite(o.lineWidth) || o.lineWidth < 0.5 || o.lineWidth > 8)) return "线条粗细需要在 0.5 到 8 之间";
  if (o.gapWidth != null && (!Number.isInteger(o.gapWidth) || o.gapWidth < 0 || o.gapWidth > 500)) return "柱间距需要填写 0 到 500 之间的整数";
  if ([o.fontSize, o.titleSize].some((size) => size != null && (!Number.isFinite(size) || size < 8 || size > 48))) return "字号无效";
  if (o.labelAngle != null && ![0, 45, 90].includes(o.labelAngle)) return "标签角度无效";
  if (o.paretoLimit != null && (!Number.isInteger(o.paretoLimit) || o.paretoLimit < 1 || o.paretoLimit > MAX_POINTS)) {
    return "类别个数需要填写 1 到 " + MAX_POINTS + " 之间的整数";
  }
  if (!option(o.aggregation, Object.keys(AGGREGATIONS))) return "分类汇总方式无效";
  const fieldProblem = chartFieldProblem(o.fields);
  if (fieldProblem) return fieldProblem;
  if (o.series != null && (typeof o.series !== "object" || Array.isArray(o.series))) return "系列设置无效";
  for (const field of [...Object.values(o.series ?? {}), ...Object.values(o.fields ?? {})]) {
    if (!field || typeof field !== "object" || Array.isArray(field) || !validColor(field.color) ||
        !option(field.type, ["column", "line", "area", "scatter"]) || !option(field.axis, ["left", "right"]) ||
        !option(field.aggregation, Object.keys(AGGREGATIONS)) || !option(field.hidden, [true, false]) ||
        (field.label != null && typeof field.label !== "string")) return "系列设置无效";
  }
  return "";
}

function hiddenSet(sheet, axis, filter) {
  const out = new Set(axis === "rows" ? sheet.hiddenRows : sheet.hiddenCols);
  if (filter) for (const r of filter) out.add(r);
  for (const g of sheet.groups?.[axis] ?? []) {
    const limit = axis === "rows" ? MAX_ROWS : MAX_COLS;
    if (g.collapsed) for (let i = Math.max(0, g.start); i <= g.end && i < limit; i++) out.add(i);
  }
  return out;
}

function take(it, n) {
  const out = [];
  for (const value of it) {
    out.push(value);
    if (out.length >= n) break;
  }
  return out;
}

function seriesStyle(chart, source, name, i, displayName = name) {
  const s = fieldStyle(chart.options, source.slot, name);
  const colors = chartColors(chart.options?.theme);
  const color = typeof s?.color === "string" && /^#[\da-f]{6}$/i.test(s.color) ? s.color : colors[i % colors.length];
  const style = { color, hidden: s?.hidden === true, aggregation: s?.aggregation ?? chart.options?.aggregation ?? "sum",
    key: name, name: !s.nameRef && typeof s?.label === "string" && s.label.trim() ? s.label.trim() : displayName };
  if (chart.type !== "combo") return style;
  const type = ["column", "line", "area", "scatter"].includes(s?.type) ? s.type : i === 0 ? "column" : "line";
  return { ...style, type, axis: s?.axis === "right" ? "right" : "left" };
}

function addNumber(s, groups, i, v) {
  const prev = s.values[i];
  switch (s.aggregation) {
    case "count": s.values[i] = (prev ?? 0) + 1; break;
    case "min": s.values[i] = Math.min(prev ?? v, v); break;
    case "max": s.values[i] = Math.max(prev ?? v, v); break;
    case "average": {
      const n = groups[i] = (groups[i] ?? 0) + 1;
      s.values[i] = n === 1 ? v : prev * ((n - 1) / n) + v / n;
      break;
    }
    case "median": (groups[i] ??= []).push(v); break;
    default: s.values[i] = (prev ?? 0) + v;
  }
}

// 只保存 Excel 明确内嵌的分类和数值。没有单元格引用时不推测工作表地址。
export function validChartSnapshot(data) {
  const categories = data?.categories, series = data?.series;
  if (!data || Array.isArray(data) || Object.keys(data).some((k) => k !== "categories" && k !== "series") ||
      !Array.isArray(categories) || !categories.length || categories.length > MAX_POINTS ||
      !Array.isArray(series) || !series.length || series.length > MAX_SERIES) return false;
  if (categories.some((v) => typeof v !== "string" || v.length > 512)) return false;
  if (series.some((s) => typeof s?.name !== "string" || s.name.length > 200 || Array.isArray(s) ||
    Object.keys(s).some((k) => k !== "name" && k !== "values") ||
    !Array.isArray(s.values) || s.values.length !== categories.length ||
    s.values.some((n) => n !== null && !Number.isFinite(n)))) return false;
  return categories.reduce((n, s) => n + s.length, 0) <= 32768 &&
    series.some((s) => s.values.some(Number.isFinite));
}

function snapshotData(chart, labels) {
  const { categories, series } = chart.snapshot;
  const fields = series.map((s, index) => {
    const source = { slot: "col:" + index, index, autoName: "", nameCell: "", valueRange: "" };
    const values = chart.options?.empty === "zero" ? s.values.map((v) => v ?? 0) : s.values;
    return { ...source, ...seriesStyle(chart, source, s.name, index), values, ref: null, nameRef: null };
  });
  return checkData(chart, labels, {
    categories, categoryRef: null, categoryNumbers: null, categoryFormat: undefined, fields,
    series: fields.filter((s) => !s.hidden), texts: categories, headerRow: false, categoryColumn: false,
    category: undefined, categoryName: "", nameAt: undefined, truncatedSeries: false, truncatedPoints: false,
  });
}

export function chartData(chart, sheet, values, filterHidden, labels) {
  if (chart.snapshot && !chart.range && validChartSnapshot(chart.snapshot)) return snapshotData(chart, labels);
  const noData = { categories: [], series: [], texts: [], headerRow: false, categoryColumn: false };
  if (chart.sourceSheet && chart.sourceSheet !== sheet.id) return { ...noData, message: "找不到来源工作表，请重新选择数据" };
  const blocks = chartRanges(chart.range, sheet);
  if (!blocks) return { ...noData, message: chart.range ? RANGE_HINT : "数据范围已删除，请重新选择" };
  const o = chart.options ?? {};
  const hideR = o.showHidden ? null : hiddenSet(sheet, "rows", filterHidden);
  const hideC = o.showHidden ? null : hiddenSet(sheet, "cols");
  let rowBlocks = blocks;
  if (blocks.some((b) => b.r1 - b.r0 >= MAX_POINTS)) {
    const { r1 } = usedBounds(values);
    rowBlocks = blocks.map((b) => ({ ...b, r1: Math.min(b.r1, r1) })).filter((b) => b.r0 <= b.r1);
  }
  const rows = () => indices(rowBlocks, "r", hideR);
  const cols = () => indices(blocks, "c", hideC);
  const sampleRows = take(rows(), 16), sampleCols = take(cols(), 16);
  if (!sampleRows.length || !sampleCols.length) return { ...noData, message: "所选范围内没有可见数据" };
  const addr = (i, j) => o.seriesInRows ? refName(j, i) : refName(i, j);
  const val = (ref) => values[ref] ?? null;
  const nf = (ref) => sheet.styles?.[ref]?.nf;
  const text = (ref) => val(ref) == null ? "" : formatCell(val(ref), nf(ref)).text;
  const numericXY = chart.type === "bubble" || chart.type === "scatter";
  const kind = (ref) => {
    const v = val(ref);
    if (v === "" || v === null) return "empty";
    return typeof v === "string" || (!numericXY && isDateFormat(nf(ref))) ? "label" : "number";
  };
  const head = sampleCols.map((c) => kind(refName(c, sampleRows[0])));
  const beneath = sampleRows.slice(1);
  const leading = sampleCols.length > 1 ? head.slice(1) : head;
  const dataBelow = beneath.some((r) => sampleCols.some((c) => Number.isFinite(val(refName(c, r)))));
  const headerRow = o.headerRow ?? (leading.includes("label") && !leading.includes("number") && dataBelow);
  const first = sampleRows.slice(headerRow ? 1 : 0).map((r) => kind(refName(sampleCols[0], r)));
  const categoryColumn = o.categoryColumn ?? (sampleCols.length > 1 && first.includes("label") && !first.includes("number"));

  // 转置后仍以物理上的「首行、首列」解释开关。先限制系列条数，再逐个分类处理数据。
  const hasLabels = o.seriesInRows ? headerRow : categoryColumn;
  const hasNames = o.seriesInRows ? categoryColumn : headerRow;
  const fields = take(o.seriesInRows ? rows() : cols(), MAX_SERIES + 2);
  const points = o.seriesInRows ? cols() : rows();
  // 只有原本就是单列（转置后单行）的记录才按次数统计。隐藏数值列不能把已有图表切换成计数。
  if (chart.type === "pareto" && fields.length === 1 &&
      take(indices(blocks, o.seriesInRows ? "r" : "c"), 2).length === 1) {
    const nameAt = hasNames ? points.next().value : null;
    const category = fieldSource(blocks, o, fields[0], nameAt);
    const counts = new Map();
    for (const point of points) {
      const key = text(addr(fields[0], point));
      if (key !== "") counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const freq = { ...category, ...seriesStyle(chart, category, "频次", 0, labels?.frequency), values: [...counts.values()],
      hidden: false, aggregation: "count", ref: null, nameRef: null };
    return checkData(chart, labels, {
      categories: [...counts.keys()], series: [freq], fields: [freq], texts: [], headerRow, categoryColumn,
      category, nameAt, categoryName: category.nameCell ? text(category.nameCell) : "", frequency: true,
    });
  }
  const label = hasLabels ? fields.shift() : null;
  const nameAt = hasNames ? points.next().value : null;
  const category = label == null ? undefined : fieldSource(blocks, o, label, nameAt);
  const truncatedSeries = fields.length > MAX_SERIES;
  fields.length = Math.min(fields.length, MAX_SERIES);
  const names = new Set();
  const series = fields.map((field, i) => {
    const source = fieldSource(blocks, o, field, nameAt);
    const ref = source.nameCell;
    const title = ref && text(ref);
    const base = title || "系列" + (i + 1);
    let name = base, suffix = 2;
    while (names.has(name)) name = base + " (" + suffix++ + ")";
    names.add(name);
    // The series key also locates styles in older files. Localize the generated caption only.
    const display = !title && labels?.series ? labels.series(i + 1) + name.slice(base.length) : name;
    const style = seriesStyle(chart, source, name, i, display);
    return { values: [], nameRef: title && title === style.name ? ref : null, ...source, ...style };
  });
  const groups = fields.map(() => []);
  const categories = [], texts = [], rawLabels = [];
  const index = new Map();
  let start, end, truncatedPoints = false, continuous = true, lastData = -1;
  for (const point of points) {
    if (!o.aggregate && categories.length >= MAX_POINTS) {
      truncatedPoints = true;
      break;
    }
    const key = label == null ? String(categories.length + 1) : text(addr(label, point));
    const prior = o.aggregate ? index.get(key) : undefined;
    const i = prior ?? categories.length;
    if (i >= MAX_POINTS) {
      truncatedPoints = true;
      if (label == null) break;
      continue;
    }
    if (start == null) start = point;
    if (end != null && point !== end + 1) continuous = false;
    end = point;
    if (prior == null) {
      categories.push(key);
      if (o.aggregate) index.set(key, i);
      if (chart.type === "wordcloud") texts.push(label == null && fields.length ? text(addr(fields[0], point)) : key);
    }
    if (label != null) {
      const v = val(addr(label, point));
      // 筛选或不连续选区不能从 start+i 反推原行。汇总后若同名标签对应多个原数值，退回文本类别。
      rawLabels[i] = prior == null || rawLabels[i] === v ? v : null;
    }
    if (label != null && key !== "") lastData = Math.max(lastData, i);
    series.forEach((s, j) => {
      const ref = addr(fields[j], point);
      const raw = val(ref);
      if (raw !== null && raw !== "") lastData = Math.max(lastData, i);
      if (Number.isFinite(raw)) {
        if (!o.aggregate || s.aggregation !== "count") s.nf ??= nf(ref);
        if (o.aggregate) addNumber(s, groups[j], i, raw);
        else s.values[i] = raw;
      } else if (prior == null) s.values[i] = null;
    });
  }

  // 选整列时，数据之后的预留空行不应把图压到左边。
  const count = lastData + 1;
  categories.length = count;
  if (texts.length) texts.length = count;
  const source = (field) => {
    if (field == null || !count || o.aggregate || !continuous) return null;
    const first = addr(field, start);
    return count === 1 ? first : first + ":" + addr(field, start + count - 1);
  };
  for (const [i, s] of series.entries()) {
    s.values.length = count;
    for (let p = 0; p < count; p++) {
      if (o.aggregate && s.aggregation === "median" && groups[i][p]) {
        const nums = groups[i][p].sort((a, b) => a - b);
        const mid = Math.floor(nums.length / 2);
        s.values[p] = nums.length % 2 ? nums[mid] : nums[mid - 1] / 2 + nums[mid] / 2;
      }
      if (!Number.isFinite(s.values[p])) {
        if (s.values[p] != null) s.overflow = true;
        s.values[p] = o.empty === "zero" ? 0 : null;
      }
    }
    s.ref = source(fields[i]);
  }
  const visible = series.filter((s) => !s.hidden);
  const categoryRef = source(label);
  rawLabels.length = label == null ? 0 : count;
  const categoryNumbers = rawLabels.length && rawLabels.every(Number.isFinite) ? rawLabels : null;
  const result = {
    categories, categoryRef, categoryNumbers, categoryFormat: categoryNumbers ? nf(addr(label, start)) : undefined,
    series: visible, fields: series, texts, headerRow, categoryColumn, truncatedSeries, truncatedPoints,
    category, nameAt, categoryName: category?.nameCell ? text(category.nameCell) : "",
  };
  return checkData(chart, labels, result);
}

// 排列图先降序再合并尾项。画布、图片、打印和 XLSX 使用同一组分类及累计值。
function projectPareto(chart, result, labels) {
  const first = result.series[0];
  const raw = first.values;
  if (raw.some((v) => v < 0) || !raw.some((v) => v > 0)) {
    result.message = "排列图需要非负数值，且至少有一个数值大于零";
    return;
  }
  const order = raw.map((_, i) => i);
  // 静态数据中的“其他”已经合并过，合计即使高于单个类别也要留在尾部。
  const grouped = chart.snapshot && ["其他", "其他（合并）"].includes(result.categories.at(-1)) ? order.pop() : undefined;
  order.sort((a, b) => (raw[b] ?? 0) - (raw[a] ?? 0));
  if (grouped != null) order.push(grouped);
  const limit = Math.min(chart.options?.paretoLimit ?? MAX_POINTS, order.length > MAX_POINTS ? MAX_POINTS - 1 : MAX_POINTS);
  const top = order.slice(0, limit);
  const values = top.map((i) => raw[i] ?? 0);
  const categories = top.map((i) => result.categories[i]);
  if (order.length > limit) {
    const other = order.slice(limit).reduce((sum, i) => sum + (raw[i] ?? 0), 0);
    if (!Number.isFinite(other)) { result.message = "其他类别合计超出数值范围，请调整源数据"; return; }
    const otherLabel = labels?.other ?? "其他";
    categories.push(categories.includes(otherLabel) ? (labels?.combined ?? "其他（合并）") : otherLabel);
    values.push(other);
    result.combined = order.length - limit;
  }
  result.series = [{ ...first, values, type: "column", axis: "left", ref: null }];
  result.categories = categories;
  result.categoryRef = null;
  result.categoryNumbers = null;
  result.cumulative = { name: labels?.cumulative ?? "累计占比", type: "line", axis: "right", color: chart.options?.paretoColor ?? chartColors(chart.options?.theme)[1],
    values: chartShares(values, true), nf: "0%" };
}

function exceedsScale(chart, series) {
  const o = chart.options ?? {};
  if (chart.type === "waterfall") {
    const values = series[0].values;
    let sum = 0;
    return (o.reverse ? [...values].reverse() : values).some((v) => !Number.isFinite(sum += v ?? 0));
  }
  if (![true, "normal"].includes(o.stacked) || !["column", "bar", "combo", "area"].includes(chart.type) ||
      !series.some((s) => s.values.some((v) => Math.abs(v) >= Number.MAX_VALUE / series.length))) return false;
  const kind = (s) => chart.type === "combo" ? s.type : chart.type === "bar" ? "column" : chart.type;
  const stacks = chartStacks(series, kind, "normal");
  return series.some((s) => stacks.get(s)?.some((p) => !Number.isFinite(p.end)));
}

function checkData(chart, labels, result) {
  const { texts, series: visible } = result;
  const numericXY = chart.type === "bubble" || chart.type === "scatter";
  if (chart.type === "wordcloud") {
    if (!texts.some(Boolean)) result.message = "请选择包含词语的数据范围";
  } else if (numericXY && (visible.length < (chart.type === "bubble" ? 3 : 2) ||
    !visible.slice(1, chart.type === "bubble" ? 2 : undefined).some((s) => s.values.some((v, i) => v != null && visible[0].values[i] != null && (chart.type !== "bubble" || visible[2].values[i] != null))))) {
    result.message = chart.type === "bubble" ? "请依次选择 X、Y 和气泡大小三个数值系列" : "请至少选择 X、Y 两个数值系列";
  } else if (visible.some((s) => s.overflow) || (visible.length && exceedsScale(chart, visible))) {
    result.message = "图表累计值超出数值范围，请调整源数据或汇总方式";
  } else if (!visible.some((s) => s.values.some((v) => v !== null))) result.message = "所选区域没有可绘制的数字";
  else if (chart.type === "pareto") projectPareto(chart, result, labels);
  else if (["pie", "donut", "funnel"].includes(chart.type) && !visible[0]?.values.some((v) => v > 0)) {
    result.message = "请在第一个系列中选择大于零的数值";
  }
  return result;
}
