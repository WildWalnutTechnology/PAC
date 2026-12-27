import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateWorkbook } from "../src/shared/formula.js";
import { serialFromParts } from "../src/shared/format.js";
import { applyOp, filterHiddenRows, newSheet } from "../src/shared/model.js";
import { filterEntries, matchesCriteria } from "../src/shared/filter.js";

const date = serialFromParts(2026, 12, 31);
const bounds = { c0: 0, r0: 0, c1: 1, r1: 8 };
function accepts(cond, today = date) {
  const [{ crit }] = filterEntries({ criteria: { 0: { cond } } }, bounds, today);
  return (value) => matchesCriteria(value, crit);
}

test("日期区间含结束日的时间，允许同一列叠加条件并与空白取并集", () => {
  const cond = { date: true, op: "between", a: "2026-12-30", b: "2026-12-31", join: "or", second: { op: "empty" } };
  const s = newSheet("发货");
  s.cells = { A1: "日期", A2: date - 1, A3: date + 0.99999, A4: date + 1, A6: "异常",
    B2: 1, B3: 2, B4: 4, B5: 8, B6: 16, C1: "=SUBTOTAL(9,B2:B6)" };
  s.filter = { range: "A1:B6", criteria: { 0: { cond } } };
  assert.deepEqual([...filterHiddenRows(s, s.cells)], [3, 5]);
  assert.equal(evaluateWorkbook([s]).values[s.name].C1, 11);
  assert.ok(accepts({ op: "gte", a: "10", second: { op: "lt", a: "20" }, join: "and" })(15));
  assert.equal(accepts({ op: "gte", a: "10", second: { op: "lt", a: "20" } })(20), false);
  assert.equal(accepts({ op: "lt", a: "10" })(null), false);
  assert.ok(accepts({ op: "contains", a: "a", second: { op: "endsWith", a: "！" }, join: "or" })("对照！"));
  assert.equal(accepts({ op: "contains", a: "a", second: { op: "endsWith", a: "！" } })("Apple"), false);
});

test("相对日期在年末跨月和跨周，工作簿小计沿用 TODAY 的时区", () => {
  const during = (op, value) => accepts({ op, date: true })(value);
  for (const [op, first, last] of [
    ["today", 0, 0], ["yesterday", -1, -1], ["tomorrow", 1, 1], ["last7Days", -6, 0], ["last30Days", -29, 0],
    ["thisWeek", -3, 3], ["lastWeek", -10, -4], ["nextWeek", 4, 10],
    ["thisMonth", -30, 0], ["lastMonth", -60, -31], ["nextMonth", 1, 31],
  ]) {
    assert.ok(during(op, date + first), op);
    assert.ok(during(op, date + last + 0.88), op);
    assert.equal(during(op, date + first - 0.1), false, op);
    assert.equal(during(op, date + last + 1), false, op);
  }
  const sheet = newSheet("值班");
  sheet.cells = { A2: date, A3: date + 1.5, B2: 5, B3: 8, C1: "=SUBTOTAL(9,B2:B3)" };
  sheet.filter = { range: "A1:B3", criteria: { 0: { cond: { op: "today", date: true } } } };
  const now = new Date("2026-12-31T16:30:00Z");
  assert.equal(evaluateWorkbook([sheet], { now, utcOffsetMinutes: 0 }).values[sheet.name].C1, 5);
  assert.equal(evaluateWorkbook([sheet], { now, utcOffsetMinutes: 480 }).values[sheet.name].C1, 8);
});

test("错误的日期、逻辑和嵌套条件不能写坏现有筛选", () => {
  const sheet = newSheet("发货");
  const filter = { range: "A1:B6", criteria: {} };
  sheet.filter = filter;
  for (const cond of [
    { op: "eq", date: true, a: "错误日期" }, { op: "x" },
    { op: "today", date: true, join: "bad", second: { op: "empty" } },
    { op: "gt", a: "1", second: { op: "empty", second: { op: "empty" } } },
  ]) {
    assert.throws(() => applyOp({ sheets: [sheet] }, { type: "filterCriteria", sheet: sheet.id, col: 0, criteria: { cond } }), /筛选/);
    assert.deepEqual(sheet.filter, filter);
  }
});

test("按条件格式的可见底色筛选，SUBTOTAL、AGGREGATE 和按颜色排序采用同样的优先级", () => {
  const s = newSheet("进度");
  s.cells = { A1: "任务", B1: "进度", A2: "甲", B2: 45, A3: "乙", B3: "=32+29", A4: "丙", B4: 80, A5: "丁", B5: 53,
    C1: "=SUBTOTAL(9,B2:B5)", C2: "=AGGREGATE(9,5,B2:B5)" };
  s.styles = { B2: { bg: "#227733" } };
  s.condFormats = [
    { range: "B2:B5", rule: { kind: "cell", op: "lt", a: 50 }, style: { bg: "#cc2233" } },
    { range: "B2:B5", rule: { kind: "top", n: 2 }, style: { bg: "#227733" } },
    { range: "B2:B5", rule: { kind: "notEmpty" }, style: { bg: "#eaeaea" } },
  ];
  const color = { kind: "bg", value: "#227733", conditional: true };
  s.filter = { range: "A1:B5", criteria: { 1: { color } } };
  const { values } = evaluateWorkbook([s]);
  assert.equal(values.进度.C1, 141);
  assert.equal(values.进度.C2, 141);
  assert.deepEqual([...filterHiddenRows(s, values.进度)], [1, 4]);
  applyOp({ sheets: [s] }, { type: "sort", sheet: s.id, range: "A1:B5", hasHeader: true, keys: [{ col: 1, color }] });
  assert.deepEqual([s.cells.A2, s.cells.A3, s.cells.A4, s.cells.A5], ["乙", "丙", "甲", "丁"]);
  assert.equal(s.styles.B4.bg, "#227733");
  assert.equal(s.styles.B2?.bg, undefined);
  // 已有工作簿只选直接设置的颜色时，保留原有判定。
  delete color.conditional;
  assert.equal(evaluateWorkbook([s]).values.进度.C1, 45);
});

test("按跨表自定义公式的字体颜色筛选和排序，空白和直接字体颜色仍可选", () => {
  const s = newSheet("清单"), limit = newSheet("规则");
  limit.cells = { A1: 4 };
  s.cells = { A1: "货品", B1: "件数", A2: "甲", B2: 3, A3: "乙", B3: 5, A4: "丙", B4: 2, A5: "丁", B5: 7,
    C1: "=SUBTOTAL(9,B2:B5)" };
  s.condFormats = [{ range: "A2:A5", rule: { kind: "formula", formula: "=$B2>规则!$A$1" }, style: { fc: "#cc2211" } }];
  const color = { kind: "fc", value: "#cc2211", conditional: true };
  s.filter = { range: "A1:B5", criteria: { 0: { color } } };
  let rule;
  const { values } = evaluateWorkbook([s, limit], { onRules: (fn) => { rule = fn; } });
  assert.equal(values.清单.C1, 12);
  assert.deepEqual([...filterHiddenRows(s, values.清单, undefined, rule)], [1, 3]);
  applyOp({ sheets: [s, limit] }, { type: "sort", sheet: s.id, range: "A1:B5", hasHeader: true, keys: [{ col: 0, color }] });
  assert.deepEqual([s.cells.A2, s.cells.A3, s.cells.A4, s.cells.A5], ["乙", "丁", "甲", "丙"]);
  color.value = "none";
  assert.equal(evaluateWorkbook([s, limit]).values.清单.C1, 5);
});
