import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { schema } from "../src/shared/schema.js";
import { Personal } from "../src/server/personal.js";
import { TaskReminders } from "../src/server/taskReminders.js";
import { bodyRevision } from "../src/server/revisions.js";
import { listTasks } from "../src/shared/tasks.js";

const key = { docId: "d1", taskId: "t1", uid: "person" };
const who = { kind: "user", id: key.uid, label: "负责人" };
const meta = { title: "发布" };
const taskBody = ({ title = "发布前复核", done = false, uid = key.uid } = {}) => schema().nodeFromJSON({
  type: "doc", content: [{
    type: "taskList", attrs: { "block-id": "b1" }, content: [{
      type: "taskItem", attrs: { "block-id": key.taskId, checked: done }, content: [{
        type: "paragraph", content: [{ type: "text", text: title }, { type: "userMention", attrs: { id: uid, label: "负责人" } }],
      }],
    }],
  }],
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "docs-reminders-"));
  const state = { now: Date.parse("2031-06-04T10:00:00Z"), body: taskBody(), doc: meta };
  const now = () => state.now;
  const clocks = [];
  function boot() {
    const personal = new Personal(dir, { now });
    const alarms = new TaskReminders(personal, {
      visibleDoc: () => state.doc, readBody: () => state.body, refresh: () => {}, now,
    });
    clocks.push(alarms);
    return { personal, alarms, alerts: async () => (await personal.notes(who)).items };
  }
  t.after(async () => {
    for (const clock of clocks) clearTimeout(clock.timer);
    await rm(dir, { recursive: true, force: true });
  });
  const first = boot();
  const setup = () => first.alarms.set(key, { at: now() + 600_000, previous: null, expectedRevision: bodyRevision(state.body) });
  return { ...first, state, boot, setup };
}

test("重启后补发到期提醒，读取最新任务内容，同时唤醒也只通知一次", async (t) => {
  const { state, alarms, boot, setup } = await fixture(t);
  await setup();
  clearTimeout(alarms.timer);
  state.now += 800_000;
  state.body = taskBody({ title: "发布前再核对" });
  const after = boot();
  await Promise.all([after.alarms.start(), after.alarms.deliver()]);
  const notes = await after.alerts();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, "发布前再核对");
  assert.equal(notes[0].blockId, key.taskId);
  const again = boot();
  await again.alarms.deliver();
  assert.equal((await again.alerts()).length, 1);
});

test("任务完成、改派、删除、失去阅读权限后，旧的提醒不能在重新打开时复活", async (t) => {
  const { state, alarms, setup, alerts } = await fixture(t);
  for (const change of ["done", "move", "remove", "revoke"]) {
    await setup();
    if (change === "revoke") {
      state.doc = null;
      await alarms.prune();
      state.doc = meta;
    } else {
      const task = listTasks(taskBody({ done: change === "done", uid: change === "move" ? "other" : key.uid }))[0].task;
      await alarms.prune(key.docId, change === "remove" ? new Map() : new Map([[task.taskId, task]]));
    }
    state.now += 700_000;
    await alarms.deliver();
    assert.deepEqual(await alerts(), []);
  }
});

test("到时再次核验授权和负责人，提醒写盘失败可以重试，未确认的通知不显示", async (t) => {
  const { state, personal, alarms, setup, alerts } = await fixture(t);
  await setup();
  state.now += 700_000;
  state.body = taskBody({ uid: "other" });
  await alarms.deliver();
  assert.deepEqual(await alerts(), []);
  state.body = taskBody();
  await setup();
  state.now += 700_000;
  state.doc = null;
  await alarms.deliver();
  assert.deepEqual(await alerts(), []);
  state.doc = meta;
  await setup();
  state.now += 700_000;
  const save = personal.save;
  personal.save = async () => { throw new Error("disk offline"); };
  await assert.rejects(alarms.deliver(), /disk offline/);
  personal.save = save;
  assert.deepEqual(await alerts(), []);
  await alarms.deliver();
  assert.equal((await alerts()).length, 1);
});
