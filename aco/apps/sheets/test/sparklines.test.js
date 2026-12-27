import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { applyOp, newSheet } from "../src/shared/model.js";
import { sparklinePairs, sparkLimits, sparkSeries } from "../src/shared/sparklines.js";
import { fromXlsx, toXlsx } from "../src/server/io.js";

const style = { type: "line", color: "#254061", markers: { all: "#123456", negative: "#ff0000" },
  axis: true, axisColor: "#000000", blanks: "span", showHidden: true, reverse: true, min: "group", max: "group", weight: 1.5 };
const items = sparklinePairs("A1:C2", "E1:E2").map((v, i) => ({ ...v, id: "s" + i, ...style }));

test("迷你图组按行或按列对应，拒绝超界、二维或不等长的放置范围", () => {
  assert.deepEqual(sparklinePairs("$A$1:$C$2", "E1:E2"), [{ cell: "E1", range: "A1:C1" }, { cell: "E2", range: "A2:C2" }]);
  assert.deepEqual(sparklinePairs("C3:D5", "F2:G2"), [{ cell: "F2", range: "C3:C5" }, { cell: "G2", range: "D3:D5" }]);
  for (const at of ["XFD1", "A100001", "E1:F2", "A1", "D1:D3", "A1:B2:C3"]) assert.throws(() => sparklinePairs("A1:C2", at));
  const s = newSheet("趋势");
  const set = (arr, group = "A") => applyOp({ sheets: [s] }, { type: "sparkline", sheet: s.id, group, action: "set", items: arr });
  set(items);
  const snapshot = structuredClone(s);
  const one = items[0];
  assert.throws(() => set([{ ...one, id: "other" }], "B"), /已有迷你图/);
  for (const delta of [{ cell: "E3:E4" }, { range: "A1:B2" }, { range: "A1:A100001" }, { type: "bad" }, { min: 12, max: 3 }, { color: "red" }])
    assert.throws(() => set([items[1], { ...one, ...delta }]));
  assert.deepEqual(s, snapshot);
  set([{ ...one, cell: "ALL100000" }], "A");
  assert.equal(s.rows, 100000);
  assert.equal(s.cols, 1000);
  assert.equal(s.sparklines.length, 1);
});

test("迷你图使用可见数据、空值模式、可比较的组刻度，零值可见且不将文字当成零", () => {
  const values = { A1: 6, C1: 0, D1: "文字", E1: -4, G1: 12 };
  const line = { ...style, range: "A1:G1" };
  const hidden = (col) => col === 4;
  const all = sparkSeries(line, values, hidden);
  assert.deepEqual(all.points, [6, null, 0, null, -4, null, 12]);
  assert.deepEqual(sparkSeries({ ...line, showHidden: false, blanks: "zero" }, values, hidden).points, [6, 0, 0, null, 0, 12]);
  assert.deepEqual(sparkLimits(line, all, { low: -8, high: 15 }), { min: -8, max: 15 });
  assert.deepEqual(sparkLimits({ min: -10, max: 8 }, all), { min: -10, max: 8 });
  const long = sparkSeries({ range: "A1:A100000" }, { A1: 9, A100000: 17 });
  assert.deepEqual(sparkLimits({ type: "line", min: "auto", max: "auto" }, long), { min: 9, max: 17 });
  assert.deepEqual(sparkLimits({ type: "line" }, long), { min: 0, max: 17 });
});

test("保护区覆盖创建、移出、整组删除及还原。清除全部不会漏下图形遮挡单元格", () => {
  const s = newSheet("保护"), doc = { sheets: [s] };
  const run = (op) => applyOp(doc, { sheet: s.id, type: "sparkline", ...op }, { visitor: { label: "同事" } });
  run({ group: "A", action: "set", items });
  s.protected = [{ range: "E2", id: "p", owner: "作者" }];
  for (const op of [
    { group: "A", action: "set", items: [items[0]] }, { group: "A", action: "remove" },
    { id: "s1", action: "remove" }, { type: "restoreSheet", data: { ...s, sparklines: [] } },
  ]) assert.throws(() => run(op), /已被保护/);
  run({ type: "clear", range: "E1", what: "all" });
  assert.deepEqual(s.sparklines.map((v) => v.cell), ["E2"]);
  s.protected = [{ range: "D2", id: "p", owner: "作者" }];
  assert.throws(() => run({ group: "B", action: "set", items: [{ ...items[0], cell: "$d$2" }] }), /已被保护/);
  s.pivots = [{ id: "p", out: "D1:D4" }];
  assert.throws(() => run({ group: "B", action: "set", items: [{ ...items[0], cell: "D4" }] }), /数据透视表/);
});

test("XLSX 用标准 x14 扩展往返不同图组、主题、轴与标记。只认本表有效数据", async () => {
  const s = newSheet("Q1 & '华东'");
  s.cells = { A1: 10, B1: -5, A2: 3, B2: 2, C2: 8 };
  s.sparklines = [
    ...items.map((v) => ({ ...v, group: "A" })),
    { ...items[0], id: "three", group: "B", type: "column", cell: "F3", min: -10, max: 15 },
    { ...items[1], id: "four", group: "C", type: "winloss", cell: "G3", showHidden: false, blanks: "gap" },
  ];
  s.validations = [{ id: "one", range: "J2:J8", rule: { kind: "checkbox" } }];
  s.filter = { range: "A1:C2", criteria: { 0: { cond: { op: "gt", a: 1 } } } };
  const buf = await toXlsx({ sheets: [s] });
  const zip = await JSZip.loadAsync(buf);
  const path = "xl/worksheets/sheet1.xml", xml = await zip.file(path).async("string");
  assert.match(xml, /<x14:sparklineGroups /);
  assert.equal(xml.match(/<x14:sparklineGroup /g).length, 3);
  assert.match(xml, /type="stacked"/);
  assert.match(xml, /manualMax="15"/);
  const [t] = await fromXlsx(buf);
  assert.equal(t.sparklines[0].group, t.sparklines[1].group);
  assert.notEqual(t.sparklines[0].group, t.sparklines[2].group);
  const visible = ({ id, group, ...rest }) => rest;
  assert.deepEqual(t.sparklines.map(visible), s.sparklines.map(visible));
  assert.equal(t.validations[0].rule.kind, "checkbox");
  assert.equal(t.filter.range, "A1:C2");
  const bad = xml.replace(/<xm:f>[^<]*<\/xm:f>/, "<xm:f>'外部'!A1:A2</xm:f>")
    .replace("<xm:sqref>E2", "<xm:sqref>E100001").replace('rgb="FF254061"', 'theme="4" tint="-0.5"');
  zip.file(path, bad);
  const [u] = await fromXlsx(await zip.generateAsync({ type: "nodebuffer" }));
  assert.deepEqual(u.sparklines.map((v) => v.cell), ["F3", "G3"]);
});

test("大组刻度与逐图扫描结果相同，合并重叠选区时不混用隐藏行和空白策略", async () => {
  const { SparkSource } = await import("../src/shared/sparklines.js");
  const values = { A1: 34, A2: 100, A3: -9, A6: -2, B4: 15, B5: 5, B99999: -5, C2: "文字", C40000: -5555, D4: "", H2: true, X88888: 4000, E2: 90 };
  const col = (c) => c === 2, row = (r) => r === 1 || r === 99998;
  const hidden = (c, r) => col(c) || row(r);
  const source = new SparkSource(values, col, row);
  const group = [
    { range: "A1:A100000", showHidden: false },
    { range: "B1:B99999", showHidden: false, blanks: "zero" },
    { range: "C1:C40000", showHidden: false }, { range: "A3:A4000", blanks: "span" },
    { range: "A3000:A80000", blanks: "span" }, { range: "A3:A80000", blanks: "span" },
    { range: "A2:ALL2", showHidden: false }, { range: "D4:D88000", blanks: "zero" },
    { range: "H2:H90000" }, { range: "X8:X88887" },
  ];
  let low = Infinity, high = -Infinity;
  for (const sp of group) {
    const ref = sparkSeries(sp, values, hidden);
    assert.deepEqual(source.series(sp), ref);
    low = Math.min(low, ref.low);
    high = Math.max(high, ref.high);
  }
  assert.deepEqual(source.scale(group), { low, high });
  assert.deepEqual(source.scale([{ range: "A1:A100000", showHidden: false }, { range: "A1:A100000" }]), { low: -9, high: 100 });
  assert.deepEqual(source.scale([{ range: "A2:A100000", showHidden: false, blanks: "zero" }]), { low: -9, high: 0 });
  assert.deepEqual(source.scale([{ range: "C1:C99999", showHidden: false, blanks: "zero" }]), { low: Infinity, high: -Infinity });
  const byRow = Array.from({ length: 200 }, (_, i) => ({ range: "A" + (i + 1) + ":ALL" + (i + 1), blanks: "zero", showHidden: false }));
  assert.deepEqual(source.scale(byRow), { low: -9, high: 34 });
});

test("长序列按画布宽度取点保留原坐标、极值和间断，换宽度与空值模式时不复用旧图", async () => {
  const { SparkSource } = await import("../src/shared/sparklines.js");
  const values = { A1: 12, A2: 20, A3: -5, A4: 14, A11: -7, A12: 6, A1000: 100, A100000: 0 };
  const source = new SparkSource(values, () => false, () => false);
  const sp = { range: "A1:A100000", blanks: "gap" };
  const gap = source.drawing(sp, 96);
  assert.equal(gap.length, 100000);
  assert.equal(gap.first, 0);
  assert.equal(gap.last, 99999);
  assert.equal(gap.low, -7);
  assert.equal(gap.high, 100);
  assert.deepEqual(gap.positions.filter((i) => i >= 0), [0, 10, 999, 99999]);
  assert.deepEqual(gap.points, [12, null, -7, null, 100, null, 0]);
  assert.equal(source.drawing(sp, 96), gap);
  const span = source.drawing({ ...sp, blanks: "span" }, 96);
  assert.deepEqual(span.points, [12, -7, 100, 0]);
  const zero = source.drawing({ ...sp, blanks: "zero" }, 96);
  assert.ok(zero.points.length <= 4 * 96);
  assert.ok(zero.positions.includes(10) && zero.positions.includes(999));
  assert.ok(!zero.points.includes(null));
  const wide = source.drawing(sp, 10000);
  assert.ok(wide.positions.includes(1) && wide.positions.includes(2));
  const small = source.drawing({ ...sp, range: "A1:A12" }, 96);
  assert.equal(small.length, 12);
  assert.equal(small.positions, null);
  assert.deepEqual(small.points, [12, 20, -5, 14, null, null, null, null, null, null, -7, 6]);
});
