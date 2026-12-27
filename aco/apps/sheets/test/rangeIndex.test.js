import assert from "node:assert/strict";
import { test } from "node:test";
import { applyOp, conditionAreas, newSheet, subtractRange, validationAt } from "../src/shared/model.js";
import { rowBands, subtractBands } from "../src/shared/rangeIndex.js";
import { parseRange } from "../src/shared/formula.js";
import { createCondStyleLookup } from "../src/shared/condition.js";

const checkbox = { kind: "checkbox" };

test("选中相同行的不同列，清除全部仅移除对应区域的值、格式和验证，保留中间列", () => {
  const s = newSheet("进度", "one"), doc = { sheets: [s] };
  s.cells = { A1: "跟进", B1: "待审", C1: "验收", A2: 2, A3: true };
  const add = (op) => applyOp(doc, { sheet: s.id, ...op });
  add({ type: "validation", range: "A1:C3", rule: { kind: "list", options: [{ value: "待审" }] } });
  add({ type: "condFormat", format: { range: "A1:C3", rule: { kind: "notEmpty" }, style: { b: true } } });
  add({ type: "clear", range: "A2", what: "content" });
  assert.equal(validationAt(s, 0, 1).rule.kind, "list");
  add({ type: "clear", ranges: ["C1", "A1", "A3", "C3"], what: "all" });
  assert.deepEqual(s.cells, { B1: "待审" });
  const at = createCondStyleLookup(s, { ...s.cells, A1: "新数据" });
  assert.equal(at("A1"), undefined);
  assert.ok(at("B1").b);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    assert.equal(!!validationAt(s, c, r), c === 1 || r === 1);
  }
});

test("同一范围的批量更新不能越过原 ID、位置和保护约束", () => {
  const s = newSheet("检查", "one"), doc = { sheets: [s] };
  s.validations = ["A1", "B1", "C1"].map((range) => ({ range, rule: checkbox, id: range[0] }));
  s.protected = [{ range: "C1", id: "lock", owner: "别人" }];
  const op = { type: "validation", sheet: "one", action: "update", ids: ["A", "C"], ranges: ["A1", "B1"], rule: { kind: "date" } };
  assert.throws(() => applyOp(doc, op), /范围已变化/);
  assert.throws(() => applyOp(doc, { ...op, ranges: ["A1", "C1"] }, { visitor: { kind: "user", id: "u", label: "我" } }), /保护/);
  assert.deepEqual(s.validations.map((v) => v.rule.kind), ["checkbox", "checkbox", "checkbox"]);
  applyOp(doc, { ...op, ids: ["A", "B"] });
  assert.deepEqual(s.validations.map((v) => v.rule.kind), ["date", "date", "checkbox"]);
});

test("行段批量清除与依次裁剪结果相同，保留原选区顺序和条件格式锚点", () => {
  const inputs = ["D18:G21", "A6:F11", "C13", "A2:B4"];
  const cuts = conditionAreas(inputs.join(","));
  assert.deepEqual(cuts, inputs.map(parseRange));
  const bands = rowBands(cuts);
  assert.equal(rowBands([...cuts, parseRange("Z7")]), null);
  for (let r0 = 0; r0 <= 22; r0++) for (let r1 = r0; r1 <= 22; r1++) {
    for (let c0 = 0; c0 < 8; c0++) {
      const area = { c0, c1: c0 + 3, r0, r1 };
      const expected = bands.reduce((list, cut) => list.flatMap((part) => subtractRange(part, cut)), [area]);
      assert.deepEqual(subtractBands(area, bands), expected);
    }
  }
});

test("十万行隔行设置、定位和清除数据验证，隐藏行及原有规则不变", () => {
  const s = newSheet("项目", "one");
  s.rows = 100000;
  const doc = { sheets: [s] };
  const ranges = Array.from({ length: s.rows / 2 }, (_, i) => "B" + (i * 2 + 2));
  const base = { type: "validation", sheet: s.id };
  applyOp(doc, { ...base, id: "all", range: "A1:C100000", rule: { kind: "date" } });
  applyOp(doc, { ...base, id: "checks", ranges, rule: checkbox });
  assert.equal(s.validations.length, 50001);
  for (let r = 0; r < s.rows; r++) {
    assert.equal(validationAt(s, 1, r).rule.kind, r % 2 === 1 ? "checkbox" : "date");
  }
  const change = { ...base, id: "checks_49999", range: "B100000", rule: { kind: "number" } };
  applyOp(doc, change);
  assert.equal(validationAt(s, 1, 99999).rule.kind, "number");
  applyOp(doc, { ...base, id: "block", range: "B101:B1000", rule: { kind: "textLength" } });
  assert.equal(validationAt(s, 1, 499).id, "block");
  assert.equal(validationAt(s, 1, 99).rule.kind, "checkbox");
  applyOp(doc, { ...base, ranges, rule: null });
  for (const r of [0, 2, 498, 998, 1000, 99998]) {
    assert.equal(validationAt(s, 1, r).rule.kind, r >= 100 && r < 1000 ? "textLength" : "date");
    assert.equal(validationAt(s, 1, r + 1), null);
    assert.equal(validationAt(s, 2, r + 1).rule.kind, "date");
  }
  assert.equal(new Set(s.validations.map((v) => v.id)).size, s.validations.length);
});

test("拒绝无效范围、选项和超出容量的批量下拉列表，失败不改动原规则", () => {
  const s = newSheet("数据", "one"), doc = { sheets: [s] };
  const base = { type: "validation", sheet: s.id, rule: checkbox };
  applyOp(doc, { ...base, range: "A2", id: "initial" });
  const initial = structuredClone(s.validations);
  for (const input of ["A0", "B100001", "ALM7", "A2:B2:C2", "A1,B1", null]) {
    assert.throws(() => applyOp(doc, { ...base, ranges: ["A2", input] }), /范围/);
  }
  assert.throws(() => applyOp(doc, { ...base, range: "A1", rule: { kind: "list", options: [null] } }), /选项/);
  const ranges = Array.from({ length: 1000 }, (_, i) => "B" + (2 * i + 2));
  const rule = { kind: "list", options: [{ value: "选".repeat(8000) }] };
  assert.throws(() => applyOp(doc, { ...base, ranges, rule }), { code: "too_large" });
  assert.deepEqual(s.validations, initial);
});
