// chart.add 沿用现有图表写权限。系列引用用用户看到的列字母或行号，保存时转成可随行列移动的位置。
import { AGGREGATIONS, CHART_LABELS, CHART_THEMES, MAX_SERIES, RANGE_HINT, chartRanges } from "../shared/charts.js";
import { evaluateWorkbook, formatRange, parseRef } from "../shared/formula.js";
import { sheetById, uid } from "../shared/model.js";
import { sparklineOptions, sparklinePairs, sparkMarkers } from "../shared/sparklines.js";

const number = { type: "number" }, string = { type: "string" }, bool = { type: "boolean" };
const color = { type: "string", pattern: "^#[0-9a-fA-F]{6}$" };
const choice = (...values) => ({ type: "string", enum: values });
const object = (properties, description) => ({ type: "object", additionalProperties: false, properties, description });
const aggregation = choice(...Object.keys(AGGREGATIONS));
const extent = { anyOf: [number, choice("auto", "group")] };
const series = object({
  column: { type: "string", description: "源数据列字母，如 C" },
  row: { type: "integer", minimum: 1, description: "按行生成系列时传行号，从 1 开始" },
  nameRef: string, label: string, color, hidden: bool, aggregation,
  type: choice("column", "line", "area", "scatter"), axis: choice("left", "right"),
}, "用源列或行标识系列。组合图可逐系列指定图形及左右轴。");
const options = object({
  seriesInRows: bool, headerRow: bool, categoryColumn: bool, showHidden: bool,
  labelAsText: { type: "boolean", description: "数字类别默认按源顺序等距。设为 false 后按数值间距显示，适用折线、面积、柱状、条形和组合图" },
  aggregate: bool, aggregation, legend: choice("top", "bottom", "right", "none"),
  labels: bool, showTitle: bool, gridlines: bool, axes: bool, showXLabels: bool, showYLabels: bool, reverse: bool,
  subtitle: string, xTitle: string, yTitle: string, yMin: number, yMax: number, theme: choice(...Object.keys(CHART_THEMES)),
  stacked: choice("normal", "percent", "none"), lineType: choice("step", "smooth", "straight"),
  empty: choice("zero", "gap", "connect"), markers: bool, markerShape: choice("circle", "square", "diamond", "triangle"),
  lineWidth: number, gapWidth: number, background: color, textColor: color, paretoColor: color, paretoLimit: { type: "integer" },
}, "图表样式与数据选项。aggregate 开启同类汇总，aggregation 指定求和、平均或中位数等。");
const sparkline = object({
  at: { type: "string", description: "必填，放置格或对应的单行、单列区域。例：数据 B2:F9 可放在 G2:G9" },
  type: choice("line", "column", "winloss"), color, min: extent, max: extent, axis: bool, axisColor: color,
  blanks: choice("zero", "span", "gap"), weight: number, reverse: bool, showHidden: bool,
  markers: object(Object.fromEntries(sparkMarkers.map((key) => [key, color])), "自定义数据点颜色，all 表示所有折线数据点"),
}, "仅用于 type=sparkline，设置同表迷你图组。min、max 分别使用数字、自动 auto 或组内统一 group。");
export const chartProperties = {
  type: choice(...Object.keys(CHART_LABELS), "sparkline"), title: string, options,
  sourceSheet: { type: "string", description: "同一工作簿的来源工作表名或 ID，范围和系列都从此表读取。sheet 为图表所在工作表。迷你图限同表。" },
  frame: object({ x: number, y: number, w: number, h: number }, "左上角横纵坐标和宽高，单位为像素"),
  series: { type: "array", items: series, maxItems: MAX_SERIES }, sparkline: { ...sparkline, required: ["at"] },
};

function fields(value, schema) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("图表参数格式不正确");
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error("不支持的图表设置：" + key);
    const rule = schema.properties[key];
    if (rule.type === "object") fields(v, rule);
    else if (v == null || (rule.type === "integer" ? !Number.isSafeInteger(v) : rule.type && typeof v !== rule.type) ||
      (rule.enum && !rule.enum.includes(v))) throw new Error("图表设置无效：" + key);
  }
  return value;
}

function chartSeries(entries, blocks, byRow) {
  if (!Array.isArray(entries) || entries.length > MAX_SERIES) throw new Error("图表系列请用数组，一个图最多 " + MAX_SERIES + " 个系列");
  const result = {};
  for (const entry of entries) {
    const { column, row, ...style } = fields(entry, series);
    if (byRow ? column !== undefined || row == null : row !== undefined || !/^[a-z]{1,3}$/i.test(column ?? ""))
      throw new Error(byRow ? "请用 row 指定系列行号" : "请用 column 指定系列列字母");
    const index = byRow ? row - 1 : parseRef(column + "1").col;
    if (!blocks.some((b) => byRow ? index >= b.r0 && index <= b.r1 : index >= b.c0 && index <= b.c1))
      throw new Error("系列不在图表数据范围内");
    const key = (byRow ? "row:" : "col:") + index;
    if (Object.hasOwn(result, key)) throw new Error("同一系列不能设置两次");
    result[key] = style;
  }
  return result;
}

export function chartEdit(doc, sheet, args) {
  const type = args.type ?? "column";
  const source = args.sourceSheet === undefined ? sheet : sheetById(doc, args.sourceSheet);
  if (type === "sparkline") {
    if (source.id !== sheet.id) throw new Error("迷你图的放置位置和数据必须在同一张工作表");
    if (!args.sparkline?.at || args.series || args.options || args.frame || args.title)
      throw new Error("迷你图请在 sparkline 中指定放置区域和样式");
    const { at, ...style } = fields(args.sparkline, sparkline);
    const options = sparklineOptions({ type: "line", color: "#3370ff", min: "auto", max: "auto",
      blanks: "gap", showHidden: false, ...style });
    const pairs = sparklinePairs(args.range, at);
    const { spills } = evaluateWorkbook(doc.sheets);
    if (pairs.some(({ cell }) => Object.hasOwn(spills[sheet.name] ?? {}, cell))) throw new Error("放置格已有数组公式结果");
    const group = uid("g"), items = pairs.map((pair) => ({ id: uid("sp"), ...pair, ...options }));
    return {
      op: { type: "sparkline", sheet: sheet.id, action: "set", group, items },
      receipt: { chart: group, type, count: items.length, at, range: args.range },
    };
  }
  if (args.sparkline !== undefined) throw new Error("使用迷你图参数时请指定 type=sparkline");
  const blocks = chartRanges(args.range, source);
  if (!blocks) throw new Error(RANGE_HINT);
  const settings = { legend: "bottom", ...fields(args.options ?? {}, options) };
  if (args.series !== undefined) settings.fields = chartSeries(args.series, blocks, settings.seriesInRows);
  const offset = 60 + sheet.charts.length * 24;
  const item = {
    ...(source.id !== sheet.id ? { sourceSheet: source.id } : {}),
    id: uid("c"), type, title: args.title ?? "", range: blocks.map(formatRange).join(","), options: settings,
    x: offset, y: offset, w: 480, h: 300, ...fields(args.frame ?? {}, chartProperties.frame),
  };
  return {
    op: { type: "chart", sheet: sheet.id, action: "add", item },
    receipt: { chart: item.id, type, range: item.range, sourceSheetId: source.id },
  };
}
