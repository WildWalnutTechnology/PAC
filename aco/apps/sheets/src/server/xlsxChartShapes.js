// 传统 DrawingML 图表不支持的种类导出成可缩放的组合图形，不依赖系统字体或额外的栅格化服务。
import { chartColors, chartTitle } from "../shared/charts.js";
import { chartFraction, chartTicks } from "../shared/chartScale.js";
import { cloudWords } from "../shared/chartWords.js";
import { formatValue } from "../shared/format.js";
import { escapeXml, fill } from "./chartXml.js";

const emu = (n) => Math.round((Number.isFinite(n) ? n : 0) * 9525);

// 同画布上的漏斗一致，每层底边宽度取下一层顶边，最后一层保留八成宽。
function funnelGeometry(ratio) {
  const inset = Math.round((1 - ratio) * 50000);
  const pt = (x, y) => `<a:pt x="${x}" y="${y}"/>`;
  const path = `<a:moveTo>${pt(0, 0)}</a:moveTo><a:lnTo>${pt(100000, 0)}</a:lnTo>`
    + `<a:lnTo>${pt(100000 - inset, 100000)}</a:lnTo><a:lnTo>${pt(inset, 100000)}</a:lnTo><a:close/>`;
  return '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/>'
    + '<a:pathLst><a:path w="100000" h="100000">' + path + '</a:path></a:pathLst></a:custGeom>';
}

export function staticChart(chart, data, metadata, nextId) {
  const { w, h, options: o = {} } = chart;
  const colors = chartColors(o.theme);
  const ink = o.textColor ?? "#333639";
  const parts = [];
  function shape({ x, y, width, height, color, text, size = o.fontSize ?? 11, fg = ink, bold = false, geometry, align = "ctr" }) {
    const id = nextId();
    const name = `<xdr:cNvPr id="${id}" name="元素 ${id}"/>`;
    const pos = `<a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${Math.max(1, emu(width))}" cy="${Math.max(1, emu(height))}"/>`;
    const geom = geometry ?? '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
    const style = geom + (fill(color) || "<a:noFill/>") + "<a:ln><a:noFill/></a:ln>";
    const run = `<a:rPr lang="zh-CN" sz="${Math.round(size * 75)}" b="${Number(bold)}">${fill(fg)}</a:rPr>`;
    const body = !text ? "" : '<xdr:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/>' +
      `<a:p><a:pPr algn="${align}"/><a:r>${run}<a:t>${escapeXml(text)}</a:t></a:r></a:p></xdr:txBody>`;
    parts.push(`<xdr:sp><xdr:nvSpPr>${name}<xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:xfrm>${pos}</a:xfrm>${style}</xdr:spPr>${body}</xdr:sp>`);
  }
  shape({ x: 0, y: 0, width: w, height: h, color: o.background ?? "#ffffff" });
  const heading = chartTitle(chart, data);
  const titleSize = o.titleSize ?? 14;
  let top = 10;
  if (heading) {
    shape({ x: 16, y: 7, width: w - 32, height: titleSize + 6, text: heading, size: titleSize, bold: true, align: "l" });
    top += titleSize + 10;
    if (o.subtitle) {
      shape({ x: 16, y: top - 6, width: w - 32, height: 20, text: o.subtitle, align: "l" });
      top += 18;
    }
  }
  const height = Math.max(1, h - top - 12), width = Math.max(1, w - 28);
  const s = data.series[0];
  if (data.message) {
    shape({ x: 14, y: top, width, height, text: data.message });
  } else if (chart.type === "wordcloud") {
    for (const [i, item] of cloudWords(data, width, height).entries()) {
      shape({ x: 14 + item.x, y: top + item.y, width: item.w, height: item.h, text: item.word,
        fg: colors[i % colors.length], size: item.size, bold: item.bold });
    }
  } else if (chart.type === "funnel") {
    const entries = data.categories.map((name, i) => ({ name, value: Math.max(0, s.values[i] ?? 0), color: colors[i % colors.length] }))
      .sort((a, b) => b.value - a.value);
    const step = height / Math.max(1, entries.length);
    const max = entries[0]?.value || 1;
    entries.forEach((item, i) => {
      const bw = item.value / max * width;
      const y = top + i * step;
      if (bw > 0) shape({ x: (w - bw) / 2, y, width: bw, height: step - 2, color: item.color,
        geometry: funnelGeometry(entries[i + 1] ? entries[i + 1].value / item.value : 0.8) });
      if (step >= 13) shape({ x: 14, y, width, height: step, text: item.name + "  " + formatValue(item.value, s.nf),
        fg: bw > 120 ? "#ffffff" : ink, bold: true });
    });
  } else if (chart.type === "waterfall") {
    const categories = [...data.categories], values = [...s.values];
    if (o.reverse) { categories.reverse(); values.reverse(); }
    let total = 0;
    const points = values.map((n) => {
      const base = total;
      total += n ?? 0;
      return { base, end: total, value: n ?? 0, color: n >= 0 ? "#2ea121" : "#d83931" };
    });
    points.push({ base: 0, end: total, value: total, color: colors[0] });
    categories.push("合计");
    const ends = points.map((p) => p.end);
    const ticks = chartTicks(Math.min(0, ...ends), Math.max(0, ...ends), o);
    const y = (v) => top + 14 + (1 - chartFraction(v, ticks)) * Math.max(10, height - 40);
    const step = width / points.length;
    shape({ x: 14, y: y(0), width, height: 1, color: "#d9dde4" });
    points.forEach((pt, i) => {
      const a = y(pt.base), b = y(pt.end), x = 14 + step * i;
      shape({ x: x + step * 0.18, y: Math.min(a, b), width: step * 0.64, height: Math.abs(b - a), color: pt.color });
      if (step > 25 && o.labels) shape({ x, y: Math.min(a, b) - 16, width: step, height: 14, text: formatValue(pt.value, s.nf) });
      if (step > 20 || i === points.length - 1) shape({ x, y: top + height - 20, width: step, height: 20, text: categories[i] });
    });
  }
  const dims = `cx="${emu(w)}" cy="${emu(h)}"`;
  const size = `<a:xfrm><a:off x="0" y="0"/><a:ext ${dims}/><a:chOff x="0" y="0"/><a:chExt ${dims}/></a:xfrm>`;
  return `<xdr:grpSp><xdr:nvGrpSpPr>${metadata}<xdr:cNvGrpSpPr/></xdr:nvGrpSpPr><xdr:grpSpPr>${size}</xdr:grpSpPr>${parts.join("")}</xdr:grpSp>`;
}
