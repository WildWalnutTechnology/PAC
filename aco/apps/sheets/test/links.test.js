import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { applyOp, newSheet } from "../src/shared/model.js";
import { evaluateWorkbook } from "../src/shared/formula.js";
import { cellLink, externalLink, linkPosition, localDestination, nameLink } from "../src/shared/links.js";
import { copiedSheets } from "../src/server/workbookCopy.js";
import { fromXlsx, toXlsx } from "../src/server/io.js";
import { toOds } from "../src/server/writeOds.js";
import { readPortable } from "../src/server/portableBook.js";

const fixture = () => {
  const a = newSheet("周报", "report"), b = newSheet("门店' A", "other");
  const doc = { id: "ledger", sheets: [a, b] };
  b.cells = { B6: "一店", B7: "二店", C6: 14, C7: 21 };
  b.namedRanges = [{ name: "本期", range: "C6:C7" }, { name: "合计", range: "C6", scope: a.id }];
  a.cells = { A1: "=B1*2", B1: 12, A2: 46371, A3: false, A4: "点击查看", A5: "本期总额", A6: "销售合计",
    A7: "门店", A8: "早期版本", A9: "查看项目" };
  a.styles = { A1: { link: cellLink(b.id, "B6:C7"), b: true }, A2: { link: "https://example.org/read?a=1&b=2#mark", nf: "yyyy-mm-dd" },
    A3: { link: cellLink(b.id) }, A4: { link: "mailto:contact@example.org", runs: [{ start: 0, end: 2, b: true }] },
    A5: { link: nameLink(b.namedRanges[0]) }, A6: { link: nameLink(b.namedRanges[1]) },
    A7: { link: "?target=ledger&sheet=other&range=C6" },
    A8: { link: "?target=ledger&sheet=other&range=C6&version=ver1" },
    A9: { link: "pac.sheets?target=different&sheet=other&range=B6" } };
  return { a, b, doc };
};

test("内部链接只接受明确的表格位置，复制时只转换当前工作簿的旧地址", () => {
  const { a, b, doc } = fixture();
  for (const v of ["https://example.org/?sheet=other", "?target=a&target=b", "?target=f&path=x", "#sheet=other&range=z",
    "pac.sheets?target=./x", "#name=收入&sheet=other", "?target=账簿", "pac.sheets?target=book&range=A1"]) assert.equal(linkPosition(v), null);
  for (const v of ["file:///abc", "data:text/plain,abc", "/local", "#sheet=other", "https://user@example.com/", "invalid"]) assert.equal(externalLink(v), null);
  assert.equal(localDestination(doc, a.styles.A6.link).sheet.id, b.id);
  const copy = { id: "copy", sheets: copiedSheets(doc) };
  const styles = copy.sheets[0].styles;
  assert.equal(styles.A7.link, cellLink(b.id, "C6"));
  assert.ok(localDestination(copy, styles.A7.link));
  assert.ok(a.styles.A7.link.startsWith("?target="));
  for (const ref of ["A1", "A2", "A8", "A9"]) assert.equal(styles[ref].link, a.styles[ref].link);
});

test("工作表改名、插行、移动、删除和失效行为与对应的单元格引用一致", () => {
  const { a, b, doc } = fixture();
  const target = (cell) => localDestination(doc, a.styles[cell].link);
  applyOp(doc, { type: "renameSheet", sheet: b.id, name: "销售 汇总" });
  applyOp(doc, { type: "insertRows", sheet: b.id, index: 3, count: 2 });
  assert.equal(target("A1").range, "B8:C9");
  assert.equal(target("A5").range, "C8:C9");
  assert.equal(target("A7").range, "C8");
  applyOp(doc, { type: "moveDimension", sheet: b.id, axis: "col", from: 1, count: 2, to: 5 });
  assert.equal(target("A1").range, "D8:E9");
  assert.equal(target("A5").range, "E8:E9");
  assert.equal(target("A7").range, "E8");
  assert.equal(a.styles.A8.link, "?target=ledger&sheet=other&range=C6&version=ver1");
  assert.equal(a.styles.A9.link, "pac.sheets?target=different&sheet=other&range=B6");
  applyOp(doc, { type: "deleteRows", sheet: b.id, index: 7, count: 2 });
  assert.equal(a.styles.A1.link, "#REF!");
  assert.equal(target("A5"), null);
  assert.equal(target("A3").sheet, b);
  applyOp(doc, { type: "deleteSheet", sheet: b.id });
  assert.equal(target("A3"), null);
});

test("Excel 定位链接单独存储，公式、数值、日期、布尔、富文本与命名区域保持可编辑", async () => {
  const { doc } = fixture();
  const bytes = await toXlsx(doc);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(xml, /<hyperlink [^>]*location=/);
  assert.doesNotMatch(xml, /target=ledger/);
  const sheets = await fromXlsx(bytes);
  const [a, b] = sheets;
  assert.equal(a.cells.A1, "=B1*2");
  assert.equal(a.cells.A2, 46371);
  assert.equal(a.cells.A3, false);
  assert.equal(a.cells.A4, "点击查看");
  assert.ok(a.styles.A4.runs?.some((s) => s.b));
  assert.equal(a.styles.A4.link, doc.sheets[0].styles.A4.link);
  assert.equal(a.styles.A2.link, doc.sheets[0].styles.A2.link);
  assert.equal(a.styles.A1.link, cellLink(b.id, "B6:C7"));
  assert.equal(a.styles.A7.link, cellLink(b.id, "C6"));
  for (const key of ["A5", "A6"]) assert.equal(a.styles[key].link, doc.sheets[0].styles[key].link.replace("report", a.id));
  a.cells.B1 = 25;
  assert.equal(evaluateWorkbook(sheets).values[a.name].A1, 50);
});

test("ODS 跨表定位和单元格公式独立往返", async () => {
  const { doc } = fixture();
  const [a, b] = await readPortable(await toOds(doc), "ods");
  assert.equal(a.cells.A1, "=B1*2");
  assert.equal(a.cells.A2, 46371);
  assert.equal(a.styles.A1.link, cellLink(b.id, "B6:C7"));
  assert.equal(a.styles.A7.link, cellLink(b.id, "C6"));
  assert.equal(a.styles.A2.link, doc.sheets[0].styles.A2.link);
});

test("HYPERLINK 只报告实际使用的可见目标。它的计算值仍是文本，错误或阻挡的数组不产生点击位置", () => {
  const s = newSheet("客户", "main");
  s.cells = { A1: "https://example.org/1", A2: "#客户!F2", A3: "#客户!G2", A4: "#客户!H2",
    B1: '=HYPERLINK(A1,"订单")', B2: "=LEN(B1)", B3: '=HYPERLINK(A2,"记录")&" - 合计"',
    C1: '=HYPERLINK(A1:A2,{"订单";"记录"})', D1: '=HYPERLINK(A1:A2)', D2: "已有内容", E1: "=HYPERLINK(1/0)",
    F1: '=HYPERLINK(A1, "发票")', F2: 2, F3: "=B1", G1: '=HYPERLINK(A1, HYPERLINK(A3,"状态"))',
  };
  const links = {};
  const result = evaluateWorkbook([s], { onHyperlink: (id, cell, url) => { assert.equal(id, s.id); links[cell] = url; } });
  const vals = result.values[s.name];
  assert.equal(vals.B1, "订单");
  assert.equal(vals.B2, 2);
  assert.equal(vals.B3, "记录 - 合计");
  assert.equal(vals.F3, "订单");
  assert.equal(vals.D1, "#SPILL!");
  assert.equal(vals.E1, "#DIV/0!");
  assert.equal(result.spills[s.name].C2, "记录");
  assert.deepEqual(links, { B1: s.cells.A1, C1: s.cells.A1, C2: s.cells.A2, F1: s.cells.A1, G1: s.cells.A1 });
});
