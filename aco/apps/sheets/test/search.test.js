import { test } from "node:test";
import assert from "node:assert/strict";
import { searchCells, searchPattern, searchText } from "../src/shared/search.js";
import { newSheet } from "../src/shared/model.js";
import { parseRange, refName } from "../src/shared/formula.js";

test("原文与显示值可分别查找，特殊字符按字面处理，正则整格匹配可识别无效表达式", () => {
  const s = newSheet("统计");
  s.cells = { B2: 0.5, A1: "=B2", C1: ".{}+()[]?^$|\\*", A3: "Ab", A4: "abc" };
  s.styles = { B2: { nf: "0%" } };
  const values = { ...s.cells, A1: 0.5 };
  const find = (q, opts = {}) => searchCells(s, values, searchPattern(q, opts), opts).map(({ c, r }) => refName(c, r));
  assert.equal(searchPattern("[", { regex: true }), null);
  assert.deepEqual(find(s.cells.C1, { whole: true }), ["C1"]);
  assert.deepEqual(find("ab", { whole: true }), ["A3"]);
  assert.deepEqual(find("ab", { matchCase: true }), ["A4"]);
  assert.deepEqual(find("50%"), ["B2"]);
  assert.deepEqual(find("0.5", { mode: "raw" }), ["B2"]);
  assert.deepEqual(find("b2", { mode: "formula" }), ["A1"]);
  assert.deepEqual(find("50%|a.", { whole: true, regex: true }), ["B2", "A3"]);
  assert.equal(searchText(s, values, "A1"), "0.5");
});

test("范围内可见结果按行列排序，手动隐藏、折叠组和筛选视图分别生效", () => {
  const s = newSheet("项目");
  s.cells = { B6: "北区", B5: "北区", B4: "北区", B3: "北区", A2: "北区", C2: "北区", B2: "北区", A6: "完成" };
  s.hiddenCols = [2];
  s.hiddenRows = [2];
  s.groups = { rows: [{ start: 3, end: 3, collapsed: true }], cols: [] };
  const filter = { range: "A1:C6", criteria: { 0: { values: ["完成"] } } };
  const values = { ...s.cells, C5: "北区", D2: "北区" };
  const inside = { areas: [parseRange("A1:C6")] };
  const find = (opts) => searchCells(s, values, /北区/, opts).map(({ c, r }) => refName(c, r));
  assert.deepEqual(find(inside), ["A2", "B2", "C2", "B3", "B4", "B5", "C5", "B6"]);
  assert.deepEqual(find({ ...inside, visibleOnly: true, filter }), ["A2", "B2", "B5"]);
  assert.deepEqual(find({ visibleOnly: true }), ["A2", "B2", "D2", "B5", "B6"]);
});
