// 图表、图片共享一个工作表绘图部件。此处只改 ExcelJS 刚生成的 XML。
import { EMPTY_REL, REL, relationship } from "./xlsxArchive.js";
import { filterHiddenRows } from "../shared/model.js";
import { chartData } from "../shared/charts.js";
import { chartObjectName } from "./chartObjectName.js";
import { formatValue } from "../shared/format.js";
import { CHART, MAIN, XML, chartXml, escapeXml } from "./chartXml.js";
import { staticChart } from "./xlsxChartShapes.js";
import { chartDefinition, chartSignature } from "./readChart.js";

const DRAW = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const EMU = 9525;
const DRAW_TYPE = "application/vnd.openxmlformats-officedocument.drawing";
const CHART_TYPE = "application/vnd.openxmlformats-officedocument.drawingml.chart";

async function drawingNumber(zip, sheetId, next) {
  const path = "xl/worksheets/sheet" + sheetId + ".xml";
  const relsPath = "xl/worksheets/_rels/sheet" + sheetId + ".xml.rels";
  const rels = await zip.file(relsPath)?.async("string") ?? EMPTY_REL;
  const existing = /Target="\.\.\/drawings\/drawing(\d+)\.xml"/.exec(rels);
  if (existing) return Number(existing[1]);
  const rel = relationship(rels, "drawing", "../drawings/drawing" + next + ".xml");
  const sheet = await zip.file(path).async("string");
  const drawing = `<drawing r:id="${rel.id}"/>`;
  // drawing 在批注用的 legacyDrawing 及扩展前，不能插入单元格的条件格式 extLst 内。
  const xml = sheet.replace(/<legacyDrawing\b|<extLst>(?=<ext [^>]+><x14:conditionalFormattings)|<\/worksheet>/, (tag) => drawing + tag);
  zip.file(path, xml);
  zip.file(relsPath, rel.xml);
  return next;
}

function anchor(chart, axes, shape) {
  const [c, x] = axes.x.anchor(chart.x);
  const [r, y] = axes.y.anchor(chart.y);
  const from = `<xdr:from><xdr:col>${c}</xdr:col><xdr:colOff>${x}</xdr:colOff><xdr:row>${r}</xdr:row><xdr:rowOff>${y}</xdr:rowOff></xdr:from>`;
  const ext = `<xdr:ext cx="${Math.round(chart.w * EMU)}" cy="${Math.round(chart.h * EMU)}"/>`;
  return `<xdr:oneCellAnchor>${from}${ext}${shape}<xdr:clientData/></xdr:oneCellAnchor>`;
}

function graphicFrame(metadata, id) {
  const props = `<xdr:nvGraphicFramePr>${metadata}<xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`;
  const size = '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>';
  const graphic = `<a:graphic><a:graphicData uri="${CHART}"><c:chart xmlns:c="${CHART}" xmlns:r="${REL}" r:id="${id}"/></a:graphicData></a:graphic>`;
  return `<xdr:graphicFrame macro="">${props}${size}${graphic}</xdr:graphicFrame>`;
}

function description(id, chart, data, native, source) {
  // 用标准扩展槽保存普通 Office 图表无法表达的多段来源、系列映射及汇总设置。
  const { range, type, title, options, snapshot } = chart;
  const config = escapeXml(JSON.stringify({ range, type, title, options, snapshot, native, source }));
  const name = escapeXml(chartObjectName(id, chart, data));
  const ext = `<a:ext uri="{943C8EB6-91E4-48FF-B505-1525D78C7B2D}"><pac:sheetChart xmlns:pac="urn:pac:sheets:chart:1">${config}</pac:sheetChart></a:ext>`;
  return `<xdr:cNvPr id="${id}" name="${name}"><a:extLst>${ext}</a:extLst></xdr:cNvPr>`;
}

export async function writeCharts(zip, sources) {
  // ExcelJS 4.4 在单锚点图片上也写出只适用于双锚点的 editAs。
  // 严格的读取器会因此跳过同一绘图部件内的全部图像和图表。
  for (const entry of zip.file(/^xl\/drawings\/drawing\d+\.xml$/)) {
    const xml = await entry.async("string");
    const valid = xml.replaceAll('<xdr:oneCellAnchor editAs="oneCell">', '<xdr:oneCellAnchor>');
    if (valid !== xml) zip.file(entry.name, valid);
  }
  if (!sources.length) return;
  const overrides = [];
  let drawId = 1, chartId = 0;
  const register = (path, type) => overrides.push(`<Override PartName="/${path}" ContentType="${type}+xml"/>`);
  for (const { sheet, ws, axes, chartSources, evaluate, imageNames = [] } of sources) {
    while (zip.file("xl/drawings/drawing" + drawId + ".xml")) drawId++;
    const n = await drawingNumber(zip, ws.id, drawId);
    const path = "xl/drawings/drawing" + n + ".xml";
    const relsPath = "xl/drawings/_rels/drawing" + n + ".xml.rels";
    let drawing = await zip.file(path)?.async("string");
    if (!drawing) {
      register(path, DRAW_TYPE);
      drawing = XML + `<xdr:wsDr xmlns:xdr="${DRAW}" xmlns:a="${MAIN}"></xdr:wsDr>`;
    }
    // 位置取自实时锚点，名称保留单元格/浮动类型与转换前的大小。第三方应用另存时可能改写锚点类型。
    if (imageNames.length) {
      let index = 0;
      drawing = drawing.replace(/(<xdr:nvPicPr><xdr:cNvPr id="\d+" name=")[^"]*"/g, (all, prefix) => {
        const name = imageNames[index++];
        return name ? prefix + escapeXml(name) + '"' : all;
      });
    }
    if (!sheet.charts?.length) { zip.file(path, drawing); continue; }
    let rels = await zip.file(relsPath)?.async("string") ?? EMPTY_REL;
    let shapeId = 0;
    for (const m of drawing.matchAll(/<xdr:cNvPr id="(\d+)"/g)) shapeId = Math.max(shapeId, Number(m[1]));
    const nextId = () => ++shapeId;
    const anchors = [];
    for (const chart of sheet.charts) {
      if (![chart.x, chart.y, chart.w, chart.h].every(Number.isFinite) || chart.w <= 0 || chart.h <= 0) continue;
      const source = chartSources.get(chart.sourceSheet ?? sheet.id);
      if (!source) continue;
      source.hidden ??= filterHiddenRows(source.sheet, source.values, (v, ref) => formatValue(v, source.sheet.styles[ref]?.nf), evaluate);
      const data = chartData(chart, source.sheet, source.values, source.hidden);
      const xml = chartXml(source.name, chart, data);
      const metadata = description(nextId(), chart, data, xml ? chartSignature(await chartDefinition(xml)) : undefined,
        chart.sourceSheet ? source.name : undefined);
      if (!xml) {
        anchors.push(anchor(chart, axes, staticChart(chart, data, metadata, nextId)));
        continue;
      }
      const name = "chart" + (++chartId) + ".xml";
      zip.file("xl/charts/" + name, xml);
      register("xl/charts/" + name, CHART_TYPE);
      const ref = relationship(rels, "chart", "../charts/" + name);
      rels = ref.xml;
      anchors.push(anchor(chart, axes, graphicFrame(metadata, ref.id)));
    }
    zip.file(path, drawing.replace("</xdr:wsDr>", () => anchors.join("") + "</xdr:wsDr>"));
    if (rels !== EMPTY_REL) zip.file(relsPath, rels);
  }
  const types = await zip.file("[Content_Types].xml").async("string");
  zip.file("[Content_Types].xml", types.replace("</Types>", overrides.join("") + "</Types>"));
}
