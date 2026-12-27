import assert from "node:assert/strict";
import test from "node:test";
import { applyOp, newSheet } from "../src/shared/model.js";
import { dimensionMove } from "../src/shared/dimensions.js";
import { captureHistory, matchesHistory } from "../src/shared/history.js";

const move = (sheet, axis, from, count, to) => ({ type: "moveDimension", sheet: sheet.id, axis, from, count, to });

test("向前、向后移动及多行整块移动的地址映射与逐项剪切一致", () => {
  const all = Array.from({ length: 8 }, (_, i) => i);
  for (const from of all) for (let count = 1; count <= all.length - from; count++) {
    for (let to = 0; to <= all.length; to++) {
      const plan = dimensionMove({ axis: "row", from, count, to }, all.length);
      if (from <= to && to <= from + count) {
        assert.equal(plan, null);
        continue;
      }
      const order = all.slice();
      const moved = order.splice(from, count);
      order.splice(to > from ? to - count : to, 0, ...moved);
      assert.deepEqual(all.map(plan.index), all.map((i) => order.indexOf(i)));
      for (const lo of all) for (let hi = lo; hi < all.length; hi++) {
        const expected = all.filter((i) => lo <= order[i] && order[i] <= hi);
        const ranges = plan.intervals(lo, hi);
        assert.deepEqual(ranges.flatMap(([a, b]) => all.slice(a, b + 1)), expected);
        for (let i = 1; i < ranges.length; i++) assert.ok(ranges[i][0] > ranges[i - 1][1] + 1);
      }
    }
  }
});

test("整列拖动只提交一次，跨表引用、绝对地址、筛选、透视、数据验证和撤销同步", () => {
  const s = newSheet("订单 明细"), other = newSheet("统计");
  const doc = { sheets: [s, other] };
  s.cells = { B1: "数量", B2: 12, C2: 3, D2: "=B2*C2", E2: "=$B$2", E3: "=B2" };
  s.styles = { B2: { b: true }, E3: { nf: "@" } };
  s.comments.B2 = { id: "count" };
  s.colWidths = { 1: 220, 3: 88 };
  s.hiddenCols = [2];
  s.frozen = { rows: 1, cols: 2 };
  s.groups.cols = [{ start: 2, end: 3, collapsed: false }];
  s.filter = { range: "A1:E5", criteria: { 1: { values: ["10"] } } };
  s.filterViews = [{ id: "fv", name: "收入", range: "B1:D5", criteria: { 2: { values: ["3"] } } }];
  s.merges = ["B3:B4", "C6:D6"];
  s.validations = [{ id: "v", range: "A1:B5", rule: { kind: "number" } }];
  s.condFormats = [{ id: "cf", range: "B2:B6,E2:E3", rule: { kind: "formula", formula: "=$C2>0" } }];
  s.charts = [{ range: "B1:B5,C1:C5" }];
  s.sparklines = [{ cell: "B8", range: "C1:C5" }];
  other.cells = { A1: "=SUM('订单 明细'!$B:$B)", A2: "='订单 明细'!B2+B2", A3: "=SUM('订单 明细'!D2:C2)" };
  other.validations = [{ id: "v", range: "A5", rule: { kind: "list", source: "'订单 明细'!B2:B6" } }];
  other.pivots = [{ source: { sheet: s.id, range: "A1:E6" }, rows: [1], cols: [2], values: [{ col: 3 }, { col: "calc:收益" }],
    filters: { 1: ["甲"] }, conds: { 2: { op: "gt" } }, fieldOpts: { 3: {} } }];
  const before = structuredClone(doc), op = move(s, "col", 1, 1, 4);
  applyOp(doc, op);
  assert.deepEqual(s.cells, { D1: "数量", D2: 12, B2: 3, C2: "=D2*B2", E2: "=$D$2", E3: "=B2" });
  assert.equal(s.styles.D2.b, true);
  assert.equal(s.comments.D2.id, "count");
  assert.deepEqual(s.colWidths, { 3: 220, 2: 88 });
  assert.deepEqual(s.hiddenCols, [1]);
  assert.deepEqual(s.frozen, before.sheets[0].frozen);
  assert.deepEqual(s.groups.cols, [{ start: 1, end: 2, collapsed: false }]);
  assert.deepEqual(s.merges, ["D3:D4", "B6:C6"]);
  assert.deepEqual(s.filter.criteria, { 3: { values: ["10"] } });
  assert.deepEqual(s.filterViews[0].criteria, { 1: { values: ["3"] } });
  assert.deepEqual(s.validations.map((v) => v.range), ["A1:A5", "D1:D5"]);
  assert.equal(s.condFormats[0].range, "D2:D6,E2:E3");
  assert.equal(s.condFormats[0].rule.formula, "=$B2>0");
  assert.equal(s.charts[0].range, "D1:D5,B1:B5");
  assert.deepEqual(s.sparklines, [{ cell: "D8", range: "B1:B5" }]);
  assert.deepEqual(other.cells, { A1: "=SUM('订单 明细'!$D:$D)", A2: "='订单 明细'!D2+B2", A3: "=SUM('订单 明细'!C2:B2)" });
  assert.equal(other.validations[0].rule.source, "'订单 明细'!D2:D6");
  assert.deepEqual(other.pivots[0], { source: { sheet: s.id, range: "A1:E6" }, rows: [3], cols: [1], values: [{ col: 2 }, { col: "calc:收益" }],
    filters: { 3: ["甲"] }, conds: { 1: { op: "gt" } }, fieldOpts: { 2: {} } });
  const entry = captureHistory(before, doc, [op], true);
  assert.ok(matchesHistory(doc, entry.redo, entry.constraints));
  assert.equal(entry.undo[0].type, "restoreWorkbook");
  applyOp(doc, entry.undo[0]);
  assert.deepEqual(doc, before);
});

test("满表移动时不插入临时行，保护覆盖被挤开的部分，拆分后保留权限", () => {
  const s = newSheet("项目"), doc = { sheets: [s] };
  s.rows = 100000;
  s.cells = { A2: 4, A100000: 9, A1: "=SUM(99999:100000)+$A$2" };
  s.rowHeights = { 1: 28, 99999: 32 };
  s.hiddenRows = [99998];
  s.protected = [{ id: "p", owner: "甲", range: "C1:C2", note: "成本" }];
  const op = move(s, "row", 99998, 2, 1);
  assert.throws(() => applyOp(doc, op, { visitor: { label: "乙" } }), { status: 403 });
  applyOp(doc, op, { visitor: { label: "甲" } });
  assert.deepEqual(s.cells, { A1: "=SUM(2:3)+$A$4", A3: 9, A4: 4 });
  assert.deepEqual(s.rowHeights, { 3: 28, 2: 32 });
  assert.deepEqual(s.hiddenRows, [1]);
  assert.deepEqual(s.protected.map((p) => p.range), ["C1", "C4"]);
  assert.equal(s.protected[1].owner, "甲");
  assert.equal(s.rows, 100000);
  assert.throws(() => applyOp(doc, { type: "setCells", sheet: s.id, cells: { C4: 8 } }, { visitor: { label: "乙" } }), { status: 403 });
});

test("移动无法保留完整的引用、合并、筛选表头或透视结果时整批拒绝", () => {
  const s = newSheet("明细"), other = newSheet("汇总"), doc = { sheets: [s, other] };
  s.cells = { A1: "=B2", B2: 100 };
  const reject = (op, pattern) => {
    const before = structuredClone(doc);
    assert.throws(() => applyOp(doc, op), pattern);
    assert.deepEqual(doc, before);
  };
  const op = move(s, "row", 1, 1, 5);
  for (const patch of [{ axis: "x" }, { from: -1 }, { count: 0 }, { count: 2.1 }, { to: 201 }]) reject({ ...op, ...patch }, /移动范围/);
  other.cells.A1 = "=SUM(明细!A1:A3)";
  reject(op, /公式引用/);
  other.cells = {};
  s.merges = ["A1:A5"];
  reject(op, /合并单元格/);
  s.merges = [];
  s.pivots = [{ out: "E4:F7" }];
  reject(op, /透视表/);
  s.pivots = [];
  s.filter = { range: "A2:D7", criteria: {} };
  reject(op, /表头/);
  s.filter = { range: "A1:D4", criteria: {} };
  reject(op, /不再连续/);
});

test("插入行列只继承相邻格的展示格式，不复制附件、提醒或链接", () => {
  const s = newSheet("进度"), doc = { sheets: [s] };
  const display = { b: true, nf: "0.00", bg: "#1561ff" };
  const source = { ...display, runs: [{ start: 0, end: 1 }], img: "x", files: [{ id: "id" }], remind: { at: "周一" }, link: "url", quotePrefix: true };
  s.styles.B1 = source;
  s.cells = { B1: "=A1", B2: "=B1" };
  applyOp(doc, { type: "insertRows", sheet: s.id, index: 0, count: 2, inherit: "after" });
  assert.deepEqual(s.cells, { B3: "=A1", B4: "=B3" });
  assert.deepEqual(s.styles, { B1: display, B2: display, B3: source });
  applyOp(doc, { type: "insertCols", sheet: s.id, index: 2, count: 2, inherit: "before" });
  assert.deepEqual(s.styles.D3, display);
  assert.equal(s.cells.D3, undefined);
  assert.equal(s.styles.C3.img, undefined);
  assert.notEqual(s.styles.C3, s.styles.D3);
  assert.deepEqual(s.styles.B3, source);
});

test("行列和局部单元格插入不能把末尾的内容、批注或格式推出表格", () => {
  const s = newSheet("清单"), doc = { sheets: [s] };
  s.rows = 100000;
  s.cells = { A1: "=SUM(A2:A100000)", A100000: 4 };
  s.comments.B100000 = { id: "备注" };
  s.styles.C99999 = { b: true };
  const before = structuredClone(doc);
  const reject = (op) => {
    assert.throws(() => applyOp(doc, { ...op, sheet: s.id }), { status: 400 });
    assert.deepEqual(doc, before);
  };
  reject({ type: "insertRows", index: 2, count: 1 });
  reject({ type: "insertRows", index: 100000, count: 1 });
  reject({ type: "deleteRows", index: 0, count: 100000 });
  reject({ type: "deleteCols", index: 20, count: 1 });
  reject({ type: "setCells", cells: { A100001: 7 } });
  reject({ type: "setCells", styles: { XFD1: { i: true } } });
  for (const range of ["A2", "B2", "C2:C3"]) reject({ type: "insertCells", range, shift: "down" });
  s.cells = { A1: "=SUM(A2:A100000)" };
  s.comments = {};
  s.styles = {};
  s.validations = [{ range: "B2:B100000", rule: { kind: "list", source: "A2:A100000" } }];
  applyOp(doc, { type: "insertRows", sheet: s.id, index: 2, count: 1 });
  assert.equal(s.cells.A1, "=SUM(A2:A100000)");
  assert.equal(s.validations[0].range, "B2:B100000");
  assert.equal(s.validations[0].rule.source, "A2:A100000");
  assert.equal(s.rows, 100000);
});

test("局部插删只调整移动区域内的引用和合并，其他表的对应引用一并撤销", () => {
  const s = newSheet("清单"), other = newSheet("汇总"), doc = { sheets: [s, other] };
  s.cells = { B2: 7, C2: 9, D1: "=$B2+C2", D2: "=SUM(A1:E4)" };
  other.cells.A1 = "=清单!B2";
  s.merges = ["B3:B4", "C3:D4"];
  const before = structuredClone(doc);
  const op = { type: "insertCells", sheet: s.id, range: "B2", shift: "down" };
  assert.throws(() => applyOp(doc, { ...op, range: "B2:C2" }), /合并/);
  assert.deepEqual(doc, before);
  applyOp(doc, op);
  assert.deepEqual(s.merges, ["B4:B5", "C3:D4"]);
  assert.deepEqual(s.cells, { B3: 7, C2: 9, D1: "=$B3+C2", D2: "=SUM(A1:E4)" });
  assert.equal(other.cells.A1, "=清单!B3");
  const change = captureHistory(before, doc, [op]);
  applyOp(doc, { type: "deleteCells", sheet: s.id, range: "B3", shift: "up" });
  assert.equal(s.cells.D1, "=#REF!+C2");
  assert.equal(other.cells.A1, "=#REF!");
  assert.deepEqual(s.merges, ["B3:B4", "C3:D4"]);
  applyOp(doc, change.undo[0]);
  assert.deepEqual(doc, before);
});
