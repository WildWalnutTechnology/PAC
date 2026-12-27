import { test } from "node:test";
import assert from "node:assert/strict";
import { captureHistory, matchesHistory } from "../src/shared/history.js";
import { applyOp, newSheet } from "../src/shared/model.js";
import { evaluateWorkbook } from "../src/shared/formula.js";

const book = () => ({ title: "项目", sheets: [newSheet("进度", "one"), newSheet("统计", "two")] });
function apply(doc, ops) {
  const next = structuredClone(doc);
  for (const op of ops) applyOp(next, op);
  return next;
}

test("多张浮动图片转为单元格图片，逆序选择也能恢复图层，撤销不覆盖协作者其他编辑", () => {
  const before = book();
  const src = "data:image/png;base64,AAAA";
  const s = before.sheets[0];
  s.images = ["a", "b", "c", "d"].map((id, i) => ({ id, src, x: i * 120, y: 0, w: 100, h: 80 }));
  const ops = [
    { type: "image", sheet: "one", action: "remove", id: "c" },
    { type: "image", sheet: "one", action: "remove", id: "a" },
    { type: "setCells", sheet: "one", cells: { A1: null, C1: null }, styles: { A1: { img: src }, C1: { img: src } } },
    { type: "resize", sheet: "one", axis: "row", indices: [0], size: 88 },
  ];
  const next = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, next, ops, true);
  assert.deepEqual(undo.map((op) => op.type), ["image", "image", "resize", "setCells"]);
  assert.deepEqual(apply(next, undo), before);
  assert.deepEqual(apply(before, redo), next);
  next.sheets[0].cells.D4 = "保留";
  next.sheets[0].images[0].x = 189;
  assert.ok(matchesHistory(next, redo, constraints));
  const result = apply(next, undo);
  assert.equal(result.sheets[0].cells.D4, "保留");
  assert.equal(result.sheets[0].images[1].x, 189);
  for (const mutation of [
    (s) => { s.cells.A1 = "新内容"; }, (s) => { s.rowHeights[0] = 166; }, (s) => { delete s.styles.C1; },
  ]) {
    const changed = structuredClone(next);
    mutation(changed.sheets[0]);
    assert.equal(matchesHistory(changed, redo, constraints), false);
  }
});

test("撤销与重做只还原目标图表或图片，保留另一个对象、单元格和图层顺序", () => {
  const before = book();
  const chart = (id) => ({ id, title: id, type: "column", range: "A1:C4", x: 10, y: 20, w: 360, h: 260 });
  before.sheets[0].charts = [chart("sales"), chart("cost")];
  before.sheets[0].images = [{ id: "logo", x: 12, src: "a" }];
  const ops = [
    { type: "chart", sheet: "one", action: "remove", id: "sales" },
    { type: "image", sheet: "one", action: "update", item: { id: "logo", x: 55 } },
  ];
  const after = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, after, ops);
  after.sheets[0].cells.D3 = 90;
  after.sheets[0].charts[0].title = "协作者改过的标题";
  assert.ok(matchesHistory(after, redo, constraints));
  const restored = apply(after, undo);
  assert.deepEqual(restored.sheets[0].charts.map((v) => v.title), ["sales", "协作者改过的标题"]);
  assert.equal(restored.sheets[0].images[0].x, 12);
  assert.equal(restored.sheets[0].cells.D3, 90);
  assert.ok(matchesHistory(restored, undo, constraints));
  assert.deepEqual(apply(restored, redo), after);
  restored.sheets[0].charts[0].x++;
  assert.equal(matchesHistory(restored, undo, constraints), false);
});

test("复制含图表和图片的工作表，重放和后续对象编辑使用一致的 ID", () => {
  const before = book();
  before.sheets[0].charts = [{ id: "a", x: 2 }, { id: "b", x: 40 }];
  before.sheets[0].images = [{ id: "i", x: 15 }];
  const op = { type: "duplicateSheet", sheet: "one", id: "copy" };
  const local = apply(before, [op]), remote = apply(before, [op]);
  const { redo, constraints } = captureHistory(before, local, [op]);
  assert.ok(matchesHistory(remote, redo, constraints));
  const copy = local.sheets[1];
  assert.notEqual(copy.charts[0].id, before.sheets[0].charts[0].id);
  assert.notEqual(copy.images[0].id, before.sheets[0].images[0].id);
  applyOp(remote, { type: "chart", sheet: copy.id, action: "update", item: { id: copy.charts[1].id, x: 76 } });
  applyOp(remote, { type: "image", sheet: copy.id, action: "remove", id: copy.images[0].id });
  assert.deepEqual(remote.sheets[1].charts.map((v) => v.x), [2, 76]);
  assert.equal(remote.sheets[1].images.length, 0);
  assert.deepEqual(remote.sheets[0], before.sheets[0]);
  assert.throws(() => applyOp(remote, { ...op, id: "next", name: " 统计 " }), /已经有/);
});

test("离线重放标题、收藏和权限前分别核对，不用旧设置覆盖另一窗口", () => {
  const before = book();
  const changes = [{ type: "title", title: "一月进度" }, { type: "star", starred: true },
    { type: "settings", settings: { copy: "owner" } }];
  const after = apply(before, changes);
  const { undo, redo, constraints } = captureHistory(before, after, changes);
  assert.ok(matchesHistory(before, undo, constraints));
  assert.ok(matchesHistory(after, redo, constraints));
  for (const change of changes) assert.equal(matchesHistory(apply(before, [change]), undo, constraints), false);
  assert.equal(matchesHistory({ ...after, settings: { copy: "owner", export: "owner" } }, redo, constraints), false);
});

test("切换单选和更新值作为同一步撤销，只核对受影响内容", () => {
  const before = book();
  const options = [{ value: "设计" }, { value: "运营" }];
  const rule = { kind: "list", options, multiple: true };
  before.sheets[0].validations = [{ id: "r", range: "B2:B6", rule }];
  before.sheets[0].cells.B2 = "设计,运营";
  const ops = [{ type: "validation", sheet: "one", ids: ["r"], ranges: ["B2:B6"], action: "update", rule: { ...rule, multiple: false } },
    { type: "setCells", sheet: "one", cells: { B2: "设计" } }];
  const after = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, after, ops, true);
  assert.deepEqual(undo.map((v) => v.type), ["restoreRules", "setCells"]);
  after.sheets[0].cells.C2 = "协作者";
  assert.ok(matchesHistory(after, redo, constraints));
  const restored = apply(after, undo);
  assert.equal(restored.sheets[0].cells.C2, "协作者");
  assert.equal(restored.sheets[0].cells.B2, "设计,运营");
  assert.deepEqual(restored.sheets[0].validations, before.sheets[0].validations);
  after.sheets[0].cells.B2 = "运营";
  assert.equal(matchesHistory(after, redo, constraints), false);
});

test("撤销筛选视图只更改该视图，保留协作者写入的数据和其他视图", () => {
  const doc = book();
  const add = { type: "filterView", sheet: "one", action: "add", view: { id: "mine", name: "我的", range: "A1:C5", criteria: { 2: { values: ["待办"] } } } };
  const next = apply(doc, [add]);
  const { undo, redo, constraints } = captureHistory(doc, next, [add]);
  assert.equal(undo[0].type, "filterView");
  const remote = apply(next, [
    { type: "setCells", sheet: "one", cells: { A5: "远程" } },
    { ...add, view: { ...add.view, id: "other", name: "另一个" } },
  ]);
  assert.ok(matchesHistory(remote, redo, constraints));
  const undone = apply(remote, undo);
  assert.deepEqual(undone.sheets[0].filterViews.map((v) => v.id), ["other"]);
  assert.ok(matchesHistory(undone, undo, constraints));
  assert.deepEqual(apply(undone, redo), remote);
  const changed = apply(remote, [{ type: "filterView", sheet: "one", action: "update", view: { id: "mine", range: "A1:B4" } }]);
  assert.equal(matchesHistory(changed, redo, constraints), false);
  assert.deepEqual(changed.sheets[0].filterViews[0].criteria, {});
  assert.throws(() => apply(next, [add]), /已存在/);
  assert.throws(() => apply(doc, [{ ...add, view: { ...add.view, range: "A1:A100001" } }]), /超出/);
  assert.throws(() => apply(next, [{ type: "filterView", sheet: "one", action: "criteria", id: "mine", col: 6, criteria: { values: [] } }]), /范围内/);
  assert.throws(() => apply(next, [{ type: "filterView", sheet: "one", action: "criteria", id: "mine", col: 2, criteria: { values: {} } }]), /筛选条件/);
});

test("纯文本恢复常规后重新确认才计算，撤销格式和确认都要保护原值", () => {
  let doc = book();
  doc.sheets[0].cells.A1 = "=1+1";
  const value = (d) => evaluateWorkbook(d.sheets).values["进度"].A1;
  for (const [op, expected] of [
    [{ type: "setStyle", sheet: "one", range: "A1", patch: { nf: "@" } }, "=1+1"],
    [{ type: "setStyle", sheet: "one", range: "A1", patch: { nf: null } }, "=1+1"],
    [{ type: "setCells", sheet: "one", cells: { A1: "=1+1" } }, 2],
  ]) {
    const next = apply(doc, [op]);
    assert.equal(value(next), expected);
    const { undo, redo, constraints } = captureHistory(doc, next, [op]);
    assert.deepEqual(apply(next, undo), doc);
    assert.deepEqual(apply(doc, redo), next);
    const remote = structuredClone(next);
    remote.sheets[0].cells.A1 = "=2+2";
    assert.equal(matchesHistory(remote, redo, constraints), false);
    doc = next;
  }
});

test("规则撤销只修改对应的规则，保留协作者填入的内容和其他类型的规则", () => {
  const before = book();
  before.sheets[0].validations = [{ id: "v", range: "A1:A100000", rule: { kind: "checkbox" } }];
  const ops = [{ type: "validation", sheet: "one", ranges: ["A5:A7", "A10"], rule: null }];
  const next = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, next, ops);
  assert.equal(undo[0].type, "restoreRules");
  assert.equal(undo[0].field, "validations");
  assert.deepEqual(next.sheets[0].validations.map((v) => v.range), ["A1:A4", "A8:A9", "A11:A100000"]);
  next.sheets[0].cells.B1 = "同事编辑";
  next.sheets[0].condFormats.push({ id: "c", range: "A5", rule: { kind: "empty" } });
  assert.ok(matchesHistory(next, redo, constraints));
  const restored = apply(next, undo);
  assert.equal(restored.sheets[0].cells.B1, "同事编辑");
  assert.equal(restored.sheets[0].condFormats.length, 1);
  assert.deepEqual(restored.sheets[0].validations, before.sheets[0].validations);
  assert.deepEqual(apply(restored, redo), next);
  next.sheets[0].validations[0].range = "A1:A3";
  assert.ok(!matchesHistory(next, redo, constraints));
  assert.throws(() => apply(next, [{ ...undo[0], field: "cells" }]), /规则类型/);
  assert.throws(() => apply(next, [{ ...undo[0], items: [{ id: "x", range: "A0", rule: { kind: "checkbox" } }] }]), /范围/);
});

test("单格撤销只保存值和样式的变化，保留其他人的改动及导航扩展的行数", () => {
  const before = book();
  before.sheets[0].cells = { A1: 0, C1: "保留" };
  const ops = [{ type: "setCells", sheet: "one", cells: { a1: 0.5, C1: "保留" }, styles: { A1: { nf: "0%" } } }];
  const next = apply(before, ops);
  const { undo, redo, constraints } = JSON.parse(JSON.stringify(captureHistory(before, next, ops)));
  assert.deepEqual(undo[0].cells, { A1: 0 });
  assert.deepEqual(undo[0].styles, { A1: null });
  assert.equal(undo[0].type, "setCells");
  next.sheets[0].cells.C1 = "协作者";
  next.sheets[0].rows = 500;
  assert.ok(matchesHistory(next, redo, constraints));
  const restored = apply(next, undo);
  assert.deepEqual(restored.sheets[0].cells, { A1: 0, C1: "协作者" });
  assert.deepEqual(restored.sheets[0].styles, {});
  assert.equal(restored.sheets[0].rows, 500);
  assert.ok(matchesHistory(restored, undo, constraints));
  assert.deepEqual(apply(restored, redo), next);
});

test("同页透视结果伸缩不阻断源数据的撤销、重做，结果覆盖目标则整批拒绝", () => {
  const before = book();
  const sheet = before.sheets[0];
  sheet.cells = { A1: "区域", B1: "金额", A2: "华北", B2: 10, A3: "华南", B3: 20, A4: "华东", B4: 50 };
  const pivot = { source: { sheet: sheet.id, range: "A1:B4" }, at: "D1", rows: [0], cols: [], values: [{ col: 1, agg: "sum" }] };
  const refresh = { type: "pivot", sheet: sheet.id, id: "p" };
  applyOp(before, { ...refresh, pivot });
  const edit = [{ type: "setCells", sheet: sheet.id, cells: { A4: "华南" } }];
  const next = apply(before, edit);
  const { undo, redo, constraints } = captureHistory(before, next, edit);
  applyOp(next, refresh);
  assert.equal(next.sheets[0].cells.D4, "总计");
  assert.ok(matchesHistory(next, redo, constraints));
  const restored = apply(next, [...undo, refresh]);
  assert.equal(restored.sheets[0].cells.D5, "总计");
  assert.ok(matchesHistory(restored, undo, constraints));
  assert.deepEqual(apply(restored, [...redo, refresh]), next);
  next.sheets[0].pivots.push({ id: "q", out: "A4:B5" });
  assert.equal(matchesHistory(next, redo, constraints), false);
});

test("多表替换整批校验，包括同格被改、工作表被删、保护范围或透视区域变更", () => {
  const before = book();
  const ops = before.sheets.map((s) => ({ type: "setCells", sheet: s.id, cells: { B3: false } }));
  const next = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, next, ops);
  assert.ok(matchesHistory(next, redo, constraints));
  assert.deepEqual(apply(next, undo), before);
  for (const change of [
    { cells: { B3: 0 } },
    { protected: [{ range: "A1:D5", owner: "另一个用户" }] },
    { protectSheet: { owner: "另一个用户" } },
    { pivots: [{ out: "B3:E9" }] },
  ]) {
    const remote = structuredClone(next);
    Object.assign(remote.sheets[1], change);
    assert.equal(matchesHistory(remote, redo, constraints), false);
  }
  next.sheets.pop();
  assert.equal(matchesHistory(next, redo, constraints), false);
});

test("剪切重放保护原来为空的源格和目标格，也允许其他人编辑未涉及的格子", () => {
  const before = book();
  before.sheets[0].cells.A1 = "任务";
  const ops = [
    { type: "setCells", sheet: "one", cells: { A1: null, A2: null } },
    { type: "setCells", sheet: "two", cells: { B1: "任务", B2: null } },
  ];
  const next = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, next, ops, true);
  assert.deepEqual(apply(next, undo), before);
  assert.deepEqual(apply(before, redo), next);
  before.sheets[0].cells.C3 = "不相关的编辑";
  assert.ok(matchesHistory(before, undo, constraints));
  for (const [i, ref] of [[0, "A2"], [1, "B2"]]) {
    const remote = structuredClone(before);
    remote.sheets[i].cells[ref] = "新写入";
    assert.equal(matchesHistory(remote, undo, constraints), false);
  }
});

test("先发生写冲突再重放，撤销回到重放前的协作版本", () => {
  const remote = book();
  remote.sheets[0].cells.B2 = "协作期间新值";
  const ops = [{ type: "setCells", sheet: "one", cells: { B2: "本地" } }];
  const next = apply(remote, ops);
  const { undo, redo, constraints } = captureHistory(remote, next, ops);
  assert.deepEqual(apply(next, undo), remote);
  remote.sheets[0].cells.B2 = "再次编辑";
  assert.equal(matchesHistory(remote, undo, constraints), false);
  assert.equal(matchesHistory(remote, redo, constraints), false);
});

test("清除内容和撤销涵盖没有原始值的图片与附件，保留格式和其他人的编辑", () => {
  const before = book();
  const s = before.sheets[0];
  const attachment = { id: "fa", type: "text/plain", name: "附件.txt", size: 28 };
  s.cells = { A3: "=1", C1: 5 };
  s.styles = {
    A1: { img: "data:image/png;base64,AAAA", b: true }, A2: { files: [attachment] },
    A3: { quotePrefix: true, link: "https://example.org", runs: [{ start: 0, end: 2, i: true }], bg: "#fff" },
    C1: { files: [attachment] }, D9: { files: [attachment] },
  };
  s.comments = { A1: { items: [] } };
  const edits = [{ type: "clear", sheet: "one", ranges: ["A1:A100000", "D9"] }];
  const after = apply(before, edits);
  assert.deepEqual(after.sheets[0].cells, { C1: 5 });
  assert.deepEqual(after.sheets[0].styles, { A1: { b: true }, A3: { bg: "#fff" }, C1: s.styles.C1 });
  assert.deepEqual(after.sheets[0].comments, s.comments);
  for (const guard of [true, false]) {
    const { undo, redo, constraints } = captureHistory(before, after, edits, guard);
    assert.deepEqual(apply(after, undo), before);
    assert.deepEqual(apply(before, redo), after);
    const changed = apply(after, [{ type: "setStyle", sheet: "one", range: "C1", patch: { b: true } }]);
    assert.ok(matchesHistory(changed, redo, constraints));
    assert.ok(apply(changed, undo).sheets[0].styles.C1.b);
    changed.sheets[0].styles.A2 = { files: [attachment] };
    assert.equal(matchesHistory(changed, redo, constraints), false);
  }
  const draft = { ...before, sheets: [{ ...s, cells: { ...s.cells } }] };
  applyOp(draft, edits[0]);
  assert.ok(s.styles.A1.img);
  assert.equal(s.styles.A2.files[0], attachment);
});

test("清空、区域样式和边框按实际变化记录，不回滚未触及的内容", () => {
  const before = book();
  before.sheets[0].cells = { A1: "标题", A2: 42, A3: false };
  before.sheets[0].styles = { A1: { b: true }, A2: { bg: "#fff" } };
  const ops = [
    { type: "clear", sheet: "one", range: "A2:A3" },
    { type: "setStyle", sheet: "one", range: "A1:B2", patch: { b: true } },
    { type: "border", sheet: "one", range: "A1:B2", mode: "all" },
  ];
  const next = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, next, ops);
  assert.deepEqual(undo[0].cells, { A2: 42, A3: false });
  next.sheets[0].cells.A1 = "编辑后的标题";
  assert.ok(matchesHistory(next, redo, constraints));
  const restored = apply(next, undo);
  assert.deepEqual(restored.sheets[0].styles, before.sheets[0].styles);
  assert.equal(restored.sheets[0].cells.A1, "编辑后的标题");
  assert.deepEqual(apply(restored, redo), next);
});

test("整表和结构调整的历史记录不能覆盖后续外部编辑，也不回滚文档标题", () => {
  for (const op of [
    { type: "renameSheet", sheet: "one", name: "新名称" },
    { type: "merge", sheet: "one", range: "A1:B1" },
    { type: "insertRows", sheet: "one", index: 1, count: 2 },
  ]) {
    const before = book();
    const next = apply(before, [op]);
    const { undo, redo, constraints } = captureHistory(before, next, [op]);
    next.title = "另存的标题";
    assert.ok(matchesHistory(next, redo, constraints));
    assert.deepEqual(apply(next, undo), { ...before, title: next.title });
    next.sheets[0].cells.D1 = "更新";
    assert.equal(matchesHistory(next, redo, constraints), false);
  }
});

test("批量自适应只恢复改动的行高列宽，保留其他尺寸和同列的协作内容", () => {
  const before = book();
  before.sheets[0].colWidths = { 0: 120, 1: 90, 3: 120 };
  const ops = [
    { type: "resize", sheet: "one", axis: "col", indices: [0, 1, 2, 3], size: 90 },
    { type: "resize", sheet: "one", axis: "col", indices: [2], size: 160 },
    { type: "resize", sheet: "one", axis: "row", indices: [1, 4], size: 44 },
  ];
  const next = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, next, ops);
  assert.equal(undo.length, 3);
  assert.ok(undo.every((op) => op.type === "resize"));
  next.sheets[0].cells.A2 = "其他人刚填的";
  next.sheets[0].colWidths[1] = 50;
  assert.ok(matchesHistory(next, redo, constraints));
  const restored = apply(next, undo);
  assert.deepEqual(restored.sheets[0].colWidths, { 0: 120, 1: 50, 3: 120 });
  assert.deepEqual(restored.sheets[0].rowHeights, {});
  assert.equal(restored.sheets[0].cells.A2, "其他人刚填的");
  assert.ok(matchesHistory(restored, undo, constraints));
  assert.deepEqual(apply(restored, redo).sheets, next.sheets);
  next.sheets[0].colWidths[2] = 65;
  assert.equal(matchesHistory(next, redo, constraints), false);
});

test("冻结和筛选只恢复自身设置，不带整表数据，允许其他单元格继续协作", () => {
  const before = book();
  const ops = [
    { type: "freeze", sheet: "one", rows: 1, cols: 1 },
    { type: "filter", sheet: "one", filter: { range: "A1:A100000", criteria: { 0: { values: ["隐藏"] } } } },
  ];
  const next = apply(before, ops);
  const { undo, redo, constraints } = captureHistory(before, next, ops);
  assert.deepEqual(undo.map((o) => o.type), ["freeze", "filter"]);
  next.sheets[0].cells.E1 = "协作者";
  assert.ok(matchesHistory(next, redo, constraints));
  const restored = apply(next, undo);
  assert.equal(restored.sheets[0].cells.E1, "协作者");
  assert.equal(restored.sheets[0].filter, null);
  assert.deepEqual(restored.sheets[0].frozen, { rows: 0, cols: 0 });
  next.sheets[0].filter.criteria = {};
  assert.equal(matchesHistory(next, redo, constraints), false);
});
