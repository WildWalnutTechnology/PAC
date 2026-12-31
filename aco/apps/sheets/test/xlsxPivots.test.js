import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { fromXlsx, toXlsx } from "../src/server/io.js";
import { applyOp, newSheet } from "../src/shared/model.js";
import { evaluateWorkbook } from "../src/shared/formula.js";
import { pivotDetail } from "../src/shared/pivot.js";
import { cellLink, localDestination, nameLink } from "../src/shared/links.js";

function sales() {
  const src = newSheet("订单 & '销售' 表", "source-id"), host = newSheet("分析");
  src.cells = {
    B2: "地区", C2: "季度", D2: "金额", E2: "笔数", B3: "北", C3: "Q1", D3: 6, E3: 2,
    B4: "南", C4: "Q1", D4: 9, E4: 1, B5: "南", C5: "Q2", D5: 13, E5: 3,
    B6: "北", C6: "Q2", D6: 27, E6: 5, B7: "北", C7: "Q1", D7: 18, E7: 3,
  };
  const doc = { sheets: [src, host] };
  const config = { source: { sheet: src.id, range: "B2:E7" }, rows: [1], cols: [], filters: {},
    values: [{ col: 3, agg: "sum" }], at: "B5" };
  const add = (pivot = {}, id, sheet = host) => applyOp(doc, { type: "pivot", sheet: sheet.id, id, pivot: { ...config, ...pivot } });
  return { doc, src, host, add };
}
const path = "xl/worksheets/sheet2.xml";
const table = "xl/pivotTables/pivotTable1.xml";
const cache = "xl/pivotCache/pivotCacheDefinition1.xml";
const bytes = (zip) => zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
const strip = (xml) => xml.replace(/ pacp:pivots="[^"]*"/g, "");

test("同一数据源上的不同语言透视表导出原生标题，重新导入后保留语言、空白筛选和取数", async () => {
  const { doc, src, host, add } = sales();
  delete src.cells.B3;
  add({ locale: "de", filters: { 1: ["(Leer)"] } }, "de");
  add({ at: "F1", locale: "en", filters: { 1: ["(Blanks)"] } }, "en");
  const out = await toXlsx(doc);
  const zip = await JSZip.loadAsync(out);
  for (const [index, title, metric] of [[1, "Wert", "Summe"], [2, "Value", "Sum"]]) {
    const xml = await zip.file(`xl/pivotTables/pivotTable${index}.xml`).async("string");
    assert.ok(xml.includes('dataCaption="' + title + '"'));
    assert.ok(xml.includes('name="' + metric + ': 金额"'));
    assert.match(xml, /<item x="0" h="1"/);
  }
  const [input, report] = await fromXlsx(out);
  assert.deepEqual(report.pivots.map((p) => p.locale), ["de", "en"]);
  input.cells.D4 = 30;
  for (const pivot of report.pivots) applyOp({ sheets: [input, report] }, { type: "pivot", sheet: report.id, id: pivot.id, pivot });
  assert.equal(report.cells.C5, host.cells.C5);
  assert.equal(report.cells.G1, host.cells.G1);
  assert.equal(report.cells.C8, 88);
  assert.equal(report.cells.G4, 88);
});

test("多个透视表共用一个 Excel 原生缓存，单表、交叉、多值、筛选和明细可刷新，重分配源标识", async () => {
  const { doc, src, host, add } = sales();
  add({ display: { openPanel: false } }, "simple");
  add({ at: "F1", cols: [2] }, "cross");
  add({ at: "G10", values: [{ col: 3, agg: "sum" }, { col: 4, agg: "sum" }], display: { valuesOnRows: true } }, "multi");
  add({ at: "A12", filters: { 1: ["南"] } }, "filtered");
  host.cells.D1 = '=GETPIVOTDATA("金额",B5,"地区","北")';
  host.cells.B1 = "独立内容";
  host.filterViews = [{ id: "view", name: "汇总", range: "B5:C8", criteria: {} }];
  host.comments.B1 = { items: [{ text: "不要覆盖", author: "编辑人" }] };
  const out = await toXlsx(doc);
  const zip = await JSZip.loadAsync(out);
  assert.equal(zip.file(/^xl\/pivotTables\/pivotTable\d+\.xml$/).length, 4);
  assert.equal(zip.file(/^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/).length, 1);
  assert.match(await zip.file(cache).async("string"), /ref="B2:E7" sheet="订单 &amp; &apos;销售&apos; 表"/);
  assert.equal((await zip.file("xl/pivotCache/pivotCacheRecords1.xml").async("string")).match(/<r>/g).length, 5);
  assert.match(await zip.file("xl/pivotTables/pivotTable3.xml").async("string"), /dataOnRows="1"/);
  assert.match(await zip.file("xl/pivotTables/pivotTable4.xml").async("string"), /<item x="1" h="1"/);
  const xml = await zip.file(path).async("string");
  assert.doesNotMatch(xml, /source-id/);
  const [input, report] = await fromXlsx(out);
  assert.notEqual(input.id, src.id);
  assert.equal(report.pivots[0].display.openPanel, false);
  assert.ok(report.pivots.every((p) => p.source.sheet === input.id));
  assert.equal(report.pivots.length, 4);
  assert.equal(report.filterViews[0].name, "汇总");
  assert.match(report.comments.B1.items[0].text, /不要覆盖/);
  assert.deepEqual(pivotDetail(report, report.pivots[1], input, input.cells, "G3").rows, [2, 6]);
  assert.equal(evaluateWorkbook([input, report]).values.分析.D1, 51);
  input.cells.D3 = 1000;
  for (const { id } of report.pivots) applyOp({ sheets: [input, report] }, { type: "pivot", sheet: report.id, id });
  assert.deepEqual([report.cells.C8, report.cells.I5, report.cells.I15, report.cells.B14, report.cells.B1],
    [1067, 1067, 1067, 1045, "独立内容"]);
  assert.equal(evaluateWorkbook([input, report]).values.分析.D1, 1045);
  // 去掉 PAC 扩展后的标准部件可以独立读取。
  zip.file(path, strip(xml));
  const [, standard] = await fromXlsx(await bytes(zip));
  assert.equal(standard.pivots.length, 4);
  assert.deepEqual(standard.pivots[3].filters, { 1: ["南"] });
});

test("PAC 专有的中位数、分组、公式和父项百分比保留配置，外部文件仍包含普通结果", async () => {
  const { doc, add } = sales();
  add({ rows: [-1, 1], fieldOpts: { "-1": { sourceCol: 1, name: "片区", groups: [{ name: "全国", items: ["北", "南"] }] } },
    display: { subtotal: true, autoFit: true, openPanel: false },
    calc: [{ name: "加权", formula: "='金额' * 2", mode: "sum" }],
    values: [{ col: 3, agg: "median", name: "中位值", show: "parentRow" }, { col: "calc:加权", agg: "sum" }],
  });
  const out = await toXlsx(doc);
  const zip = await JSZip.loadAsync(out);
  assert.equal(zip.file(table), null);
  const [src, host] = await fromXlsx(out);
  assert.equal(host.pivot?.source.sheet, src.id);
  assert.equal(host.pivot.values[0].agg, "median");
  assert.equal(host.pivot.display.openPanel, false);
  assert.equal(host.pivot.fieldOpts[-1].groups[0].name, "全国");
  assert.equal(host.pivot.calc[0].formula, "='金额' * 2");
  assert.equal(host.cells.E9, 146);
  src.cells.D3 = 7;
  applyOp({ sheets: [src, host] }, { type: "pivot", sheet: host.id });
  assert.equal(host.cells.E9, 148);
  const xml = await zip.file(path).async("string");
  zip.file(path, xml.replace("</sheetData>", '<row r="12"><c r="B12"><v>200</v></c></row></sheetData>'));
  const [, extra] = await fromXlsx(await bytes(zip));
  assert.equal(extra.pivot, undefined);
  assert.equal(extra.pivots.length, 1);
  applyOp({ sheets: [src, extra] }, { type: "pivot", id: extra.pivots[0].id, sheet: extra.id,
    pivot: { source: { sheet: src.id, range: "B2:E7" } } });
  assert.equal(extra.cells.B12, 200);
});

test("源标题、结果、缓存或关系不再匹配时保留静态内容，绝不接管外部公式", async () => {
  const { doc, add } = sales();
  add({});
  const out = await toXlsx(doc);
  const edits = [
    [path, '<v>73</v>', '<v>906</v>', 906],
    [path, '<v>73</v>', '<f>SUM(40,33)</f><v>73</v>', "=SUM(40,33)"],
    [cache, 'name="金额"', 'name="其他"', 73],
    [cache, 'type="worksheet"', 'type="external"', 73],
    [cache, 'ref="B2:E7"', 'ref="C2:F7"', 73],
    ["xl/pivotTables/_rels/pivotTable1.xml.rels", 'Target="', 'TargetMode="External" Target="', 73],
    [table, 'subtotal="sum"', 'subtotal="max"', 73],
    [table, 'firstDataRow="1"', 'firstDataRow="3"', 73],
    [table, '<pivotFields count="4">', '<pivotFields', 73],
  ];
  for (const [file, old, changed, expected] of edits) {
    const zip = await JSZip.loadAsync(out), xml = await zip.file(file).async("string");
    assert.ok(xml.includes(old), old);
    zip.file(file, xml.replace(old, changed));
    const [, report] = await fromXlsx(await bytes(zip));
    assert.equal(report.cells.C8, expected);
    assert.equal(report.pivot, undefined, changed);
    assert.equal(report.pivots.length, 0, changed);
  }
});

test("带批注的混合月报往返后，透视原表顺序、跨表图表、位置链接、迷你图和筛选视图互不覆盖", async () => {
  const src = newSheet("门店 & '地区' 表", "data"), report = newSheet("月报", "report");
  const doc = { id: "market", sheets: [src, report] };
  src.cells = {
    A1: "门店", B1: "数量", C1: "已核对", A2: "上海", B2: 14, C2: true,
    A3: "北京", B3: 18, C3: false, A4: "上海", B4: 16, C4: true,
  };
  src.namedRanges = [{ name: "销量", range: "B2:B4" }];
  src.validations = [{ id: "v1", range: "C2:C4", rule: { kind: "checkbox" } }];
  src.styles = { A2: { link: "https://example.org/abc?x=1&y=2" }, B3: { bg: "#ddeeff" } };
  src.filter = { range: "A1:C4", criteria: { 0: { values: ["上海"] } } };
  src.filterViews = [{ id: "v1", name: "已核对", range: "A1:C4", criteria: { 1: { cond: { op: "ge", a: 16 } } } }];
  src.sparklines = [{ id: "sp", type: "line", range: "B2:B4", cell: "D2", color: "#224444" }];
  src.comments = { B3: { items: [{ text: "复核", author: "同事" }] } };
  report.cells = { A1: "合计", B1: "=SUM(销量)", A2: "门店明细", B2: 46371, A3: "本周", B3: false };
  report.styles = { B1: { link: nameLink(src.namedRanges[0]) }, A2: { link: cellLink(src.id, "A1:C4") },
    B2: { nf: "yyyy-mm-dd", link: "mailto:contact@example.org" }, A3: { link: "https://example.org/sales" } };
  report.validations = [{ id: "v2", range: "B3", rule: { kind: "checkbox" } }];
  report.sparklines = [{ id: "sp2", type: "column", range: "B6:B7", cell: "C1", color: "#994477" }];
  report.filterViews = [{ id: "v2", name: "销售", range: "A1:B3", criteria: {} }];
  report.comments = { A2: { items: [{ text: "最新统计", author: "团队" }] } };
  applyOp(doc, { type: "pivot", sheet: report.id, id: "p",
    pivot: { source: { sheet: src.id, range: "A1:B4" }, rows: [0], cols: [], fieldOpts: { 0: { importedOrder: ["上海", "北京"] } },
      values: [{ col: 1, agg: "sum" }], at: "A5" } });
  applyOp(doc, { type: "chart", sheet: report.id, action: "add", item: {
    id: "sales", type: "column", sourceSheet: src.id, range: "A1:B4", options: { headerRow: true, categoryColumn: true },
  } });
  const out = await toXlsx(doc);
  const zip = await JSZip.loadAsync(out);
  const rels = await zip.file("xl/worksheets/_rels/sheet2.xml.rels").async("string");
  const ids = [...rels.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  for (const type of ["drawing", "comments", "namedSheetView", "pivotTable", "hyperlink"]) assert.ok(rels.includes("/" + type + '"'));
  const xml = await zip.file(table).async("string");
  assert.match(xml, /sortType="manual"/);
  // LibreOffice 将手动排列写作省略 sortType 的成员列表。
  zip.file(path, strip(await zip.file(path).async("string")));
  zip.file(table, xml.replace(' sortType="manual"', ""));
  const result = {};
  const sheets = await fromXlsx(await bytes(zip), result);
  const [input, host] = sheets;
  assert.deepEqual(result.pivots, { active: 1, snapshot: 0 });
  assert.equal(host.charts[0].sourceSheet, input.id);
  assert.equal(host.charts[0].range, "A1:B4");
  assert.equal(host.filterViews[0].name, "销售");
  assert.equal(input.filterViews[0].name, "已核对");
  assert.equal(input.validations[0].rule.kind, "checkbox");
  assert.deepEqual(input.filter, src.filter);
  assert.equal(host.validations[0].rule.kind, "checkbox");
  assert.equal(host.sparklines[0].cell, "C1");
  assert.equal(input.sparklines[0].range, "B2:B4");
  assert.match(host.comments.A2.items[0].text, /最新统计/);
  assert.equal(localDestination({ sheets }, host.styles.A2.link).sheet.id, input.id);
  assert.equal(localDestination({ sheets }, host.styles.B1.link).range, "B2:B4");
  assert.equal(host.styles.B2.link, "mailto:contact@example.org");
  assert.equal(host.cells.B1, "=SUM(销量)");
  assert.equal(host.cells.B2, 46371);
  assert.equal(host.cells.B3, false);
  assert.deepEqual(host.pivots[0].fieldOpts[0].importedOrder, ["上海", "北京"]);
  assert.equal(evaluateWorkbook(sheets).values.月报.B1, 48);
  input.cells.B4 = 80;
  applyOp({ sheets }, { type: "pivot", sheet: host.id, id: host.pivots[0].id });
  assert.deepEqual([host.cells.A6, host.cells.B6, host.cells.A7, host.cells.B7, host.cells.B8], ["上海", 94, "北京", 18, 112]);
  assert.equal(evaluateWorkbook(sheets).values.月报.B1, 112);
  assert.deepEqual(pivotDetail(host, host.pivots[0], input, input.cells, "B6").rows, [1, 3]);
  zip.file(table, xml.replace('<item x="0"/>', '<item x="999999"/>'));
  const [, damaged] = await fromXlsx(await bytes(zip));
  assert.equal(damaged.pivots.length, 0);
  assert.equal(damaged.cells.B8, 48);
});

test("原表手动排列后新增的多个成员按当前顺序导出，删除 PAC 扩展后仍是可刷新透视表", async () => {
  for (const incoming of [["货架10", "货架2", "货架9"], [11, -2, 3], [null, "C", "A"], [true, "区域", false]]) {
    const { doc, src, host, add } = sales();
    [src.cells.B3, src.cells.B4, src.cells.B5, src.cells.B6, src.cells.B7] = ["北", "南", ...incoming];
    if (incoming[0] === null) delete src.cells.B5;
    add({ fieldOpts: { 1: { importedOrder: ["南", "北"] } } }, "order");
    const labels = (s) => [6, 7, 8, 9, 10].map((i) => s.cells["B" + i]);
    const before = labels(host);
    const zip = await JSZip.loadAsync(await toXlsx(doc));
    zip.file(path, strip(await zip.file(path).async("string")));
    const stats = {};
    const [, report] = await fromXlsx(await bytes(zip), stats);
    assert.equal(report.pivots.length, 1, JSON.stringify({ before, stats }));
    assert.deepEqual(report.pivots[0].fieldOpts[1].importedOrder, before);
    assert.deepEqual(labels(report), before);
  }
});

test("Excel 原生数值和布尔标题、空白成员能保留类型并刷新，标题或汇总错位则保留静态单元格", async () => {
  for (const [input, expected] of [
    [[11, -2, 3], [-2, 3, 11]],
    [[null, "C", "A"], ["A", "C", "(empty)"]],
    [[true, "区域", false], ["区域", false, true]],
  ]) {
    const { doc, src, add } = sales();
    [src.cells.B3, src.cells.B4, src.cells.B5, src.cells.B6, src.cells.B7] = ["北", "南", ...input];
    if (input[0] === null) delete src.cells.B5;
    add({ fieldOpts: { 1: { importedOrder: ["南", "北"] } } }, "order");
    const zip = await JSZip.loadAsync(await toXlsx(doc));
    let xml = strip(await zip.file(path).async("string"));
    for (const [i, label] of expected.entries()) {
      const ref = "B" + (i + 8);
      const content = typeof label === "boolean" ? 't="b"><v>' + Number(label) + "</v>" :
        typeof label === "number" ? 't="n"><v>' + label + "</v>" : 't="inlineStr"><is><t>' + label + "</t></is>";
      xml = xml.replace(new RegExp('<c r="' + ref + '"[^>]*>.*?</c>'), '<c r="' + ref + '" ' + content + '</c>');
    }
    zip.file(path, xml);
    const sheets = await fromXlsx(await bytes(zip));
    const [s, host] = sheets;
    const labels = (h) => [h.cells.B8, h.cells.B9, h.cells.B10];
    assert.deepEqual(labels(host), expected);
    assert.equal(host.pivots.length, 1);
    s.cells.D3 = 1000;
    applyOp({ sheets }, { type: "pivot", sheet: host.id, id: host.pivots[0].id });
    assert.deepEqual(labels(host), expected);
    assert.equal(host.cells.C11, 1067);
    const [, again] = await fromXlsx(await toXlsx({ sheets }));
    assert.equal(again.pivots.length, 1);
    assert.deepEqual(labels(again), expected);

    for (const changed of [
      xml.replace(/<c r="B9"[^>]*>.*?<\/c>/, '<c r="B9"><v>99</v></c>'),
      xml.replace(/<c r="C11"[^>]*>.*?<\/c>/, '<c r="C11"><v>74</v></c>'),
    ]) {
      assert.notEqual(changed, xml);
      zip.file(path, changed);
      const [, safe] = await fromXlsx(await bytes(zip));
      assert.equal(safe.pivots.length, 0);
      assert.ok(safe.cells.B9 === 99 || safe.cells.C11 === 74);
    }
  }
});

test("布尔成员的数值缓存按源列还原手动顺序，真正的 0、1 保留数值身份", async () => {
  for (const boolean of [true, false]) {
    const { doc, src, add } = sales();
    const order = boolean ? ["南", "TRUE", "北", "FALSE", "中"] : ["南", "1", "北", "0", "中"];
    [src.cells.B3, src.cells.B4, src.cells.B5, src.cells.B6, src.cells.B7] = ["北", "南", boolean ? true : 1, "中", boolean ? false : 0];
    add({ fieldOpts: { 1: { importedOrder: order } } }, "mixed");
    const zip = await JSZip.loadAsync(await toXlsx(doc));
    const raw = await zip.file(cache).async("string");
    const numeric = raw.replace(/<b v="([01])"\/>/g, '<n v="$1"/>');
    assert.equal(numeric !== raw, boolean);
    zip.file(cache, numeric);
    const type = boolean ? "b" : "n";
    zip.file(path, strip(await zip.file(path).async("string"))
      .replace(/<c r="B7"[^>]*>.*?<\/c>/, '<c r="B7" t="' + type + '"><v>1</v></c>')
      .replace(/<c r="B9"[^>]*>.*?<\/c>/, '<c r="B9" t="' + type + '"><v>0</v></c>'));
    const sheets = await fromXlsx(await bytes(zip));
    const report = sheets[1];
    assert.equal(report.pivots.length, 1);
    assert.deepEqual(report.pivots[0].fieldOpts[1].importedOrder, order);
    sheets[0].cells.D5 = 21;
    applyOp({ sheets }, { type: "pivot", sheet: report.id, id: report.pivots[0].id });
    assert.equal(report.cells.B7, boolean ? true : 1);
    assert.equal(report.cells.B9, boolean ? false : 0);
    assert.equal(report.cells.C7, 21);
  }
});
