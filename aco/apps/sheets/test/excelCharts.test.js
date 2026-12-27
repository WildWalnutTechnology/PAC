import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { SaxesParser } from "saxes";

import { fromXlsx, toXlsx } from "../src/server/io.js";
import { newSheet } from "../src/shared/model.js";
import { chartData, CHART_LABELS } from "../src/shared/charts.js";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const draw = "xl/drawings/drawing1.xml";
const rels = "xl/drawings/_rels/drawing1.xml.rels";
const worksheet = "xl/worksheets/sheet1.xml";
const sheetRels = "xl/worksheets/_rels/sheet1.xml.rels";
const xlsx = (zip) => zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
const content = (zip, file) => zip.file(file).async("string");
const chart = (type, i = 0) => ({
  id: "c" + i, type, title: type + " <A&B>", x: 375, y: 50 + 450 * i, w: 521, h: 280, range: "A1:D4",
  options: { theme: "bright", labels: true, series: { 毛利: { color: "#1a2b3c", type: "line", axis: "right" } } },
});

function source() {
  const s = newSheet("D'été/华南 & 西区");
  s.cells = { A1: "区域", B1: "收入", C1: "毛利", D1: "份额",
    A2: "深圳", A3: "佛山", A4: "广东", B2: 30, B3: 40, B4: "=SUM(B2:B3)", C2: 12, C3: 5, C4: 17, D2: 0.22, D3: 0.32, D4: 0.54 };
  s.styles = { D2: { nf: "0%" }, D3: { nf: "0%" }, D4: { nf: "0%" } };
  s.comments.B2 = { items: [{ author: "A", text: "一季度" }] };
  s.colWidths[0] = 145;
  s.rowHeights[0] = 32;
  return s;
}

test("Excel 图表、图片、批注与验证共享文件，不覆盖已有关系，保留本表引用和结果", async () => {
  const s = source();
  s.charts = Object.keys(CHART_LABELS).map(chart);
  s.images = [{ id: "im", x: 100, y: 452, w: 30, h: 60, src: png }];
  s.validations = [{ range: "E2:E9", rule: { kind: "list", strict: true, hideArrow: true, options: [{ value: "OK" }] } }];
  const another = source();
  another.name = "二季度";
  another.charts = [chart("area")];
  const file = await toXlsx({ sheets: [s, another] });
  const zip = await JSZip.loadAsync(file);
  for (const entry of zip.file(/\.(?:xml|rels)$/)) {
    new SaxesParser({ xmlns: true }).write(await entry.async("string")).close();
  }
  const xml = await content(zip, draw);
  assert.equal((xml.match(/<xdr:graphicFrame\b/g) ?? []).length, 11);
  assert.equal((xml.match(/<xdr:grpSp>/g) ?? []).length, 3);
  assert.doesNotMatch(xml, /<xdr:oneCellAnchor editAs=/);
  const ids = Array.from(xml.matchAll(/<xdr:cNvPr id="(\d+)"/g), (m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  const links = await content(zip, rels);
  for (const m of xml.matchAll(/\br:(?:id|embed)="([^"]+)"/g)) assert.ok(links.includes('Id="' + m[1] + '"'));
  const c = await content(zip, "xl/charts/chart1.xml");
  assert.match(c, /&apos;D&apos;&apos;été_华南 &amp; 西区&apos;!\$B\$2:\$B\$4/);
  assert.match(c, /<c:pt idx="2"><c:v>70<\/c:v>/);
  assert.match(c, /column &lt;A&amp;B&gt;/);
  assert.match(c, /<a:srgbClr val="1A2B3C"/);
  assert.match(await content(zip, "xl/charts/chart9.xml"), /<c:crosses val="max"/);
  assert.match(await content(zip, "xl/worksheets/sheet2.xml"), /<drawing .*?\/><legacyDrawing/);
  assert.match(await content(zip, worksheet), /showDropDown="1"/);
  const [back, second] = await fromXlsx(file);
  const config = ({ id, ...rest }) => rest;
  assert.deepEqual(back.charts.map(config), s.charts.map(config));
  assert.equal(second.charts[0].type, "area");
  assert.ok(back.rows > 200);
  assert.equal(back.comments.B2.items[0].text, "A：一季度");
  assert.equal(back.images[0].src, png);
  assert.equal(back.images[0].y, 452);
});

test("跨行取数、汇总和日期坐标在 XLSX 中与画布一致", async () => {
  const s = source();
  Object.assign(s.cells, { A2: 45658, A3: 45659, A4: 45658 });
  s.styles.A2 = s.styles.A3 = s.styles.A4 = { nf: "yyyy/mm/dd" };
  s.charts = [chart("line"), { ...chart("line", 1), range: "A1:B2,A4:B4" },
    { ...chart("line", 2), options: { aggregate: true, aggregation: "average" } }];
  const file = await toXlsx({ sheets: [s] });
  const zip = await JSZip.loadAsync(file);
  assert.match(await content(zip, "xl/charts/chart1.xml"), /<c:cat><c:numRef>.*?<c:formatCode>yyyy\/mm\/dd<\/c:formatCode>/);
  assert.match(await content(zip, "xl/charts/chart2.xml"), /<c:val><c:numLit>.*?idx="1"><c:v>70<\/c:v>/);
  assert.match(await content(zip, "xl/charts/chart3.xml"), /<c:val><c:numLit>.*?idx="0"><c:v>50<\/c:v>/);
  const [back] = await fromXlsx(file);
  assert.equal(back.charts[2].options.aggregation, "average");
});

test("没有 PAC 扩展的常规图表按工作表关系导入，兼容默认命名空间、绝对路径和分目录批注", async () => {
  const s = source();
  s.charts = ["column", "line", "area", "pie", "donut", "radar", "scatter", "bubble", "combo"].map(chart);
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  const raw = await content(zip, draw);
  zip.file(draw, raw.replace(/<a:extLst>.*?<\/a:extLst>/g, "").replace("xmlns:xdr=", "xmlns=").replaceAll("xdr:", ""));
  zip.file(sheetRels, (await content(zip, sheetRels)).replace("../drawings/", "/xl/drawings/").replace("../comments1.xml", "/xl/comments/comment1.xml"));
  zip.file("xl/comments/comment1.xml", await content(zip, "xl/comments1.xml"));
  zip.remove("xl/comments1.xml");
  const [back] = await fromXlsx(await xlsx(zip));
  assert.deepEqual(back.charts.map((c) => c.type), s.charts.map((c) => c.type));
  assert.equal(back.charts[1].range, "A1:D4");
  assert.equal(back.charts[7].range, "B1:D4");
  assert.equal(chartData(back.charts[8], back, back.cells).series[1].axis, "right");
  assert.equal(back.charts[0].title, s.charts[0].title);
  assert.equal(back.comments.B2.items[0].text, "A：一季度");
  assert.equal(back.charts[0].x, 375);
  assert.equal(chartData(back.charts[1], back, back.cells).categories[1], "佛山");
});

test("排列图保留前几类、频次和线条标记，只有显式数值时其他项始终保留在末尾", async () => {
  const s = source();
  const c = chart("pareto");
  c.range = "A1:A5";
  c.options = { headerRow: true, paretoLimit: 1, paretoColor: "#db6128", gapWidth: 25,
    markers: true, markerShape: "diamond", markerSize: 12, lineWidth: 3 };
  s.cells.A5 = "广州";
  s.charts = [c];
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  const chartPart = "xl/charts/chart1.xml";
  const xml = await content(zip, chartPart);
  assert.match(xml, /<c:gapWidth val="25"/);
  assert.match(xml, /<c:symbol val="diamond".*?<c:size val="9"/);
  assert.match(xml, /<a:ln w="28575">.*?val="DB6128"/);
  const withoutExt = (await content(zip, draw)).replace(/<a:extLst>.*?<\/a:extLst>/g, "");
  for (const stage of ["原样", "保留对象名", "只剩数值"]) {
    if (stage === "保留对象名") zip.file(draw, withoutExt);
    if (stage === "只剩数值") zip.file(draw, withoutExt.replace(/name="PAC Sheets [^"]*"/g, 'name="Chart 1"'));
    const [back] = await fromXlsx(await xlsx(zip));
    const [restored] = back.charts;
    assert.equal(restored.type, "pareto", stage);
    const projected = chartData(restored, back, back.cells);
    assert.equal(restored.range, stage === "只剩数值" ? "" : "A1:A5");
    assert.deepEqual(projected.categories, ["深圳", "其他"]);
    assert.deepEqual(projected.series[0].values, [1, 3]);
    assert.deepEqual(projected.cumulative.values, [0.25, 1]);
    assert.equal(projected.cumulative.color.toLowerCase(), c.options.paretoColor);
    for (const key of ["gapWidth", "lineWidth", "markerShape", "markerSize"]) {
      assert.equal(restored.options[key], c.options[key], stage + " " + key);
    }
  }
});

test("另存软件删除扩展并重命名对象后，排列图和汇总图保留显式内嵌数据，不推测工作表地址", async () => {
  const s = source();
  const grouped = chart("line", 1);
  grouped.options = { aggregate: true };
  s.charts = [chart("pareto"), grouped];
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  const simple = (await content(zip, draw)).replace(/<a:extLst>.*?<\/a:extLst>/g, "").replace(/name="PAC Sheets [^"]*"/g, 'name="Chart 1"');
  zip.file(draw, simple);
  const [back] = await fromXlsx(await xlsx(zip));
  assert.deepEqual(back.charts.map((item) => item.type), ["pareto", "line"]);
  const [pareto, line] = back.charts;
  assert.equal(pareto.range, "");
  assert.deepEqual(pareto.snapshot, {
    categories: ["广东", "佛山", "深圳"],
    series: [{ name: "收入", values: [70, 40, 30] }],
  });
  assert.equal(line.snapshot.series.length, 3);
  back.cells.B2 = 9999;
  assert.deepEqual(chartData(pareto, back, back.cells).series[0].values, [70, 40, 30]);
  assert.deepEqual(chartData(line, back, back.cells).series[0].values, [30, 40, 70]);
  const [again] = await fromXlsx(await toXlsx({ sheets: [back] }));
  assert.deepEqual(again.charts.map((v) => v.snapshot), back.charts.map((v) => v.snapshot));
  const part = "xl/charts/chart1.xml";
  const xml = await content(zip, part);
  for (const bad of [
    xml.replace('<c:ptCount val="3"', '<c:ptCount val="1000000000"'),
    xml.replace('<c:pt idx="2"', '<c:pt idx="2000000000"'),
    xml.replaceAll("华南", "其他表"),
    xml.replace("<c:val>", "<c:val><c:numRef><c:f>[other.xlsx]Sheet1!A2:A4</c:f></c:numRef>"),
    xml.replace("<c:v>70</c:v>", "<c:v>1e309</c:v>"),
  ]) {
    assert.notEqual(bad, xml);
    zip.file(part, bad);
    const [badBook] = await fromXlsx(await xlsx(zip));
    assert.deepEqual(badBook.charts.map((v) => v.type), ["line"]);
  }
});

test("Excel 原生图例可以引用表头外的单元格，改名后保留对应系列样式", async () => {
  const s = source();
  s.cells.F8 = "新名称";
  s.charts = [{ ...chart("combo"), options: { fields: { "col:2": { nameRef: "F8", type: "line", axis: "right" } } } }];
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  assert.match(await content(zip, "xl/charts/chart1.xml"), /<c:tx><c:strRef><c:f>[^<]*!\$F\$8<\/c:f>/);
  zip.file(draw, (await content(zip, draw)).replace(/<a:extLst>.*?<\/a:extLst>/g, ""));
  const [back] = await fromXlsx(await xlsx(zip));
  assert.equal(back.charts[0].range, "A1:D4");
  const data = chartData(back.charts[0], back, { ...back.cells, F8: "改名后" });
  assert.equal(data.series[1].name, "改名后");
  assert.equal(data.series[1].nameRef, "F8");
  assert.equal(data.series[1].axis, "right");
});

test("Excel 改标题、改源引用后以新内容为准，未改动的汇总设置与副标题仍能保留", async () => {
  const s = source();
  s.cells.E1 = "新列";
  Object.assign(s.cells, { E2: 73, E3: 22, E4: 45 });
  s.charts = [chart("line"), chart("column", 1), chart("line", 2), chart("area", 3)];
  s.charts[0].options.subtitle = "季度值";
  s.charts[0].options.aggregate = true;
  s.charts[0].options.aggregation = "median";
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  const edit = async (id, fn) => {
    const path = "xl/charts/chart" + id + ".xml";
    const text = await content(zip, path);
    const changed = fn(text);
    assert.notEqual(changed, text);
    zip.file(path, changed);
  };
  await edit(1, (v) => v.replace(/<a:t>[^<]*<\/a:t>/, "<a:t>Excel 内新标题</a:t>").replace('legendPos val="b"', 'legendPos val="r"'));
  await edit(2, (v) => v.replaceAll("$D$", "$E$"));
  await edit(3, (v) => v.replaceAll("$B$2:$B$4", "$B$2:$B$100001"));
  await edit(4, (v) => v.replace('legendPos val="b"', 'legendPos val="t"'));
  const [back] = await fromXlsx(await xlsx(zip));
  assert.equal(back.charts[0].title, "Excel 内新标题");
  assert.equal(back.charts[0].options.subtitle, "季度值");
  assert.equal(back.charts[0].options.aggregation, "median");
  assert.equal(back.charts[0].options.legend, "right");
  assert.equal(back.charts[1].range, "A1:C4,E1:E4");
  assert.deepEqual(chartData(back.charts[1], back, back.cells).series.at(-1).values, [73, 22, 45]);
  assert.equal(back.charts.length, 3);
  assert.equal(back.charts[2].options.legend, "top");
});

test("没有扩展信息的 PAC 组合图形从对象名恢复，删除对象和破损范围不会被还原", async () => {
  const s = source();
  s.charts = ["wordcloud", "funnel", "waterfall", "pareto"].map(chart);
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  const shapes = (await content(zip, draw)).replace(/<a:extLst>.*?<\/a:extLst>/g, "");
  assert.match(shapes, /<a:custGeom>/);
  zip.file(draw, shapes);
  const xml = await content(zip, "xl/charts/chart1.xml");
  assert.match(xml, /<c:catAx><c:axId val="40".*?<c:delete val="1"/);
  assert.match(xml, /<c:valAx><c:axId val="30".*?<c:max val="1"\/><c:min val="0"/);
  const [back] = await fromXlsx(await xlsx(zip));
  assert.deepEqual(back.charts.map((c) => [c.type, c.title, c.range, c.options.theme]),
    s.charts.map((c) => [c.type, c.title, c.range, c.options.theme]));
  const part = shapes.match(/<xdr:oneCellAnchor>.*?<\/xdr:oneCellAnchor>/g);
  zip.file(draw, shapes.replace(part[0], "").replace("A1:D4", "A1:D100001"));
  const [deleted] = await fromXlsx(await xlsx(zip));
  assert.deepEqual(deleted.charts.map((c) => c.type), ["waterfall", "pareto"]);
  zip.file("xl/charts/chart1.xml", xml.replace("<c:numLit>", "<c:numRef><c:f>Other!$A$1:$A$3</c:f><c:numCache>")
    .replace("</c:numLit>", "</c:numCache></c:numRef>"));
  const [external] = await fromXlsx(await xlsx(zip));
  assert.deepEqual(external.charts.map((c) => c.type), ["waterfall"]);
});

test("外部关系、越界和跨工作表引用不转换成当前表的数据，也不妨碍其他图表与单元格", async () => {
  const s = source();
  s.charts = ["column", "pie", "line", "area"].map(chart);
  s.images = [{ id: "im", x: 0, y: 0, w: 40, h: 45, src: png }];
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  zip.file(draw, (await content(zip, draw)).replace(/<a:extLst>.*?<\/a:extLst>/g, ""));
  zip.file(rels, (await content(zip, rels)).replace('Target="../charts/chart1.xml"', 'TargetMode="External" Target="https://example.invalid/chart1.xml"')
    .replace('Target="../media/image1.png"', 'TargetMode="External" Target="../media/image1.png"'));
  const p2 = "xl/charts/chart2.xml", p3 = "xl/charts/chart3.xml";
  zip.file(p2, (await content(zip, p2)).replaceAll("华南", "北京"));
  zip.file(p3, (await content(zip, p3)).replaceAll("$B$4", () => "$B$100001"));
  const [back] = await fromXlsx(await xlsx(zip));
  assert.equal(back.images.length, 0);
  assert.deepEqual(back.charts.map((c) => c.type), ["area"]);
  assert.equal(back.cells.A2, "深圳");
});

test("数值横轴折线在 XLSX 中使用可编辑的 XY 连线，移除 PAC 扩展后仍保留原始引用、方向和样式", async () => {
  const s = newSheet("速度");
  s.cells = { A1: "里程", B1: "速度", C1: "参考", A2: 1, A3: 2, A4: 10, B2: 24, B3: 52, B4: 33, C2: 5, C3: 15, C4: 16 };
  const opts = { headerRow: true, categoryColumn: true, labelAsText: false, reverse: true, markers: true, lineType: "smooth", lineWidth: 3 };
  s.charts = [{ ...chart("line"), range: "A1:C4", options: opts }];
  const bytes = await toXlsx({ sheets: [s] });
  const zip = await JSZip.loadAsync(bytes);
  const xml = await content(zip, "xl/charts/chart1.xml");
  assert.match(xml, /<c:scatterChart><c:scatterStyle val="smoothMarker"/);
  assert.equal(xml.match(/<c:valAx>/g).length, 2);
  assert.match(xml, /<c:orientation val="maxMin"/);
  assert.equal(xml.match(/<c:xVal><c:numRef><c:f>[^<]*!\$A\$2:\$A\$4/g).length, 2);
  assert.match(xml, /<c:yVal><c:numRef><c:f>[^<]*!\$B\$2:\$B\$4/);
  assert.match(xml, /<c:yVal><c:numRef><c:f>[^<]*!\$C\$2:\$C\$4/);
  const [pac] = await fromXlsx(bytes);
  assert.deepEqual(pac.charts[0].options, opts);
  zip.file(draw, (await content(zip, draw)).replace(/<a:extLst>.*?<\/a:extLst>/g, "").replace(/name="[^"]+"/g, 'name="图表 1"'));
  const [back] = await fromXlsx(await xlsx(zip));
  const result = back.charts[0];
  assert.equal(result.type, "line");
  assert.equal(result.range, "A1:C4");
  for (const [key, value] of Object.entries(opts)) assert.equal(result.options[key], value, key);
  back.cells.A3 = 8;
  assert.deepEqual(chartData(result, back, back.cells).categoryNumbers, [1, 8, 10]);
  zip.file("xl/charts/chart1.xml", xml.replace(/<c:marker>.*?<\/c:marker>/g, "").replace("smoothMarker", "lineMarker"));
  const [automatic] = await fromXlsx(await xlsx(zip));
  assert.equal(automatic.charts[0].options.markers, true);
  s.cells.A2 = 12;
  const unordered = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  const sorted = await content(unordered, "xl/charts/chart1.xml");
  assert.match(sorted, /<c:xVal><c:numLit>.*?idx="0"><c:v>2<\/c:v>/);
  assert.match(sorted, /<c:yVal><c:numLit>.*?idx="0"><c:v>52<\/c:v>/);
  const [retained] = await fromXlsx(await xlsx(unordered));
  assert.equal(retained.charts[0].type, "line");
  assert.deepEqual(retained.charts[0].options, opts);
});

test("报表图表只跟随同簿来源，真实 Excel 引用可独立接管，拒绝混入第三方工作簿或第二个来源", async () => {
  const report = newSheet("汇总页"), source = newSheet("门店' A"), other = newSheet("另一个来源");
  source.cells = { A1: "品种", B1: "本月", A2: "红茶", B2: 12, A3: "白茶", B3: 6 };
  report.cells = { A1: "错误信息", B1: 10000, A2: "错误数据", B2: 12345 };
  other.cells = { ...source.cells, A2: "新记录" };
  report.charts = ["column", "line", "area", "bar", "funnel"].map((type, i) => ({
    ...chart(type, i), range: "A1:B3", options: { headerRow: true, categoryColumn: true }, sourceSheet: source.id,
  }));
  const bytes = await toXlsx({ sheets: [report, source, other] });
  const zip = await JSZip.loadAsync(bytes);
  const first = await content(zip, "xl/charts/chart1.xml");
  assert.match(first, /门店(?:&apos;|'){2} A.*?!\$A\$2:\$A\$3/);
  assert.match(first, /<c:v>红茶<\/c:v>/);
  assert.doesNotMatch(first, /错误数据|12345/);
  const [host, raw] = await fromXlsx(bytes);
  assert.equal(host.charts.length, 5);
  for (const c of host.charts) {
    assert.equal(c.sourceSheet, raw.id);
    assert.deepEqual(chartData(c, raw, raw.cells).categories, ["红茶", "白茶"]);
  }
  zip.file(draw, (await content(zip, draw)).replace(/<a:extLst>.*?<\/a:extLst>/g, ""));
  const part = (i) => "xl/charts/chart" + i + ".xml";
  const owner = /门店(?:&apos;|'){2} A/g;
  zip.file(part(2), (await content(zip, part(2))).replace(owner, "另一个来源"));
  zip.file(part(3), (await content(zip, part(3))).replace(/门店(?:&apos;|'){2} A/, "另一个来源"));
  zip.file(part(4), (await content(zip, part(4))).replace(owner, "[other.xlsx]门店 A"));
  const [a, b, c] = await fromXlsx(await xlsx(zip));
  assert.deepEqual(a.charts.map((v) => [v.type, v.sourceSheet]), [["column", b.id], ["line", c.id]]);
  assert.equal(chartData(a.charts[1], c, c.cells).categories[0], "新记录");
});
