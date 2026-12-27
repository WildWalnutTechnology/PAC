// 从常规 Office 图表提取数据来源与基本样式。只接受同表引用，不计算导入图表中的任意公式。
import { createHash } from "node:crypto";
import { parseSelectionAddress } from "../shared/addresses.js";
import { chartShares } from "../shared/chartScale.js";
import { chartData, chartOptionsProblem, MARKER_SHAPES, MAX_POINTS, MAX_SERIES, normalizeChartRange, validChartSnapshot } from "../shared/charts.js";
import { formatRange } from "../shared/formula.js";
import { scan } from "./xlsxArchive.js";

const types = new Map(Object.entries({
  barChart: "column", lineChart: "line", pieChart: "pie", doughnutChart: "donut",
  areaChart: "area", radarChart: "radar", scatterChart: "scatter", bubbleChart: "bubble",
}));
const yes = (v) => v === "1" || v === "true";
const rings = new Set(["pie", "donut"]);
const xy = new Set(["scatter", "bubble"]);

function address(sheet, raw) {
  if (!raw) return null;
  const source = raw.trim();
  const bang = source.lastIndexOf("!");
  if (bang >= 0) {
    let owner = source.slice(0, bang);
    if (owner.startsWith("'") && owner.endsWith("'")) owner = owner.slice(1, -1).replaceAll("''", "'");
    if (owner !== sheet.name) return null;
  }
  const a = source.slice(bang + 1);
  if (!/^\$?[a-z]{1,3}\$?\d+(?::\$?[a-z]{1,3}\$?\d+)?$/i.test(a)) return null;
  return parseSelectionAddress(a, sheet);
}

// 先统一行列方向再匹配标题行。Excel 的分类字段不一定紧邻第一个数值字段。
function mapSources(sheet, type, list, opts) {
  const numeric = xy.has(type);
  const val = numeric ? "yVal" : "val";
  const fields = list.map((s) => address(sheet, s[val]));
  if (!fields.length || fields.some((b) => !b)) return null;
  const x = numeric ? "xVal" : "cat";
  const firstX = list.find((s) => s[x])?.[x];
  const label = address(sheet, firstX);
  if ((numeric || firstX) && !label) return null;
  if (list.some((s) => s[x] && s[x] !== firstX)) return null;
  if (label) fields.unshift(label);
  if (type === "bubble") {
    const sizes = address(sheet, list[0].bubbleSize);
    if (!sizes) return null;
    fields.push(sizes);
  }
  const first = fields[0];
  const rows = first.c0 !== first.c1;
  const index = rows ? "r0" : "c0", lo = rows ? "c0" : "r0", hi = rows ? "c1" : "r1";
  if (fields.some((b) => b[rows ? "r1" : "c1"] !== b[index] || b[lo] !== first[lo] || b[hi] !== first[hi])) return null;
  const names = list.map((s) => address(sheet, s.tx));
  if (names.some((b, i) => list[i].tx && (!b || b.c0 !== b.c1 || b.r0 !== b.r1))) return null;
  const hasNames = names.some((b, i) => b && b[lo] === first[lo] - 1 && b[index] === fields[i + Number(!!label)][index]);
  const spans = [];
  for (const b of fields) {
    const prev = spans.at(-1);
    const end = rows ? "r1" : "c1";
    if (prev && prev[end] + 1 === b[index]) prev[end]++;
    else spans.push({ ...b, [lo]: b[lo] - Number(hasNames) });
  }
  if (new Set(fields.map((b) => b[index])).size !== fields.length) return null;
  const range = normalizeChartRange(spans.map(formatRange).join(","), sheet);
  if (!range) return null;
  opts.seriesInRows = rows;
  opts.headerRow = rows ? !numeric && !!label : hasNames;
  opts.categoryColumn = rows ? hasNames : !numeric && !!label;
  const result = chartData({ type, range, options: { ...opts, showHidden: true } }, sheet, sheet.cells);
  const styles = [];
  list.forEach((s, i) => {
    const field = result.fields?.[i + Number(numeric)];
    if (!field) return;
    const style = {};
    if (s.color) style.color = s.color;
    if (s.name && s.name !== field.key && !s.tx) style.label = s.name;
    if (names[i] && formatRange(names[i]) !== field.nameCell) style.nameRef = formatRange(names[i]);
    if (type === "combo") {
      style.type = s.group.type;
      if (s.group.right) style.axis = "right";
    }
    if (Object.keys(style).length) styles.push([field.slot, style]);
  });
  if (styles.length) opts.fields = Object.fromEntries(styles);
  return range;
}

export async function chartDefinition(entry) {
  if (!entry) return null;
  const stack = [], groups = [], series = [], axes = [];
  const options = { legend: "none" };
  let title = "", group, s, axis, capture, literal;
  let paragraph = 0;
  await scan(entry, (tag, a) => {
    const parent = stack.at(-1);
    stack.push(tag);
    if (tag === "p" && parent === "rich" && !axis && stack.includes("title")) paragraph++;
    if (types.has(tag) && parent === "plotArea") {
      group = { type: types.get(tag), ids: [] };
      groups.push(group);
    }
    if (tag === "ser" && group) {
      s = { group, index: series.length };
      series.push(s);
    }
    if (s) {
      // numLit/strLit 是图表自身的数据。numCache/strCache 只作为引用缓存，不充当独立数据源。
      if (["numLit", "strLit"].includes(tag) && ["cat", "val", "xVal", "yVal", "bubbleSize"].includes(parent)) {
        if (literal || s.literals?.[parent] || series.length > MAX_SERIES) s.invalidLiteral = true;
        literal = { tag, source: parent, points: [], index: -1 };
      }
      if (literal && tag === "ptCount") {
        literal.count = Number(a.val);
        if (!Number.isInteger(literal.count) || literal.count < 1 || literal.count > MAX_POINTS) s.invalidLiteral = true;
      }
      if (literal && tag === "pt" && parent === literal.tag) {
        literal.index = Number(a.idx);
        if (!Number.isInteger(literal.index) || literal.index < 0 || literal.index >= MAX_POINTS ||
          literal.points[literal.index] !== undefined) s.invalidLiteral = true;
      }
      if (tag === "v" && parent === "pt") {
        if (literal && !s.invalidLiteral) capture = { tag, point: true, text: "" };
        if (stack.at(-5) === "tx" && stack.at(-3) === "strCache") capture = { tag, key: "cachedName", text: "" };
      }
      if (tag === "idx" && parent === "ser" && Number.isInteger(Number(a.val))) s.index = Number(a.val);
      if (tag === "f") {
        const key = stack.at(-3);
        if (["tx", "cat", "val", "xVal", "yVal", "bubbleSize"].includes(key)) capture = { tag, key, text: "" };
      }
      if (tag === "v" && parent === "tx") capture = { tag, key: "name", text: "" };
      if (tag === "srgbClr" && !s.color && /^[0-9a-f]{6}$/i.test(a.val)) s.color = "#" + a.val;
      if (tag === "smooth" && yes(a.val)) options.lineType = "smooth";
      if (tag === "symbol" && parent === "marker" && a.val === "none") s.noMarker = true;
      if (tag === "symbol" && parent === "marker" && a.val !== "none") {
        options.markers = true;
        if (Object.hasOwn(MARKER_SHAPES, a.val)) options.markerShape ??= a.val;
      }
      if (tag === "size" && parent === "marker" && Number(a.val) >= 2 && Number(a.val) <= 14) {
        options.markerSize ??= Math.min(18, Math.round(Number(a.val) / 0.75));
      }
      if (tag === "noFill" && parent === "ln" && !stack.includes("marker")) s.noLine = true;
      if (tag === "ln" && parent === "spPr" && ["line", "area", "scatter"].includes(s.group.type)) {
        const width = Math.round(Number(a.w) / 9525 * 100) / 100;
        if (width >= 0.5 && width <= 8) options.lineWidth ??= width;
      }
    }
    if (tag === "catAx" || tag === "valAx" || tag === "dateAx") {
      axis = { tag };
      axes.push(axis);
    }
    if (axis && ["axId", "axPos", "delete", "orientation", "min", "max", "tickLblPos", "crosses"].includes(tag)) axis[tag] = a.val;
    if (axis && tag === "majorGridlines") axis.grid = true;
    if (group && !s) {
      if (tag === "barDir") group.type = a.val === "bar" ? "bar" : "column";
      if (tag === "scatterStyle") group.scatterStyle = a.val;
      if (tag === "gapWidth" && Number.isInteger(Number(a.val)) && Number(a.val) >= 0 && Number(a.val) <= 500) options.gapWidth ??= Number(a.val);
      if (tag === "axId") group.ids.push(a.val);
      if (tag === "grouping" && ["stacked", "percentStacked"].includes(a.val)) options.stacked = a.val === "stacked" ? "normal" : "percent";
    }
    if (group && tag === "showVal" && yes(a.val)) options.labels = true;
    if (tag === "legend") options.legend = "right";
    if (tag === "legendPos") options.legend = a.val === "r" ? "right" : a.val === "t" ? "top" : "bottom";
    if (tag === "dispBlanksAs") options.empty = a.val === "span" ? "connect" : a.val === "zero" ? "zero" : "gap";
    if (tag === "plotVisOnly") options.showHidden = !yes(a.val);
    if (tag === "autoTitleDeleted" && yes(a.val)) options.showTitle = false;
  }, (tag) => {
    if (s && capture?.tag === tag) {
      if (capture.point) {
        if (!literal || literal.index < 0 || capture.text.length > 512) s.invalidLiteral = true;
        else literal.points[literal.index] = capture.text;
      } else s[capture.key] = capture.text;
      capture = null;
    }
    if (s && literal?.tag === tag) {
      const n = literal.count ?? literal.points.length;
      if (!n || n < literal.points.length || literal.tag === "strLit" && literal.source !== "cat") s.invalidLiteral = true;
      if (!s.invalidLiteral) {
        s.literals ??= {};
        s.literals[literal.source] = Array.from({ length: n }, (_, i) => {
          const value = literal.points[i];
          if (literal.source === "cat") return value ?? "";
          if (!value?.trim()) return null;
          const num = Number(value);
          if (!Number.isFinite(num)) s.invalidLiteral = true;
          return num;
        });
      }
      literal = null;
    }
    if (tag === "ser") s = null;
    if (tag === axis?.tag) axis = null;
    if (types.has(tag)) group = null;
    stack.pop();
  }, (text) => {
    if (capture) capture.text += text;
    if (stack.includes("title") && ["t", "v"].includes(stack.at(-1))) {
      if (axis) axis.title = (axis.title ?? "") + text;
      else if (paragraph > 1) options.subtitle = (options.subtitle ?? "") + text;
      else title += text;
    }
  }, 8 * 1024 * 1024);
  if (!groups.length || !series.length || series.length > 128) return null;
  const type = groups.length > 1 ? "combo" : groups[0].type;
  if (type === "combo" && groups.some((g) => !["column", "line", "area"].includes(g.type))) return null;
  if ((type === "bubble" || rings.has(type)) && series.length !== 1) return null;
  options.showTitle = !!title && options.showTitle !== false;
  if (!rings.has(type) && axes.length) {
    for (const g of groups) {
      const axis = axes.find((a) => a.axId === g.ids[1]);
      g.right = axis?.axPos === "r" || axis?.crosses === "max";
    }
    const value = axes.find((a) => a.axId === groups[0].ids[1]);
    const category = axes.find((a) => a.axId === groups[0].ids[0]);
    options.axes = !axes.every((a) => yes(a.delete));
    if (value) {
      options.gridlines = !!value.grid;
      if (Number.isFinite(Number(value.min))) options.yMin = Number(value.min);
      if (Number.isFinite(Number(value.max))) options.yMax = Number(value.max);
    }
    if (category && !xy.has(type)) options.reverse = (category.orientation === "maxMin") !== (type === "bar");
    const [x, y] = type === "bar" ? [value, category] : [category, value];
    if (x?.title) options.xTitle = x.title;
    if (y?.title) options.yTitle = y.title;
    if (x?.tickLblPos === "none") options.showXLabels = false;
    if (y?.tickLblPos === "none") options.showYLabels = false;
  }
  const connected = type === "scatter" && ["smooth", "smoothMarker", "line", "lineMarker"].includes(groups[0].scatterStyle)
    && series.every((s) => !s.noLine);
  if (connected) {
    if (groups[0].scatterStyle.endsWith("Marker") && series.some((s) => !s.noMarker)) options.markers = true;
    if (groups[0].scatterStyle.startsWith("smooth")) options.lineType = "smooth";
    const category = axes.find((a) => a.axId === groups[0].ids[0]);
    options.reverse = category?.orientation === "maxMin";
  }
  return { type, title, options, connected, series: series.sort((a, b) => a.index - b.index) };
}

// 缓存数据、XML 前缀及排版可能被 Office 重写。只比较能映射回工作表的语义字段。
const signature = (value) => createHash("sha256").update(JSON.stringify(value)).digest("base64url");

export function chartSignature(definition) {
  if (!definition) return undefined;
  const { type, series, title, options } = definition;
  const { showTitle, subtitle, ...style } = options;
  return {
    refs: signature(series.map((s) => [s.cat, s.val, s.xVal, s.yVal, s.bubbleSize, s.tx])),
    literals: signature(series.map((s) => s.literals)),
    text: signature([title, subtitle, showTitle]),
    series: signature([type, series.map((s) => [s.name, s.color, s.group.type, s.group.right])]),
    style,
  };
}

// PAC 导出的排列图由降序柱形和累计占比折线组成。只在两条线与数值完全对应时认作排列图。
function paretoLiterals(series) {
  if (series.length !== 2 || series[0].group.type !== "column" || series[1].group.type !== "line" ||
      !series[1].group.right || series[1].name !== "累计占比") return false;
  const values = series[0].literals.val, shares = series[1].literals.val;
  const other = ["其他", "其他（合并）"].includes(series[0].literals.cat?.at(-1));
  if (values.some((v, i) => v == null || v < 0 || (i && v > values[i - 1] && !(other && i === values.length - 1)))) return false;
  const cumulative = chartShares(values, true);
  return cumulative.at(-1) === 1 && shares.every((v, i) => v != null && Math.abs(v - cumulative[i]) < 1e-10);
}

export function readLiteralChart(definition, sheet) {
  if (!definition) return null;
  const { series, title } = definition;
  const options = { ...definition.options };
  let type = definition.type;
  const numeric = xy.has(type);
  const x = numeric ? "xVal" : "cat", y = numeric ? "yVal" : "val";
  if (!series.length || series.length > MAX_SERIES || series.some((s) => s.invalidLiteral || !s.literals?.[y] ||
      ["cat", "val", "xVal", "yVal", "bubbleSize"].some((k) => s[k] != null))) return null;
  const count = series[0].literals[y].length;
  const labels = series[0].literals[x];
  if ((numeric && !labels) || (labels && labels.length !== count)) return null;
  if (series.some((s) => s.literals[y].length !== count ||
      (s.literals[x]?.length !== labels?.length || s.literals[x]?.some((v, i) => v !== labels[i])))) return null;
  const names = series.map((s) => address(sheet, s.tx));
  if (names.some((ref, i) => series[i].tx != null && (!ref || ref.c0 !== ref.c1 || ref.r0 !== ref.r1))) return null;
  if (type === "combo" && paretoLiterals(series)) {
    type = "pareto";
    if (series[1].color) options.paretoColor = series[1].color;
  }
  const points = [];
  const styles = {};
  if (numeric) points.push({ name: "X", values: labels });
  for (const [i, s] of (type === "pareto" ? series.slice(0, 1) : series).entries()) {
    const ref = names[i];
    const raw = ref ? sheet.cells[formatRange(ref)] : null;
    const header = raw != null && !String(raw).startsWith("=") ? String(raw) : "";
    const name = s.name || header || s.cachedName || "系列" + (points.length + 1);
    const style = {};
    if (s.color) style.color = s.color;
    if (type === "combo") Object.assign(style, { type: s.group.type, axis: s.group.right ? "right" : "left" });
    if (Object.keys(style).length) styles["col:" + points.length] = style;
    points.push({ name, values: s.literals[y] });
    if (type === "bubble") points.push({ name: "气泡大小", values: s.literals.bubbleSize });
  }
  if (Object.keys(styles).length) options.fields = styles;
  const categories = labels?.map((v) => String(v ?? "")) ?? Array.from({ length: count }, (_, i) => String(i + 1));
  const snapshot = { categories, series: points };
  if (!validChartSnapshot(snapshot) || chartOptionsProblem(options)) return null;
  return { type, title, options, snapshot, range: "" };
}

// 只接受本工作簿内同一工作表的系列、类别和名称引用。不能把外部缓存或混合来源套在报表上。
function chartOwner(definition, sheets, host, saved) {
  let owner;
  for (const series of definition.series) for (const key of ["tx", "cat", "val", "xVal", "yVal", "bubbleSize"]) {
    const raw = series[key];
    if (!raw) continue;
    const text = raw.trim(), bang = text.lastIndexOf("!");
    let name = bang < 0 ? host.name : text.slice(0, bang);
    if (name.startsWith("'") && name.endsWith("'")) name = name.slice(1, -1).replaceAll("''", "'");
    if (name.includes("[") || name.includes("]")) return null;
    const sheet = sheets.find((s) => s.name === name);
    if (!sheet || (owner && owner !== sheet) || !address(sheet, raw)) return null;
    owner = sheet;
  }
  return owner ?? (saved?.sourceSheet ? sheets.find((s) => s.id === saved.sourceSheet) : host);
}

export function readNativeChart(definition, host, saved, original, sheets = [host]) {
  if (!definition) return null;
  const sheet = chartOwner(definition, sheets, host, saved);
  if (!sheet) return null;
  if (saved && (saved.sourceSheet ?? host.id) !== sheet.id) saved = undefined;
  const result = readSeries(definition, sheet, saved, original);
  return result && sheet !== host ? { ...result, sourceSheet: sheet.id } : result;
}

function readSeries(definition, sheet, saved, original) {
  const { type, title, series } = definition;
  const options = { ...definition.options };
  if (saved && original) {
    const current = chartSignature(definition);
    if (current.refs === original.refs && (!saved.snapshot || !original.literals || current.literals === original.literals)) {
      // 非连续或已汇总的数据只有图表缓存，失去 PAC 设置后不能反推原始引用。
      const cacheOnly = series.every((s) => !s.val && !s.yVal);
      if (current.series === original.series || cacheOnly) {
        const next = { ...saved, options: { ...saved.options } };
        if (current.text !== original.text) {
          next.title = title;
          next.options.subtitle = options.subtitle;
          next.options.showTitle = options.showTitle;
        }
        // 只接收解析器识别的属性。单独移动图例时，别丢掉原来的汇总、配色和多区域来源。
        for (const key of ["legend", "empty", "showHidden", "labels", "stacked", "lineType", "markers", "axes",
          "markerShape", "markerSize", "gapWidth", "lineWidth",
          "gridlines", "reverse", "yMin", "yMax", "xTitle", "yTitle", "showXLabels", "showYLabels"]) {
          if (current.style[key] !== original.style?.[key]) next.options[key] = current.style[key];
        }
        return next;
      }
    }
  }
  if (definition.connected) {
    const lines = series.map((s) => ({ ...s, cat: s.xVal, val: s.yVal }));
    const range = mapSources(sheet, "line", lines, options);
    if (range && !chartOptionsProblem(options)) return { type: "line", range, title, options: { ...options, labelAsText: false } };
  }
  const range = mapSources(sheet, type, series, options);
  if (!range || chartOptionsProblem(options)) return null;
  return { type, range, title, options };
}
