// 共享模型的边界用例，浏览器与服务端都走同一份选区和筛选规则。
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOp, filterHiddenRows, listSource, MAX_COLS, MAX_ROWS, newSheet, normalizeWorkbook, parseSelectionAddress, validationAt } from "../src/shared/model.js";
import { evaluateWorkbook, refName } from "../src/shared/formula.js";
import { prepareNet } from "../src/server/net.js";
import { IMPORT_NOT_MODIFIED, importId, importRefs, importsReady, prepareImports, readImported } from "../src/shared/imports.js";

test("纯文本只读原文，不计算、不抓源表、不发网络请求，也不跟随引用变动", async () => {
  const sheet = newSheet("文档", "one");
  const doc = { sheets: [sheet, newSheet("Data", "two")] };
  sheet.cells = {
    A1: "=Data!A2", A2: '=IMPORTRANGE("src","A1")', A3: '=IMPORTDATA("https://example.org")',
    B1: "=ISFORMULA(A1)", B2: "=FORMULATEXT(A2)", B3: "=A3", C1: "=Data!A2",
  };
  doc.sheets[1].cells.A2 = 12;
  applyOp(doc, { type: "setStyle", sheet: "one", range: "A1:A3", patch: { nf: "@" } });
  applyOp(doc, { type: "renameSheet", sheet: "two", name: "Source" });
  assert.equal(sheet.cells.A1, "=Data!A2");
  assert.equal(sheet.cells.C1, "=Source!A2");
  for (const op of [null, { type: "clear", sheet: "one", range: "A1:A3", what: "format" }]) {
    if (op) applyOp(doc, op);
    const v = evaluateWorkbook(doc.sheets).values["文档"];
    assert.equal(v.A1, sheet.cells.A1);
    assert.equal(v.B1, false);
    assert.equal(v.B2, "#N/A");
    assert.equal(v.B3, sheet.cells.A3);
    assert.equal(v.C1, 12);
    assert.deepEqual(importRefs(doc), []);
    await prepareNet(doc, () => assert.fail("文本不应进入联网公式预取"));
  }
});

test("超大稀疏选区清除只处理范围内对应字段，并保留只读文本", () => {
  const s = newSheet("稀疏表", "one");
  const doc = { sheets: [s] };
  s.cells = { A1: "保留", B2: "清除", ALL100000: "=1+3", A99999: 9 };
  s.styles = { A1: { b: true }, B2: { i: true }, ALL100000: { nf: "@" } };
  s.comments = { A1: [{}], B2: [{}] };
  applyOp(doc, { type: "setStyle", sheet: "one", range: "B2:ALL100000", patch: { _clear: true } });
  assert.deepEqual(s.styles, { A1: { b: true }, ALL100000: { quotePrefix: true } });
  applyOp(doc, { type: "clear", sheet: "one", range: "B2:ALL100000", what: "all" });
  assert.deepEqual(s.cells, { A1: "保留", A99999: 9 });
  assert.deepEqual(s.styles, { A1: { b: true } });
  assert.deepEqual(s.comments, { A1: [{}] });
});

test("只复用经确认未变化的无公式源表，嵌套引用更新和权限收回不会被旧缓存挡住", async () => {
  const doc = (id, value) => ({ id, version: 3, sheets: [{ ...newSheet("明细"), cells: { A1: value } }] });
  const target = doc("target", '=IMPORTRANGE("summary","A1")');
  const summary = doc("summary", '=IMPORTRANGE("src","A1")*2');
  let previous = new Map();
  const refresh = async (source) => {
    const cache = new Map();
    const result = await prepareImports(target, async (id, version) => {
      if (id === "summary") {
        assert.equal(version, undefined);
        return summary;
      }
      assert.equal(id, "src");
      if (source === IMPORT_NOT_MODIFIED) assert.equal(version, 3);
      return source;
    }, cache, 0, previous);
    previous = cache;
    return result.importRange("summary", "A1")[0][0];
  };
  assert.equal(await refresh(doc("src", 3)), 6);
  assert.equal(await refresh(IMPORT_NOT_MODIFIED), 6);
  assert.equal(await refresh({ ...doc("src", 8), version: 4 }), 16);
  assert.equal(await refresh(null), "#REF!");
});

test("引用识别遵循公式的引号和 PAC 链接，拒绝非法或超出边界的引用", async () => {
  const sheet = newSheet("测试");
  sheet.cells = {
    A1: '=IMPORTRANGE("https://pac.local/?target=old&pac_target=abc123","表""1!A1")',
    B1: '=SUM(importrange("abc123","A1:A20"))',
    C1: '="IMPORTRANGE(""other"",""A1"")"',
    D1: '=IMPORTRANGE("../bad","A1")',
  };
  const refs = importRefs({ sheets: [sheet] });
  assert.equal(refs.length, 3);
  assert.equal(refs[0].range, '表"1!A1');
  assert.equal(refs[0].direct, true);
  assert.equal(refs[1].direct, false);
  assert.equal(importId("https://pac.local/sheets/abc123"), "abc123");
  assert.equal(importId("?target=%ZZ"), "");
  const requested = [];
  const opts = await prepareImports({ sheets: [sheet] }, async (id) => {
    requested.push(id);
    return { sheets: [{ ...newSheet('表"1'), cells: { A1: 2 } }] };
  });
  assert.deepEqual(requested, ["abc123"]);
  assert.deepEqual(opts.importRange("abc123", refs[0].range), [[2]]);
  const src = { sheets: [sheet], values: {} };
  for (const range of ["A1:A1:A1", "A0", "A1:ZZ100000", "A1:A100001", "不存在!B2"]) {
    assert.equal(readImported(src, range), null, range);
  }
});

test("名称框可定位到当前网格外的选区，支持绝对引用、整行、整列与反向输入", () => {
  const sheet = newSheet("Sheet1");
  const address = (text) => parseSelectionAddress(text, sheet);
  assert.deepEqual(address(" AD1010 "), { c0: 29, c1: 29, r0: 1009, r1: 1009 });
  assert.deepEqual(address("$ac$201:$z$200"), { c0: 25, c1: 28, r0: 199, r1: 200 });
  assert.deepEqual(address("$AA:$C"), { c0: 2, c1: 26, r0: 0, r1: sheet.rows - 1 });
  assert.deepEqual(address("$20:3"), { c0: 0, c1: sheet.cols - 1, r0: 2, r1: 19 });
  assert.deepEqual(address("全选"), { c0: 0, c1: sheet.cols - 1, r0: 0, r1: sheet.rows - 1 });
  assert.deepEqual(address(refName(MAX_COLS - 1, MAX_ROWS - 1)), { c0: MAX_COLS - 1, c1: MAX_COLS - 1, r0: MAX_ROWS - 1, r1: MAX_ROWS - 1 });
});

test("名称框拒绝无效、额外和越界的端点，不改变工作表", () => {
  const sheet = newSheet("Sheet1");
  const before = structuredClone(sheet);
  for (const text of ["", "0:1", "A0", "B1:X", "C4:", "B1:B2:C3", "A1:B2,", "#REF!", "1:100001", "A:ZZZ", refName(MAX_COLS, 0), refName(0, MAX_ROWS)]) {
    assert.equal(parseSelectionAddress(text, sheet), null, text);
  }
  assert.deepEqual(sheet, before);
});

test("加载工作簿时预留空白行列不越界，旧文件里的超限数据仍可访问", () => {
  const load = (ref) => normalizeWorkbook({ sheets: [{ cells: { [ref]: 7 } }] }).sheets[0];
  const edge = load(refName(MAX_COLS - 1, MAX_ROWS - 1));
  assert.equal(edge.rows, MAX_ROWS);
  assert.equal(edge.cols, MAX_COLS);
  const legacy = load(refName(MAX_COLS + 2, MAX_ROWS + 3));
  assert.equal(legacy.rows, MAX_ROWS + 4);
  assert.equal(legacy.cols, MAX_COLS + 3);
  assert.equal(legacy.cells[refName(MAX_COLS + 2, MAX_ROWS + 3)], 7);
});

test("筛选组合格式化值、条件和颜色，忽略表头、失效列和范围外行，不改写保存的规则", () => {
  const sheet = newSheet("明细");
  sheet.rows = 7;
  sheet.filter = {
    range: "B2:D99999",
    criteria: {
      0: { values: [""] },
      1: { values: ["0%", ""] },
      2: { cond: { op: "gte", a: "2" } },
      3: { color: { kind: "bg", value: "#aabbcc" } },
      4: { values: [""] },
    },
  };
  const values = { B3: 0, B4: 0.2, C4: 1, B5: 0.5, C5: 2, B6: 0.7, C6: 3 };
  sheet.styles.D6 = { bg: "#AABBCC" };
  const original = structuredClone(sheet.filter);
  const hidden = filterHiddenRows(sheet, values, (v, ref) => v == null ? "" : ref.startsWith("B") ? v * 100 + "%" : String(v));
  assert.deepEqual([...hidden], [2, 3, 4, 6]);
  assert.deepEqual(sheet.filter, original);
  sheet.filter.range = "E2:F5";
  assert.deepEqual([...filterHiddenRows(sheet, values)], [2, 3, 4]);
  sheet.filter.range = "F2:G5";
  assert.equal(filterHiddenRows(sheet, values).size, 0);
});

test("下拉来源跨表改名、增删行时同步调整，支持整列以及包含单引号的表名", () => {
  const dest = newSheet("项目", "a");
  const source = newSheet("工区 一", "b");
  const doc = { sheets: [dest, source] };
  const rule = { kind: "list", options: [], source: "工区 一!B2:B1205" };
  applyOp(doc, { type: "validation", sheet: "a", ranges: ["A1:A10"], rule });
  const current = () => validationAt(dest, 0, 0).rule.source;
  assert.equal(listSource(doc, dest, current()).target.id, "b");
  assert.equal(listSource(doc, dest, "不存在!A1:A2"), null);
  assert.equal(listSource(doc, dest, "A0:B5"), null);
  assert.equal(listSource(doc, dest, "A1:B2:C3"), null);
  assert.equal(listSource(doc, dest, "B:B").bounds.r1, dest.rows - 1);
  applyOp(doc, { type: "renameSheet", sheet: "b", name: "O'Neil 名录" });
  assert.equal(current(), "'O''Neil 名录'!B2:B1205");
  assert.equal(listSource(doc, dest, current()).target.id, "b");
  applyOp(doc, { type: "insertRows", sheet: "b", index: 0, count: 2 });
  assert.equal(current(), "'O''Neil 名录'!B4:B1207");
  applyOp(doc, { type: "deleteRows", sheet: "b", index: 4, count: 1 });
  assert.equal(current(), "'O''Neil 名录'!B4:B1206");
  applyOp(doc, { type: "insertCols", sheet: "a", index: 0, count: 1 });
  assert.equal(validationAt(dest, 1, 0).rule.source, "'O''Neil 名录'!B4:B1206");
});

test("刷新或移除引用列表时保留内部单独设置的复选框", () => {
  const sheet = newSheet("表1");
  const doc = { sheets: [sheet] };
  const op = { type: "validation", sheet: sheet.id, ranges: ["B1:B15"], id: "v1" };
  applyOp(doc, { ...op, rule: { kind: "list", options: [{ value: "甲" }] } });
  applyOp(doc, { ...op, ranges: ["B4"], id: "v2", rule: { kind: "checkbox" } });
  applyOp(doc, { ...op, rule: { kind: "list", options: [{ value: "乙" }] } });
  assert.equal(validationAt(sheet, 1, 2).rule.options[0].value, "乙");
  assert.equal(validationAt(sheet, 1, 3).rule.kind, "checkbox");
  applyOp(doc, { ...op, rule: null });
  assert.equal(sheet.validations.length, 1);
  assert.equal(validationAt(sheet, 1, 3).rule.kind, "checkbox");
});

test("跨工作簿用全局名称或指定工作表的局部名称，重排源表后保持原作用域", async () => {
  const view = newSheet("Sam's ! 计划", "view");
  const detail = newSheet("明细", "detail");
  const target = newSheet("汇总", "target");
  view.cells.A1 = 999;
  detail.cells = { B2: 3, B3: 5, C2: 11, C3: 13, D3: 21 };
  detail.namedRanges = [
    { name: "销量.Total", range: "B2:B3" },
    { name: "销量.Total", range: "C2:C3", scope: view.id },
    { name: "整页", range: "A1:ALL2000" },
    { name: "失效", range: "#REF!" },
  ];
  target.cells.A1 = '=IMPORTRANGE("src","销量.total")';
  const doc = { id: "target", sheets: [target] };
  const source = { id: "src", version: 1, sheets: [view, detail] };
  const cache = new Map();
  const first = await prepareImports(doc, async () => source, cache, 0, new Map());
  assert.deepEqual(first.importRange("src", "销量.total"), [[3], [5]]);
  assert.deepEqual(first.importRange("src", "'Sam''s ! 计划'!销量.Total"), [[11], [13]]);
  assert.deepEqual(first.importRange("src", "A1"), [[999]]);
  for (const missing of ["失效", "整页", "明细!销量.Total", "无此工作表!销量.Total", "不存在", "销量.Total+1"])
    assert.equal(first.importRange("src", missing), null, missing);
  const unchanged = await prepareImports(doc, async (id, version) => {
    assert.equal(version, 1);
    return IMPORT_NOT_MODIFIED;
  }, new Map(), 0, cache);
  assert.deepEqual(unchanged.importRange("src", "销量.Total"), [[3], [5]]);
  const next = await prepareImports(doc, async () => ({
    ...source, version: 2, sheets: [{ ...detail, namedRanges: [{ name: "销量.Total", range: "D3" }, detail.namedRanges[1]] }, view],
  }));
  assert.deepEqual(next.importRange("src", "销量.Total"), [[21]]);
  assert.deepEqual(next.importRange("src", "'Sam''s ! 计划'!销量.Total"), [[11], [13]]);
  const denied = await prepareImports(doc, async () => null, new Map(), 0, cache);
  assert.equal(denied.importRange("src", "销量.Total"), null);
});

test("跨表名称未返回或权限失效时，局部引用展开区的透视表与下拉列表等待源表", async () => {
  const s = newSheet("汇总", "dest");
  s.cells.C4 = '=IMPORTRANGE("src","明细!采购额")';
  const area = (c, r) => ({ c0: c, c1: c, r0: r, r1: r });
  const error = { C4: "#REF!" };
  assert.equal(importsReady(s, area(3, 5), error, new Map()), false);
  assert.equal(importsReady(s, area(1, 5), error, new Map()), true);
  const cache = new Map();
  const origin = { ...newSheet("明细", "src"), namedRanges: [{ name: "采购额", scope: "src", range: "A2:B4" }] };
  await prepareImports({ sheets: [s] }, async () => ({ sheets: [origin] }), cache);
  assert.equal(importsReady(s, area(3, 5), { C4: "#SPILL!" }, cache), false);
  assert.equal(importsReady(s, area(4, 5), error, cache), true);
  assert.equal(importsReady(s, area(3, 6), error, cache), true);
  assert.equal(importsReady(s, area(3, 5), { C4: 12 }, cache), true);
});
