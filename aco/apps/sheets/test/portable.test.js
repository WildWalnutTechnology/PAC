import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { newSheet } from "../src/shared/model.js";
import { evaluateWorkbook } from "../src/shared/formula.js";
import { readPortable } from "../src/server/portableBook.js";
import { toOds } from "../src/server/writeOds.js";
import { toCsv, fromCsv } from "../src/server/io.js";
import { readFormula, writeFormula } from "../src/server/odsFormula.js";
import { fileFormat, fileTitle, isBookFile } from "../src/shared/fileFormats.js";

test("ODS 保留跨表引用、数字和日期类型、批注和合并，格式可以被外部软件识别", async () => {
  const s = newSheet("门店 合计"), source = newSheet("价'目表");
  source.cells = { A1: 8.2 };
  source.hidden = true;
  s.cells = {
    A1: "交付记录", A2: "数量", B2: "单价", C2: "日期", D2: "已签", E2: "订单额", A3: 3, B3: "='价''目表'!$A$1",
    C3: 46371, D3: true, E3: "=A3*B3", A4: 4, B4: 15, C4: 46371.75, D4: false, E4: "=A4*B4",
    A5: "合计", E5: "=SUM(E3:E4)", A6: "  1 号\n2 号\t", C6: '=IF(A3>2,"是,否",";")',
    E7: 0.25, F7: 0, F8: '="=1+1"', G8: 0.5,
  };
  s.merges = ["A1:E1", "A6:B8"];
  s.styles = {
    A1: { b: true, bg: "#128877", fc: "#ffffff", ha: "center" }, B3: { nf: "0.00" },
    C3: { nf: "yyyy-mm-dd" }, C4: { nf: "yyyy-mm-dd hh:mm:ss" }, E7: { nf: "0.00%" }, G8: { nf: "hh:mm:ss" },
    A6: { link: "https://example.com?x=1&z=2", wrap: "wrap" },
  };
  s.colWidths[2] = 172;
  s.rowHeights[0] = 45;
  s.hiddenCols = [5];
  s.hiddenRows = [3];
  s.comments.E5 = { items: [{ author: "林", text: "请复查" }] };
  const data = await toOds({ sheets: [s, source] });
  const zip = await JSZip.loadAsync(data);
  const raw = await zip.file("content.xml").async("string");
  assert.match(raw, /xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1\.2"/);
  assert.match(raw, /table:formula="of:=SUM\(\[\.E3:\.E4\]\)"/);
  assert.doesNotMatch(raw, /table:formula="of:=1\+1"/);
  const sheets = await readPortable(data, "ods");
  const [a, b] = sheets;
  assert.equal(b.hidden, true);
  assert.deepEqual(a.cells, s.cells);
  assert.deepEqual(a.styles, s.styles);
  assert.deepEqual(a.merges, s.merges);
  assert.deepEqual(a.hiddenRows, [3]);
  assert.deepEqual(a.hiddenCols, [5]);
  assert.equal(a.rowHeights[0], 45);
  assert.equal(a.colWidths[2], 172);
  assert.equal(a.comments.E5.items[0].text, "请复查");
  assert.equal(a.comments.E5.items[0].author, "林");
  const result = evaluateWorkbook(sheets).values[a.name];
  assert.equal(result.E5, 84.6);
  assert.equal(result.C6, "是,否");
  assert.equal(result.F8, "=1+1");
});

test("ODS 只展开有内容的重复单元格，保留相对引用并限制解压后的数据范围", async () => {
  const s = newSheet("稀疏");
  s.cells = { ALL100000: 5 };
  const data = await toOds({ sheets: [s] });
  assert.ok(data.length < 6000);
  assert.deepEqual((await readPortable(data, "ods"))[0].cells, s.cells);
  const zip = await JSZip.loadAsync(data);
  const withRows = async (n, tail = "") => {
    zip.file("content.xml", '<office:document-content><office:body><office:spreadsheet><table:table table:name="引用">' +
      '<table:table-row table:number-rows-repeated="' + n + '"><table:table-cell office:value-type="float" office:value="2"/>' +
      '<table:table-cell table:formula="of:=[.A1]*[.$A$1]"/></table:table-row>' + tail +
      "</table:table></office:spreadsheet></office:body></office:document-content>");
    return readPortable(await zip.generateAsync({ type: "nodebuffer" }), "ods");
  };
  const [sheet] = await withRows(2, '<table:table-row table:number-rows-repeated="1048574"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>');
  assert.deepEqual(sheet.cells, { A1: 2, B1: "=A1*$A$1", A2: 2, B2: "=A2*$A$1" });
  await assert.rejects(withRows(100001), /数据超过/);
  await assert.rejects(withRows(1e10), /过多/);
  assert.equal(readFormula("of:=['file:///tmp/other.ods'#$'Sheet1'.A1]"), undefined);
  assert.equal(readFormula('of:=IF([.B2];"A1;B2";"x")'), '=IF(B2,"A1;B2","x")');
  assert.equal(writeFormula("=SUM(A:A)"), "of:=SUM([.A$1:.A$100000])");
});

test("文件入口区分工作簿和文本，TSV 保留开头的零、制表符、双引号与多行文字", () => {
  assert.equal(fileFormat("订单.ODS"), "ods");
  assert.equal(fileTitle("副本.订单.Numbers"), "副本.订单");
  assert.equal(isBookFile("订单.Numbers"), true);
  assert.equal(isBookFile("订单.txt"), false);
  assert.equal(isBookFile("订单.xlsx.exe"), false);
  const s = newSheet("清单");
  s.cells = { A1: "订单", C1: "备注", A2: "007", C2: '橘子\t"3斤"\n送货', A5: 0 };
  const text = toCsv({ sheets: [s] }, s.id, { delimiter: "\t" });
  assert.match(text, /^\uFEFF订单\t\t备注\r\n007\t\t"橘子\t""3斤""\n送货"/);
  const [a] = fromCsv(text, "清单", "\t");
  assert.deepEqual(a.cells, s.cells);
});

test("ODS 的工作簿名称和同名局部名称独立往返，支持跨表引用、点号、整行与整列", async () => {
  const a = newSheet("周报"), b = newSheet("门店' A");
  b.namedRanges = [
    { name: "数量", range: "A2:A4" }, { name: "Unit_Price", range: "B2" },
    { name: "Unit_Price", scope: a.id, range: "B3" }, { name: "预算.数量", scope: b.id, range: "A4" },
    { name: "收入", range: "B:B" }, { name: "汇总", scope: b.id, range: "3:4" },
  ];
  a.cells = { A1: "=SUM(数量)", A2: "=Unit_Price*SUM(数量)", A3: "='门店'' A'!预算.数量" };
  b.cells = { A2: 4, A3: 7, A4: 11, B2: 5, B3: 3, C1: "=Unit_Price*SUM(数量)", C2: "=周报!Unit_Price",
    C3: '="周报.Unit_Price"', C4: "=预算.数量" };
  const bytes = await toOds({ sheets: [a, b] });
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("content.xml").async("string");
  assert.equal((xml.match(/<table:named-range /g) ?? []).length, 6);
  const check = async (data) => {
    const report = {};
    const [host, sheet] = await readPortable(data, "ods", report);
    assert.deepEqual(report, {});
    const values = evaluateWorkbook([host, sheet]).values;
    assert.deepEqual(values[host.name], { A1: 22, A2: 66, A3: 11 });
    assert.deepEqual(values[sheet.name], { A2: 4, A3: 7, A4: 11, B2: 5, B3: 3, C1: 110, C2: 3, C3: "周报.Unit_Price", C4: 11 });
    assert.equal(sheet.namedRanges.find((n) => n.name === "收入").range, "B:B");
    assert.equal(sheet.namedRanges.find((n) => n.name === "汇总").range, "3:4");
    assert.equal(sheet.namedRanges.find((n) => n.scope === host.id).range, "B3");
  };
  await check(bytes);
  zip.file("content.xml", xml.replace(/table:formula="of:=[^"]+\.Unit_Price"/, 'table:formula="of:=周报.Unit_Price"'));
  await check(await zip.generateAsync({ type: "nodebuffer" }));
});

test("ODS 不把失效局部名称替换成同名全局值，不加载外部引用，导入时报告无法解释的名称", async () => {
  const s = newSheet("汇总");
  s.cells = { A1: 10, A2: "=应收", A3: "=利率" };
  s.namedRanges = [{ name: "应收", range: "A1" }];
  const zip = await JSZip.loadAsync(await toOds({ sheets: [s] }));
  const xml = await zip.file("content.xml").async("string");
  zip.file("content.xml", xml.replace("</table:table>", '<table:named-expressions>' +
    '<table:named-range table:name="应收" table:cell-range-address="file:///external.ods#外表.$A$2"/>' +
    '<table:named-expression table:name="利率" table:expression="of:=2"/>' +
    '</table:named-expressions></table:table>'));
  const report = {};
  const book = await readPortable(await zip.generateAsync({ type: "nodebuffer" }), "ods", report);
  assert.equal(report.unsupportedNames, 2);
  assert.deepEqual(evaluateWorkbook(book).values[s.name], { A1: 10, A2: "#REF!", A3: "#REF!" });
});

test("ODS 写入矩阵范围，批量查找、横向和纵向公式带缓存往返后可以继续重算", async () => {
  const s = newSheet("订单"), t = newSheet("明细");
  s.cells = {
    A1: 3, A2: 9, A3: 6,
    D1: "=TRANSPOSE(明细!A1:B3)", D5: '=XLOOKUP(A1:A3,货号,明细!A1:B3,"缺货")',
    D10: "=SEQUENCE(2,3)", F6: "=SUM(D1:F2)", H1: "=TRANSPOSE(A1:A3)",
    A6: "=明细!A1:A3*明细!B1:B3", H3: '=TRANSPOSE({"甲";"=1+1";"乙"})',
  };
  t.cells = { A1: 3, A2: 4, A3: 6, B1: 30, B2: 40, B3: 60 };
  t.namedRanges = [{ name: "货号", range: "A1:A3" }];
  s.styles.E2 = { b: true, nf: "0.00" };
  s.comments.F2 = { items: [{ author: "同事", text: "结果备注" }] };
  const captured = [];
  const bytes = await toOds({ sheets: [s, t] }, { onSpill: (...args) => captured.push(args) });
  const xml = await (await JSZip.loadAsync(bytes)).file("content.xml").async("string");
  assert.ok(captured.some(([id, anchor, end]) => id === s.id && anchor === "D1" && end === "F2"));
  assert.match(xml, /table:number-matrix-columns-spanned="3" table:number-matrix-rows-spanned="2"/);
  assert.equal(xml.match(/number-matrix-columns-spanned/g).length, 6);
  const sheets = await readPortable(bytes, "ods");
  assert.deepEqual(sheets[0].cells, s.cells);
  assert.deepEqual(sheets[0].styles.E2, s.styles.E2);
  assert.equal(sheets[0].comments.F2.items[0].text, "结果备注");
  const first = evaluateWorkbook(sheets);
  assert.equal(first.values.订单.F6, 143);
  assert.deepEqual([first.spills.订单.E6, first.spills.订单.I3, first.spills.订单.F11], ["缺货", "=1+1", 6]);
  sheets[0].cells.A2 = 4;
  sheets[1].cells.B3 = 71;
  const after = evaluateWorkbook(sheets);
  assert.equal(after.values.订单.F6, 154);
  assert.deepEqual([after.spills.订单.E6, after.spills.订单.F2, after.spills.订单.A8], [40, 71, 426]);
});

test("ODS 只解除与本地计算一致的矩阵缓存，保留相邻普通格、手动修订、其他公式及无法核对的结果", async () => {
  const s = newSheet("测试");
  s.cells = { A1: 1 };
  const zip = await JSZip.loadAsync(await toOds({ sheets: [s] }));
  const xml = await zip.file("content.xml").async("string");
  const cell = (n, attrs = "") => '<table:table-cell office:value-type="float" office:value="' + n + '" ' + attrs + '/>';
  const matrix = (formula, cols = "2", rows = "1") => cell(1, 'table:formula="of:=' + formula + '" table:number-matrix-columns-spanned="' +
    cols + '" table:number-matrix-rows-spanned="' + rows + '"');
  const parts = [
    matrix("TRANSPOSE({1|2})") + cell(2) + cell(19),
    matrix("TRANSPOSE({1|2})") + cell(29),
    matrix("TRANSPOSE({1|2})") + cell(2, 'table:formula="of:=1+1"'),
    matrix("SEQUENCE(1;3)") + cell(2) + cell(3),
    matrix("UNKNOWN(1)") + cell(100),
    matrix("SEQUENCE(1;2)", "99999999", "2") + cell(2),
    cell(1, 'table:formula="of:=SEQUENCE(1;2)"') + cell(2),
    matrix("SEQUENCE(1;2)", "2", "0") + cell(2),
    matrix("SEQUENCE(1;2)") + cell(2) + cell(3),
  ];
  const rows = parts.map((p) => "<table:table-row>" + p + "</table:table-row>").join("");
  zip.file("content.xml", xml.replace(/<table:table-row\b[^>]*>[\s\S]*?<\/table:table-row>/, rows));
  const [t] = await readPortable(await zip.generateAsync({ type: "nodebuffer" }), "ods");
  assert.deepEqual([t.cells.B1, t.cells.C1, t.cells.B2, t.cells.B3, t.cells.C4, t.cells.B5,
    t.cells.B6, t.cells.B7, t.cells.B8, t.cells.B9, t.cells.C9],
  [undefined, 19, 29, "=1+1", 3, 100, 2, 2, 2, undefined, 3]);
  const { values, spills } = evaluateWorkbook([t]);
  assert.equal(values.测试.A2, "#SPILL!");
  assert.deepEqual([spills.测试.B1, spills.测试.B9], [2, 2]);
});

test("ODS 的随机数组与时间公式在重新计算后保持可编辑，外部改写的矩阵缓存按原样保留", async () => {
  const s = newSheet("时间");
  s.cells = { A1: "=NOW()+SEQUENCE(2)", C1: "=RANDARRAY(2,2)", F1: "=A1:A2*2" };
  s.styles.A2 = { nf: "yyyy-mm-dd hh:mm:ss" };
  const stamp = new Date("2024-02-20T12:00:00.000Z");
  const data = await toOds({ sheets: [s] }, { now: stamp, utcOffsetMinutes: 0 });
  const [clean] = await readPortable(data, "ods");
  assert.deepEqual(clean.cells, s.cells);
  assert.deepEqual(clean.styles.A2, s.styles.A2);
  const current = evaluateWorkbook([clean], { now: stamp, utcOffsetMinutes: 0 });
  assert.equal(current.spills.时间.F2, current.spills.时间.A2 * 2);
  assert.equal(typeof current.spills.时间.D2, "number");
  const zip = await JSZip.loadAsync(data);
  const xml = await zip.file("content.xml").async("string");
  const changed = xml.replace(/office:date-value="[^"]*"/, 'office:date-value="2023-05-10T05:45:00"');
  assert.notEqual(changed, xml);
  zip.file("content.xml", changed);
  const [edited] = await readPortable(await zip.generateAsync({ type: "nodebuffer" }), "ods");
  assert.equal(typeof edited.cells.A2, "number");
  assert.equal(evaluateWorkbook([edited]).values.时间.A1, "#SPILL!");
});
