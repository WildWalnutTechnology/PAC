import test from "node:test";
import assert from "node:assert/strict";
import { evaluateWorkbook, refName } from "../src/shared/formula.js";
import { applyOp, newSheet } from "../src/shared/model.js";
import { captureHistory } from "../src/shared/history.js";
import { revisionDiff } from "../src/shared/revisionDiff.js";
import { revisionComparison, revisionEdit, revisionReader } from "../src/shared/revisionRecovery.js";

function compare(live, old, options = {}) {
  const doc = { sheets: [live] };
  const inspect = revisionComparison(doc, old, options.visitor, revisionReader(doc.sheets), revisionReader([old]));
  return (ref) => inspect(ref, options);
}

test("局部还原按稳定的工作表 ID 和区域核对，保留当前格式和评论，零、布尔、公式和等号原文可撤销", () => {
  const live = newSheet("现名", "same"), old = newSheet("旧名", "same");
  live.cells = { B1: "更正", A2: true, A3: 11, A4: "保留", A5: "=A3+1", A6: "=2+2", A7: "=1+3" };
  live.styles = { A2: { b: true }, A3: { nf: "0.00" }, A7: { quotePrefix: true } };
  live.comments = { A2: { items: [{ text: "只读备注" }] } };
  old.cells = { A1: "原值", B1: "不同", A2: false, A3: 0, A5: "=A3+2", A6: "=2+2", A7: "=1+3" };
  old.styles = { A2: { fc: "#123456" }, A6: { nf: "@" } };
  const simple = compare(live, old)("A1:A7");
  assert.deepEqual(revisionEdit(simple).cells, { A1: "原值", A2: false, A3: 0 });
  assert.equal(simple.entries.find((item) => item.ref === "A4").reason, "历史为空白");
  const plan = compare(live, old, { blanks: true, formulas: true })("A:A");
  const op = revisionEdit(plan, new Set(["A1"]));
  const next = { sheets: [structuredClone(live)] };
  applyOp(next, op);
  const sheet = next.sheets[0];
  assert.deepEqual(sheet.cells, { B1: "更正", A2: false, A3: 0, A5: "=A3+2", A6: "=2+2", A7: "=1+3" });
  assert.deepEqual(sheet.styles.A2, { b: true });
  assert.equal(sheet.styles.A3.nf, "0.00");
  assert.deepEqual(sheet.comments, live.comments);
  const result = evaluateWorkbook([sheet]).values.现名;
  assert.deepEqual([result.A5, result.A6, result.A7], [2, "=2+2", 4]);
  const history = captureHistory({ sheets: [live] }, next, [op], true);
  for (const undo of history.undo) applyOp(next, undo);
  assert.deepEqual(next.sheets[0].cells, live.cells);
  assert.deepEqual(next.sheets[0].styles, live.styles);
  assert.throws(() => compare(live, old)("A99999"), /两个版本/);
  assert.throws(() => compare(live, { ...old, id: "other" }), /两个版本/);
});

test("保护和隐藏、筛选、数组展开、合并、透视、原表链接及严格验证逐项列明，受限格子不写回", () => {
  const live = newSheet("明细", "id"), old = newSheet("明细", "id");
  for (let i = 1; i <= 17; i++) old.cells["A" + i] = "还原" + i;
  live.protected = [{ range: "A1", owner: "同事" }];
  live.hiddenRows = [1];
  old.groups.rows = [{ start: 2, end: 2, collapsed: true }];
  live.merges = ["A4:B4"];
  old.pivots = [{ out: "A5:B5" }];
  live.cells.A6 = "=SEQUENCE(2)";
  live.styles.A8 = { link: "https://example.org" };
  live.styles.A9 = { files: [{ id: "file" }] };
  live.sparklines = [{ cell: "A10", range: "C2:C7" }];
  live.validations = [{ range: "A11", rule: { kind: "list", strict: true, source: "B1:B2", options: [{ value: "还原11" }] } }];
  live.cells.B1 = "不能选择旧选项";
  live.filter = { range: "A11:A13", criteria: { 0: { values: ["隐藏"] } } };
  live.cells.A12 = "隐藏";
  old.cells.A13 = '=IMPORTDATA("https://example.org")';
  old.cells.A14 = "=1+2";
  live.styles.A14 = { nf: "@" };
  old.cells.A15 = "=SEQUENCE(2)";
  delete old.cells.A16;
  live.cells.A16 = "新";
  const cfg = { formulas: true, blanks: true, visitor: { id: "m", kind: "user", label: "我" } };
  const plan = compare(live, old, cfg)("A1:A17");
  assert.deepEqual(revisionEdit(plan).cells, { A17: "还原17" });
  const reason = (ref) => plan.entries.find((v) => v.ref === ref)?.reason;
  assert.equal(reason("A1"), "受保护");
  for (const ref of ["A2", "A3", "A12"]) assert.equal(reason(ref), "已隐藏或筛掉");
  for (const ref of ["A6", "A7", "A15", "A16"]) assert.equal(reason(ref), "数组展开区域");
  assert.equal(reason("A11"), "无法通过当前数据验证");
  assert.equal(reason("A13"), "外部数据公式");
  assert.equal(reason("A14"), "当前为纯文本格式");
  assert.equal(revisionEdit(plan, new Set(["A17"])), null);
});

test("局部还原独立核对大表中超出差异导航上限的稀疏区域，拒绝只提交前一部分", () => {
  const live = newSheet("表", "id"), old = newSheet("表", "id");
  live.rows = old.rows = 100000;
  old.namedRanges = [{ name: "末行", range: "A100000" }];
  for (let i = 0; i < 10000; i++) old.cells[refName(0, i)] = i;
  old.cells.A100000 = "末尾";
  const diff = revisionDiff({ sheets: [live] }, { sheets: [old] });
  assert.equal(diff.cells.length, 10000);
  assert.ok(diff.areas.some((v) => v.includes("命名区域")));
  const inspect = compare(live, old);
  assert.deepEqual(revisionEdit(inspect("A95001:A100000")).cells, { A100000: "末尾" });
  assert.throws(() => inspect("A:A"), /10,000/);
});
