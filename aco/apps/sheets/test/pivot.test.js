import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyOp, newSheet } from "../src/shared/model.js";
import { AGGS, calculationPlan, computePivot, pivotDetail, pivotFilterOptions, pivotValueAt } from "../src/shared/pivot.js";
import { pivotLabels } from "../src/shared/pivotLabels.js";
import { clearPivotGroup, groupInterval, withPivotGroup } from "../src/shared/pivotGroups.js";
import { serialFromParts } from "../src/shared/format.js";
import { evaluateWorkbook, refName } from "../src/shared/formula.js";

function sales() {
  const src = newSheet("销售", "input"), report = newSheet("汇总", "output");
  const doc = { sheets: [src, report] };
  src.cells = {
    B1: "区域", C1: "订单数", D1: "金额", B2: "华北", C2: 3, D2: 900,
    B3: "华东", C3: 2, D3: 1500, B4: "华北", C4: 4, D4: 400,
  };
  const config = {
    source: { sheet: src.id, range: "B1:D4" }, rows: [1], cols: [], values: [{ col: 3, agg: "sum" }],
    filters: { 1: [] }, conds: { 2: { op: "gt", a: 0 } }, fieldOpts: { 1: { sort: { by: "label", order: "asc" } } },
  };
  const refresh = (pivot, sheet = report.id, id) => applyOp(doc, { type: "pivot", sheet, id, pivot });
  const edit = (type, index, count = 1) => applyOp(doc, { type, sheet: src.id, index, count });
  return { doc, src, report, config, refresh, edit };
}

test("新透视表按创建时的语言写入提示、字段和指标，刷新保留自定义标题和源文字", () => {
  const { src, config } = sales();
  const name = "金额 $& {0}";
  src.cells.D1 = name;
  delete src.cells.B1;
  for (const locale of ["zh", "en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv"]) {
    const dict = locale === "zh" ? {} : JSON.parse(readFileSync(new URL(`../src/shared/locales/${locale}.json`, import.meta.url)));
    const ui = (s) => dict[s] ?? s;
    const labels = pivotLabels(locale);
    const cells = (patch) => computePivot({ ...config, locale, ...patch }, src, src.cells).cells;
    assert.equal(cells({ rows: [], values: [] }).A1, labels.hint);
    assert.ok(cells({ values: [] }).A1.includes(ui("值")), locale);
    assert.equal(labels.blank, ui("（空白）"));
    assert.equal(labels.value, ui("值"));
    for (const [agg, title] of Object.entries(AGGS)) {
      const out = cells({ values: [{ col: 3, agg }] });
      assert.equal(out.A1, ui("列{0}").replace("{0}", 1));
      assert.ok(out.B1.includes(ui(title)) && out.B1.includes(name), out.B1);
      assert.equal(out.A4, ui("总计"));
    }
    const own = cells({ values: [{ col: 3, name: "Total {0}" }], display: { totalLabel: "我的统计" } });
    assert.equal(own.B1, "Total {0}");
    assert.equal(own.A4, "我的统计");
  }
  assert.equal(computePivot(config, src, src.cells).cells.B1, "求和项:" + name);
  assert.equal(pivotLabels("__proto__"), pivotLabels("zh"));
});

test("本地化空白值、日期组和行列小计与筛选、取数共用同一标签", () => {
  const { doc, src, report, config, refresh } = sales();
  delete src.cells.B1;
  delete src.cells.B2;
  const p = { ...config, locale: "en" };
  refresh(p);
  assert.equal(report.cells.A4, "(Blanks)");
  src.cells.G1 = '=GETPIVOTDATA("金额",汇总!A1,"Column 1","")';
  assert.equal(evaluateWorkbook(doc.sheets).values.销售.G1, 900);
  assert.ok(pivotFilterOptions(p, src, src.cells, 1).items.some(([k]) => k === "(Blanks)"));
  refresh({ ...p, filters: { 1: ["(Blanks)"] } });
  assert.equal(report.cells.B4, 1900);
  src.cells.B2 = src.cells.B3 = src.cells.B4 = serialFromParts(2026, 2, 5);
  for (const col of [false, true]) {
    refresh({ ...p, rows: col ? [] : [1, 2], cols: col ? [1, 2] : [],
      fieldOpts: { 1: { date: "quarter" } }, display: { subtotal: !col, colSubtotal: col } });
    assert.ok(Object.values(report.cells).includes("Q1 2026 total"));
    src.cells.G1 = '=GETPIVOTDATA("金额",汇总!A1,"Column 1","Q1 2026")';
    assert.equal(evaluateWorkbook(doc.sheets).values.销售.G1, 2800);
  }
});

test("透视表拒绝通过样式遮住生成值，普通格式、区域外附件和移除媒体仍然可用", () => {
  for (const separate of [true, false]) {
    const { doc, src, report, config, refresh } = sales();
    const sheet = separate ? report.id : src.id;
    const cell = separate ? "A1" : "E3";
    if (separate) refresh(config);
    else refresh({ ...config, at: cell }, sheet, "inline");
    const edit = (op) => applyOp(doc, { sheet, ...op });
    for (const patch of [{ files: [{ id: "f1" }] }, { img: "data:image/png;base64,AAAA" }]) {
      assert.throws(() => edit({ type: "setStyle", range: cell, patch }), /数据透视表/);
      assert.throws(() => edit({ type: "setCells", cells: {}, styles: { [cell]: patch } }), /数据透视表/);
      if (!separate) edit({ type: "setCells", styles: { Z1: patch, [cell]: { b: true } } });
    }
    edit({ type: "setStyle", range: cell, patch: { i: true, img: null, files: null } });
    assert.ok(doc.sheets.find((s) => s.id === sheet).styles[cell].i);
  }
});

test("普通分组保留原列明细，筛选与 GETPIVOTDATA 使用父字段名，插列后仍指向原数据", () => {
  const { doc, src, report, config, refresh, edit } = sales();
  src.cells.B2 = src.cells.B4 = "华北,直营;一组";
  const groups = [{ name: "国内", items: ["华北,直营;一组", "华东"] }];
  const p = withPivotGroup({ ...config, display: { subtotal: true } }, 1, { name: "市场", groups });
  assert.deepEqual(p.rows, [-1, 1]);
  assert.deepEqual(config.rows, [1]);
  refresh(p);
  assert.equal(report.cells.A1, "市场");
  assert.equal(report.cells.B1, "区域");
  assert.equal(report.cells.A2, "国内");
  assert.equal(report.cells.A4, "国内 汇总");
  assert.equal(report.cells.C4, 2800);
  src.cells.G1 = '=GETPIVOTDATA("金额",汇总!A1,"市场","国内")';
  src.cells.G2 = '=GETPIVOTDATA("金额",汇总!A1,"市场","国内","区域","华东")';
  const v = evaluateWorkbook(doc.sheets).values.销售;
  assert.equal(v.G1, 2800);
  assert.equal(v.G2, 1500);
  assert.deepEqual(pivotFilterOptions(p, src, src.cells, -1).items, [["国内", 3]]);
  assert.deepEqual(pivotFilterOptions(p, src, src.cells, -1, false).items, [["华北,直营;一组", 2], ["华东", 1]]);
  const limited = { ...p, filters: { "-1": ["国内"] } };
  assert.equal(computePivot(limited, src, src.cells).cells.A2, "总计");
  const renamed = withPivotGroup(limited, -1, { name: "市场", groups: [{ ...groups[0], name: "大中华区", id: "group_0" }] });
  assert.deepEqual(renamed.filters[-1], ["大中华区"]);
  assert.equal(computePivot(renamed, src, src.cells).cells.A2, "总计");
  assert.deepEqual(clearPivotGroup(limited, -1).rows, [1]);
  assert.deepEqual(clearPivotGroup(limited, -1).filters, {});
  edit("insertCols", 1);
  assert.deepEqual(report.pivot.rows, [-1, 2]);
  assert.equal(report.pivot.fieldOpts[-1].sourceCol, 2);
  refresh();
  assert.equal(report.cells.A2, "国内");
  assert.equal(report.cells.C4, 2800);
});

test("同一日期源列可以分别按年、月分组，取消时只还原相应分组", () => {
  const { src, config } = sales();
  Object.assign(src.cells, { C1: "日期", C2: serialFromParts(2025, 3, 1), C3: serialFromParts(2026, 1, 1), C4: serialFromParts(2026, 3, 1) });
  const yearly = withPivotGroup({ ...config, rows: [2] }, 2, { name: "年份", date: "year" });
  const p = withPivotGroup({ ...yearly, cols: [2] }, 2, { name: "月份", date: "month" });
  assert.deepEqual(p.rows, [-1]);
  assert.deepEqual(p.cols, [-2]);
  const result = computePivot(p, src, src.cells).cells;
  assert.equal(result.A2, "年份");
  assert.equal(result.B1, "1月");
  assert.equal(result.C1, "3月");
  assert.equal(result.A3, "2025年");
  assert.equal(result.C3, 900);
  assert.equal(result.C4, 400);
  const removed = clearPivotGroup(p, -2);
  assert.deepEqual(removed.rows, [-1]);
  assert.deepEqual(removed.cols, [2]);
  assert.equal(removed.fieldOpts[-2], undefined);
  const changed = withPivotGroup({ ...p, filters: { "-1": ["2025年"] } }, -1, { name: "季度", date: "quarter" });
  assert.deepEqual(changed.filters[-1], []);
});

test("数值区间包含左端、排除右端，校验分组冲突且拒绝无效字段和步长", () => {
  const { src, config } = sales();
  const num = { start: -0.2, end: 0.35, step: 0.1 };
  assert.deepEqual([-0.3, -0.2, 0, 0.3, 0.35, 1].map((v) => groupInterval(v, num, true).label),
    ["<-0.2", "-0.2--0.1", "0-0.1", "0.3-0.35", "≥0.35", "≥0.35"]);
  const p = withPivotGroup({ ...config, rows: [2] }, 2, { name: "档位", num: { start: 2, step: 2, end: 4 } });
  const run = (changes) => computePivot({ ...p, fieldOpts: { "-1": { name: "档位", sourceCol: 2, ...changes } } }, src, src.cells);
  assert.equal(computePivot(p, src, src.cells).cells.B2, 2400);
  assert.throws(() => run({ num: { start: 0, step: 0 } }), /步长/);
  assert.throws(() => run({ num: { start: 2, step: 2, end: 1 } }), /终点/);
  assert.throws(() => run({ groups: [{ name: "甲", items: ["1"] }, { name: "乙", items: ["1"] }] }), /一个分组/);
  assert.throws(() => run({ sourceCol: -1, num }), /超出/);
  assert.throws(() => run({ date: "year", num }), /一种/);
});

test("更换数据源时复核标题，缺失原表时仍能保留普通单元格，转换不能绕过保护", () => {
  const { doc, src, report, config, refresh } = sales();
  refresh({ ...config, at: "D4" }, report.id, "p");
  const prior = structuredClone(report);
  const op = { type: "pivot", id: "p", sheet: report.id, pivot: config, expectedHeaders: ["区域", "订单数", "金额"] };
  src.cells.D1 = "支出";
  assert.throws(() => applyOp(doc, op), /标题已变化/);
  assert.deepEqual(report, prior);
  applyOp(doc, { type: "deleteSheet", sheet: src.id });
  report.protected.push({ id: "a", range: "E5", owner: "用户甲" });
  const detach = { ...op, pivot: null, keepValues: true };
  assert.throws(() => applyOp(doc, detach, { visitor: { kind: "user", label: "用户乙", id: "b" } }), /已被保护/);
  assert.deepEqual(report.pivots, prior.pivots);
  applyOp(doc, detach);
  assert.deepEqual(report.cells, prior.cells);
  assert.deepEqual(report.styles, prior.styles);
  assert.deepEqual(report.pivots, []);
  applyOp(doc, { type: "setCells", sheet: report.id, cells: { D4: "来源地区" } });
  assert.equal(report.cells.D4, "来源地区");
});

test("源数据增删行列后，专用表和现有工作表中的透视字段、筛选和结果锚点同步移动", () => {
  const { src, report, config, refresh, edit } = sales();
  refresh(config);
  refresh({ ...config, at: "G2" }, src.id, "p");
  const check = (anchor, total) => {
    refresh();
    refresh(undefined, src.id, "p");
    assert.equal(report.cells.B1, "求和项:金额");
    assert.equal(report.cells.B4, 2800);
    assert.equal(src.pivots[0].at, anchor);
    assert.equal(src.cells[total], 2800);
  };
  check("G2", "H5");
  edit("insertCols", 2);
  assert.equal(report.pivot.source.range, "B1:E4");
  assert.equal(report.pivot.values[0].col, 4);
  assert.deepEqual(Object.keys(report.pivot.conds), ["3"]);
  check("H2", "I5");
  edit("insertCols", 0);
  assert.deepEqual(report.pivot.rows, [2]);
  assert.deepEqual(Object.keys(report.pivot.filters), ["2"]);
  assert.deepEqual(Object.keys(report.pivot.fieldOpts), ["2"]);
  edit("insertRows", 0, 2);
  assert.equal(report.pivot.source.range, "C3:F6");
  check("I4", "J7");
  edit("deleteCols", 3);
  edit("deleteCols", 0);
  edit("deleteRows", 0, 2);
  check("G2", "H5");
});

test("删除标题行、在用的列或拆开透视表时必须原子拒绝，公式和配置不变", () => {
  const { doc, src, config, refresh, edit } = sales();
  refresh({ ...config, at: "G2" }, src.id, "p");
  refresh({ ...config, source: { sheet: src.id, range: "B1:E5" }, calc: [{ name: "成本", formula: "'支出' * 2" }] });
  src.cells.E1 = "支出";
  const initial = structuredClone(doc);
  for (const [type, index] of [["deleteRows", 0], ["deleteCols", 1], ["deleteCols", 2], ["deleteCols", 3],
    ["deleteCols", 4], ["deleteRows", 1], ["insertRows", 3], ["insertCols", 7], ["deleteCols", 6]]) {
    assert.throws(() => edit(type, index), /透视表/);
    assert.deepEqual(doc, initial);
  }
});

test("透视表扩展前检查已有内容、权限、合并区域和其他透视表，保留旧值", () => {
  const { doc, src, report, config, refresh } = sales();
  refresh({ ...config, at: "F1" }, report.id, "p");
  Object.assign(src.cells, { B5: "东北", C5: 1, D5: 1000 });
  const next = { ...config, source: { sheet: src.id, range: "B1:D5" } };
  const attempt = () => refresh(next, report.id, "p");
  for (const field of ["cells", "styles", "comments"]) {
    report[field].G5 = field === "cells" ? "说明" : {};
    const initial = structuredClone(doc);
    assert.throws(attempt, /G5/);
    assert.deepEqual(doc, initial);
    delete report[field].G5;
  }
  report.merges = ["F5:G5"];
  assert.throws(attempt, /合并/);
  report.merges = [];
  report.protected = [{ range: "G5", owner: "同事", id: "lock" }];
  assert.throws(() => applyOp(doc, { type: "pivot", sheet: report.id, id: "p", pivot: next }, { visitor: null }), /保护/);
  report.protected = [];
  refresh({ ...config, at: "G5", values: [] }, report.id, "q");
  assert.throws(attempt, /此处已有/);
  refresh(null, report.id, "q");
  assert.equal(report.cells.G4, 2800);
  attempt();
  assert.equal(report.cells.G5, 3800);
  assert.throws(() => refresh({ ...config, at: "B1" }, src.id, "overlap"), /源数据重叠/);
  assert.equal(src.cells.B1, "区域");
});

test("透视表处理稀疏大范围、等号标签和结果边界", () => {
  const { src, config } = sales();
  src.rows = 100000;
  src.cols = 1000;
  src.cells.B100000 = "=2+2";
  src.cells.C100000 = 1;
  src.cells.D100000 = 1000;
  const pv = { ...config, source: { sheet: src.id, range: "A1:ALL100000" } };
  const out = computePivot(pv, src, src.cells);
  assert.equal(out.cells.B5, 3800);
  const label = Object.keys(out.cells).find((ref) => out.cells[ref] === "=2+2");
  assert.ok(label);
  const values = evaluateWorkbook([{ ...newSheet("统计"), ...out }]).values["统计"];
  assert.equal(values[label], "=2+2");
  assert.throws(() => computePivot({ ...pv, at: "ALL1" }, src, src.cells), /超出/);
  assert.throws(() => computePivot({ ...pv, at: "B99999" }, src, src.cells), /超出/);
  assert.throws(() => computePivot({ ...pv, rows: [1000] }, src, src.cells), /超出/);
});

test("计算字段使用超过 26 列时，结果格与输入格互不干扰", () => {
  const src = newSheet("周报", "source");
  let formula = "";
  for (let i = 0; i < 28; i++) {
    const label = "分类" + (i + 1);
    src.cells[refName(i, 0)] = label;
    src.cells[refName(i, 1)] = i + 1;
    formula += (i ? "+" : "") + "'" + label + "'";
  }
  const out = computePivot({
    source: { sheet: src.id, range: "A1:AB2" }, values: [{ col: "calc:总数" }], calc: [{ name: "总数", formula }],
  }, src, src.cells);
  assert.equal(out.cells.B2, 406);
});

test("按值排序时父级总数相同也要连续显示，每个父级只累计一次", () => {
  const s = newSheet("区域订单", "orders");
  s.cells = {
    A1: "区域", B1: "门店", C1: "数量",
    A2: "A", B2: "甲店", C2: 2, A3: "B", B3: "乙店", C3: 3,
    A4: "A", B4: "乙店", C4: 2, A5: "B", B5: "甲店", C5: 1,
  };
  const pivot = {
    source: { sheet: s.id, range: "A1:C5" }, rows: [0, 1], cols: [],
    values: [{ col: 2, agg: "sum", show: "total" }, { col: 2, agg: "avg" }],
    fieldOpts: { 0: { sort: { by: "value", order: "desc" } } }, display: { subtotal: true },
  };
  const out = computePivot(pivot, s, s.cells);
  assert.equal(out.rows, 8);
  assert.deepEqual([out.cells.C4, out.cells.C7, out.cells.C8], [0.5, 0.5, 1]);
  assert.deepEqual([out.cells.D4, out.cells.D7, out.cells.D8], [2, 2, 2]);
  assert.equal(out.cells.A4, out.cells.A2 + " 汇总");
  assert.equal(out.cells.A7, out.cells.A5 + " 汇总");
});

test("多层列字段按父级实际总值排序，行列和总计百分比使用各自的分母", () => {
  const s = newSheet("区域订单", "orders");
  s.cells = {
    A1: "区域", B1: "门店", C1: "数量", D1: "产品",
    A2: "A", B2: "1", C2: 2, D2: "红", A3: "B", B3: "2", C3: 3, D3: "红",
    A4: "A", B4: "2", C4: 2, D4: "蓝", A5: "B", B5: "1", C5: 7, D5: "红",
    A6: "B", B6: "1", C6: 1, D6: "蓝",
  };
  const pivot = {
    source: { sheet: s.id, range: "A1:D6" }, rows: [3], cols: [0, 1],
    fieldOpts: { 0: { sort: { by: "value", order: "desc" } } },
    values: ["none", "row", "col", "total"].map((show) => ({ col: 2, agg: "sum", show })),
  };
  const { cells } = computePivot(pivot, s, s.cells);
  assert.equal(cells.B1, "B / 1");
  assert.equal(cells.F1, "B / 2");
  const r = cells.A3 === "红" ? 3 : 4;
  assert.deepEqual(["B", "C", "D", "E"].map((col) => cells[col + r]), [7, 7 / 12, 7 / 8, 7 / 15]);
  assert.deepEqual([cells.B5, cells.C5, cells.D5, cells.E5], [8, 8 / 15, 1, 8 / 15]);
  assert.deepEqual([cells.R5, cells.S5, cells.T5, cells.U5], [15, 1, 1, 1]);
});

function crossReport() {
  const src = newSheet("销售", "src");
  src.cells = {
    A1: "区域", B1: "门店", C1: "年份", D1: "季度", E1: "金额",
    A2: "东", B2: "甲", C2: "去年", D2: "Q1", E2: 4,
    A3: "东", B3: "乙", C3: "去年", D3: "Q1", E3: 6,
    A4: "东", B4: "甲", C4: "去年", D4: "Q2", E4: 2,
    A5: "西", B5: "丙", C5: "去年", D5: "Q1", E5: 8,
    A6: "东", B6: "甲", C6: "去年", D6: "Q1", E6: 10,
    A7: "东", B7: "甲", C7: "去年", D7: "Q1", E7: 999,
  };
  const cfg = {
    source: { sheet: src.id, range: "A1:E7" }, rows: [0, 1], cols: [2, 3],
    conds: { 4: { op: "lt", a: 100 } },
    fieldOpts: { 1: { sort: { by: "value", order: "desc" } } },
    values: [{ col: 4, agg: "sum" }],
  };
  return { src, cfg };
}

test("中位数、父行父列占比和指数按筛选后的明细计算，隐藏总计不改变分母", () => {
  const { src, cfg } = crossReport();
  const values = ["none", "parentRow", "parentCol", "index"].map((show) => ({ col: 4, agg: "sum", show }));
  values.push({ col: 4, agg: "median" }, { col: 4, agg: "median", show: "parentRow" });
  const run = (display) => computePivot({ ...cfg, values, display }, src, src.cells);
  for (const display of [{}, { rowTotal: false, colTotal: false }]) {
    const { cells, styles } = run(display);
    assert.deepEqual([cells.A3, cells.B3], ["东", "甲"]);
    assert.deepEqual([cells.C3, cells.D3, cells.E3, cells.F3, cells.G3, cells.H3],
      [14, 14 / 20, 14 / 16, 14 * 30 / (16 * 28), 7, 7 / 6]);
    assert.deepEqual([styles.D3.nf, styles.E3.nf, styles.F3.nf], ["0.00%", "0.00%", "0.00"]);
  }
  const { cells } = run({ subtotal: true });
  assert.deepEqual([cells.C5, cells.D5, cells.E5, cells.F5, cells.G5], [20, 20 / 28, 20 / 22, 20 * 30 / (22 * 28), 6]);
  assert.deepEqual([cells.O8, cells.P8, cells.Q8, cells.R8, cells.S8], [30, 1, 1, 1, 6]);
  src.cells.E3 = -14;
  assert.equal(run({}).cells.D3, undefined);
  src.cells.E3 = "缺货";
  cfg.conds = {};
  cfg.filters = { 4: ["999"] };
  assert.equal(run({}).cells.G4, undefined);
});

test("多层列标题和行列交叉小计可按字段取值，重复标签和含分隔符的标签不改变定位", () => {
  const { src, cfg } = crossReport();
  src.cells.D5 = "零售 / 批发";
  const sheet = newSheet("摘要");
  const refresh = (autoFit) => applyOp({ sheets: [src, sheet] }, { type: "pivot", sheet: sheet.id, id: "p",
    pivot: { ...cfg, display: { stacked: true, autoFit }, values: [{ col: 4, name: "季度与门店销售金额" }] } });
  sheet.colWidths = { 2: 60, 11: 144 };
  refresh(false);
  assert.equal(sheet.colWidths[2], 60);
  refresh(true);
  assert.ok(sheet.colWidths[2] > 120);
  assert.equal(sheet.colWidths[11], 144);
  for (const repeatCols of [false, true]) {
    const pivot = { ...cfg, at: "B2", values: [...cfg.values, { col: 4, agg: "median", name: "中位" }],
      display: { subtotal: true, colSubtotal: true, stacked: true, repeatCols } };
    const out = computePivot(pivot, src, src.cells);
    const { cells } = out;
    assert.equal(cells.D2, "去年");
    assert.equal(cells.E2, repeatCols ? "去年" : undefined);
    assert.equal(cells.J2, "去年 汇总");
    assert.deepEqual([cells.J7, cells.K7, cells.J10, cells.K10, cells.M10], [22, 5, 30, 6, 6]);
    const summary = { ...newSheet("汇总"), pivot, ...out };
    const result = evaluateWorkbook([src, summary, { name: "报告", cells: {
      A1: '=GETPIVOTDATA("中位",汇总!B2,"年份","去年","区域","东")',
      A2: '=GETPIVOTDATA("金额",汇总!B2,"年份","去年","季度","零售 / 批发")',
      A3: '=GETPIVOTDATA("金额",汇总!B2,"区域","东","门店","甲")',
      A4: '=GETPIVOTDATA("金额",汇总!B2)',
    } }]).values["报告"];
    assert.deepEqual([result.A1, result.A2, result.A3, result.A4], [5, 8, 16, 30]);
  }
});

test("计算字段先按组求和或自定义聚合，支持转义撇号和公式内的引号文字", () => {
  const { src, config } = sales();
  src.cells.D1 = "A'价";
  const calc = [
    { name: "客单价", mode: "sum", formula: "='A''价'/'订单数'" },
    { name: "平均金额", mode: "custom", formula: "=AVERAGE('A''价')" },
    { name: "记录", mode: "custom", formula: `=IF("'文字'"="A1",0,COUNT('A''价'))` },
  ];
  const values = calc.map((c) => ({ col: "calc:" + c.name }));
  const out = computePivot({ ...config, calc, values }, src, src.cells);
  assert.deepEqual([out.cells.B2, out.cells.C2, out.cells.D2], [1300 / 7, 650, 2]);
  assert.deepEqual([out.cells.B4, out.cells.C4, out.cells.D4], [2800 / 9, 2800 / 3, 3]);
});

test("拒绝无效字段、单元格、易变或跨表函数，空白结果不覆盖旧透视表", () => {
  const { src, config, report, refresh } = sales();
  const fields = [{ name: "金额", col: 3 }];
  for (const [formula, message] of [
    ["=SUM(A1)", /单元格/], ["='金额'+'不存在'", /找不到/], ["='金额", /引号/],
    ["=RAND()+'金额'", /RAND/], ["=TODAY()", /TODAY/], ["=IMPORTRANGE(1,2)", /IMPORTRANGE/],
    ["=VLOOKUP(1,2,3)", /VLOOKUP/], ["=AVERAGE()", /参数/], ["='金额'/", /括号/],
  ]) assert.throws(() => calculationPlan({ formula }, fields), message);
  assert.throws(() => calculationPlan({ formula: "='金额'" }, fields.concat(fields)), /重复/);
  refresh(config);
  const before = structuredClone(report);
  assert.throws(() => refresh({ ...config,
    calc: [{ name: "试算", formula: "='不存在'+1" }], values: [{ col: "calc:试算" }],
  }), /找不到/);
  assert.deepEqual(report, before);
  assert.equal(src.cells.D2, 900);
});

test("日期起止按自然日处理，快速筛选和结果都使用分组后的标签", () => {
  const { src, config } = sales();
  const day = serialFromParts(2026, 4, 30);
  Object.assign(src.cells, { C1: "日期", C2: day - 1, C3: day + 0.99999, C4: day + 1 });
  src.styles.C2 = { nf: "yyyy/mm/dd hh:mm" };
  const report = { ...config, filters: { 2: [] }, fieldOpts: { 2: { date: "yearMonth" } }, conds: {} };
  const total = (cond, filters = {}) => {
    const out = computePivot({ ...report, filters, conds: { 2: cond } }, src, src.cells);
    return out.cells["B" + out.rows];
  };
  const period = { op: "between", a: "2026-04-29", b: "2026-04-30", date: true };
  assert.equal(total(period), 2400);
  assert.equal(total({ ...period, op: "notBetween" }), 400);
  assert.equal(total({ ...period, op: "gt", a: "2026-04-30" }), 400);
  assert.equal(total({ ...period, op: "eq", a: "2026-04-30" }), 1500);
  assert.deepEqual(pivotFilterOptions(report, src, src.cells, 2).items, [["2026年4月", 2], ["2026年5月", 1]]);
  assert.equal(total(null, { 2: ["2026年4月"] }), 400);
  assert.deepEqual(pivotFilterOptions({ ...report, filters: { 1: ["华北"] } }, src, src.cells, 2),
    { items: [["2026年4月", 1]], unavailable: ["2026年5月"] });
});

test("透视表按行排列多个值，标题、汇总位置、公式与明细一起切换", () => {
  const { doc, report, config, refresh } = sales();
  const pivot = { ...config, at: "B3", values: [{ col: 3, agg: "sum", name: "收入" }, { col: 2, agg: "sum", name: "次数" }],
    display: { valuesOnRows: true } };
  refresh(pivot);
  assert.equal(report.pivot.out, "B3:D9");
  assert.deepEqual([report.cells.B3, report.cells.C3, report.cells.C4, report.cells.C5], ["区域", "值", "收入", "次数"]);
  assert.deepEqual([report.cells.B6, report.cells.D6, report.cells.D7, report.cells.B8, report.cells.D8, report.cells.D9],
    ["华东", 1500, 2, "总计", 2800, 9]);
  assert.equal(report.cells.B5, undefined);
  assert.equal(pivotValueAt(report, 2, 3), undefined);
  assert.equal(pivotValueAt(report, 3, 3), report.pivot);
  const source = doc.sheets[0];
  assert.deepEqual(pivotDetail(report, report.pivot, source, source.cells, "D5").rows, [1, 3]);
  const formulas = newSheet("取数");
  formulas.cells = { A1: '=GETPIVOTDATA("次数",汇总!B3,"区域","华北")', A2: '=GETPIVOTDATA("收入",汇总!B3)' };
  doc.sheets.push(formulas);
  assert.deepEqual({ ...evaluateWorkbook(doc.sheets).values.取数 }, { A1: 7, A2: 2800 });
  refresh({ ...pivot, display: { valuesOnRows: false } });
  assert.equal(report.pivot.out, "B3:D6");
  assert.equal(report.cells.D9, undefined);
  assert.deepEqual({ ...evaluateWorkbook(doc.sheets).values.取数 }, { A1: 7, A2: 2800 });
});

test("纵向指标在交叉表、无行维度和小计中按名称取数，关闭总计不会误读末行", () => {
  const { doc, src, report, config, refresh } = sales();
  Object.assign(src.cells, { E1: "季度", E2: "Q1", E3: "Q2", E4: "Q2" });
  const values = [{ col: 3, agg: "sum", name: "收入" }, { col: 2, agg: "avg", name: "均值" }];
  const pivot = { ...config, source: { sheet: src.id, range: "B1:E4" }, cols: [4], values, display: { valuesOnRows: true } };
  const get = (...args) => {
    const sh = newSheet("取数");
    sh.cells.A1 = "=GETPIVOTDATA(" + JSON.stringify(args[0]) + ",汇总!A1" + args.slice(1).map((v) => "," + JSON.stringify(v)).join("") + ")";
    return evaluateWorkbook([...doc.sheets, sh]).values.取数.A1;
  };
  refresh(pivot);
  assert.deepEqual([report.cells.C2, report.cells.D2, report.cells.E2], ["Q1", "Q2", "总计"]);
  assert.equal(get("均值", "区域", "华北", "季度", "Q2"), 4);
  assert.equal(get("收入", "季度", "Q2"), 1900);
  assert.equal(get("收入", "区域", "华北"), 1300);
  refresh({ ...pivot, rows: [], display: { valuesOnRows: true, colTotal: false } });
  assert.equal(get("均值", "季度", "Q2"), 3);
  assert.equal(get("收入"), "#REF!");
  refresh({ ...pivot, rows: [1, 4], cols: [], display: { valuesOnRows: true, subtotal: true, rowTotal: false } });
  assert.equal(get("均值", "区域", "华北"), 3.5);
  assert.equal(get("收入"), "#REF!");
});
