// ExcelJS 不写图表部件。只为本次导出的数值序列和本表引用生成 DrawingML，
// 不透传用户提供的公式、XML 或资源 URL。
import { DEFAULT_GAP, chartColors, chartTitle } from "../shared/charts.js";

export const MAIN = "http://schemas.openxmlformats.org/drawingml/2006/main";
export const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart";
export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const tags = {
  column: "barChart", bar: "barChart", line: "lineChart", area: "areaChart", pie: "pieChart",
  donut: "doughnutChart", scatter: "scatterChart", radar: "radarChart", bubble: "bubbleChart",
};

export function escapeXml(value) {
  return String(value ?? "").toWellFormed().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

export function fill(color, alpha = 100000) {
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return "";
  const transparency = alpha < 100000 ? `<a:alpha val="${alpha}"/>` : "";
  return `<a:solidFill><a:srgbClr val="${color.slice(1).toUpperCase()}">${transparency}</a:srgbClr></a:solidFill>`;
}

const tag = (name, v) => `<c:${name} val="${escapeXml(v)}"/>`;
const wrap = (name, content) => `<c:${name}>${content}</c:${name}>`;
const prop = (color, line = false, width = 2) => wrap("spPr", line
  ? `<a:ln w="${Math.round(width * 9525)}">${fill(color)}</a:ln>` : `${fill(color)}<a:ln><a:noFill/></a:ln>`);
const sz = (size) => Math.round(Math.max(8, Math.min(48, Number(size) || 11)) * 75);

function title(text, options, subtitle = "") {
  if (!text) return "";
  const paragraph = (s, size, bold) => `<a:p><a:r><a:rPr lang="zh-CN" sz="${sz(size)}" b="${bold}">${fill(options.textColor)}</a:rPr><a:t>${escapeXml(s)}</a:t></a:r></a:p>`;
  const rich = "<a:bodyPr/><a:lstStyle/>" + paragraph(text, options.titleSize ?? 14, 1)
    + (subtitle ? paragraph(subtitle, options.fontSize, 0) : "");
  return wrap("title", wrap("tx", wrap("rich", rich)) + tag("overlay", 0));
}

function source(sheet, ref, values, numbers, nf) {
  const type = numbers ? "num" : "str";
  const points = values.map((v, i) => v == null || (numbers && !Number.isFinite(v)) ? "" :
    `<c:pt idx="${i}"><c:v>${escapeXml(v)}</c:v></c:pt>`).join("");
  const data = (numbers ? wrap("formatCode", escapeXml(nf || "General")) : "") + tag("ptCount", values.length) + points;
  if (!ref) return wrap(type + "Lit", data);
  const absolute = ref.replace(/([A-Z]+)(\d+)/g, (_, c, r) => "$" + c + "$" + r);
  const formula = "'" + sheet.replaceAll("'", "''") + "'!" + absolute;
  return wrap(type + "Ref", wrap("f", escapeXml(formula)) + wrap(type + "Cache", data));
}

function makeSeries(sheet, data, s, index, kind, o, markerOnly) {
  const key = tag("idx", index) + tag("order", index);
  const name = wrap("tx", s.nameRef ? source(sheet, s.nameRef, [s.name], false) : wrap("v", escapeXml(s.name)));
  const line = kind === "line" || kind === "radar" || kind === "scatter";
  const pointsOnly = markerOnly || kind === "scatter" && !data.numericLine;
  const shape = pointsOnly ? wrap("spPr", "<a:ln><a:noFill/></a:ln>")
    : kind === "area" ? wrap("spPr", fill(s.color, 30000) + `<a:ln w="${Math.round((o.lineWidth ?? 2) * 9525)}">` + fill(s.color) + "</a:ln>")
    : kind === "bubble" ? wrap("spPr", fill(s.color, 60000) + '<a:ln w="9525">' + fill("#ffffff") + "</a:ln>")
    : prop(s.color, line, o.lineWidth);
  const marker = line ? wrap("marker", o.markers || pointsOnly ?
    tag("symbol", o.markerShape ?? "circle") + tag("size", Math.round((o.markerSize ?? 8) * 0.75)) + prop(s.color) : tag("symbol", "none")) : "";
  const xy = kind === "scatter" || kind === "bubble";
  const y = source(sheet, s.ref, s.values, true, s.nf);
  if (xy) {
    const x = data.series[0], size = data.series[2];
    const axes = wrap("xVal", source(sheet, x.ref, x.values, true, x.nf)) + wrap("yVal", y);
    return wrap("ser", key + name + shape + marker + axes
      + (kind === "bubble" ? wrap("bubbleSize", source(sheet, size.ref, size.values, true, size.nf))
        : tag("smooth", data.numericLine && o.lineType === "smooth" ? 1 : 0)));
  }
  const colors = chartColors(o.theme);
  const palette = kind === "pie" || kind === "donut" ? data.categories.map((_, i) =>
    wrap("dPt", tag("idx", i) + prop(colors[i % colors.length]))).join("") : "";
  const cat = source(sheet, data.categoryRef, data.categoryNumbers ?? data.categories, !!data.categoryNumbers, data.categoryFormat);
  return wrap("ser", key + name + shape + marker + palette + wrap("cat", cat) + wrap("val", y)
    + (kind === "line" ? tag("smooth", Number(o.lineType === "smooth" && !markerOnly)) : ""));
}

function groupXml(sheet, data, group, opts) {
  const { kind, axis, entries } = group;
  const bars = kind === "column" || kind === "bar";
  const pie = kind === "pie" || kind === "donut";
  const stacked = (bars || kind === "area") && !!opts.stacked && opts.stacked !== "none";
  const mode = stacked ? opts.stacked === "percent" ? "percentStacked" : "stacked" : bars ? "clustered" : "standard";
  let xml = "";
  if (bars) xml += tag("barDir", kind === "bar" ? "bar" : "col");
  if (bars || kind === "area" || kind === "line") xml += tag("grouping", mode);
  if (kind === "scatter") xml += tag("scatterStyle", data.numericLine ?
    (opts.lineType === "smooth" ? "smooth" : "line") + (opts.markers ? "Marker" : "") : "marker");
  if (kind === "radar") xml += tag("radarStyle", "standard");
  xml += tag("varyColors", pie ? 1 : 0);
  for (const { s, index, markerOnly } of entries) xml += makeSeries(sheet, data, s, index, kind, opts, markerOnly);
  if (opts.labels || pie) xml += wrap("dLbls", (kind === "line" ? tag("dLblPos", "t") : "") + tag("showLegendKey", 0) + tag("showVal", Number(!!opts.labels))
    + tag("showCatName", 0) + tag("showSerName", 0) + tag("showPercent", Number(pie && !opts.labels)));
  if (bars) xml += tag("gapWidth", opts.gapWidth ?? DEFAULT_GAP) + tag("overlap", stacked ? 100 : 0);
  if (kind === "donut") xml += tag("holeSize", 58);
  if (!pie) xml += tag("axId", axis === "right" ? 40 : 10) + tag("axId", axis === "right" ? 30 : 20);
  return wrap(tags[kind], xml);
}

function axisXml(id, type, o, percent) {
  // 次纵轴配一个隐藏的横轴，避免其他电子表格软件把主横轴再绘制到图表上方。
  const secondary = id === 30 || id === 40;
  const value = id === 20 || id === 30;
  const numeric = value || type === "scatter" || type === "bubble";
  const horizontal = type === "bar" ? value : !value;
  const pos = horizontal ? secondary ? "t" : "b" : secondary ? "r" : "l";
  const hidden = o.axes === false || id === 40;
  const labels = hidden ? false : horizontal ? o.showXLabels : o.showYLabels;
  const axisTitle = secondary ? "" : horizontal ? o.xTitle : o.yTitle;
  const reverse = !numeric ? (type === "bar" ? !o.reverse : o.reverse) :
    id === 10 && type === "scatter" && o.labelAsText === false && o.reverse;
  let scale = tag("orientation", reverse ? "maxMin" : "minMax");
  if (id === 20) {
    if (Number.isFinite(o.yMax)) scale += tag("max", o.yMax);
    if (Number.isFinite(o.yMin)) scale += tag("min", o.yMin);
  }
  if (id === 30 && type === "pareto") scale += tag("max", 1) + tag("min", 0);
  const ticks = tag("majorTickMark", "none") + tag("minorTickMark", "none") + tag("tickLblPos", labels === false ? "none" : "nextTo");
  const text = horizontal && o.labelAngle && !numeric ? wrap("txPr", `<a:bodyPr rot="${-o.labelAngle * 60000}"/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr></a:p>`) : "";
  const partner = secondary ? value ? 40 : 30 : value ? 10 : 20;
  const cross = tag("crossAx", partner) + tag("crosses", secondary || (type === "bar" && value && !o.reverse) ? "max" : "autoZero");
  return wrap(numeric ? "valAx" : "catAx", tag("axId", id) + wrap("scaling", scale)
    + tag("delete", Number(hidden)) + tag("axPos", pos)
    + (value && !secondary && o.gridlines !== false ? "<c:majorGridlines/>" : "")
    + title(axisTitle, { ...o, titleSize: o.fontSize || 11 })
    + (percent ? '<c:numFmt formatCode="0%" sourceLinked="0"/>' : "")
    + ticks + text + cross + (!numeric ? tag("lblOffset", 100) : ""));
}

// Excel 折线图使用等距分类，需要用 XY 连线保留连续数轴。已有序的连续范围直接引用源数据。
// 乱序时同一列内没有可表达排序的单一引用，按 X 同步排列各系列的缓存值，并由 PAC 扩展保留来源。
function numericLineData(data) {
  const x = data.categoryNumbers;
  const series = [{ values: x, ref: data.categoryRef, nf: data.categoryFormat }, ...data.series];
  const ordered = x.every((v, i) => !i || v >= x[i - 1]) || x.every((v, i) => !i || v <= x[i - 1]);
  if (ordered) return { ...data, series, numericLine: true };
  const order = x.map((_, i) => i).sort((a, b) => x[a] - x[b]);
  return { ...data, numericLine: true, series: series.map((s) => ({
    ...s, ref: null, values: order.map((i) => s.values[i]),
  })) };
}

export function chartXml(sheet, chart, original) {
  const o = chart.options ?? {};
  const line = chart.type === "line" && o.labelAsText === false && original.categoryNumbers?.length;
  const type = line ? "scatter" : chart.type;
  if (!Object.hasOwn(tags, type) && type !== "combo" && type !== "pareto") return null;
  if (original.message) return null;
  const data = line ? numericLineData(original) :
    original.cumulative ? { ...original, series: [original.series[0], original.cumulative] } : original;
  const pie = type === "pie" || type === "donut";
  const isXY = type === "scatter" || type === "bubble";
  const chosen = pie ? data.series.slice(0, 1) : isXY ? data.series.slice(1, type === "bubble" ? 2 : undefined) : data.series;
  const groups = new Map();
  const combo = type === "combo" || type === "pareto";
  const hasLeft = chosen.some((s) => s.axis !== "right");
  for (const [index, s] of chosen.entries()) {
    const markerOnly = combo && s.type === "scatter";
    const kind = markerOnly ? "line" : combo ? s.type : type;
    const axis = hasLeft && s.axis === "right" ? "right" : "left";
    const key = axis + kind + (markerOnly ? "Point" : "");
    if (!groups.has(key)) groups.set(key, { kind, axis, entries: [] });
    groups.get(key).entries.push({ s, index, markerOnly });
  }
  const ordered = [...groups.values()].sort((a, b) => Number(a.axis === "right") - Number(b.axis === "right"));
  const percent = (axis) => type === "pareto" ? axis === "right" : o.stacked === "percent"
    && ordered.filter((g) => g.axis === axis).every((g) => ["column", "area", "bar"].includes(g.kind));
  let plot = ordered.map((g) => groupXml(sheet, data, g, type === "pareto" ? { ...o, stacked: "none" } : o)).join("");
  if (!pie) {
    plot += axisXml(10, type, o, false) + axisXml(20, type, o, percent("left"));
    if (ordered.some((g) => g.axis === "right")) plot += axisXml(40, type, o, false) + axisXml(30, type, o, percent("right"));
  }
  const name = chartTitle(chart, original);
  const legend = o.legend === "none" ? "" : wrap("legend", tag("legendPos", o.legend === "right" ? "r" : o.legend === "top" ? "t" : "b") + tag("overlay", 0));
  const blanks = o.empty === "zero" ? "zero" : o.empty === "connect" ? "span" : "gap";
  const body = title(name, o, o.subtitle) + tag("autoTitleDeleted", name ? 0 : 1) + wrap("plotArea", plot) + legend
    + tag("plotVisOnly", o.showHidden ? 0 : 1) + tag("dispBlanksAs", blanks);
  const bg = o.background ? wrap("spPr", fill(o.background)) : "";
  const text = wrap("txPr", `<a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz(o.fontSize)}">${fill(o.textColor)}</a:defRPr></a:pPr></a:p>`);
  return XML + `<c:chartSpace xmlns:c="${CHART}" xmlns:a="${MAIN}"><c:lang val="zh-CN"/><c:chart>${body}</c:chart>${bg}${text}</c:chartSpace>`;
}
