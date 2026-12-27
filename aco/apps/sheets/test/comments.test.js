import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbookService } from "../src/server/workbooks.js";
import { applyOp, newSheet } from "../src/shared/model.js";
import { captureHistory, matchesHistory } from "../src/shared/history.js";
import { shiftTargets, validTargets } from "../src/shared/commentMentions.js";

const owner = { id: "owner", kind: "user", label: "赵云" };
const author = { id: "author", kind: "user", label: "赵云" };
const guest = { id: "guest", kind: "user", label: "赵云" };
const bot = { ...author, kind: "bot" };
const at = "2026-01-02T03:04:05.000Z";
const op = (action, fields = {}) => ({ type: "comment", sheet: "s1", cell: "A1", action, at, ...fields });
const run = (doc, visitor, change) => applyOp(doc, change, { visitor });
const add = op("add", { itemId: "m1", id: "t1", text: "确认 @王丽 数据", author: "冒名", mentions: ["伪造"] });
const reply = op("reply", { itemId: "m2", threadId: "t1", text: "收到" });

test("重建服务后仍能还原删行前的原始评论，回执不携带结构操作的校验摘要", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sheets-comment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const startService = async () => {
    const service = await new WorkbookService(dir, { publish() {} }).init();
    clearInterval(service.reminderTimer);
    return service;
  };
  const svc = await startService();
  const original = await svc.create("评论", owner);
  const written = await svc.apply(original.id, [add], original.version, author);
  const removed = await svc.apply(original.id, [{ type: "deleteRows", sheet: "s1", index: 0, count: 1 }], written.version, guest);
  assert.equal(removed._commentUndo, undefined);
  const next = await startService();
  assert.equal((await next.get(original.id))._commentUndo, undefined);
  const restored = await next.apply(original.id, [{ type: "restoreWorkbook", sheets: written.sheets }], removed.version, guest);
  assert.deepEqual(restored.sheets[0].comments, written.sheets[0].comments);
});

test("表情按网关账号计数，重放不重复，不能替同名用户取消回应或通过还原伪造回应", () => {
  const doc = start();
  const thread = doc.sheets[0].comments.A1;
  const item = thread.items[0];
  const react = op("react", { itemId: item.id, emoji: "👍", active: true, by: owner });
  for (const actor of [guest, guest, bot, author, guest]) run(doc, actor, react);
  assert.deepEqual(item.reactions.map((r) => r.by), [guest, bot, author]);
  for (const actor of [owner, bot, bot]) run(doc, actor, { ...react, active: false });
  assert.deepEqual(item.reactions.map((r) => r.by), [guest, author]);
  assert.throws(() => run(doc, author, { ...react, emoji: "not an emoji" }), { status: 400 });
  assert.throws(() => run(doc, guest, { ...react, active: "yes" }), { status: 400 });
  const forged = structuredClone(thread);
  forged.items[0].reactions[0].by = owner;
  assert.throws(() => run(doc, author, op("restore", { thread: forged })), { status: 403 });
  assert.deepEqual(item.reactions.map((r) => r.by), [guest, author]);
});

test("允许只发图片，校验图片上限和内容，编辑留言不能覆盖别人刚在另一设备换的图片", () => {
  const doc = start();
  const image = { id: "f1", name: "验收.png", type: "image/png", size: 15 };
  const change = { ...add, cell: "$b$2", id: "t2", text: "", images: [image] };
  for (const images of [[], null, [null], [{ ...image, id: "../f" }], [{ ...image, size: 0 }],
    [{ ...image, type: "image/svg+xml" }], [{ ...image, size: 20971521 }], Array(10).fill(image)]) {
    assert.throws(() => run(doc, author, { ...change, images }), { status: 400 });
  }
  const before = structuredClone(doc);
  run(doc, author, change);
  assert.equal(doc.sheets[0].comments.B2.items[0].images.length, 1);
  const history = captureHistory(before, doc, [change]);
  assert.equal(history.undo[0].cell, "B2");
  const edit = op("edit", { cell: "B2", itemId: "m1", expectedText: "", expectedEditedAt: null, text: "", images: [{ ...image, id: "f2" }] });
  run(doc, author, edit);
  assert.throws(() => run(doc, author, { ...edit, text: "不应覆盖", images: [] }), { status: 400 });
  assert.equal(doc.sheets[0].comments.B2.items[0].images[0].id, "f2");
});

test("同名提及保存选中账号和位置，插入、删除、修改姓名与中英文混排都能核对目标", () => {
  const target = { ...guest, start: 0 };
  const duplicate = { ...author, start: 4 };
  const text = "@赵云 @赵云 ";
  for (const [caret, id] of [[0, author.id], [4, guest.id]]) {
    const result = shiftTargets(text, "@赵云 ", [target, duplicate], undefined, caret);
    assert.equal(result.length, 1);
    assert.equal(result[0].id, id);
    assert.equal(result[0].start, 0);
  }
  assert.deepEqual(shiftTargets("@赵云 ", "😀@赵云 ", [target]), [{ ...target, start: 2 }]);
  assert.deepEqual(shiftTargets("@赵云 ", "@赵云2 ", [target]), []);
  assert.deepEqual(shiftTargets("@赵云 ", "@赵四 ", [target]), []);
  assert.equal(validTargets("@赵云", [{ ...target, start: -1 }]), false);
  assert.equal(validTargets("@赵云", [target, target]), false);
  assert.equal(validTargets("@赵云", [{ ...target, label: "王五" }]), false);
  const doc = start();
  const targets = [{ ...guest, label: "Mary Chen", start: 2 }];
  run(doc, author, op("edit", { itemId: "m1", text: "  @Mary Chen 请 @助理 确认", targets }));
  const edited = doc.sheets[0].comments.A1.items[0];
  assert.deepEqual(edited.mentions, ["Mary Chen", "助理"]);
  assert.equal(edited.targets[0].start, 0);
  assert.throws(() => run(doc, guest, { ...reply, text: "冒用", targets }), { status: 400 });
});

test("仅向当前表的相关账号发送评论提示，回应只提示留言人，失败和重复提交不产生额外通知", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sheets-notice-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const svc = await new WorkbookService(dir, { publish() {} }).init();
  clearInterval(svc.reminderTimer);
  const original = await svc.create("评论", owner);
  const listen = (v, id = original.id) => {
    const res = new EventEmitter();
    const inbox = [];
    res.write = (data) => inbox.push(JSON.parse(data.split("data: ")[1]));
    svc.listenReminders(id, res, v);
    return inbox;
  };
  const ownerNotes = listen(owner), authorNotes = listen(author), guestNotes = listen(guest);
  const skipped = [listen(null), listen(bot), listen(guest, "other"), listen({ ...guest, id: "third" })];
  const submit = (v, ...ops) => svc.apply(original.id, ops, null, v);
  const mention = { ...add, text: "请 @赵云 确认", targets: [{ ...guest, start: 2 }] };
  await assert.rejects(submit(author, mention, { ...add, text: "相同 ID" }));
  assert.deepEqual(ownerNotes, []);
  await submit(author, mention);
  assert.equal(ownerNotes[0].kind, "comment");
  assert.deepEqual(guestNotes.map((n) => n.kind), ["mention"]);
  assert.deepEqual(authorNotes, []);
  await submit(author, { ...mention, action: "edit", text: "请 @赵云 确认范围" });
  assert.equal(guestNotes.length, 1);
  const reaction = op("react", { itemId: "m1", emoji: "✅", active: true });
  await submit(guest, reaction);
  await submit(guest, reaction);
  assert.equal(ownerNotes.length, 1);
  assert.deepEqual(authorNotes.map((n) => n.kind), ["reaction"]);
  await submit(guest, { ...reply, text: "收到 @赵云" });
  assert.equal(authorNotes.at(-1).kind, "reply");
  assert.equal(guestNotes.length, 1);
  for (const inbox of skipped) assert.deepEqual(inbox, []);
});

function start() {
  const doc = { createdBy: owner, sheets: [newSheet("意见", "s1")] };
  run(doc, author, add);
  return doc;
}

test("评论由网关账号署名，正文决定 @ 名单，同名者、同 ID 机器人和创建者不能改写他人的留言", () => {
  const doc = start(), sheet = doc.sheets[0];
  const item = sheet.comments.A1.items[0];
  assert.deepEqual(item.by, { kind: "user", id: "author" });
  assert.equal(item.author, "赵云");
  assert.deepEqual(item.mentions, ["王丽"]);
  const edit = op("edit", { itemId: "m1", expectedText: item.text, text: " @王明 更新 @王明 " });
  for (const actor of [guest, owner, bot, null]) assert.throws(() => run(doc, actor, edit), { status: 403 });
  run(doc, { ...author, label: "改过名" }, edit);
  assert.equal(item.text, "@王明 更新 @王明");
  assert.deepEqual(item.mentions, ["王明"]);
  assert.equal(item.editedAt, at);
  assert.throws(() => run(doc, author, edit), /最新内容/);
  run(doc, author, op("edit", { itemId: item.id, text: "已改" }));
  assert.equal(item.mentions, undefined);
  for (const change of [op("add", { text: "   " }), op("add", { text: "重复", itemId: "m1" }),
    op("add", { text: "冲突", cell: "A2", id: "t1" }), op("add", { text: "越界", cell: "A100001" }),
    op("reply", { threadId: "old", text: "地址被重新使用" })]) {
    assert.throws(() => run(doc, author, change), { status: 400 });
  }
});

test("已解决讨论再发言保留原回复，作者可删本人一条，整条讨论和范围清除需要相应权限", () => {
  const doc = start(), s = doc.sheets[0];
  run(doc, guest, reply);
  run(doc, author, op("resolve"));
  assert.throws(() => run(doc, guest, op("reply", { text: "滞后" })), /最新内容/);
  run(doc, author, op("add", { text: "再次讨论", itemId: "m3" }));
  assert.equal(s.comments.A1.id, "t1");
  assert.equal(s.comments.A1.resolved, undefined);
  for (const change of [op("delete"), op("deleteItem", { itemId: "m2" }),
    { type: "clear", sheet: s.id, what: "comments", range: "A1:B1" },
    { type: "clear", sheet: s.id, what: "all", ranges: ["B3", "A1"] }]) {
    assert.throws(() => run(doc, author, change), { status: 403 });
  }
  assert.equal(s.comments.A1.items.length, 3);
  run(doc, author, op("deleteItem", { itemId: "m1" }));
  assert.deepEqual(s.comments.A1.items.map((it) => it.id), ["m2", "m3"]);
  run(doc, owner, op("delete"));
  assert.equal(s.comments.A1, undefined);
});

test("撤销只检查目标讨论，普通单元格与其他评论不受影响，不接受借还原操作伪造他人发言", () => {
  const doc = start(), s = doc.sheets[0], before = structuredClone(doc);
  run(doc, guest, reply);
  const history = captureHistory(before, doc, [reply]);
  run(doc, author, op("add", { cell: "B2", text: "另一处" }));
  s.cells.C7 = "他人新改动";
  assert.equal(history.undo[0].type, "comment");
  assert.ok(matchesHistory(doc, history.redo, history.constraints));
  run(doc, guest, history.undo[0]);
  assert.equal(s.comments.A1.items.length, 1);
  assert.equal(s.comments.B2.items[0].text, "另一处");
  assert.equal(s.cells.C7, "他人新改动");
  assert.ok(matchesHistory(doc, history.undo, history.constraints));
  assert.throws(() => run(doc, author, history.redo[0]), { status: 403 });
  run(doc, guest, history.redo[0]);
  run(doc, owner, op("reply", { text: "协作者回复" }));
  assert.ok(!matchesHistory(doc, history.redo, history.constraints));
  assert.throws(() => run(doc, guest, history.undo[0]), { status: 403 });
});
