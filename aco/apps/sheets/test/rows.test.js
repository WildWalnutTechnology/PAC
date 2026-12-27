import assert from "node:assert/strict";
import test from "node:test";
import { applyOp, newSheet } from "../src/shared/model.js";
import { parseRange, evaluateWorkbook } from "../src/shared/formula.js";
import { duplicateRows, MAX_DUPLICATE_ROWS } from "../src/shared/rows.js";
import { captureHistory, matchesHistory } from "../src/shared/history.js";

const plan = (s, range, columns, excluded = []) => duplicateRows(s, evaluateWorkbook([s]).values[s.name], parseRange(range), columns, (r) => !excluded.includes(r));
const remove = (s, range, { rows, duplicates }) => applyOp({ sheets: [s] }, { type: "dedupe", sheet: s.id, range, rows, duplicates });

test("按多列识别重复项，保留第一条、空行、隐藏行和范围外内容。公式、格式、批注跟随记录", () => {
  const s = newSheet("运单");
  s.cells = {
    A1: "城市", B1: "货号", C1: "数量",
    A2: "北京", B2: "A", C2: 1,
    A3: "北京", B3: "A", C3: 2,
    A4: "北京", B4: "a", C4: 3, D4: "=C4*2",
    A6: "北京", B6: "B", C6: 4, D6: "=C6*2", E6: "=C6", F6: "外侧",
    A7: "北京", B7: "B", C7: 9,
    A8: "上海", B8: "a", C8: 8,
  };
  s.styles = { D4: { i: true }, D6: { b: true }, E6: { nf: "@" } };
  s.comments = { A5: { id: "空白" }, A6: { id: "保留" }, A7: { id: "删除" } };
  const range = "A2:E8";
  const original = structuredClone(s);
  const preview = plan(s, range, [0, 1], [2]);
  assert.deepEqual(preview, { rows: [1, 3, 5, 6, 7], duplicates: [3, 6], stride: 1, excluded: 1 });
  assert.deepEqual(s, original);
  assert.deepEqual(plan(s, range, [0, 1]).duplicates, [2, 3, 6]);
  assert.deepEqual(plan(s, range, [0, 1, 2]).duplicates, []);
  remove(s, range, preview);
  assert.equal(s.cells.C3, 2);
  assert.equal(s.cells.C4, 4);
  assert.equal(s.cells.D4, "=C4*2");
  assert.equal(s.cells.E4, "=C6");
  assert.equal(s.cells.A6, "上海");
  assert.equal(s.cells.F6, "外侧");
  assert.equal(s.cells.A8, undefined);
  assert.deepEqual(s.styles, { D4: { b: true }, E4: { nf: "@" } });
  assert.deepEqual(s.comments, { A5: { id: "空白" }, A4: { id: "保留" } });
  assert.equal(evaluateWorkbook([s]).values["运单"].D4, 8);
});

test("键值带分隔符或数据列为空时仍按字段匹配，忽略区域外的值", () => {
  const s = newSheet("品类");
  s.cells = { A1: "a\u0001b", B1: "c", A2: "a", B2: "b\u0001c", A3: "a", B4: "a", A6: "A", C5: 1 };
  const p = plan(s, "A1:B6", [0, 1]);
  assert.deepEqual(p.rows, [0, 1, 2, 3, 5]);
  assert.deepEqual(p.duplicates, [5]);
});

test("等高合并记录成组去重，未完整选中或不规则合并时不移动数据", () => {
  const s = newSheet("表单");
  s.cells = { A1: "甲", A3: "甲", A5: "乙", B6: "详情" };
  s.merges = ["A1:A2", "A3:A4", "A5:A6"];
  const all = plan(s, "A1:B6", [0]);
  assert.equal(all.stride, 2);
  assert.deepEqual(all.duplicates, [2]);
  assert.deepEqual(plan(s, "A1:B6", [0], [3]).duplicates, []);
  assert.throws(() => plan(s, "A1:B5", [0]), /合并/);
  remove(s, "A1:B6", all);
  assert.deepEqual(s.cells, { A1: "甲", A3: "乙", B4: "详情" });
  assert.deepEqual(s.merges, ["A1:A2", "A3:A4", "A5:A6"]);
  s.merges.pop();
  assert.throws(() => plan(s, "A1:B6", [0]), /合并/);
});

test("去重校验行号、上限及合并区域，保护区、并发修改和撤销都保留新内容", () => {
  const s = newSheet("品类", "one");
  s.cells = { A1: "甲", A2: "甲", A3: "乙" };
  for (const p of [
    { rows: [0, 1], duplicates: [0] }, { rows: [0, 1], duplicates: [2] },
    { rows: [0, 1, 3], duplicates: [3] }, { rows: [1, 0], duplicates: [0] },
    { rows: [0, 1], duplicates: Array(MAX_DUPLICATE_ROWS + 1).fill(1) },
  ]) assert.throws(() => remove(s, "A1:A3", p));
  const doc = { sheets: [s] };
  const op = { type: "dedupe", sheet: s.id, range: "A1:A3", rows: [0, 1, 2], duplicates: [1] };
  s.protected.push({ range: "A3", owner: "管理员" });
  assert.throws(() => applyOp(doc, op, { visitor: { label: "协作者" } }), /保护/);
  const next = structuredClone(doc);
  applyOp(next, op, { visitor: { label: "管理员" } });
  const { undo, redo, constraints } = captureHistory(doc, next, [op], true);
  assert.ok(matchesHistory(next, redo, constraints));
  const restored = structuredClone(next);
  for (const u of undo) applyOp(restored, u);
  assert.deepEqual(restored, JSON.parse(JSON.stringify(doc)));
  next.sheets[0].cells.A1 = "新值";
  assert.equal(matchesHistory(next, redo, constraints), false);
});

test("一亿格稀疏表的去重、稳定排序与合并只访问存在的数据", () => {
  const s = newSheet("稀疏", "one");
  s.rows = 100000; s.cols = 1000;
  s.cells = { A1: "分类", A2: "B1", A7: "A2", A90000: "A2", A100000: "A10", ALL100000: "=A100000" };
  s.styles.ALL100000 = { b: true };
  s.comments.ALL100000 = { id: "批注" };
  const range = "A2:ALL100000";
  const p = plan(s, range, [0]);
  assert.deepEqual(p.rows, [1, 6, 89999, 99999]);
  assert.deepEqual(p.duplicates, [89999]);
  remove(s, range, p);
  assert.equal(s.cells.ALL90000, "=A90000");
  const doc = { sheets: [s] };
  applyOp(doc, { type: "sort", sheet: "one", range: "A1:ALL100000", keys: [{ col: 0, asc: true }], hasHeader: true });
  assert.deepEqual(s.cells, { A1: "分类", A2: "A2", A3: "A10", ALL3: "=A3", A4: "B1" });
  assert.deepEqual(s.styles, { ALL3: { b: true } });
  assert.deepEqual(s.comments, { ALL3: { id: "批注" } });
  applyOp(doc, { type: "merge", sheet: s.id, range });
  assert.deepEqual(s.cells, { A1: "分类", A2: "A2" });
  assert.deepEqual(s.merges, [range]);
});

test("近亿格重叠拖动保留稀疏数据、批注和合并形状，源中的空格清空目标", () => {
  const s = newSheet("移动");
  s.rows = 100000; s.cols = 1000;
  s.cells = { A1: "标题", B2: 15, D4: "=B2*2", ALL100000: "覆盖", A100000: "外部" };
  s.styles = { B2: { i: true }, D4: { b: true }, ALL100000: { b: true } };
  s.comments = { D4: { id: "保留" }, ALL100000: { id: "覆盖" } };
  s.merges = ["A1:C1", "A99999:A100000"];
  const doc = { sheets: [s] };
  const op = { type: "moveRange", sheet: s.id, from: "A1:ALK99998", toCol: 1, toRow: 2 };
  applyOp(doc, op);
  assert.deepEqual(s.cells, { B3: "标题", C4: 15, E6: "=B2*2", A100000: "外部" });
  assert.deepEqual(s.styles, { C4: { i: true }, E6: { b: true } });
  assert.deepEqual(s.comments, { E6: { id: "保留" } });
  assert.deepEqual(s.merges, ["B3:D3", "A99999:A100000"]);
});

test("按住修饰键拖动复制只平移活动公式，不搬走批注或文本标记", () => {
  const s = newSheet("复制");
  s.cells = { A1: "数据", A2: 2, B2: "=A2+$A$2", C2: "=A2", D2: "=A2", G3: "覆盖" };
  s.styles = { C2: { nf: "@" }, D2: { quotePrefix: true }, G3: { i: true } };
  s.comments = { A1: { id: "源" }, G3: { id: "目标" } };
  s.merges = ["A1:C1", "G2:H2"];
  applyOp({ sheets: [s] }, { type: "moveRange", sheet: s.id, from: "A1:E2", toCol: 3, toRow: 1, copy: true });
  assert.deepEqual(s.merges, ["A1:C1", "D2:F2"]);
  assert.equal(s.cells.E3, "=D3+$A$2");
  assert.equal(s.cells.F3, "=A2");
  assert.equal(s.cells.G3, "=A2");
  assert.equal(s.cells.D2, "数据");
  assert.equal(s.cells.A1, "数据");
  assert.deepEqual(s.styles, { C2: { nf: "@" }, F3: { nf: "@" }, G3: { quotePrefix: true } });
  assert.deepEqual(s.comments, { A1: { id: "源" }, G3: { id: "目标" } });
});

test("拖动在目标无效、只包含部分合并格或没有复制权限时拒绝整次操作", () => {
  const s = newSheet("边界");
  s.cells = { A1: "保留", B2: 2 };
  s.merges = ["A1:C1", "D5:F5"];
  const doc = { sheets: [s], settings: { copy: "owner" } };
  const before = structuredClone(doc);
  const run = (extra) => applyOp(doc, { type: "moveRange", sheet: s.id, from: "A1:C2", toCol: 4, toRow: 4, ...extra }, { visitor: { kind: "user", id: "reader" } });
  assert.throws(() => run({}), /部分合并/);
  assert.throws(() => run({ from: "A1:B1" }), /合并/);
  assert.throws(() => run({ copy: true }), /复制权限/);
  for (const toRow of [-1, 2.3, 99999, NaN, "2"]) assert.throws(() => run({ toRow }), /目标区域/);
  assert.throws(() => run({ toCol: 999 }), /目标区域/);
  assert.deepEqual(doc, before);
});

test("排序支持自定义顺序、字体色优先和次级关键字，未列出的项保持稳定且空值最后", () => {
  const s = newSheet("项目");
  s.cells = { A1: "优先级", B1: "序号", C1: "翻倍", A2: "中", A3: "其他", A4: "紧急", A5: "高", A6: "高", A8: "无",
    B2: 1, B3: 2, B4: 3, B5: 4, B6: 5, B7: 6, B8: 7, C5: "=B5*2" };
  s.styles.B3 = { fc: "#AABBCC" };
  s.styles.B5 = { fc: "#aabbcc" };
  s.comments.A5 = { id: "high" };
  const sort = (keys) => applyOp({ sheets: [s] }, { type: "sort", sheet: s.id, keys, range: "A1:C8", hasHeader: true });
  const order = () => Array.from({ length: 7 }, (_, i) => s.cells["B" + (i + 2)]);
  sort([{ col: 0, order: ["紧急", "高", "中"] }, { col: 1, asc: false }]);
  assert.deepEqual(order(), [3, 5, 4, 1, 7, 2, 6]);
  assert.equal(s.cells.C4, "=B4*2");
  assert.equal(s.comments.A4.id, "high");
  sort([{ col: 1, color: { kind: "fc", value: "#aabbcc" } }]);
  assert.deepEqual(order(), [4, 2, 3, 5, 1, 7, 6]);
  sort([{ col: 1, color: { kind: "fc", value: "#aabbcc" }, asc: false }]);
  assert.deepEqual(order(), [3, 5, 1, 7, 6, 4, 2]);
  assert.throws(() => sort([{ col: 1, color: { kind: "fc", value: "bad" } }]), /颜色/);
  assert.throws(() => sort([{ col: 1, order: ["高", "高"] }]), /自定义/);
  assert.throws(() => sort([{ col: 1, order: [] }]), /自定义/);
});

test("仅排列可见行会固定隐藏、折叠和被筛选位置，客户端可按当前视图提交参与排序的行号", () => {
  const s = newSheet("项目");
  s.cells = { A1: "状态", B1: "序号", A2: "是", A3: "是", A4: "是", A5: "否", A6: "是", A7: "是",
    B2: 7, B3: 6, B4: 5, B5: 4, B6: 3, B7: 2 };
  s.styles.B6 = { bg: "#226600" };
  s.groups.rows = [{ start: 3, end: 3, collapsed: true }];
  s.hiddenRows = [2];
  s.filter = { range: "A1:B7", criteria: { 0: { values: ["否"] } } };
  const sort = (options) => applyOp({ sheets: [s] }, { type: "sort", sheet: s.id, range: "A1:B7", hasHeader: true, keys: [{ col: 1 }], ...options });
  const order = () => Array.from({ length: 6 }, (_, i) => s.cells["B" + (i + 2)]);
  sort({ visibleOnly: true });
  assert.deepEqual(order(), [2, 6, 5, 4, 3, 7]);
  sort({ rows: [1, 5, 6], keys: [{ col: 1, color: { kind: "bg", value: "#226600" } }] });
  assert.deepEqual(order(), [3, 6, 5, 4, 2, 7]);
  for (const rows of [[0, 1], [1, 1], [3, 2], [1, 7], [1, 2.5]]) assert.throws(() => sort({ rows }), /排序/);
});
