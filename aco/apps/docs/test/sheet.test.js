// 文档内电子表格：公式引擎、行列插删的引用改写、TSV、markdown 往返、Word 导出计算值。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { schema } from "../src/shared/schema.js";
import { markdownToJson, jsonToMarkdown } from "../src/shared/markdown.js";
import {
  evaluateFormula,
  createEvaluator,
  computeGrid,
  formatValue,
  parseLiteral,
  parseTSV,
  toTSV,
  shiftSheet,
  shiftFormula,
  offsetFormula,
  sheetRefText,
  colName,
  colIndex,
  parseRange,
  isError,
} from "../src/shared/sheet.js";

const sheet = (cells, rows = 10, cols = 6) => ({ rows, cols, cells });
const ev = (f, cells = {}) => formatValue(evaluateFormula(f, sheet(cells), { now: Date.UTC(2026, 0, 2, 12) }));

test("坐标换算", () => {
  assert.equal(colName(0), "A");
  assert.equal(colName(25), "Z");
  assert.equal(colName(26), "AA");
  assert.equal(colName(701), "ZZ");
  assert.equal(colIndex("AA"), 26);
  assert.deepEqual(parseRange("B3:A1"), { r1: 0, c1: 0, r2: 2, c2: 1 });
  assert.equal(parseRange("1A"), null);
});

test("字面量解析", () => {
  assert.equal(parseLiteral(""), null);
  assert.equal(parseLiteral("12.5"), 12.5);
  assert.equal(parseLiteral("1,234.5"), 1234.5);
  assert.equal(parseLiteral("50%"), 0.5);
  assert.equal(parseLiteral("true"), true);
  assert.equal(parseLiteral("'123"), "123");
  assert.equal(parseLiteral("abc"), "abc");
});

test("运算优先级、括号、一元负号", () => {
  assert.equal(ev("=1+2*3"), "7");
  assert.equal(ev("=(1+2)*3"), "9");
  assert.equal(ev("=2^3^2"), "64"); // Excel 左结合
  assert.equal(ev("=-2^2"), "4"); // 一元负号优先于 ^
  assert.equal(ev("=10-2-3"), "5");
  assert.equal(ev("=12/4/3"), "1");
  assert.equal(ev("=--3"), "3");
  assert.equal(ev("=0.1+0.2"), "0.3");
  assert.equal(ev("=50%*4"), "2");
  assert.equal(ev('="a"&1+1'), "a2");
  assert.equal(ev("=1+2>2"), "TRUE");
  assert.equal(ev("=3<>3"), "FALSE");
  assert.equal(ev('="abc"="ABC"'), "TRUE");
  assert.equal(ev("=2<=2"), "TRUE");
});

test("单元格引用和区域", () => {
  const cells = { A1: "1", A2: "2", A3: "3", B1: "=A1*10", B2: "x", C1: "=SUM(A1:A3)+B1" };
  const e = createEvaluator(sheet(cells));
  assert.equal(e.display(0, 1), "10");
  assert.equal(e.display(0, 2), "16");
  assert.equal(ev("=SUM(A1:A3)", cells), "6");
  assert.equal(ev("=SUM(A3:A1)", cells), "6");
  assert.equal(ev("=SUM(A1:B3)", cells), "16"); // 文本 x 被忽略
  assert.equal(ev("=$A$1+A$2", cells), "3");
  assert.equal(ev("=A9", cells), "0"); // 空单元格
  assert.equal(ev("=A1+B2", cells), "#VALUE!");
  assert.equal(ev("=A1:A3+1", cells), "#VALUE!");
});

test("函数", () => {
  const cells = { A1: "4", A2: "8", A3: "", A4: "text", A5: "TRUE" };
  assert.equal(ev("=AVERAGE(A1:A5)", cells), "6");
  assert.equal(ev("=MIN(A1:A5, 2)", cells), "2");
  assert.equal(ev("=MAX(A1:A5)", cells), "8");
  assert.equal(ev("=COUNT(A1:A5)", cells), "2");
  assert.equal(ev("=COUNTA(A1:A5)", cells), "4");
  assert.equal(ev('=IF(A1>3,"big","small")', cells), "big");
  assert.equal(ev('=IF(A1>5,"big")', cells), "FALSE");
  assert.equal(ev("=ROUND(2.345, 2)"), "2.35");
  assert.equal(ev("=ROUND(-2.5)"), "-3");
  assert.equal(ev("=ROUND(1234, -2)"), "1200");
  assert.equal(ev("=ABS(-3.5)"), "3.5");
  assert.equal(ev('=CONCAT("a", A1, "-", A1:A2)', cells), "a4-48");
  assert.equal(ev('=CONCATENATE("x","y")'), "xy");
  assert.equal(ev('=LEN("你好ab")'), "4");
  assert.equal(ev("=TODAY()").length, 10);
  assert.equal(ev("=IFERROR(1/0, -1)"), "-1");
  assert.equal(ev("=AND(TRUE, 1>0)"), "TRUE");
  assert.equal(ev("=OR(FALSE, 0)"), "FALSE");
  assert.equal(ev("=NOT(FALSE)"), "TRUE");
  assert.equal(ev("=sum(1,2)"), "3"); // 函数名不区分大小写
});

test("错误值", () => {
  assert.equal(ev("=1/0"), "#DIV/0!");
  assert.equal(ev("=AVERAGE(B1:B3)"), "#DIV/0!");
  assert.equal(ev("=FOO(1)"), "#NAME?");
  assert.equal(ev("=abc"), "#NAME?");
  assert.equal(ev('="a"*2'), "#VALUE!");
  assert.equal(ev("=Z1"), "#REF!"); // 超出 6 列
  assert.equal(ev("=#REF!+1"), "#REF!");
  assert.equal(ev("=(1+2"), "#ERROR!");
  assert.equal(ev("=1+"), "#ERROR!");
  assert.equal(ev("=ROUND()"), "#VALUE!");
  // 错误沿引用传播
  const e = createEvaluator(sheet({ A1: "=1/0", A2: "=A1+1", A3: "=SUM(A1:A2)", A4: "=COUNT(A1:A3)" }));
  assert.equal(e.display(1, 0), "#DIV/0!");
  assert.equal(e.display(2, 0), "#DIV/0!");
  assert.equal(e.display(3, 0), "0");
  assert.ok(isError(e.value(0, 0)));
});

test("循环引用", () => {
  const e = createEvaluator(sheet({ A1: "=B1+1", B1: "=C1", C1: "=A1", D1: "=D1", E1: "=A1*2", F1: "=IFERROR(F1,0)", A2: "5" }));
  for (const c of [0, 1, 2, 3, 4, 5]) assert.equal(e.display(0, c), "#CIRC!", `col ${c}`);
  assert.equal(e.display(1, 0), "5");
  // 区域包含自己
  assert.equal(computeGrid(sheet({ A3: "=SUM(A1:A5)", A1: "1" }, 5, 1))[2][0], "#CIRC!");
});

test("插入/删除行列时公式引用跟着改写", () => {
  assert.equal(shiftFormula("=A1+A3", "row", 1, 2), "=A1+A5");
  assert.equal(shiftFormula("=SUM(A1:A3)", "row", 1, 1), "=SUM(A1:A4)");
  assert.equal(shiftFormula("=A2*2", "row", 1, -1), "=#REF!*2");
  assert.equal(shiftFormula("=SUM(A1:A5)", "row", 1, -2), "=SUM(A1:A3)");
  assert.equal(shiftFormula('="B2"&B2', "col", 0, 1), '="B2"&C2');
  assert.equal(shiftFormula("=$B$1", "col", 1, -1), "=#REF!");
  // 复制粘贴：相对引用平移，$ 固定不动
  assert.equal(offsetFormula("=A1+$A$1+A$1+SUM(B1:B2)", 2, 1), "=B3+$A$1+B$1+SUM(C3:C4)");
  assert.equal(offsetFormula("=A1", -1, 0), "=#REF!");
  const next = shiftSheet(
    { rows: 3, cols: 2, cells: { A1: "1", A2: "2", A3: "=A1+A2", B3: "=SUM(A1:A2)" }, styles: { A2: { b: true } }, colWidths: { B: 150 } },
    "row",
    1,
    -1,
  );
  assert.equal(next.rows, 2);
  assert.deepEqual(next.cells, { A1: "1", A2: "=A1+#REF!", B2: "=SUM(A1:A1)" });
  assert.deepEqual(next.styles, {});
  const wide = shiftSheet({ rows: 1, cols: 2, cells: { B1: "x" }, colWidths: { B: 150 } }, "col", 0, 1);
  assert.deepEqual(wide.cells, { C1: "x" });
  assert.deepEqual(wide.colWidths, { C: 150 });
  assert.equal(wide.cols, 3);
});

test("TSV 往返（Excel / Google Sheets 剪贴板格式）", () => {
  const grid = [["a", "b\tc"], ['say "hi"', "多\n行"], ["", "3"]];
  const tsv = toTSV(grid);
  assert.deepEqual(parseTSV(tsv), grid);
  assert.deepEqual(parseTSV("1\t2\r\n3\t4\r\n"), [["1", "2"], ["3", "4"]]);
});

test("引用文字：单元格、区域、#REF!", () => {
  const a = sheet({ A1: "2", B1: "=A1*3", A2: "x" }, 2, 2);
  assert.equal(sheetRefText(a, "B1"), "6");
  assert.equal(sheetRefText(a, "A1:B2"), "2, 6; x, ");
  assert.equal(sheetRefText(a, "C9"), "#REF!");
  assert.equal(sheetRefText(null, "A1"), "#REF!");
});

const SHEET_ID = "sheet-0001";
const sheetDoc = () => ({
  type: "doc",
  content: [
    {
      type: "sheetBlock",
      attrs: {
        "block-id": SHEET_ID,
        title: "销售\"表\"",
        rows: 3,
        cols: 2,
        cells: { A1: "产品", B1: "数量", A2: "苹果", B2: "12", A3: "合计", B3: "=SUM(B2:B2)*2" },
        colWidths: { A: 140 },
        styles: { A1: { b: true, bg: "#fff3b0" }, B3: { align: "right" } },
        freeze: true,
      },
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "合计是 " },
        { type: "sheetRef", attrs: { docBlockId: SHEET_ID, ref: "B3", label: "销售表" } },
        { type: "text", text: " 件，区域 " },
        { type: "sheetRef", attrs: { docBlockId: SHEET_ID, ref: "A1:B2", label: "" } },
      ],
    },
  ],
});

test("sheetBlock 与 sheetRef 的 markdown 无损往返", () => {
  const doc = sheetDoc();
  schema().nodeFromJSON(doc);
  const md = jsonToMarkdown(doc);
  assert.match(md, /^::sheet\{/m);
  assert.match(md, /\{\{sheet:sheet-0001!B3\|销售表\}\}/);
  assert.match(md, /\{\{sheet:sheet-0001!A1:B2\}\}/);
  const back = markdownToJson(md);
  assert.deepEqual(back.content.map((n) => n.type), ["sheetBlock", "paragraph"]);
  assert.equal(back.content[0].attrs["block-id"], SHEET_ID); // 引用靠块 id，必须保留
  const { "block-id": _id, ...want } = doc.content[0].attrs;
  const { "block-id": _bid, ...got } = back.content[0].attrs;
  assert.deepEqual(got, want);
  const inl = back.content[1].content;
  assert.deepEqual(
    inl.map((n) => n.type),
    ["text", "sheetRef", "text", "sheetRef"],
  );
  assert.deepEqual(inl[1].attrs, { docBlockId: SHEET_ID, ref: "B3", label: "销售表" });
  assert.deepEqual(inl[3].attrs, { docBlockId: SHEET_ID, ref: "A1:B2", label: "" });
  // 再次序列化完全一致
  assert.equal(jsonToMarkdown(back), md);
});

let child, base, dataDir;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-sheet-"));
  const s = await startLocalApp(root, dataDir);
  child = s.child;
  base = s.base;
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

test("Word 导出：表格是真表格、引用是计算值", async () => {
  // 先建文档拿到 sheetBlock 的真实块 id，再写入引用它的段落
  const create = await fetch(`${base}/api/docs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "表格导出", markdown: jsonToMarkdown(sheetDoc()) }),
  });
  assert.ok(create.ok);
  const d = await create.json();
  const res = await fetch(`${base}/api/docs/${d.id}/export?format=docx`);
  assert.equal(res.status, 200);
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const xml = await zip.file("word/document.xml").async("string");
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, />苹果</);
  assert.match(xml, />24</); // B3 = SUM(B2)*2
  assert.doesNotMatch(xml, /=SUM/);
  // 段落里的引用：B3 的值 24 和区域文字
  assert.match(xml, /合计是 /);
  assert.match(xml, /产品, 数量; 苹果, 12/);
  assert.doesNotMatch(xml, /\{\{sheet:/);
});
