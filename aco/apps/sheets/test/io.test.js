import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import JSZip from "jszip";

import { fromCsv, fromXlsx, toCsv, toXlsx } from "../src/server/io.js";
import { evaluateWorkbook } from "../src/shared/formula.js";
import { createCondStyleLookup } from "../src/shared/condition.js";
import { newSheet, validationAt, checkValidation } from "../src/shared/model.js";

const list = (...values) => ({ kind: "list", strict: true, options: values.map((value) => ({ value })) });
const labels = (sheet, col, row = 1) => validationAt(sheet, col, row).rule.options.map((o) => o.value);

test("XLSX 动态数组写入公式范围、缓存和元数据，往返后可随源数据增减", async () => {
  const s = newSheet("销售"), t = newSheet("汇总");
  s.cells = {
    A2: "苏州", B2: 7, A3: "西安", B3: 1, A4: "合肥", B4: 12,
    D2: "=FILTER(A2:B4,B2:B4>5)", G2: "=SEQUENCE(3,2)", I2: "=SUM(H2:H4)",
    K2: "=BYROW(B2:B4,LAMBDA(x,SUM(x)))", M2: "=SORT(UNIQUE(A2:A4))",
    N2: '=IF(TRUE,"_xlfn.SORT(A1)",0)', O2: "=SEQUENCE(1)",
  };
  s.styles.E3 = { b: true, nf: "0.00" };
  t.cells = { D2: "=SEQUENCE(2,1,20)", G2: "=销售!H4", H2: "=SUM(D2#)", I2: "=ROWS(销售!D2#)", J2: '="销售!D2#"' };
  const captures = [];
  const buf = await toXlsx({ sheets: [s, t] }, { onSpill: (...args) => captures.push(args) });
  assert.ok(captures.some(([id, key, end]) => id === s.id && key === "D2" && end === "E3"));
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  const summary = await zip.file("xl/worksheets/sheet2.xml").async("string");
  assert.match(summary, /SUM\(_xlfn\.ANCHORARRAY\(D2\)\)/);
  assert.match(summary, /ROWS\(_xlfn\.ANCHORARRAY\(销售!D2\)\)/);
  assert.match(xml, /<c r="D2"[^>]* cm="1"><f t="array" ref="D2:E3">_xlfn\._xlws\.FILTER\(/);
  assert.match(xml, /<c r="O2" cm="1"><f t="array" ref="O2">_xlfn\.SEQUENCE\(1\)/);
  assert.match(xml, /<c r="I2"><f>SUM\(H2:H4\)/);
  assert.match(xml, /_xlfn\.BYROW\(B2:B4,_xlfn\.LAMBDA\(_xlpm\.x,SUM\(_xlpm\.x\)\)\)/);
  assert.match(xml, /_xlfn\._xlws\.SORT\(_xlfn\.UNIQUE/);
  assert.match(xml, /<c r="H4"><v>6<\/v>/);
  assert.match(await zip.file("xl/metadata.xml").async("string"), /dynamicArrayProperties fDynamic="1"/);
  assert.match(await zip.file("[Content_Types].xml").async("string"), /PartName="\/xl\/metadata\.xml"/);
  assert.match(await zip.file("xl/_rels/workbook.xml.rels").async("string"), /relationships\/sheetMetadata/);

  const sheets = await fromXlsx(buf);
  assert.deepEqual(sheets[0].cells, s.cells);
  assert.deepEqual(sheets[1].cells, t.cells);
  assert.deepEqual(sheets[0].styles.E3, s.styles.E3);
  const { values, spills } = evaluateWorkbook(sheets);
  assert.equal(values.销售.D2, "苏州");
  assert.equal(values.销售.I2, 12);
  assert.equal(values.销售.N2, "_xlfn.SORT(A1)");
  assert.equal(values.汇总.G2, 6);
  assert.equal(values.汇总.H2, 41);
  assert.equal(values.汇总.I2, 2);
  assert.equal(values.汇总.J2, "销售!D2#");
  assert.equal(spills.销售.E3, 12);
  assert.equal(spills.销售.K3, 1);
  assert.equal(spills.汇总.D3, 21);
  sheets[0].cells.B3 = 15;
  assert.equal(evaluateWorkbook(sheets).values.汇总.I2, 3);
  assert.equal(evaluateWorkbook(sheets).spills.销售.D4, "合肥");
  Object.assign(sheets[0].cells, { B2: 2, B3: 0 });
  assert.equal(evaluateWorkbook(sheets).values.汇总.I2, 1);
  assert.deepEqual(evaluateWorkbook(sheets).spills.销售.E2, 12);
  assert.equal(evaluateWorkbook(sheets).spills.销售.D3, undefined);
});

test("外部数组移除占位缓存，不清除普通单元格、其他公式和无法重算的数组", async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("数据");
  const array = (key, formula, ref) => { ws.getCell(key).value = { formula, shareType: "array", ref, result: 1 }; };
  array("A1", "_xlfn.SEQUENCE(3)", "$A$1:$A$3");
  ws.getCell("A2").value = 0;
  ws.getCell("A3").value = 0;
  array("B1", "_xlfn.UNKNOWNFUNC(7)", "B1:B2");
  ws.getCell("B2").value = "原始值";
  array("C1", "_xlfn.SEQUENCE(3)", "C1:C3");
  ws.getCell("C2").value = { formula: "2*5" };
  ws.getCell("C3").value = 48;
  array("D1", "_xlfn.SEQUENCE(3)", "D1:D4");
  ws.getCell("D4").value = "保留";
  array("E1", "_xlfn.SEQUENCE(3)", "E1:XFD1048576");
  ws.getCell("E2").value = 69;
  ws.getCell("F1").value = { formula: "_xlfn.SEQUENCE(2)" };
  ws.getCell("F2").value = 55;
  array("G1", "_xlfn._xlws.FILTER(A1:A3,A1:A3>1)", "G1:G2");
  ws.getCell("G2").value = 0;
  const [s] = await fromXlsx(await wb.xlsx.writeBuffer());
  assert.deepEqual(s.cells, {
    A1: "=SEQUENCE(3)", B1: "=_xlfn.UNKNOWNFUNC(7)", B2: "原始值",
    C1: "=SEQUENCE(3)", C2: "=2*5", C3: 48, D1: "=SEQUENCE(3)", D4: "保留",
    E1: "=SEQUENCE(3)", E2: 69, F1: "=SEQUENCE(2)", F2: 55, G1: "=FILTER(A1:A3,A1:A3>1)",
  });
  const { values, spills } = evaluateWorkbook([s]);
  assert.equal(values.数据.G1, 2);
  assert.equal(spills.数据.G2, 3);
  assert.equal(values.数据.F1, "#SPILL!");
});

test("XLSX 纯文本公式按字符串写入，保留等号、引号、前导零", async () => {
  const s = newSheet("文本");
  s.cells = { A1: "=A2", B1: '="=a"', C1: "000012", D1: "=2+3", E1: "=2+3" };
  s.styles = { A1: { nf: "@" }, B1: { nf: "@" }, C1: { nf: "@" }, D1: { quotePrefix: true } };
  const buf = await toXlsx({ sheets: [s] });
  const file = new ExcelJS.Workbook();
  await file.xlsx.load(buf);
  const ws = file.worksheets[0];
  for (const ref of ["A1", "B1", "C1", "D1"]) assert.equal(ws.getCell(ref).value, s.cells[ref]);
  assert.equal(ws.getCell("E1").formula, "2+3");
  const back = await fromXlsx(buf);
  assert.deepEqual(evaluateWorkbook(back).values["文本"], { ...s.cells, E1: 5 });
  assert.equal(back[0].cells.A1, s.cells.A1);
  assert.equal(back[0].styles.A1.nf, "@");
});
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("XLSX validation ranges stay sparse and preserve rule operands, prompts and warnings", async () => {
  const s = newSheet("登记");
  s.validations = [
    { range: "B2:B100000", rule: { ...list("计划", "完成"), help: "选择项目状态", hideArrow: true } },
    { range: "C2:C8", rule: { kind: "number", integer: true, strict: true, op: "between", a: 0, b: 100 } },
    { range: "D2:D8", rule: { kind: "number", integer: false, strict: false, op: "notBetween", a: -1, b: 1.5 } },
    { range: "E2:E8", rule: { kind: "date", strict: true, op: "gte", a: 44999 } },
    { range: "F2", rule: { kind: "textLength", strict: false, op: "lte", a: 5 } },
    { range: "G2", rule: { kind: "number", strict: true, op: "valid", integer: false } },
    { range: "H2", rule: { kind: "date", strict: true, op: "valid" } },
  ];
  const buffer = await toXlsx({ sheets: [s] });
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(xml, /sqref="B2:B100000"/);
  assert.ok(xml.length < 5000);
  const [back] = await fromXlsx(buffer);
  assert.equal(back.validations.length, 7);
  assert.deepEqual(labels(back, 1, 99999), ["计划", "完成"]);
  assert.equal(validationAt(back, 1, 1).rule.help, "选择项目状态");
  assert.equal(validationAt(back, 1, 1).rule.hideArrow, true);
  assert.equal(checkValidation(validationAt(back, 1, 1).rule, "不在列表中"), false);
  for (const [i, { rule }] of s.validations.entries()) {
    if (i > 0) assert.deepEqual(validationAt(back, i + 1, 1).rule, rule);
  }
  assert.equal(checkValidation(validationAt(back, 2, 1).rule, 3.5), false);
  assert.equal(checkValidation(validationAt(back, 3, 1).rule, 1), false);
  assert.equal(checkValidation(validationAt(back, 4, 1).rule, 44999), true);
  assert.equal(checkValidation(validationAt(back, 5, 1).rule, "123456"), false);

  zip.file("xl/worksheets/sheet1.xml", xml.replace('sqref="B2:B100000"', 'sqref="$B$2:$B$1048576 I1:I3 XFD1"'));
  const [expanded] = await fromXlsx(await zip.generateAsync({ type: "nodebuffer" }));
  assert.equal(expanded.validations.length, 8);
  assert.equal(validationAt(expanded, 1, 99999).range, "B2:B100000");
  assert.deepEqual(labels(expanded, 8), ["计划", "完成"]);
});

test("XLSX list sources preserve formatted values, punctuation and long choices across two round trips", async () => {
  const s = newSheet("登记");
  const source = newSheet("数据 '页");
  source.cells = { A1: 1, A2: "华东", A3: '="华北"', A4: "华东" };
  source.styles.A1 = { nf: "000" };
  const options = ["上海,浦东", '区域"一"', "=2+2", "换\n行"];
  const long = ["较长的标签".repeat(60), "华南"];
  s.validations = [
    { range: "A2:A8", rule: { ...list("旧数据"), source: "'数据 ''页'!A1:A4" } },
    { range: "B2:B8", rule: list(...options) },
    { range: "C2:C8", rule: list(...long) },
    { range: "D2:D8", rule: list(...options) },
  ];
  let sheets = [s, source, newSheet("PAC 下拉选项")];
  for (let pass = 0; pass < 2; pass++) {
    sheets = await fromXlsx(await toXlsx({ sheets }));
    assert.deepEqual(sheets.map((s) => s.name), ["登记", "数据 '页", "PAC 下拉选项", "PAC 下拉选项 2"]);
    assert.equal(sheets[3].hidden, true);
    assert.deepEqual(labels(sheets[0], 0), ["001", "华东", "华北"]);
    assert.equal(validationAt(sheets[0], 0, 1).rule.source, "'数据 ''页'!A1:A4");
    assert.deepEqual(labels(sheets[0], 1), options);
    assert.deepEqual(labels(sheets[0], 2), long);
    assert.equal(validationAt(sheets[0], 1, 1).rule.source, validationAt(sheets[0], 3, 1).rule.source);
  }
});

test("XLSX imports named lists, shared formulae, text that looks like a formula, and styled blanks", async () => {
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet("表格");
  const values = book.addWorksheet("Values");
  values.getCell("A1").value = "蓝";
  values.getCell("A2").value = "绿";
  book.definedNames.add("'Values'!$A$1:$A$2", "Colors");
  ws.getCell("A1").value = 3;
  ws.getCell("A2").value = 7;
  ws.fillFormula("B1:B2", "A1+1", [4, 8]);
  ws.getCell("C1").value = '=1+"2"';
  ws.getCell("D2").dataValidation = { type: "list", formulae: ["Colors"] };
  ws.getCell("E9").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFAB00" } };
  ws.getCell("E9").font = { bold: true, name: "Arial" };
  ws.getCell("A100000").value = 42;
  const sheets = await fromXlsx(await book.xlsx.writeBuffer());
  const first = sheets[0];
  assert.equal(first.cells.B2, "=A2+1");
  assert.equal(evaluateWorkbook(sheets).values["表格"].C1, '=1+"2"');
  assert.equal(first.styles.E9.bg, "#ffab00");
  assert.equal(first.styles.E9.ff, "Arial");
  assert.equal(first.cells.A100000, 42);
  assert.deepEqual(labels(first, 3), ["蓝", "绿"]);
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(await toXlsx({ sheets }));
  assert.equal(back.getWorksheet(1).getCell("C1").value, '=1+"2"');
});

test("XLSX keeps existing names, resolves invalid names and rewrites formula and list references", async () => {
  const s = newSheet("索引");
  const src = newSheet("项目/预算");
  const other = newSheet("项目_预算");
  const long = newSheet("一".repeat(30) + "🍎表");
  const history = newSheet("History");
  src.cells.A1 = 7;
  s.cells.A1 = "='项目/预算'!A1+1";
  s.validations = [{ range: "B2", rule: { ...list("旧值"), source: "'项目/预算'!A1:A2" } }];
  const sheets = await fromXlsx(await toXlsx({ sheets: [s, src, other, long, history] }));
  assert.deepEqual(sheets.map((s) => s.name), ["索引", "项目_预算 2", "项目_预算", "一".repeat(30), "History 2"]);
  assert.equal(sheets[0].cells.A1, "='项目_预算 2'!A1+1");
  assert.equal(evaluateWorkbook(sheets).values["索引"].A1, 8);
  assert.deepEqual(labels(sheets[0], 1), ["7"]);
});

test("XLSX retains floating image offsets and dimensions independently of in-cell images", async () => {
  const s = newSheet("相册");
  s.colWidths = { 0: 134, 1: 197, 3: 220 };
  s.rowHeights = { 0: 42, 3: 60 };
  s.styles.A2 = { img: png };
  s.images = [
    { src: png, x: 201, y: 51, w: 150, h: 110 },
    { src: png, x: 600, y: 253, w: 13, h: 14 },
  ];
  const [back] = await fromXlsx(await toXlsx({ sheets: [s] }));
  assert.equal(back.styles.A2.img, png);
  assert.deepEqual(back.images.map(({ id, ...rest }) => rest), s.images);
});

test("单元格图片导出按原始比例与合并区域对齐，导入保留转换尺寸，重叠和有值的格子不丢内容", async () => {
  const s = newSheet("相册");
  s.merges = ["A2:C2"];
  s.rowHeights = { 1: 96, 2: 48 };
  s.colWidths = { 0: 140, 1: 160, 2: 130 };
  s.styles.A2 = { img: png, imgSize: { w: 125, h: 120 }, ha: "right" };
  s.styles.A3 = { img: png, ha: "left" };
  s.styles.B3 = { img: png };
  s.cells.C3 = "原有的文字";
  const file = await toXlsx({ sheets: [s] });
  const [result] = await fromXlsx(file);
  assert.equal(result.styles.A2.img, png);
  assert.deepEqual(result.styles.A2.imgSize, { w: 125, h: 120 });
  assert.equal(result.images.length, 0);
  const zip = await JSZip.loadAsync(file);
  const path = "xl/drawings/drawing1.xml";
  const xml = await zip.file(path).async("string");
  const parts = xml.match(/<xdr:twoCellAnchor\b[^]*?<\/xdr:twoCellAnchor>/g);
  const offsets = (anchor) => [...anchor.matchAll(/<xdr:(?:col|row)Off>(\d+)</g)].map((m) => +m[1] / 9525);
  // 原图为正方形。A2:C2 的靠右图片在 C2 内，A3 靠左，B3 居中。
  assert.match(parts[0], /<xdr:col>2<\/xdr:col>/);
  assert.deepEqual(offsets(parts[0]), [37, 3, 127, 93]);
  assert.deepEqual(offsets(parts[1]), [3, 3, 45, 45]);
  assert.deepEqual(offsets(parts[2]), [59, 3, 101, 45]);
  const overlap = parts[1].replace('id="2"', 'id="4"');
  const withText = parts[2].replace('id="3"', 'id="5"').replaceAll("<xdr:col>1<", "<xdr:col>2<");
  zip.file(path, xml.replace("</xdr:wsDr>", overlap + withText + "</xdr:wsDr>"));
  const [back] = await fromXlsx(await zip.generateAsync({ type: "nodebuffer" }));
  assert.equal(back.styles.A3.img, png);
  assert.equal(back.cells.C3, "原有的文字");
  assert.equal(back.styles.C3?.img, undefined);
  assert.deepEqual(back.images.map((i) => [i.x, i.y, i.w, i.h]), [[3, 123, 42, 42], [359, 123, 42, 42]]);
});

test("conditional style rules, relative formulae and priorities stay editable after XLSX export", async () => {
  const sheet = newSheet("汇总");
  sheet.cells = { A1: 0, A2: 0.5, A3: 1, B2: -1, B3: 1, C1: '带?"引号', C2: "通过", C3: "通过", D3: 0.5, E3: 1 };
  const fill = { bg: "#d9f5d6", fc: "#1d7a1d", b: true, i: true, s: true, u: true };
  const rule = (range, rule, style = {}) => ({ range, rule, style });
  sheet.condFormats = [
    rule("A2:A100000", { kind: "cell", op: "gte", a: 1 }, fill),
    rule("A1:A3", { kind: "cell", op: "between", a: 0, b: 1 }, { bg: "#ff2233" }),
    rule("B2:B100000", { kind: "dataBar", fill: "solid", color: "#3370ff", negColor: "#ee4000", barOnly: true }),
    rule("C1:C3", { kind: "text", op: "contains", a: '?"' }, { fc: "#aabbcc" }),
    rule("C1:C3", { kind: "duplicate" }, { u: true }),
    rule("C1:C3", { kind: "unique" }, { b: true }),
    rule("C1:C3", { kind: "text", op: "startsWith", a: "通" }, { fc: "#006677" }),
    rule("D1:D8", { kind: "colorScale", colors: ["#ff0000", "#ffffff", "#00ff00"], minType: "number", minValue: 0, maxType: "number", maxValue: 1 }),
    rule("E1:E8", { kind: "iconSet", set: "arrows3", reverse: true, iconOnly: true }),
    rule("F1:F8", { kind: "empty" }, { i: true }),
    rule("F1:F8", { kind: "formula", formula: "=$A1>0.5" }, { b: true }),
    rule("G1:G8", { kind: "top", bottom: true, percent: true, n: 25 }, { u: true }),
    rule("H1:H8", { kind: "average", below: true }, { b: true }),
    rule("I1:I8", { kind: "date", when: "last7" }, { i: true }),
    rule("J1:J8", { kind: "date", when: "last30Days" }, { i: true }),
  ];
  const saved = await toXlsx({ sheets: [sheet] });
  const zip = await JSZip.loadAsync(saved);
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(xml, /type="dataBar"/);
  assert.match(xml, /type="cellIs"[^>]*priority="1"[^>]*operator="greaterThanOrEqual"/);
  const [back] = await fromXlsx(saved);
  assert.deepEqual(back.condFormats.map((f) => f.rule.kind), sheet.condFormats.map((f) => f.rule.kind));
  let reader;
  evaluateWorkbook([back], { onRules: (test) => { reader = test; } });
  const at = createCondStyleLookup(back, back.cells, reader);
  assert.deepEqual(at("A3"), fill);
  assert.deepEqual(at("A1"), { bg: "#ff2233" });
  assert.equal(at("B2").bar.color, "#ee4000");
  assert.equal(at("B3").bar.solid, true);
  assert.equal(at("B3").bar.only, true);
  assert.deepEqual(at("C1"), { b: true, fc: "#aabbcc" });
  assert.deepEqual(at("C3"), { u: true, fc: "#006677" });
  assert.equal(at("D3").bg, "#ffffff");
  assert.deepEqual(at("E3").icon, { set: "arrows3", idx: 0, only: true });
  assert.deepEqual(at("F3"), { b: true, i: true });
  assert.deepEqual(at("F2"), { i: true });
  for (const i of [11, 12, 13, 14]) assert.deepEqual(back.condFormats[i].rule, sheet.condFormats[i].rule);
});

test("imported multi-area rules translate relative operands before applying worksheet priorities", async () => {
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet("表格");
  const style = { font: { bold: true } };
  ws.addConditionalFormatting({ ref: "D2:D9", rules: [{ priority: 4, type: "cellIs", operator: "lessThan", formulae: ["$F2"], style }] });
  ws.addConditionalFormatting({ ref: "A1:A5 C3:C7", rules: [{ priority: 1, type: "expression", formulae: ["AND(B1>0,$D1=1)"], style }] });
  const [back] = await fromXlsx(await book.xlsx.writeBuffer());
  assert.deepEqual(back.condFormats.map((f) => [f.range, f.rule.formula]), [
    ["A1:A5,C3:C7", "=AND(B1>0,$D1=1)"], ["D2:D9", "=D2<($F2)"],
  ]);
  back.cells = { D3: 1, D4: 0 };
  const [again] = await fromXlsx(await toXlsx({ sheets: [back] }));
  let test;
  evaluateWorkbook([again], { onRules: (fn) => { test = fn; } });
  const at = createCondStyleLookup(again, again.cells, test);
  assert.equal(again.condFormats[0].range, "A1:A5,C3:C7");
  assert.equal(at("C3").b, true);
  assert.equal(at("C4"), undefined);
});

test("分隔文本识别 Excel 分隔指令、全角内容和自定义列类型，不把长编号或溢出值转成有损数字", () => {
  const [data] = fromCsv('sep=;\r\n编号;金额;发货日期;品名;折扣;记录;备注\r\n"0050";"1,234.56";2026-05-01;"苹果;""甲""";9.00%;1e309;=3+4\r\n0003;1200;2026-05-02;" 多行\n文本 ";5%;12345678901234567890;\'保留',
    "新表", undefined, { columns: [2, 6] });
  assert.equal(data.cells.A2, "0050");
  assert.equal(data.cells.B2, 1234.56);
  assert.equal(data.cells.C2, "2026-05-01");
  assert.equal(data.styles.C2.nf, "@");
  assert.equal(data.cells.D2, '苹果;"甲"');
  assert.equal(data.cells.D3, " 多行\n文本 ");
  assert.equal(data.cells.E2, 0.09);
  assert.equal(data.cells.F2, "1e309");
  assert.equal(data.cells.F3, "12345678901234567890");
  assert.equal(data.cells.G2, "=3+4");
  assert.equal(data.cells.G3, "'保留");
  assert.equal(evaluateWorkbook([data]).values.新表.G2, "=3+4");
  const [pipe] = fromCsv('客户|发货日|金额\n"张某,王某"|2026/12/8|88.30', "导入", undefined, { text: true });
  assert.deepEqual([pipe.cells.A2, pipe.cells.B2, pipe.cells.C2], ["张某,王某", "2026/12/8", "88.30"]);
  assert.throws(() => fromCsv('A,B\n1,"未闭合'), /未闭合/);
  assert.throws(() => fromCsv('a,'.repeat(1000) + 'b'), /1000 列/);
  assert.throws(() => fromCsv('a,b', "新表", undefined, { columns: [-1] }), /无效/);
});

test("CSV and TSV keep identifiers, literal equals, embedded delimiters and newlines", () => {
  const [csv] = fromCsv('\ufeff"商品\t编号",名称,备注\r\n00001,"梨,大","=2+2"\r\n00002,"套装""A""","甲\n乙"\r\n');
  assert.equal(csv.cells.A1, "商品\t编号");
  assert.equal(csv.cells.A2, "00001");
  assert.equal(csv.cells.B2, "梨,大");
  assert.equal(csv.cells.B3, '套装"A"');
  assert.equal(csv.cells.C3, "甲\n乙");
  assert.equal(evaluateWorkbook([csv]).values.Sheet1.C2, "=2+2");
  const [other] = fromCsv(toCsv({ sheets: [csv] }));
  assert.deepEqual(other.cells, csv.cells);
  const [tsv] = fromCsv("地区,城市\t分数\n广州\t12");
  assert.equal(tsv.cells.A1, "地区,城市");
  assert.equal(tsv.cells.B2, 12);
  assert.equal(fromCsv("地区,城市\n广州,广东", "导入", "\t")[0].cells.A2, "广州,广东");
});

test("复选框、日期按钮和彩色多选随 XLSX 往返，0 到 1 的普通数字规则不误判成复选框", async () => {
  const s = newSheet("验收");
  s.cells = { B2: 1, B3: 0, C2: "西安,北京", E2: "=SUM(B2:B3)" };
  s.validations = [
    { range: "B2:B100000", rule: { kind: "checkbox", strict: true, help: "验收后勾选" } },
    { range: "C2:C8", rule: { kind: "list", strict: false, multiple: true, noColor: false, hideArrow: true, options: [
      { value: "西安", color: "#ace8fc" }, { value: "北京", color: "#deebee" }, { value: 'A & B "引号"', color: "#afd062" },
    ] } },
    { range: "D2:D6", rule: { kind: "number", integer: true, strict: true, op: "between", a: 0, b: 1 } },
    { range: "F2:F9", rule: { kind: "date", op: "valid", picker: false, strict: false } },
  ];
  const buffer = await toXlsx({ sheets: [s] });
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.ok(xml.length < 5500);
  assert.match(xml, /type="whole"[^>]+sqref="B2:B100000"/);
  const back = await fromXlsx(buffer);
  const [first] = back;
  assert.deepEqual(validationAt(first, 1, 99999).rule, s.validations[0].rule);
  const multi = validationAt(first, 2, 2).rule;
  assert.deepEqual(multi.options, s.validations[1].rule.options);
  assert.ok(multi.multiple && multi.hideArrow && !multi.noColor);
  assert.deepEqual(validationAt(first, 3, 1).rule, s.validations[2].rule);
  assert.equal(validationAt(first, 5, 1).rule.picker, false);
  assert.equal(evaluateWorkbook(back).values["验收"].E2, 1);
  zip.file("xl/worksheets/sheet1.xml", xml.replace(/ pac:control="[^"]+"/g, ""));
  const [withoutExtras] = await fromXlsx(await zip.generateAsync({ type: "nodebuffer" }));
  assert.equal(validationAt(withoutExtras, 1, 1).rule.kind, "checkbox");
  assert.ok(validationAt(withoutExtras, 2, 1).rule.multiple);
  assert.equal(validationAt(withoutExtras, 3, 1).rule.kind, "number");
  // 外部软件把整数校验改成 0-3 后，过期的 PAC 标记不可覆盖新的验证条件。
  zip.file("xl/worksheets/sheet1.xml", xml.replace("<formula2>1</formula2>", "<formula2>3</formula2>"));
  const [edited] = await fromXlsx(await zip.generateAsync({ type: "nodebuffer" }));
  assert.equal(validationAt(edited, 1, 1).rule.kind, "number");
  assert.equal(validationAt(edited, 1, 1).rule.b, 3);
});

test("Excel 原生布尔复选框按样式区分，去掉 PAC 标记仍可恢复相邻控件，普通布尔值保持原样", async () => {
  const s = newSheet("原生");
  s.cells = { A1: "完成", A2: true, A3: false, A4: true, A5: 1, A6: "=A2" };
  s.styles.A2 = { fc: "#123456" };
  s.validations = [
    { range: "A2:A3", rule: { kind: "checkbox", valueType: "boolean" } },
    { range: "A5", rule: { kind: "checkbox" } },
  ];
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  assert.ok(zip.file("xl/featurePropertyBag/featurePropertyBag.xml"));
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  zip.file("xl/worksheets/sheet1.xml", xml.replace(/<dataValidations[\s\S]*?<\/dataValidations>/, ""));
  const [back] = await fromXlsx(await zip.generateAsync({ type: "nodebuffer" }));
  assert.deepEqual(back.cells, s.cells);
  assert.equal(back.styles.A2.fc, "#123456");
  assert.equal(back.validations.length, 1);
  assert.equal(back.validations[0].range, "A2:A3");
  assert.deepEqual(back.validations[0].rule, { kind: "checkbox", valueType: "boolean" });
  assert.equal(validationAt(back, 0, 3), null);
  assert.equal(validationAt(back, 0, 4), null);
});

test("XLSX 跨表批量查找保存整片结果和默认值，导回后仍按查找键与命名区域更新", async () => {
  const source = newSheet("价格,明细"), target = newSheet("核对");
  source.cells = { A2: 11, A3: 14, A4: 21, B2: "夹子", B3: "信封", B4: "笔", C2: 1, C3: 2, C4: 7 };
  source.namedRanges = [{ name: "货号", range: "A2:A4" }, { name: "货品", range: "B2:C4" }];
  target.cells = {
    A1: 14, A2: 90, A3: 11,
    B1: '=XLOOKUP(A1:A3,货号,货品,"缺货",0,2)',
    E1: "=XMATCH(A1,货号,0,2)", F1: "=SUM(B1#)",
    E2: "=XLOOKUP(A3,'价格,明细'!A2:A4,'价格,明细'!C2:C4)",
  };
  const buf = await toXlsx({ sheets: [source, target] });
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("xl/worksheets/sheet2.xml").async("string");
  assert.match(xml, /ref="B1:C3">_xlfn\.XLOOKUP\(A1:A3,货号,货品,/);
  assert.match(xml, /_xlfn\.XMATCH\(A1,货号,0,2\)/);
  assert.match(xml, /<c r="C3"[^>]*><v>1<\/v>/);
  const sheets = await fromXlsx(buf);
  assert.deepEqual(sheets[1].cells, target.cells);
  const { values, spills } = evaluateWorkbook(sheets);
  assert.deepEqual([values.核对.B1, values.核对.E1, values.核对.E2, values.核对.F1], ["信封", 2, 1, 3]);
  assert.deepEqual(spills.核对, { B2: "缺货", B3: "夹子", C1: 2, C2: "缺货", C3: 1 });
  sheets[0].cells.C4 = 8;
  sheets[1].cells.A2 = 21;
  const next = evaluateWorkbook(sheets);
  assert.equal(next.values.核对.F1, 11);
  assert.deepEqual([next.spills.核对.B2, next.spills.核对.C2], ["笔", 8]);
});

test("XLSX 等号开头的数组文本可还原，手工补写的公式样文本和原有公式不会被删", async () => {
  const s = newSheet("查找结果");
  s.cells = { A1: '=TRANSPOSE({"甲";"=1+1";"乙"})', A4: '=RANDARRAY(2,2)' };
  const raw = await toXlsx({ sheets: [s] });
  const [round] = await fromXlsx(raw);
  assert.deepEqual(round.cells, s.cells);
  const { spills } = evaluateWorkbook([round]);
  assert.equal(spills.查找结果.B1, "=1+1");
  assert.equal(typeof spills.查找结果.B5, "number");
  const file = new ExcelJS.Workbook();
  await file.xlsx.load(raw);
  const sheet = file.worksheets[0];
  sheet.getCell("B1").value = "=1+2";
  sheet.getCell("B5").value = { formula: "2+2", result: 4 };
  const [edited] = await fromXlsx(await file.xlsx.writeBuffer());
  assert.equal(edited.cells.B1, '="=1+2"');
  assert.equal(edited.cells.B5, "=2+2");
  assert.equal(evaluateWorkbook([edited]).values.查找结果.A1, "#SPILL!");
});
