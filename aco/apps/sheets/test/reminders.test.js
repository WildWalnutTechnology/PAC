import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { WorkbookService } from "../src/server/workbooks.js";
import { applyOp, newSheet } from "../src/shared/model.js";
import { captureHistory } from "../src/shared/history.js";
import { reminderFor } from "../src/shared/reminders.js";

const owner = { kind: "user", id: "first", label: "同名" };
const other = { kind: "user", id: "second", label: "同名" };
const remind = { at: "2025-01-01T02:00:00Z", on: true, users: ["同名", "手填"], accounts: [owner], note: "检查库存" };

test("提醒按账号和身份类型匹配，只有未指定账号的手填姓名和旧数据按显示名", () => {
  assert.ok(reminderFor(remind, owner));
  assert.ok(reminderFor(remind, { ...owner, label: "已改名" }));
  assert.equal(reminderFor(remind, other), false);
  assert.equal(reminderFor(remind, { ...owner, kind: "bot" }), false);
  assert.equal(reminderFor(remind, null), false);
  assert.ok(reminderFor(remind, { ...other, label: "手填" }));
  assert.ok(reminderFor({ users: ["同名"] }, other));
  assert.ok(reminderFor({ users: ["我"] }, null));
  assert.equal(reminderFor({ users: "甲" }, null), false);
});

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "sheets-reminder-"));
  const events = [];
  const svc = new WorkbookService(dir, { publish: (...args) => events.push(args) });
  t.after(async () => {
    clearInterval(svc.reminderTimer);
    await rm(dir, { recursive: true, force: true });
  });
  await svc.init();
  clearInterval(svc.reminderTimer);
  const doc = await svc.create("提醒", owner);
  const sheet = doc.sheets[0].id;
  await svc.apply(doc.id, [
    { type: "setCells", sheet, cells: { A1: 45658.4 }, styles: { A1: { remind, nf: "yyyy/mm/dd hh:mm" } } },
    { type: "protect", sheet, range: "A1", note: "保护区" },
  ], doc.version, owner);
  const listen = (visitor, topic = doc.id) => {
    const res = new EventEmitter();
    res.frames = [];
    res.write = (s) => res.frames.push(s);
    svc.listenReminders(topic, res, visitor);
    return res;
  };
  return { svc, events, id: doc.id, sheet, listen };
}

test("到期扫描只向打开同一工作簿的收件人发送一次，保护区不阻塞，列表不广播提醒", async (t) => {
  const { svc, events, id, listen } = await setup(t);
  const selected = listen(owner), sameName = listen(other), list = listen(owner, "*list"), elsewhere = listen(owner, "elsewhere");
  const closed = listen(owner);
  closed.emit("close");
  await Promise.all([svc.checkReminders(), svc.checkReminders()]);
  await svc.checkReminders();
  assert.equal(selected.frames.length, 1);
  assert.match(selected.frames[0], /event: reminder/);
  assert.match(selected.frames[0], /检查库存/);
  for (const target of [sameName, list, elsewhere, closed]) assert.deepEqual(target.frames, []);
  assert.ok(!events.some(([topic, event]) => topic === "*list" && event === "reminder"));
  const sheet = (await svc.get(id)).sheets[0];
  assert.ok(sheet.styles.A1.remind.sentAt);
  assert.equal(sheet.cells.A1, 45658.4);
  assert.equal(sheet.protected.length, 1);
});

test("扫描与发送之间取消提醒时，不会把旧提醒写回或发出", async (t) => {
  const { svc, id, sheet, listen } = await setup(t);
  const target = listen(owner);
  const stale = await svc.store.catalog();
  await svc.apply(id, [{ type: "setCells", sheet, cells: {}, styles: { A1: { remind: null } } }], null, owner);
  svc.store.catalog = async () => stale;
  await svc.checkReminders();
  assert.deepEqual(target.frames, []);
  assert.equal((await svc.get(id)).sheets[0].styles.A1.remind, undefined);
});

test("清空和改值会移除提醒并可撤销，清除格式时保留内容，复制不会再建提醒", () => {
  const s = newSheet("项目");
  s.cells.A1 = 45658.4;
  s.styles.A1 = { remind, b: true };
  for (const edit of [{ type: "clear", what: "content", range: "A1" }, { type: "setCells", cells: { A1: "更新" } }]) {
    const before = { sheets: [s] }, after = structuredClone(before);
    const op = { ...edit, sheet: s.id };
    applyOp(after, op);
    assert.deepEqual(after.sheets[0].styles.A1, { b: true });
    const entry = captureHistory(before, after, [op]);
    applyOp(after, entry.undo[0]);
    assert.deepEqual(after, before);
  }
  applyOp({ sheets: [s] }, { type: "moveRange", sheet: s.id, from: "A1", toCol: 1, toRow: 0, copy: true });
  assert.equal(s.cells.B1, s.cells.A1);
  assert.deepEqual(s.styles.B1, { b: true });
  applyOp({ sheets: [s] }, { type: "clear", what: "format", sheet: s.id, range: "A1" });
  assert.deepEqual(s.styles.A1, { remind });
});

test("提醒按实际收件人数限制 500 人，允许两位同名账号，拒绝不合法的日期、备注和账号", () => {
  const add = (r, value = 45658.4) => {
    const sheet = newSheet("本周");
    applyOp({ sheets: [sheet] }, { type: "setCells", sheet: sheet.id, cells: { B1: value }, styles: { B1: { remind: r } } });
    return sheet.styles.B1.remind;
  };
  const users = ["同名", ...Array.from({ length: 498 }, (_, i) => "访客" + i)];
  const full = { ...remind, users, accounts: [owner, other], note: "核".repeat(1000) };
  const stored = add(full);
  assert.ok(reminderFor(stored, owner));
  assert.ok(reminderFor(stored, other));
  assert.equal(reminderFor(stored, { ...other, id: "third" }), false);
  assert.throws(() => add({ ...full, users: [...users, "超额"] }), /500/);
  assert.throws(() => add({ ...remind, users: [] }), /提醒人/);
  assert.throws(() => add({ ...remind, note: full.note + "字" }), /1,000/);
  assert.throws(() => add({ ...remind, accounts: [owner, { ...owner, label: "手填" }] }), /账号/);
  assert.throws(() => add({ ...remind, users: ["其他姓名"] }), /账号/);
  assert.throws(() => add({ ...remind, at: "明天" }), /时间/);
  assert.throws(() => add(remind, "明天"), /日期/);
});

test("我的提醒只统计当前账号，区分待提醒和到期，跟随插行和取消，不在同名收件人间串联", async () => {
  const { personalReminders, resolveReminder } = await import("../src/shared/reminders.js");
  const a = newSheet("项目"), b = newSheet("明细"), sheets = [a, b];
  const late = { ...remind, id: "rm1", sentAt: "2025-01-01T02:00:04Z" };
  a.cells.C2 = 45658.4;
  a.styles.C2 = { remind: late };
  b.cells.B2 = 45659.4;
  b.cells.C6 = 45660.4;
  b.styles.B2 = { remind: { ...remind, users: ["同名"], accounts: [other] } };
  b.styles.C6 = { remind: { ...remind, at: "2025-01-03T02:00:00Z", note: "联系仓库" } };
  const list = (user) => personalReminders(sheets, user);
  assert.deepEqual(list(owner).map((item) => item.ref), ["C2", "C6"]);
  assert.deepEqual(list(other).map((item) => item.ref), ["B2"]);
  assert.equal(list(null).length, 0);
  const evt = { sheet: a.id, cell: "C2", at: late.at, id: late.id };
  applyOp({ sheets }, { type: "insertRows", sheet: a.id, index: 0, count: 2 });
  assert.equal(resolveReminder(sheets, owner, evt)?.ref, "C4");
  assert.equal(resolveReminder(sheets, other, evt), undefined);
  assert.equal(resolveReminder(sheets, owner, { ...evt, at: "2025-01-01T03:00:00Z" }), undefined);
  applyOp({ sheets }, { type: "clear", sheet: a.id, range: "C4", what: "content" });
  assert.equal(resolveReminder(sheets, owner, evt), undefined);
  assert.deepEqual(list(owner).map((item) => item.ref), ["C6"]);
});
