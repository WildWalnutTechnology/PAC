import assert from "node:assert/strict";
import { test } from "node:test";
import { appendFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WorkbookService } from "../src/server/workbooks.js";
import { captureHistory } from "../src/shared/history.js";

const owner = { kind: "user", id: "u1", label: "吴宁" };
const guest = { kind: "user", id: "u2", label: "赵立" };
async function book(t) {
  const dir = await mkdtemp(join(tmpdir(), "pac-sheet-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const start = async () => {
    const service = await new WorkbookService(dir, { publish() {} }).init();
    clearInterval(service.reminderTimer);
    return service;
  };
  const svc = await start();
  const { id } = await svc.create("历史记录", owner);
  const apply = (...ops) => svc.apply(id, ops.map((op) => ({ sheet: "s1", ...op })), null, owner);
  const log = (ref, sheet = "s1") => svc.cellHistory(id, sheet, ref);
  return { svc, id, start, apply, log };
}
const write = (cells, styles) => ({ type: "setCells", cells, styles });

test("同一批普通输入保留最初的值和附件，失败不写快照或部分编辑", async (t) => {
  const { svc, id, apply, log } = await book(t);
  const file = { id: "f123456789", name: "会签.pdf", type: "application/pdf", size: 13 };
  await apply(write({ A1: "旧值", Z9: 12 }, { C2: { files: [file] } }),
    { type: "protect", range: "B1", note: "锁定" });
  svc.lastSnapshot.clear();
  const before = await svc.get(id);
  const list = await svc.history(id);
  const batch = [{ sheet: "s1", ...write({ A1: "中间" }, { C2: null }) },
    { sheet: "Sheet1", ...write({ "$a$1": "最终", B1: 0 }) }];
  await assert.rejects(svc.apply(id, batch, before.version, guest));
  assert.deepEqual(await svc.get(id), before);
  assert.deepEqual(await svc.history(id), list);
  await svc.apply(id, batch, before.version, owner);
  const latest = await svc.get(id);
  assert.deepEqual(latest.sheets[0].cells, { A1: "最终", B1: 0, Z9: 12 });
  assert.deepEqual((await svc.snapshot(id, (await svc.history(id))[0].id)).sheets, before.sheets);
  const [event] = await log("A1");
  assert.deepEqual([event.before, event.after], ["旧值", "最终"]);
  assert.equal((await log("C2"))[0].beforeInfo.files[0].name, file.name);
});

test("多次插行、删列和整段移动后，历史随原坐标移动，混合编辑只记最终变化", async (t) => {
  const { apply, log } = await book(t);
  await apply(write({ A1: "一", B2: "二", C3: "三", D4: "四" }));
  await apply(write({ B2: "中间" }), { type: "insertRows", index: 1, count: 2 }, write({ B4: "最终", A2: "新增" }));
  assert.deepEqual((await log("$b$4")).map((e) => [e.before, e.after, e.ref]), [["二", "最终", "B4"], [null, "二", "B4"]]);
  assert.deepEqual((await log("A2")).map((e) => e.after), ["新增"]);
  assert.deepEqual(await log("B2"), []);
  await apply({ type: "moveDimension", axis: "row", from: 3, count: 2, to: 0 });
  assert.deepEqual((await log("B1")).map((e) => e.after), ["最终", "二"]);
  assert.equal((await log("A3"))[0].after, "一");
  await apply({ type: "moveDimension", axis: "col", from: 0, count: 2, to: 4 }, { type: "deleteCols", index: 1, count: 1 });
  assert.deepEqual((await log("C1")).map((e) => e.after), ["最终", "二"]);
  assert.equal((await log("A2"))[0].after, "三");
  assert.deepEqual(await log("B6"), []);
  await apply({ type: "insertCols", index: 0, count: 3 });
  assert.equal((await log("D2"))[0].after, "三");
  assert.deepEqual(await log("C1"), []);
});

test("重启后撤销删除仅展示恢复事件，旁边的行和工作表各自保留正确的历史", async (t) => {
  const { id, start, apply } = await book(t);
  const before = await apply(write({ A1: "原第一行", A2: "原第二行", A3: "原第三行" }));
  const ops = [{ type: "deleteRows", sheet: "s1", index: 1, count: 1 }];
  const after = await apply(...ops);
  const { undo, redo } = captureHistory(before, after, ops);
  const service = await start();
  const log = (ref) => service.cellHistory(id, "s1", ref);
  assert.equal((await log("A2"))[0].after, "原第三行");
  await service.apply(id, undo, null, guest);
  assert.deepEqual((await log("A2")).map((e) => [e.kind, e.by]), [["undo", guest.label]]);
  assert.equal((await log("A3"))[0].after, "原第三行");
  await service.apply(id, redo, null, guest);
  assert.equal((await log("A1"))[0].after, "原第一行");
  assert.equal((await log("A2"))[0].after, "原第三行");
  assert.deepEqual(await log("A3"), []);
});

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("局部下移后撤销不会抹去其他列的记录", async (t) => {
  const { apply, log } = await book(t);
  const before = await apply(write({ A2: 20, B2: 40 }));
  const ops = [{ type: "insertCells", sheet: "s1", range: "A1", shift: "down" }];
  const after = await apply(...ops);
  await apply(...captureHistory(before, after, ops).undo);
  assert.deepEqual((await log("A2")).map((e) => e.after), [20, null, 20]);
  assert.deepEqual((await log("B2")).map((e) => e.after), [40]);
});

test("纯格式不入日志，附件、链接和清空图片可回看，重复图片只留一份", async (t) => {
  const { svc, id, apply, log } = await book(t);
  const files = [{ id: "fa71", name: "测试.csv", type: "text/csv", size: 11 }];
  await apply(write({ A1: "甲", B2: "乙" }, { A1: { link: "https://example.com", files } }));
  await apply({ type: "setStyle", range: "A1", patch: { b: true, nf: "0.00" } });
  assert.equal((await log("A1")).length, 1);
  await apply({ type: "setStyle", range: "A1:B2", patch: { img: png } });
  await apply({ type: "clear", range: "A1:B2", what: "all" });
  const entries = await log("A1");
  assert.equal(entries.length, 3);
  const old = entries[0].beforeInfo;
  assert.deepEqual(old.files, files);
  assert.equal(old.link, "https://example.com");
  assert.match(old.image, /^[a-f0-9]{64}\.png$/);
  assert.equal(old.image, (await log("B2"))[0].beforeInfo.image);
  assert.deepEqual(await readdir(join(svc.cellLogDir, id)), [old.image]);
  assert.equal((await svc.cellImage(id, old.image)).type, "image/png");
  assert.equal(entries[0].after, null);
  await assert.rejects(svc.cellImage(id, "../" + old.image), { status: 404 });
  await svc.trash(id);
  await assert.rejects(log("A1"), { status: 404 });
  await assert.rejects(svc.cellImage(id, old.image), { status: 404 });
  await assert.rejects(svc.history(id), { status: 404 });
  await assert.rejects(svc.snapshot(id, "00000001"), { status: 404 });
  await svc.purge(id);
  assert.deepEqual(await readdir(svc.cellLogDir), []);
});

test("还原版本清空旧记录和图片，后续新增行不能读到还原前的事件", async (t) => {
  const { svc, id, apply, log } = await book(t);
  const written = await apply(write({ A1: "初稿" }, { B1: { img: png } }));
  const image = (await log("B1"))[0].afterInfo.image;
  await svc.restoreSnapshot(id, "00000001", guest, written.version);
  await assert.rejects(svc.cellImage(id, image), { status: 404 });
  const entries = await log("A1");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, "restore");
  assert.equal(entries[0].restoredVersion, 1);
  assert.equal(entries[0].by, guest.label);
  await apply({ type: "insertRows", index: 0, count: 2 }, write({ A3: "新内容" }));
  assert.deepEqual(await log("A1"), []);
  assert.deepEqual((await log("A3")).map((e) => e.kind ?? e.after), ["新内容", "restore"]);
  assert.equal((await svc.snapshot(id, "00000002")).sheets[0].cells.A1, "初稿");
});

test("透视表只在左上角记一次插入，刷新不制造输出区域的历史", async (t) => {
  const { apply, log } = await book(t);
  const pivot = { source: { sheet: "s1", range: "A1:B3" }, rows: [0], values: [{ col: 1, agg: "sum" }], cols: [], filters: {} };
  await apply(write({ A1: "城市", B1: "件数", A2: "上海", B2: 3, A3: "北京", B3: 7 }));
  await apply({ type: "pivot", id: "pv", pivot: { ...pivot, at: "D5" } });
  await apply(write({ B2: 30 }), { type: "pivot", id: "pv" });
  assert.deepEqual((await log("D5")).map((e) => e.kind), ["pivot"]);
  assert.deepEqual(await log("D6"), []);
  assert.deepEqual(await log("E5"), []);
  await apply({ type: "addSheet", name: "汇总", id: "s2" }, { type: "pivot", sheet: "s2", pivot });
  assert.deepEqual((await log("A1", "s2")).map((e) => e.kind), ["pivot"]);
  assert.deepEqual(await log("A2", "s2"), []);
});

test("不同工作表重用相同 ID 时不会泄漏已删除工作表的历史", async (t) => {
  const { apply, log } = await book(t);
  await apply({ type: "addSheet", id: "s2", name: "旧表" }, { ...write({ C1: "旧内容" }), sheet: "s2" });
  assert.equal((await log("C1", "s2")).length, 1);
  await apply({ type: "deleteSheet", sheet: "s2" });
  await assert.rejects(log("C1", "s2"), { status: 404 });
  await apply({ type: "addSheet", id: "s2", name: "新表" }, { ...write({ C1: "新内容" }), sheet: "s2" });
  assert.deepEqual((await log("C1", "s2")).map((e) => e.after), ["新内容"]);
});

test("排序和撤销各产生一次有效记录，保留旧日志且忽略残缺行", async (t) => {
  const { svc, id, apply, log } = await book(t);
  const path = join(svc.cellLogDir, id + ".jsonl");
  const old = { sheet: "s1", ref: "A1", before: null, after: 5, by: "旧记录", at: "2026-01-01T00:00:00.000Z" };
  await appendFile(path, JSON.stringify(old) + '\n{"ref":"A1",\n');
  const before = await apply(write({ A1: 30, A2: 5, A3: 10 }));
  const ops = [{ type: "sort", sheet: "s1", range: "A1:A3" }];
  const after = await apply(...ops);
  await apply(...captureHistory(before, after, ops).undo);
  assert.deepEqual((await log("A1")).map((e) => e.after), [30, 5, 30, 5]);
  assert.deepEqual(await log("ZZZ999999"), []);
  assert.deepEqual(await log("not-a-cell"), []);
});
