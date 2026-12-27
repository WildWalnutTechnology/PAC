import { AGGREGATIONS, CHART_LABELS, CHART_THEMES, chartTitle, normalizeChartRange } from "../shared/charts.js";

// 某些软件另存 XLSX 时删掉所有绘图扩展。组合图形和只含缓存的排列图没有标准的单元格引用，
// 所以在选择窗格的对象名中列明图种、来源和读数方向。删除对象时不留下单独的工作簿级备份。
const shapes = ["wordcloud", "funnel", "waterfall"];
const supported = [...shapes, "pareto"];
const separator = " · ";

export function chartObjectName(id, chart, data) {
  const title = chartTitle(chart, data);
  const plain = ((title || "图表").slice(0, 180) + " " + id);
  if (chart.sourceSheet || !supported.includes(chart.type) || data.message || data.fields?.some((s) => s.hidden)) return plain;
  const o = chart.options ?? {};
  const flags = [
    o.seriesInRows ? "按行" : "按列", data.headerRow && "首行", data.categoryColumn && "首列",
    o.showHidden && "含隐藏", o.reverse && "逆序", o.labels && "数据标签", o.empty === "zero" && "空值为零",
    o.showTitle === false && "隐藏标题", o.aggregate && AGGREGATIONS[data.series[0]?.aggregation ?? "sum"],
    o.theme && CHART_THEMES[o.theme]?.name,
    chart.type === "pareto" && o.paretoLimit && "前" + o.paretoLimit + "类",
  ].filter(Boolean);
  const name = ["PAC Sheets " + id, CHART_LABELS[chart.type], chart.range, flags.join("、"), chart.title || "自动标题"].join(separator);
  return name.length <= 240 && !/[\r\n]/.test(name) ? name : plain;
}

export function recoverChartObject(name, sheet, native) {
  if (!name || name.length > 240) return null;
  const [prefix, label, source, settings, ...heading] = name.split(separator);
  if (!/^PAC Sheets [1-9]\d*$/.test(prefix) || !settings || !heading.length) return null;
  const type = supported.find((t) => CHART_LABELS[t] === label);
  if (native) {
    // LibreOffice 将无引用的数值缓存写成 categories、0、1。真实引用无效时不回退到旧地址。
    if (type !== "pareto" || native.type !== "combo" || native.series.length !== 2 ||
        native.series.some((s, i) => (s.val && s.val !== String(i)) || (s.cat && s.cat !== "categories"))) return null;
  } else if (!shapes.includes(type)) return null;
  const range = normalizeChartRange(source, sheet);
  if (!range) return null;
  const flags = settings.split("、");
  if (!["按行", "按列"].includes(flags[0])) return null;
  const theme = Object.keys(CHART_THEMES).find((t) => flags.includes(CHART_THEMES[t].name));
  const aggregation = Object.keys(AGGREGATIONS).find((a) => flags.includes(AGGREGATIONS[a]));
  const title = heading.join(separator);
  const limit = flags.find((v) => /^前(?:[1-9]\d{0,2}|1000)类$/.test(v));
  const options = {
    ...native?.options, seriesInRows: flags[0] === "按行", headerRow: flags.includes("首行"),
    categoryColumn: flags.includes("首列"), showHidden: flags.includes("含隐藏"), reverse: flags.includes("逆序"),
    labels: flags.includes("数据标签"), showTitle: !flags.includes("隐藏标题"), empty: flags.includes("空值为零") ? "zero" : "gap",
    ...(theme && { theme }), ...(aggregation && { aggregate: true, aggregation }),
    ...(type === "pareto" && limit && { paretoLimit: Number(limit.slice(1, -1)) }),
    ...(type === "pareto" && native?.series[1]?.color && { paretoColor: native.series[1].color }),
  };
  return { type, range, title: native?.title ?? (title === "自动标题" ? "" : title), options };
}
