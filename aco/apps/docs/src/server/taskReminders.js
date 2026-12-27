import { McpToolError } from "@t3tools/pac-app-sdk";
import { listTasks } from "../shared/tasks.js";
import { bodyRevision, checkRevision } from "./revisions.js";

const fail = (message, status = 409) => Object.assign(new McpToolError(message), {
  code: status === 400 ? "invalid_args" : status === 403 ? "permission_denied" : "version_conflict", status,
});
const matches = (a, b) => a.docId === b.docId && a.taskId === b.taskId && a.uid === b.uid;

// 个人提醒只保存身份、任务标识和一个绝对时间。触发时重新读取正文和权限，
// 撤销提醒与插入通知共用一次原子保存。服务重启时只需重新装载最近一次提醒。
export class TaskReminders {
  constructor(personal, { visibleDoc, readBody, refresh, now = () => Date.now() }) {
    this.personal = personal;
    this.visibleDoc = visibleDoc;
    this.readBody = readBody;
    this.refresh = refresh;
    this.now = now;
  }

  arm(rows) {
    clearTimeout(this.timer);
    if (!rows.length) return;
    const next = rows.reduce((min, r) => Math.min(min, r.at), Infinity);
    // Node 的超长 timeout 会被截成 1 ms。长时间提醒分段等待。
    const delay = Math.max(0, Math.min(2_147_000_000, next - this.now()));
    this.timer = setTimeout(() => this.start(), delay);
    this.timer.unref();
  }

  async start() {
    try {
      await this.deliver();
    } catch (error) {
      // 一次读写失败不阻止文档应用启动，保留未发送的提醒并重试。
      console.error("[docs] task reminder delivery failed", error);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.start(), 30_000);
      this.timer.unref();
    }
  }

  async update(fn) {
    const { rows, changed } = await this.personal.serial(async (data) => {
      const changed = new Set();
      await fn(data, changed);
      return { rows: data.reminders, changed };
    }, (out) => out.changed.size > 0);
    this.arm(rows);
    for (const uid of changed) this.refresh(uid);
  }

  async attach(uid, tasks) {
    const times = await this.personal.serial((data) => new Map(data.reminders
      .filter((r) => r.uid === uid).map((r) => [r.docId + "/" + r.taskId, r.at])), false);
    return tasks.map((task) => ({ ...task, remindAt: times.get(task.docId + "/" + task.taskId) ?? null }));
  }

  async set(key, { at, previous, expectedRevision }) {
    if (at !== null && (!Number.isSafeInteger(at) || at <= this.now() || !Number.isFinite(new Date(at).getTime()))) {
      throw fail("请选择未来的提醒时间", 400);
    }
    await this.update(async (data, changed) => {
      const found = data.reminders.find((r) => matches(r, key));
      if ((found?.at ?? null) !== previous) throw fail("提醒已更改，请刷新后核对");
      if (at !== null) {
        const body = await this.readBody(key.docId);
        const targets = listTasks(body).filter(({ task }) => task.taskId === key.taskId);
        const task = targets.length === 1 && targets[0].task;
        if (!this.visibleDoc(key) || !task || task.owner?.id !== key.uid) throw fail("只能为自己负责的任务设置提醒", 403);
        checkRevision(bodyRevision(body), expectedRevision);
        if (task.done || task.pending) throw fail("任务已完成或仍有待审的修改");
      }
      data.reminders = data.reminders.filter((r) => !matches(r, key));
      if (at !== null) data.reminders.push({ ...key, at });
      changed.add(key.uid);
    });
    return { remindAt: at };
  }

  // 处理改派、完成、删除和权限变化。只检查实际有提醒的任务。
  prune(docId, tasks) {
    return this.update((data, changed) => {
      data.reminders = data.reminders.filter((r) => {
        if (docId && r.docId !== docId) return true;
        const task = tasks?.get(r.taskId);
        if (this.visibleDoc(r) && (!tasks || (task?.owner?.id === r.uid && !task.done))) return true;
        changed.add(r.uid);
        return false;
      });
    });
  }

  deliver() {
    return this.update(async (data, changed) => {
      const due = data.reminders.filter((r) => r.at <= this.now());
      const byDoc = new Map();
      for (const r of due) {
        if (this.visibleDoc(r) && !byDoc.has(r.docId)) byDoc.set(r.docId, listTasks(await this.readBody(r.docId)));
      }
      for (const r of due) {
        changed.add(r.uid);
        const meta = this.visibleDoc(r);
        const entries = byDoc.get(r.docId)?.filter(({ task }) => task.taskId === r.taskId);
        if (!meta || entries?.length !== 1) continue;
        const { task } = entries[0];
        if (task.owner?.id !== r.uid || task.done || task.pending) continue;
        this.personal.push(data, r.uid, {
          type: "task", reason: "reminder", docId: r.docId, blockId: r.taskId, by: null,
          title: meta.title, text: task.title.slice(0, 200), due: task.due, at: this.personal.iso(),
        });
      }
      const sent = new Set(due);
      data.reminders = data.reminders.filter((r) => !sent.has(r));
    });
  }
}
