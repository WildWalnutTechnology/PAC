import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { applyOp, newSheet } from "../src/shared/model.js";
import { evaluateWorkbook, renameSheetInFormula } from "../src/shared/formula.js";
import { fromXlsx, toXlsx } from "../src/server/io.js";

const fixture = () => {
  const source = newSheet("门店' A", "source"), host = newSheet("周报", "report");
  const doc = { sheets: [host, source] };
  source.cells = { A1: "数量", A2: 4, A3: 7, A4: 11, B2: 5, B3: 3, C1: "=Unit_Price*SUM(数量)", C2: "='周报'!Unit_Price" };
  host.cells = { A1: "=SUM(数量)", A2: "=unit_price*SUM(数量)" };
  source.namedRanges = [
    { name: "数量", range: "A2:A4" },
    { name: "Unit_Price", range: "B2" },
    { name: "Unit_Price", range: "B3", scope: host.id },
  ];
  return { doc, host, source };
};
const check = (sheets, n = 22) => {
  const [report, source] = sheets;
  const { values } = evaluateWorkbook(sheets);
  assert.equal(values[report.name].A1, n);
  assert.equal(values[report.name].A2, n * 3);
  assert.equal(values[source.name].C1, n * 5);
  assert.equal(values[source.name].C2, 3);
};

test("区域名称按本表、全簿顺序解析，LET 参数优先，支持前缀、间接引用、溢出和循环检查", () => {
  const { doc, host, source } = fixture();
  check(doc.sheets);
  Object.assign(host.cells, {
    A3: "=LET(数量,7,数量*2)", A4: "=LAMBDA(Unit_Price,Unit_Price+1)(8)", A5: '=SUM(INDIRECT("数量"))',
    A6: "=INDEX(数量,2)", A7: "=SUM(未定义)", A8: "=缺失页!Unit_Price", B1: "=数量*2", C1: "=循环",
    D1: "=SUM(整列)", E1: "=COUNT(整行)", F1: "=SUMIF(数量,\">6\")", G1: "=ROW(Unit_Price)",
  });
  host.namedRanges = [{ name: "循环", range: "C1" }];
  source.namedRanges.push({ name: "整列", range: "A:A" }, { name: "整行", range: "4:4" });
  const { values, spills } = evaluateWorkbook(doc.sheets);
  assert.deepEqual([3, 4, 5, 6, 7, 8].map((i) => values[host.name]["A" + i]), [14, 9, 22, 7, "#NAME?", "#REF!"]);
  assert.deepEqual([values[host.name].B1, spills[host.name].B2, spills[host.name].B3], [8, 14, 22]);
  assert.deepEqual(["C", "D", "E", "F", "G"].map((c) => values[host.name][c + "1"]), ["#CIRCULAR!", 22, 1, 18, 3]);
  assert.equal(renameSheetInFormula("=周报!Unit_Price+Unit_Price", "周报", "Week 1"), "='Week 1'!Unit_Price+Unit_Price");
});

test("插入、移动与删除维护命名区域，复制工作表仅复制局部作用域", () => {
  const { doc, host, source } = fixture();
  applyOp(doc, { type: "insertRows", sheet: source.id, index: 2, count: 1 });
  assert.deepEqual(source.namedRanges.map((n) => n.range), ["A2:A5", "B2", "B4"]);
  source.cells.A3 = 10;
  check(doc.sheets, 32);
  applyOp(doc, { type: "moveDimension", sheet: source.id, axis: "col", from: 0, count: 1, to: 3 });
  assert.deepEqual(source.namedRanges.map((n) => n.range), ["C2:C5", "A2", "A4"]);
  applyOp(doc, { type: "duplicateSheet", sheet: host.id, id: "copy" });
  assert.equal(evaluateWorkbook(doc.sheets).values[doc.sheets[1].name].A2, 96);
  assert.equal(source.namedRanges.filter((d) => d.scope === "copy").length, 1);
  applyOp(doc, { type: "deleteSheet", sheet: "copy" });
  assert.equal(source.namedRanges.length, 3);
  applyOp(doc, { type: "deleteRows", sheet: source.id, index: 1, count: 4 });
  assert.equal(evaluateWorkbook(doc.sheets).values[host.name].A1, "#REF!");
});

test("名称编辑拒绝歧义、重复、多个区域与越界，移动指向前后均检查保护", () => {
  const { doc, host, source } = fixture();
  const add = { type: "nameRange", sheet: host.id, action: "add", name: "目标_2026", range: "$b$5:$B$9" };
  for (const name of ["A1", "R1C1", "a b", "X!收入", "1年", "R", "C", "_xlnm.Filter", "UNIT_PRICE", "数量", "TRUE", "全选", "a".repeat(256)])
    assert.throws(() => applyOp(doc, { ...add, name }));
  for (const range of ["A2:B4,H3", "Sheet2!A1", "1", "", "#REF!", "ALL100001", "ZZZ:ZZZ", "全选", "=SUM(B2:B3)"])
    assert.throws(() => applyOp(doc, { ...add, range }));
  applyOp(doc, add);
  const afterAdd = structuredClone(doc);
  assert.deepEqual(host.namedRanges, [{ name: add.name, range: "B5:B9" }]);
  assert.throws(() => applyOp(doc, { ...add, name: "目标_2026" }));
  assert.throws(() => applyOp(doc, { ...add, name: "另一个", scope: "removed" }));
  const edit = { ...add, sheet: source.id, action: "update", range: "A:A" };
  const visitor = { kind: "user", id: "reader" };
  const lock = { ownerIdentity: { kind: "user", id: "owner" }, id: "locked", range: "B6" };
  host.protected.push(lock);
  assert.throws(() => applyOp(doc, edit, { visitor }), /保护/);
  host.protected = [];
  source.protected.push({ ...lock, range: "A7" });
  assert.throws(() => applyOp(doc, edit, { visitor }), /保护/);
  source.protected = [];
  assert.deepEqual(doc, afterAdd);
  applyOp(doc, edit, { visitor });
  assert.equal(host.namedRanges, undefined);
  assert.equal(source.namedRanges.at(-1).range, "A:A");
  source.protected.push({ ...lock, range: "A7" });
  assert.throws(() => applyOp(doc, { ...edit, action: "remove" }, { visitor }), /保护/);
  source.protected = [];
  applyOp(doc, { ...edit, action: "remove" }, { visitor });
  assert.equal(source.namedRanges.length, 3);
});

test("隐藏筛选名称、整列、工作表级同名和单格定义保存在标准 XLSX 中，未解析表达式不执行", async () => {
  const { doc, host, source } = fixture();
  source.namedRanges.push({ name: "总量列", range: "A:A" }, { name: "数据行", range: "2:4" });
  source.filter = { range: "A1:B4", criteria: {} };
  const raw = await toXlsx(doc);
  const archive = await JSZip.loadAsync(raw);
  const xml = await archive.file("xl/workbook.xml").async("string");
  assert.match(xml, /_xlnm\._FilterDatabase/);
  assert.match(xml, /name="Unit_Price" localSheetId="0"/);
  assert.ok(xml.includes("$A:$A") && xml.includes("$2:$4"));
  const sheets = await fromXlsx(raw);
  assert.equal(sheets[1].namedRanges.length, 5);
  check(sheets);
  sheets[1].cells.A4 = 21;
  check(sheets, 32);
  host.cells.A3 = "=Unit_Price";
  const invalid = '<definedName name="Unit_Price" localSheetId="0">[other.xlsx]Data!$B$9</definedName>' +
    '<definedName name="计算逻辑">SUM(7,9)</definedName><definedName name="相对位置">周报!A1</definedName>';
  archive.file("xl/workbook.xml", xml.replace("</definedNames>", () => invalid + "</definedNames>"));
  const report = {};
  const changed = await fromXlsx(await archive.generateAsync({ type: "nodebuffer" }), report);
  assert.equal(report.unsupportedNames, 3);
  const result = evaluateWorkbook(changed).values;
  assert.equal(result[host.name].A2, "#REF!");
  assert.equal(result[source.name].C1, 110);
  assert.equal(result[source.name].C2, "#REF!");
});

test("Excel 下拉引用保持名称，跨表更新后读取最新选项，避免列表引用自身", async () => {
  const { doc, host, source } = fixture();
  const { validationsIn, validationEdit } = await import("../src/server/validation.js");
  const options = (book) => validationsIn(book, book.sheets[0], { c0: 3, c1: 3, r0: 1, r1: 4 })[0].rule.options.map((o) => o.value);
  applyOp(doc, validationEdit(doc, host, { range: "D2:D5", kind: "list", source: "数量", strict: true }));
  const from = validationEdit(doc, host, { range: "E2:E5", kind: "list", source: "Unit_Price", strict: true });
  applyOp(doc, from);
  assert.equal(host.validations[0].rule.source, "数量");
  const bytes = await toXlsx(doc);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.ok(xml.includes("<formula1>数量</formula1>") && xml.includes("<formula1>Unit_Price</formula1>"));
  const result = { sheets: await fromXlsx(bytes) };
  assert.equal(result.sheets[0].validations[0].rule.source, "数量");
  assert.deepEqual(options(result), ["4", "7", "11"]);
  const op = { type: "nameRange", name: "数量", action: "update", sheet: result.sheets[0].id, range: "D3" };
  assert.throws(() => applyOp(result, op), /交叉/);
  assert.deepEqual(options(result), ["4", "7", "11"]);
  applyOp(result, { ...op, sheet: result.sheets[1].id, range: "B2:B3" });
  assert.deepEqual(options(result), ["5", "3"]);
  applyOp(result, { type: "renameSheet", sheet: result.sheets[1].id, name: "仓库" });
  assert.deepEqual(options(result), ["5", "3"]);
  const restored = { sheets: await fromXlsx(await toXlsx(result)) };
  assert.deepEqual(options(restored), ["5", "3"]);
  assert.equal(restored.sheets[0].validations[0].rule.source, "数量");
  assert.equal(restored.sheets[0].validations[1].rule.options[0].value, "3");
  assert.throws(() => validationEdit(doc, source, { range: "A3", kind: "list", source: "数量" }), /交叉/);
});

test("跨表复用下拉保持局部名称的作用域，拒绝误用目标表同名的局部区域", async () => {
  const { doc, host, source } = fixture();
  const { validationEdit } = await import("../src/server/validation.js");
  const { listCatalog } = await import("../src/shared/listCatalog.js");
  const store = (sheet, name) => {
    applyOp(doc, validationEdit(doc, sheet, { range: "D2:D5", kind: "list", source: name }));
    return { sheet: sheet.id, ruleId: sheet.validations[0].id };
  };
  const local = store(host, "Unit_Price"), global = store(source, "Unit_Price");
  const proposed = (sheet, reuse) => validationEdit(doc, sheet, { kind: "list", range: "E2:E4", reuse });
  const copy = proposed(source, local);
  assert.equal(copy.rule.source, "周报!Unit_Price");
  assert.equal(copy.rule.options[0].value, "3");
  assert.throws(() => proposed(host, global), /同名/);
  const detached = proposed(host, { ...global, asValues: true });
  assert.equal(detached.rule.source, undefined);
  assert.equal(detached.rule.options[0].value, "5");
  applyOp(doc, copy);
  assert.throws(() => applyOp(doc, { type: "nameRange", action: "update", scope: host.id,
    sheet: source.id, name: "Unit_Price", range: "E2" }), /交叉/);
  applyOp(doc, { type: "renameSheet", sheet: host.id, name: "三月 订单" });
  assert.equal(source.validations.at(-1).rule.source, "'三月 订单'!Unit_Price");
  const entries = listCatalog(doc, source, (s) => s.cells);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((x) => x.rule.options[0].value), ["5", "3"]);
});

test("撤销或还原不能通过另一张表更改受保护作用域的名称，仍允许修改无关数据", () => {
  const { doc, host, source } = fixture();
  const owner = { kind: "user", id: "owner" }, visitor = { kind: "user", id: "editor" };
  host.protectSheet = { ownerIdentity: owner };
  const viaScope = { type: "nameRange", sheet: source.id, action: "update", name: "Unit_Price", scope: host.id, range: "B2" };
  assert.throws(() => applyOp(doc, viaScope, { visitor }), /保护/);
  const next = structuredClone(source);
  next.namedRanges[2].range = "B2";
  const restore = { type: "restoreSheet", data: next };
  assert.throws(() => applyOp(doc, restore, { visitor }), /保护/);
  assert.throws(() => applyOp(doc, { type: "restoreWorkbook", sheets: [host, next] }, { visitor }), /保护/);
  const extra = newSheet("补充信息");
  extra.namedRanges = [{ name: "新区域", scope: host.id, range: "A1" }];
  assert.throws(() => applyOp(doc, { type: "restoreSheet", data: extra }, { visitor }), /保护/);
  const cells = { ...source.cells, D2: 33 };
  applyOp(doc, { type: "restoreWorkbook", sheets: [{ ...source, cells }, host] }, { visitor });
  assert.equal(doc.sheets[0].cells.D2, 33);
  applyOp(doc, restore, { visitor: owner });
  assert.equal(doc.sheets[0].namedRanges[2].range, "B2");
});
