import assert from "node:assert/strict";
import { test } from "node:test";
import { chartData, chartTitle, chartRanges, chartSourceRange, normalizeChartRange, validChartSnapshot, MAX_POINTS, MAX_SERIES } from "../src/shared/charts.js";
import { chartFieldPatch, matchChartField, suggestChartSource } from "../src/shared/chartFields.js";
import { chartFraction, chartShares, chartStacks, chartTicks, pointDomain, pointTicks } from "../src/shared/chartScale.js";
import { applyOp, newSheet } from "../src/shared/model.js";

const sheet = () => newSheet("数据", "sales");
const values = {
  A1: "城市", B1: "业绩", C1: "客群", D1: "目标",
  A2: "上海", B2: 6, C2: 15, D2: 12,
  A3: "成都", B3: 9, C3: 2, D3: 8,
  A4: "深圳", B4: -1, C4: 1, D4: 15,
};
const chart = (range, options = {}, type = "line") => ({ range, options, type });

test("localized chart captions preserve data labels, style keys and cell references", () => {
  const blank = chart("A1:B4", { headerRow: false, categoryColumn: true });
  const labels = { series: n => "Series " + n };
  const base = chartData(blank, sheet(), values);
  const translated = chartData(blank, sheet(), values, undefined, labels);
  assert.equal(translated.series[0].name, "Series 1");
  assert.equal(translated.series[0].key, base.series[0].key);
  assert.deepEqual(translated.categories, base.categories);
  assert.deepEqual(translated.series[0].values, base.series[0].values);
  assert.equal(chartTitle(blank, translated, "Untitled"), "Untitled");
  const titled = chartData(chart("A1:B4", { headerRow: true }), sheet(), { ...values, B1: "系列1" }, undefined, labels);
  assert.equal(titled.series[0].name, "系列1");
  assert.equal(chartTitle(blank, titled, "Untitled"), "系列1");
});

test("图表横纵向不连续选区只取指定单元格，交叠不重复，保留先后次序", () => {
  const s = sheet();
  const v = chartData(chart("A1:A2,D1:D2,A4,D4,A4"), s, values);
  assert.deepEqual(v.categories, ["上海", "深圳"]);
  assert.deepEqual(v.series.map(({ name, values }) => [name, values]), [["目标", [12, 15]]]);
  assert.equal(v.categoryRef, null);
  assert.equal(v.series[0].ref, null);
  const h = chartData(chart("A1:B4,D1:D4,B1:B3"), s, values);
  assert.equal(h.categoryRef, "A2:A4");
  assert.deepEqual(h.series.map((x) => [x.nameRef, x.ref]), [["B1", "B2:B4"], ["D1", "D2:D4"]]);
  const flip = chartData(chart("A1:A4,D1:D4,B1:B4", { seriesInRows: true }), s, values);
  assert.deepEqual(flip.categories, ["目标", "业绩"]);
  assert.deepEqual(flip.series.map((s) => s.values), [[12, 6], [8, 9], [15, -1]]);
  assert.equal(chartData(chart("A1:B4", { seriesInRows: true }), s, values).series[1].ref, "B3");
});

test("图表拒绝越界、跨表、畸形与缺角的范围，允许规范化的整列引用", () => {
  const s = sheet();
  assert.equal(normalizeChartRange("$a:$a， d1:d200", s), "A1:A200,D1:D200");
  for (const range of ["", "全选", "B1:B0", "A1,,D1", null, 14, "abc!A1", "A1:B2:C3", "A1:ZZZ3", "A100001", "A1:A4,D1:D3", "A1,".repeat(130) + "C1"]) {
    assert.equal(chartRanges(range, s), null);
    assert.ok(chartData(chart(range), s, values).message);
  }
});

test("识别无表头文本分类、日期、重复字段和散点坐标，可手动覆盖首行首列", () => {
  const s = sheet();
  const v = chartData(chart("A2:B4"), s, values);
  assert.equal(v.headerRow, false);
  assert.deepEqual(v.categories, ["上海", "成都", "深圳"]);
  const nums = { A1: "日期", B1: "金额", C1: "金额", A2: 45658, A3: 45659, B2: 12, B3: 13, C2: 40, C3: 30 };
  s.styles.A2 = s.styles.A3 = { nf: "yyyy-mm-dd" };
  const d = chartData(chart("A1:C3"), s, nums);
  assert.deepEqual(d.categories, ["2025-01-01", "2025-01-02"]);
  assert.deepEqual(d.series.map((s) => s.name), ["金额", "金额 (2)"]);
  assert.equal(d.series[1].nameRef, null);
  const scatter = chartData(chart("A1:C3", {}, "scatter"), s, nums);
  assert.deepEqual(scatter.series[0].values, [45658, 45659]);
  assert.equal(scatter.message, undefined);
  assert.match(chartData(chart("A1:B3", {}, "bubble"), s, nums).message, /大小/);
  const manual = chartData(chart("A1:B3", { headerRow: false, categoryColumn: false }), s, nums);
  assert.deepEqual(manual.categories, ["1", "2", "3"]);
  assert.deepEqual(manual.series[0].values, [null, 45658, 45659]);
});

test("新图表识别首行日期和数值列之间的日期，保留散点坐标与原始数据", () => {
  const s = sheet();
  const date = { nf: "yyyy/mm/dd" };
  const source = { A1: "日期", B1: 45658, C1: 45659, A2: "销量", B2: 90, C2: 111 };
  s.styles = { B1: date, C1: date };
  const { range, seriesInRows } = suggestChartSource("A1:C2", "line", s, source);
  assert.equal(seriesInRows, true);
  const result = chartData(chart(range, { seriesInRows }), s, source);
  assert.deepEqual(result.categories, ["2025/01/01", "2025/01/02"]);
  assert.deepEqual(result.series.map((s) => [s.name, ...s.values]), [["销量", 90, 111]]);
  const columns = { A1: "销量", B1: "日期", C1: "目标", A2: 90, B2: 45658, C2: 100, A3: 111, B3: 45659, C3: 115 };
  s.styles = { B2: date, B3: date };
  const detected = suggestChartSource("A1:C3", "column", s, columns);
  const v = chartData(chart(detected.range), s, columns);
  assert.equal(v.categoryName, "日期");
  assert.deepEqual(v.series.map((s) => s.name), ["销量", "目标"]);
  assert.equal(suggestChartSource("A1:C3", "scatter", s, columns).range, "A1:C3");
  assert.equal(suggestChartSource("A1:C3", "line", s, { ...columns, A2: "上海", A3: "杭州" }).range, "A1:C3");
});

test("隐藏行列、筛选和折叠分组同时生效，打开显示隐藏数据后恢复源引用", () => {
  const s = sheet();
  s.groups = { rows: [{ start: 3, end: 3, collapsed: true }], cols: [{ start: 2, end: 2, collapsed: true }] };
  s.hiddenCols = [1];
  const v = chartData(chart("A1:D4"), s, values, new Set([2]));
  assert.deepEqual(v.categories, ["上海"]);
  assert.equal(v.series[0].name, "目标");
  s.hiddenRows = [1];
  const h = chartData(chart("A1:D4", { showHidden: true }), s, values, new Set([2]));
  assert.deepEqual(h.series.map((s) => s.ref), ["B2:B4", "C2:C4", "D2:D4"]);
});

test("先汇总再限量，跨过第一千行的同名分类仍然合计，整列不绘制预留空行", () => {
  const s = sheet();
  s.rows = 100000;
  const rows = { A1: "地区", B1: "收入", A100000: "华东", B100000: 46 };
  for (let i = 2; i < MAX_POINTS + 60; i++) {
    rows["A" + i] = i === 2 ? "华东" : "华北";
    rows["B" + i] = 1;
  }
  const v = chartData(chart("A:B", { aggregate: true }), s, rows);
  assert.equal(v.series[0].values[0], 47);
  assert.equal(v.series[0].values[1], MAX_POINTS + 57);
  assert.equal(v.series[0].ref, null);
  const many = chartData(chart("A:Z"), s, rows);
  assert.equal(many.truncatedPoints, true);
  assert.equal(many.truncatedSeries, true);
  assert.equal(many.series.length, MAX_SERIES);
  assert.equal(many.categories.length, MAX_POINTS);
  const few = chartData(chart("A:B"), s, values);
  assert.deepEqual(few.categories, ["上海", "成都", "深圳"]);
  assert.equal(few.truncatedPoints, false);
});

test("图表同名分类支持六种统计，系列可单独改统计方式，空值不参与平均和最小值", () => {
  const s = sheet();
  const rows = { A1: "地区", B1: "单价", C1: "数量", A2: "北", A3: "北", A4: "北", A5: "北", A6: "北",
    B2: 8, B3: 2, B4: 4, B5: 26, C3: 5, C5: 20 };
  for (const [aggregation, expected] of Object.entries({ sum: 40, average: 10, count: 4, max: 26, min: 2, median: 6 })) {
    const v = chartData(chart("A1:C6", { aggregate: true, aggregation, empty: "zero", series: { 数量: { aggregation: "median", label: "销量" } } }), s, rows);
    assert.deepEqual(v.series.map((x) => x.values[0]), [expected, 12.5]);
    assert.equal(v.series[1].name, "销量");
    assert.equal(v.series[1].nameRef, null);
  }
  const v = chartData(chart("A1:C6", { series: { 数量: { hidden: true } } }), s, rows);
  assert.equal(v.series.length, 1);
  assert.equal(v.fields.length, 2);
});

test("图表用单元格作系列名称，表头变更、隐藏和汇总都不更改原始引用", () => {
  const s = sheet();
  const c = chart("A1:B4", { series: { 业绩: { axis: "right", color: "#123456" } }, aggregate: true }, "combo");
  const data = chartData(c, s, values, new Set([2]));
  const [first] = data.fields;
  assert.equal(first.valueRange, "B2:B4");
  assert.equal(first.ref, null);
  assert.equal(first.nameCell, "B1");
  const { patch } = chartFieldPatch(c, s, data, { before: first, after: first, name: "$d$1" });
  assert.deepEqual(patch.options.fields["col:1"], { nameRef: "D1", axis: "right", color: "#123456" });
  const updated = chartData({ ...c, ...patch }, s, { ...values, B1: "实收", D1: "进度" });
  assert.equal(updated.series[0].name, "进度");
  assert.equal(updated.series[0].axis, "right");
  assert.equal(updated.series[0].nameRef, "D1");
  assert.equal(updated.series[0].color, "#123456");
  assert.match(chartFieldPatch(c, s, data, { before: first, after: first, name: "A1:B1" }).problem, /一个单元格/);
});

test("替换、移除、交换系列时同步调整选区，按行作图和非连续行均检查点位对齐", () => {
  const s = sheet();
  const c = chart("A1:C2,A4:C4");
  const d = chartData(c, s, values);
  const match = (v) => matchChartField(c, s, d.nameAt, v);
  assert.equal(d.category.valueRange, "A2,A4");
  assert.equal(d.fields[1].valueRange, "C2,C4");
  assert.match(match("D2:D4").problem, /对齐/);
  assert.match(match("D2:E2").problem, /一列/);
  assert.match(match("D4,D2").problem, /对齐/);
  assert.equal(match("D2,D4").source.index, 3);
  const after = match("D1:D2,D4").source;
  const edit = (change) => chartFieldPatch(c, s, d, change);
  assert.equal(edit({ after }).patch.range, "A1:D2,A4:D4");
  assert.match(edit({ after: d.fields[0] }).problem, /已包含/);
  assert.equal(edit({ before: d.fields[1], after }).patch.range, "A1:B2,A4:B4,D1:D2,D4");
  const { patch } = edit({ before: d.category, after: d.fields[1], category: true });
  assert.deepEqual(chartData({ ...c, ...patch }, s, values).categories, ["15", "1"]);
  assert.deepEqual(chartData({ ...c, ...edit({ before: d.fields[0], offset: 1 }).patch }, s, values).fields.map((f) => f.key), ["客群", "业绩"]);
  assert.equal(edit({ before: d.category, category: true }).patch.options.categoryColumn, false);
  const rows = chart("A1:C4", { seriesInRows: true });
  const dr = chartData(rows, s, values);
  assert.equal(dr.fields[0].valueRange, "B2:C2");
  assert.match(matchChartField(rows, s, dr.nameAt, "A3:B3").problem, /对齐/);
  assert.equal(matchChartField(rows, s, dr.nameAt, "B3:C3").source.slot, "row:2");
});

test("图表名称和样式在行列插入、移动、删除后仍指向对应单元格", () => {
  const s = sheet(), doc = { sheets: [s] };
  s.cells = { ...values };
  const op = (type, params) => applyOp(doc, { sheet: s.id, type, ...params });
  const fields = { "col:1": { nameRef: "D1", color: "#123456" }, "row:3": { nameRef: "C2" } };
  op("chart", { action: "add", item: { id: "c", ...chart("A1:B4", { fields }) } });
  const read = () => s.charts[0].options.fields;
  op("insertCols", { index: 0, count: 1 });
  assert.deepEqual(read()["col:2"], { nameRef: "E1", color: "#123456" });
  op("moveDimension", { axis: "col", from: 4, count: 1, to: 0 });
  assert.equal(read()["col:3"].nameRef, "A1");
  op("insertRows", { index: 0, count: 2 });
  assert.equal(read()["row:5"].nameRef, "E4");
  assert.equal(read()["col:3"].nameRef, "A3");
  assert.equal(chartData(s.charts[0], s, s.cells).series[0].name, "目标");
  op("deleteCols", { index: 0, count: 1 });
  assert.deepEqual(read()["col:2"], { color: "#123456" });
  op("deleteRows", { index: 5, count: 1 });
  assert.equal(read()["row:5"], undefined);
  op("deleteCols", { index: 2, count: 1 });
  assert.deepEqual(read(), {});
});

test("图表写入校验、引用消失后保持失效，协作删除后更新不复活", () => {
  const s = sheet(), doc = { sheets: [s] };
  const add = (item) => applyOp(doc, { sheet: s.id, type: "chart", action: "add", item: { id: "c", type: "line", range: "A1:B4", ...item } });
  for (const bad of [{ type: "bad" }, { range: "D100001" }, { w: NaN }, { y: -2 }, { title: {} }, { options: { yMin: 9, yMax: 1 } }]) {
    assert.throws(() => add(bad), { status: 400 });
    assert.equal(s.charts.length, 0);
  }
  for (const fields of [{ "row:100000": {} }, { "col:-1": {} }, { "col:0": { nameRef: "外部!A1" } },
    { "col:1": { nameRef: "A100001" } }, { "col:2": { nameRef: "B1:C1" } }, { "col:3": { color: "red" } }]) {
    assert.throws(() => add({ options: { fields } }), { status: 400 });
  }
  add({ range: "A1:A4,D1:D4" });
  assert.throws(() => add({}), /重复/);
  applyOp(doc, { sheet: s.id, type: "deleteRows", index: 0, count: 4 });
  assert.equal(s.charts[0].range, "");
  applyOp(doc, { sheet: s.id, type: "insertRows", index: 0, count: 4 });
  applyOp(doc, { sheet: s.id, type: "moveDimension", axis: "row", from: 0, count: 1, to: 3 });
  assert.match(chartData(s.charts[0], s, values).message, /删除/);
  applyOp(doc, { sheet: s.id, type: "chart", action: "remove", id: "c" });
  assert.throws(() => applyOp(doc, { sheet: s.id, type: "chart", action: "update", item: { id: "c", x: 20 } }), /删除/);
  assert.equal(s.charts.length, 0);
});

test("排列图单列记录自动计数，筛选后再取前几项并按全部记录计算累计比例", () => {
  const s = sheet();
  const cells = { A1: "产品", A2: "手机", A3: "电脑", A4: "手机", A5: "手表", A6: "电脑", A7: "平板", A8: "手机", A10: "" };
  const c = chart("A1:A10", { headerRow: true, paretoLimit: 1 }, "pareto");
  const full = chartData(c, s, cells);
  assert.equal(full.frequency, true);
  assert.deepEqual(full.categories, ["手机", "其他"]);
  assert.deepEqual(full.series[0].values, [3, 4]);
  assert.deepEqual(full.cumulative.values, [3 / 7, 1]);
  assert.equal(full.combined, 3);
  s.hiddenRows = [1];
  const filtered = chartData(c, s, cells, new Set([3]));
  assert.deepEqual(filtered.categories, ["电脑", "其他"]);
  assert.deepEqual(filtered.series[0].values, [2, 3]);
  c.options.showHidden = true;
  assert.deepEqual(chartData(c, s, cells, new Set([3])).cumulative.values, full.cumulative.values);
  s.hiddenCols = [1];
  const hidden = chartData(chart("A1:B4", { headerRow: true, categoryColumn: true }, "pareto"), s, values);
  assert.ok(!hidden.frequency && hidden.message);
  const many = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => ["A" + (i + 1), String(i)]));
  const most = chartData(chart("A1:A1204", { showHidden: true }, "pareto"), s, { ...many, A1203: "1199" });
  assert.equal(most.categories.length, MAX_POINTS);
  assert.equal(most.categories[0], "1199");
  assert.equal(most.series[0].values.at(-1), 201);
  assert.equal(most.cumulative.values.at(-1), 1);
});

test("超大数字保留比例，累计值无法表示时提示用户，内嵌数据不接收其他属性", () => {
  const s = sheet(), n = Number.MAX_VALUE;
  assert.deepEqual(chartShares([n, n]), [0.5, 0.5]);
  const src = [{ values: [n, -n] }, { values: [n, n] }];
  assert.deepEqual(chartStacks(src, () => "column", "percent").get(src[1]).map((v) => v.end), [1, 0.5]);
  const cells = { A1: "地区", B1: "收入", C1: "利润", A2: "甲", A3: "乙", B2: n, B3: n, C2: n };
  const data = (type, options = {}, v = cells) => chartData(chart("A1:C3", options, type), s, v);
  assert.deepEqual(data("pareto").cumulative.values, [0.5, 1]);
  assert.match(data("waterfall").message, /超出/);
  assert.match(data("column", { stacked: "normal" }).message, /超出/);
  assert.equal(data("column", { stacked: "percent" }).message, undefined);
  assert.match(data("line", { aggregate: true }, { ...cells, A3: "甲" }).message, /超出/);
  const snapshot = { categories: ["甲"], series: [{ name: "收入", values: [1] }] };
  assert.ok(validChartSnapshot(snapshot));
  assert.ok(!validChartSnapshot({ ...snapshot, refs: {} }));
  assert.ok(!validChartSnapshot({ ...snapshot, series: [{ ...snapshot.series[0], unknown: 1 }] }));
});

test("使用固定轴端点，极大数、极小数和等值序列都有有限且有序的刻度", () => {
  for (const [min, max] of [[0, 0], [-1e308, 1e308], [0, Number.MIN_VALUE], [1e300, 1.000000000000001e300], [-5.5, -4], [0, 1.8e-9]]) {
    const ticks = chartTicks(min, max);
    assert.ok(ticks.length >= 2 && ticks.length < 15);
    assert.ok(ticks.every((n, i) => Number.isFinite(n) && (i === 0 || n > ticks[i - 1])));
    assert.ok(ticks.every((n) => Number.isFinite(chartFraction(n, ticks))));
  }
  const ticks = chartTicks(0, 800, { yMin: 38.5, yMax: 87 });
  assert.equal(ticks[0], 38.5);
  assert.equal(ticks.at(-1), 87);
  assert.equal(chartFraction(200, ticks), 1);
  assert.equal(chartFraction(-20, ticks), 0);
});

test("散点以有效配对数据定界，日期范围和气泡半径均有余量", () => {
  const series = [
    { values: [45658, 0, 45665, null, 1e9] },
    { values: [68, null, 135, -999, 3500] },
    { values: [0.1, null, 0.2, 500, null] },
  ];
  const { x, y, largest } = pointDomain(series, true);
  assert.deepEqual(x, [45658, 45665]);
  assert.deepEqual(y, [68, 135]);
  assert.equal(largest, 0.2);
  assert.deepEqual(pointDomain(series, false).y, [68, 135, 3500, 0.1, 0.2]);
  const ticks = pointTicks(x, {}, 0.08, true);
  assert.ok(ticks[0] < x[0] && ticks.at(-1) > x[1] && ticks.at(-1) - ticks[0] < 18);
  assert.ok(chartFraction(x[1], ticks) - chartFraction(x[0], ticks) > 0.4);
  const single = pointTicks([45658], {}, 0.1, true);
  assert.ok(single[0] >= 45656 && single.at(-1) <= 45660);
  assert.equal(pointTicks(y, { yMin: 10 })[0], 10);
  assert.ok(!chartTicks(0, 135, { yMin: 20 }).includes(25));
});

test("正值负值、组合图左右轴与不同绘制类型的堆叠独立计算", () => {
  const series = [
    { type: "column", values: [3, -6] }, { type: "column", values: [-1, -4] },
    { type: "column", axis: "right", values: [200, 120] }, { type: "line", values: [1000, 100] },
    { type: "area", values: [8, 8] },
  ];
  const layers = chartStacks(series, (s) => s.type, "percent");
  assert.deepEqual(layers.get(series[0]).map((pt) => pt.end), [0.75, -0.6]);
  assert.deepEqual(layers.get(series[1]).map((pt) => pt.end), [-0.25, -1]);
  assert.equal(layers.get(series[2])[0].end, 1);
  assert.equal(layers.has(series[3]), false);
  assert.equal(layers.get(series[4])[0].end, 1);
});

test("数值类别按真实距离放置，默认仍按原表等距显示，乱序、反向、断续与分类汇总都不丢坐标", async () => {
  const { numericCategories } = await import("../src/shared/chartScale.js");
  const s = sheet();
  const cells = { A1: "里程", B1: "速度", A2: 10, B2: 11, A3: 1, B3: 21, A4: 2, B4: 31, A5: 21, B5: 41, A6: 2, B6: 51 };
  const chart = { type: "line", range: "A1:B6", options: { headerRow: true, categoryColumn: true } };
  const raw = chartData(chart, s, cells);
  assert.equal(numericCategories(chart, raw), null);
  chart.options.labelAsText = false;
  const data = chartData(chart, s, cells, new Set([4]));
  assert.deepEqual(data.categoryNumbers, [10, 1, 2, 2]);
  assert.equal(data.categoryRef, null);
  const scale = numericCategories(chart, data);
  assert.deepEqual(scale.order, [1, 2, 3, 0]);
  assert.ok(Math.abs((scale.positions[3] - scale.positions[2]) / (scale.positions[1] - scale.positions[0]) - 8) < 1e-8);
  assert.equal(scale.positions[1], scale.positions[2]);
  assert.equal(scale.nearest(scale.positions[3] - 0.02), 3);
  assert.deepEqual(raw.categories, ["10", "1", "2", "21", "2"]);
  assert.deepEqual(raw.series[0].values, [11, 21, 31, 41, 51]);
  chart.options.reverse = true;
  const reversed = numericCategories(chart, data);
  assert.deepEqual(reversed.order, [0, 2, 3, 1]);
  assert.equal(reversed.nearest(0), 0);
  assert.ok(reversed.positions[0] < reversed.positions[1]);
  chart.options.aggregate = true;
  chart.options.reverse = false;
  const aggregate = chartData(chart, s, cells);
  assert.deepEqual(aggregate.categoryNumbers, [10, 1, 2, 21]);
  const grouped = numericCategories(chart, aggregate);
  assert.deepEqual(grouped.order.map((i) => aggregate.series[0].values[i]), [21, 82, 11, 41]);
  const mixed = chartData(chart, s, { ...cells, A2: "终点" });
  assert.equal(numericCategories(chart, mixed), null);
  chart.type = "column";
  const bars = numericCategories(chart, data);
  assert.ok(bars.band > 0 && bars.positions[1] < bars.positions[2]);
  assert.ok(bars.positions.every((p) => p >= bars.band / 2 && p <= 1 - bars.band / 2));
  const huge = numericCategories(chart, { categoryNumbers: [-1e308, 0, 1e308] });
  assert.ok(huge.positions.every(Number.isFinite));
  assert.ok(huge.ticks.every(Number.isFinite));
  const one = numericCategories(chart, { categoryNumbers: [2, 2] });
  assert.ok(one.positions[0] < one.positions[1] && one.positions[0] >= 0 && one.positions[1] <= 1);
});

test("汇总图表按源工作表 ID 取值，源表增删移动自动调整，宿主页操作不移动字段", () => {
  const source = newSheet("实际明细", "s"), report = newSheet("报表", "r");
  const doc = { sheets: [report, source] };
  report.cells = { A1: "不应使用", B1: "报表", A2: "甲", B2: 999 };
  source.cells = { A1: "区域", B1: "营业额", A2: "北区", B2: 50, A3: "南区", B3: 30, C5: "实收" };
  const panels = () => report.charts[0];
  const input = { id: "summary", type: "column", sourceSheet: "s", range: "A1:B3", options: {
    headerRow: true, categoryColumn: true, fields: { "col:1": { nameRef: "C5", color: "#552222" } },
  } };
  const op = (type, data = {}, sheet = source) => applyOp(doc, { type, sheet: sheet.id, ...data });
  assert.throws(() => op("chart", { action: "add", item: { ...input, sourceSheet: "missing" } }, report), /工作表/);
  op("chart", { action: "add", item: input }, report);
  const read = () => chartData(panels(), source, source.cells);
  assert.deepEqual(read().categories, ["北区", "南区"]);
  assert.deepEqual(read().series[0].values, [50, 30]);
  assert.equal(chartData(panels(), report, report.cells).series.length, 0);
  op("insertCols", { index: 0 }, report);
  op("moveDimension", { axis: "row", from: 0, count: 1, to: 4 }, report);
  assert.equal(panels().range, "A1:B3");
  op("insertRows", { index: 1 });
  assert.equal(panels().range, "A1:B4");
  op("deleteRows", { index: 1 });
  op("insertCols", { index: 0 });
  assert.equal(panels().range, "B1:C3");
  assert.equal(panels().options.fields["col:2"].nameRef, "D5");
  op("moveDimension", { axis: "col", from: 0, count: 1, to: 4 });
  assert.equal(panels().range, "A1:B3");
  assert.deepEqual(read().series[0].values, [50, 30]);
  assert.equal(read().series[0].name, "实收");
  op("renameSheet", { name: "门店流水" });
  assert.equal(panels().sourceSheet, "s");
  assert.deepEqual(read().categories, ["北区", "南区"]);
  op("duplicateSheet", { id: "r2", name: "分店报表" }, report);
  assert.equal(doc.sheets.find((s) => s.id === "r2").charts[0].sourceSheet, "s");
  op("deleteSheet");
  assert.equal(panels().range, "");
  assert.equal(panels().sourceSheet, undefined);
  assert.match(chartData(panels(), report, report.cells).message, /已删除/);
  op("chart", { action: "update", item: { id: "summary", range: "A1:C5", sourceSheet: report.id } }, report);
  assert.equal(panels().sourceSheet, undefined);
});

test("换来源按有值的矩形推荐区域，排除空白标题并保留零、布尔值", () => {
  assert.equal(chartSourceRange({ A1: null, B2: "", F10: false, E9: 0, G12: "到店", A999: "" }), "E9:G12");
  assert.equal(chartSourceRange({ A1: null, B3: "" }), "");
  assert.equal(chartSourceRange({ E14: 0 }), "E14");
});
