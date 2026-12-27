import assert from "node:assert/strict";
import test from "node:test";

import { createCondStyleLookup } from "../src/shared/condition.js";
import { evaluateWorkbook } from "../src/shared/formula.js";
import { applyOp, conditionAreas, newSheet } from "../src/shared/model.js";

const all = "A1:ALL100000";
const format = (rule, style, range = all) => ({ range, rule, style });

test("clearing a subrange preserves one rule and its original statistics and references", () => {
  const s = newSheet("记录", "main");
  const doc = { sheets: [s] };
  s.cells = { A1: 10, B1: 20, A3: 0, B3: 10, C3: 25, D3: 30, C4: 10 };
  s.condFormats = [
    { id: "d", ...format({ kind: "duplicate" }, { u: true }, "A1:D4") },
    { id: "f", ...format({ kind: "formula", formula: "=$A1<B1" }, { b: true }, "A1:D4") },
    { id: "t", ...format({ kind: "top", n: 1 }, { i: true }, "A1:D4") },
  ];
  const clear = (range) => applyOp(doc, { type: "condFormat", action: "clear", range, sheet: s.id });
  clear("B2:C2,A1:A2");
  assert.equal(s.condFormats.length, 3);
  assert.equal(s.condFormats[1].rule.formula, "=$A1<C1");
  let reader;
  evaluateWorkbook([s], { onRules: (fn) => { reader = fn; } });
  const at = createCondStyleLookup(s, s.cells, reader);
  assert.equal(at("A1"), undefined);
  assert.equal(at("B2"), undefined);
  assert.equal(at("B3").u, true);
  assert.equal(at("C4").u, true);
  assert.equal(at("C3").b, true);
  assert.equal(at("B1")?.i, undefined);
  assert.equal(at("D3").i, true);
  assert.throws(() => conditionAreas("A2，，B2"), /范围/);
  assert.throws(() => conditionAreas("A1:C3,XFD1"), /范围/);
  clear("A1:ALL100000");
  assert.equal(s.condFormats.length, 0);
});

test("noncontiguous rules deduplicate overlapping cells and follow row changes and sheet renames", () => {
  const s = newSheet("明细", "m"), src = newSheet("标准", "s");
  const book = { sheets: [s, src] };
  const op = (type, rest) => applyOp(book, { type, sheet: "m", ...rest });
  op("condFormat", { action: "upsert", format: { id: "f", ...format({ kind: "formula", formula: "=$A1>标准!$F$2" }, { b: true }, "A1:A4，A2:A6,C2:C6") } });
  const f = () => s.condFormats[0];
  assert.equal(f().range, "A1:A4,A5:A6,C2:C6");
  op("deleteRows", { index: 0, count: 2 });
  assert.equal(f().range, "A1:A2,A3:A4,C1:C4");
  assert.equal(f().rule.formula, "=$A1>标准!$F$2");
  op("insertCols", { index: 0, count: 1 });
  assert.equal(f().range, "B1:B2,B3:B4,D1:D4");
  op("renameSheet", { sheet: "s", name: "考核 标准" });
  assert.equal(f().rule.formula, "=$B1>'考核 标准'!$F$2");
  op("insertRows", { sheet: "s", index: 0, count: 1 });
  assert.equal(f().rule.formula, "=$B1>'考核 标准'!$F$3");
  op("deleteCols", { index: 1, count: 1 });
  assert.equal(f().range, "C1:C4");
  assert.equal(f().rule.formula, "=#REF!>'考核 标准'!$F$3");
});

test("conditional formulae use the actual cell, sheet, dynamic values and priority without expanding empty ranges", () => {
  const sheet = newSheet("记录");
  sheet.rows = 100000;
  sheet.cols = 1000;
  const limits = newSheet("预警 线");
  limits.cells.A1 = 67;
  sheet.cells = { A1: 1, A100000: "='预警 线'!A1+5", B100000: "=A100000*2" };
  sheet.condFormats = [
    format({ kind: "formula", formula: "=AND($A1>'预警 线'!$A$1,ROW()=100000,COLUMN()>1)" }, { bg: "#3370ff", b: true }),
    format({ kind: "formula", formula: "=INVALID(" }, { bg: "#000000" }),
    format({ kind: "empty" }, { bg: "#ffeedd", fc: "#777777" }),
    format({ kind: "notEmpty" }, { bg: "#ffeeaa", i: true }),
    format({ kind: "cell", op: "gt", a: 100 }, { u: true }, "B2:B100000"),
  ];
  let reader;
  const { values } = evaluateWorkbook([sheet, limits], { onRules: (test) => { reader = test; } });
  let n = 0;
  const at = createCondStyleLookup(sheet, values[sheet.name], (...args) => { n++; return reader(...args); });
  assert.equal(n, 0);
  assert.deepEqual(at("A1"), { bg: "#ffeeaa", i: true });
  assert.deepEqual(at("A100000"), { bg: "#ffeeaa", i: true });
  assert.deepEqual(at("B100000"), { bg: "#3370ff", b: true, i: true, u: true });
  assert.deepEqual(at("ALL100000"), { bg: "#3370ff", b: true, fc: "#777777" });
  assert.equal(at("ALL100000").bg, "#3370ff");
  assert.equal(n, 8);
  assert.equal(at("ALM100000"), undefined);
  assert.equal(n, 8);
  assert.equal(sheet.cells.A100000, "='预警 线'!A1+5");
  assert.equal(evaluateWorkbook([sheet, limits]).values[sheet.name].B100000, 144);
});

test("formatting reads computed imports and spills, and never initiates a fresh network request", () => {
  const s = newSheet("引用");
  s.cells.A1 = '=IMPORTRANGE("source","A1:A2")';
  s.condFormats = [
    format({ kind: "formula", formula: "=A1>10" }, { b: true }),
    format({ kind: "formula", formula: '=IMPORTRANGE("private","A1")>0' }, { u: true }),
  ];
  const fetches = [];
  let reader;
  const { values, spills } = evaluateWorkbook([s], {
    onRules: (test) => { reader = test; },
    importRange: (id) => { fetches.push(id); return [[10], [20]]; },
  });
  const at = createCondStyleLookup(s, { ...values[s.name], ...spills[s.name] }, reader);
  assert.equal(at("A1"), undefined);
  assert.deepEqual(at("A2"), { b: true });
  assert.deepEqual(fetches, ["source"]);
});

test("color scales, data bars and icons work above the argument limit and share range statistics", () => {
  const s = newSheet("双列");
  for (let r = 1; r <= 100000; r++) {
    s.cells["A" + r] = r;
    s.cells["B" + r] = -r;
  }
  s.condFormats = [
    format({ kind: "colorScale", colors: ["#ff0000", "#ffffff", "#0000ff"] }),
    format({ kind: "iconSet", set: "arrows3", thresholds: [{ type: "percentile", value: 25 }, { type: "percent", value: 75 }] }),
    format({ kind: "dataBar", fill: "solid", negColor: "#f54a45" }),
    format({ kind: "top", n: 1 }, { b: true }),
    format({ kind: "average", below: true }, { u: true }),
  ];
  let scans = 0;
  const values = new Proxy(s.cells, { ownKeys(obj) { scans++; return Reflect.ownKeys(obj); } });
  const at = createCondStyleLookup(s, values);
  assert.equal(scans, 1);
  assert.equal(at("A100000").b, true);
  assert.equal(at("A99999").b, undefined);
  assert.equal(at("A100000").bg, "#0000ff");
  assert.equal(at("A100000").icon.idx, 2);
  assert.equal(at("A100000").bar.to, 1);
  assert.equal(at("B100000").icon.idx, 0);
  assert.equal(at("B100000").bg, "#ff0000");
  assert.equal(at("B100000").u, true);
  assert.deepEqual(at("B100000").bar, { from: 0.5, to: 0, color: "#f54a45", solid: true, only: false });
  assert.equal(at("C1"), undefined);
});

test("text, duplicate, date, top percentage and explicit bounds keep their scoped styles", () => {
  const s = newSheet("明细");
  s.cells = { A1: "Name", A2: "NAME", A3: "乙", A5: "乙", B1: 45657, C1: 0, C2: 20, C3: 25, C4: 30 };
  s.condFormats = [
    format({ kind: "duplicate" }, { b: true }, "A1:A4"),
    format({ kind: "unique" }, { i: true }, "A1:A4"),
    format({ kind: "text", op: "startsWith", a: "na" }, { u: true }, "A1:A4"),
    format({ kind: "date", when: "lastMonth" }, { s: true }, "B1"),
    format({ kind: "top", bottom: true, n: 50, percent: true }, { b: true }, "C1:C4"),
    format({ kind: "dataBar", minType: "number", minValue: 10, maxType: "number", maxValue: 50 }, {}, "C1:C4"),
  ];
  const at = createCondStyleLookup(s, s.cells, undefined, new Date(2025, 0, 2));
  assert.deepEqual(at("A1"), { b: true, u: true });
  assert.deepEqual(at("A3"), { i: true });
  assert.equal(at("A4"), undefined);
  assert.deepEqual(at("B1"), { s: true });
  assert.equal(at("C2").b, true);
  assert.equal(at("C3").b, undefined);
  assert.equal(at("C2").bar.to, 0.25);
});

test("按自然日比较时跨年、月底与上周、下周边界一致，包括当天最后一分钟", () => {
  const sheet = newSheet("日期");
  const monday = new Date(2024, 0, 1, 8);
  const days = [-30, -29, -7, -6, -0.0001, 0, 0.9999, 1, 6.9999, 7, 13.9999, 14, 31].map((day) => day + 45292);
  const refs = days.map((n, index) => { const ref = "A" + (index + 1); sheet.cells[ref] = n; return ref; });
  for (const [when, indices] of Object.entries({
    last30Days: [2, 3, 4, 5, 6, 7], last7: [4, 5, 6, 7], today: [6, 7], tomorrow: [8], yesterday: [5],
    lastWeek: [3, 4, 5], thisWeek: [6, 7, 8, 9], nextWeek: [10, 11],
    lastMonth: [1, 2, 3, 4, 5], thisMonth: [6, 7, 8, 9, 10, 11, 12], nextMonth: [13],
  })) {
    sheet.condFormats = [format({ kind: "date", when }, { b: true })];
    const lookup = createCondStyleLookup(sheet, sheet.cells, undefined, monday);
    assert.deepEqual(refs.filter((ref) => lookup(ref)?.b), indices.map((i) => "A" + i), when);
  }
});
