// 每个人自己的东西：私有评论（飞书「在云文档中发表私有评论」）、关注文档（「关注文档更新」）
// 和通知（「使用当前文档通知功能」）。都不进 Y.Doc——协同文档对所有人同步，私有内容不能放进去。
// 存在数据卷的 personal.json。

import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { McpToolError } from "@t3tools/pac-app-sdk";

import { randomUUID } from "../shared/random.js";
import { who } from "../shared/who.js";

const MAX_NOTES = 200;
// 同一篇文档连续的编辑合成一条通知，间隔超过这么久才另起一条。
const MERGE_MS = 30 * 60 * 1000;

const bad = (msg, code = "invalid_args", status = 400) => Object.assign(new McpToolError(msg), { code, status });
const notFound = (msg) => bad(msg, "not_found", 404);

export class Personal {
  constructor(dataDir, { now = () => Date.now(), onInbox = () => {} } = {}) {
    this.file = join(dataDir, "personal.json");
    this.dir = dataDir;
    this.chain = Promise.resolve();
    this.now = now;
    this.onInbox = onInbox;
    this.inboxes = new Set();
    this.data = null;
  }

  async load() {
    if (this.data) return this.data;
    try {
      const d = JSON.parse(await readFile(this.file, "utf8"));
      this.data = { private: d.private ?? {}, follows: d.follows ?? {}, unfollows: d.unfollows ?? {},
        commentPrefs: d.commentPrefs ?? {}, notes: d.notes ?? {}, mentioned: d.mentioned ?? {}, reminders: d.reminders ?? [] };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.data = { private: {}, follows: {}, unfollows: {}, commentPrefs: {}, notes: {}, mentioned: {}, reminders: [] };
    }
    return this.data;
  }

  async save() {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data));
    await rename(tmp, this.file);
  }

  serial(fn, write = true) {
    const run = async () => {
      await this.load();
      let out;
      try {
        out = await fn(this.data);
        if (typeof write === "function" ? write(out) : write) await this.save();
      } catch (error) {
        // 失败的写入不能留在内存里，被下一次无关操作顺带保存或通知。
        this.data = null;
        this.inboxes.clear();
        throw error;
      }
      if (this.inboxes.size) {
        // 同一笔写入可能有多条通知。落盘后再通知每位收件人一次。
        for (const uid of this.inboxes) this.onInbox(uid);
        this.inboxes.clear();
      }
      return out;
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }

  iso() {
    return new Date(this.now()).toISOString();
  }

  // ---- 私有评论：只有作者自己能看到 ----

  privateList(docId, visitor) {
    return this.serial((d) => (d.private[docId] ?? []).filter((t) => t.ownerId === visitor.id), false);
  }

  privateAdd(docId, { blockId, quote, quoteOffset, text }, visitor) {
    const body = String(text ?? "").trim();
    if (!body) throw bad("评论内容不能为空");
    if (!blockId) throw bad("缺少 blockId");
    return this.serial((d) => {
      const author = who(visitor);
      const thread = {
        id: `p-${randomUUID().slice(0, 8)}`,
        private: true,
        ownerId: visitor.id,
        blockId: String(blockId),
        quote: String(quote ?? "").slice(0, 200),
        ...(Number.isSafeInteger(quoteOffset) && quoteOffset >= 0 ? { quoteOffset } : {}),
        resolved: false,
        createdAt: this.iso(),
        createdBy: author,
        messages: [{ id: randomUUID().slice(0, 8), author, text: body.slice(0, 5000), createdAt: this.iso() }],
      };
      (d.private[docId] ??= []).push(thread);
      return thread;
    });
  }

  privateUpdate(docId, threadId, op, visitor) {
    return this.serial((d) => {
      const list = d.private[docId] ?? [];
      const i = list.findIndex((t) => t.id === threadId && t.ownerId === visitor.id);
      if (i < 0) throw notFound(`没有这个私有评论 ${threadId}`);
      const t = list[i];
      if (op.reply != null) {
        const text = String(op.reply).trim();
        if (!text) throw bad("回复内容不能为空");
        t.messages.push({ id: randomUUID().slice(0, 8), author: who(visitor), text: text.slice(0, 5000), createdAt: this.iso() });
      }
      if (op.resolved != null) t.resolved = !!op.resolved;
      if (op.removeMessage) t.messages = t.messages.filter((m) => m.id !== op.removeMessage);
      if (op.remove || !t.messages.length) {
        list.splice(i, 1);
        return { id: threadId, removed: true };
      }
      return t;
    });
  }

  // ---- 关注 ----
  // 文档创建者默认关注（飞书同样如此），取消后记在 unfollows 里。

  isFollowing(d, docId, visitor, meta) {
    if (d.follows[visitor.id]?.[docId]) return true;
    if (d.unfollows[visitor.id]?.[docId]) return false;
    return !!meta?.createdBy && meta.createdBy.id === visitor.id;
  }

  followState(docId, visitor, meta) {
    return this.serial((d) => ({
      docId, following: this.isFollowing(d, docId, visitor, meta),
      comments: d.commentPrefs[visitor.id]?.[docId] ?? "inherit",
    }), false);
  }

  setFollow(docId, { following, comments }, visitor, meta) {
    if (comments !== undefined && !["all", "involved", "inherit"].includes(comments)) throw bad("请核对评论通知偏好");
    if (following !== undefined && typeof following !== "boolean") throw bad("请核对关注状态");
    return this.serial((d) => {
      if (comments === "inherit") delete d.commentPrefs[visitor.id]?.[docId];
      else if (comments !== undefined) (d.commentPrefs[visitor.id] ??= {})[docId] = comments;
      if (following === true) {
        (d.follows[visitor.id] ??= {})[docId] = this.iso();
        delete d.unfollows[visitor.id]?.[docId];
      } else if (following === false) {
        delete d.follows[visitor.id]?.[docId];
        (d.unfollows[visitor.id] ??= {})[docId] = this.iso();
      }
      return { docId, following: this.isFollowing(d, docId, visitor, meta), comments: d.commentPrefs[visitor.id]?.[docId] ?? "inherit" };
    });
  }

  followers(d, docId, meta) {
    const out = new Set();
    for (const [uid, docs] of Object.entries(d.follows)) if (docs[docId]) out.add(uid);
    const owner = meta?.createdBy?.id;
    if (owner && !d.unfollows[owner]?.[docId]) out.add(owner);
    return out;
  }

  // ---- 通知 ----

  push(d, uid, note) {
    this.inboxes.add(uid);
    const list = (d.notes[uid] ??= []);
    const last = list.find((n) => n.docId === note.docId && n.type === note.type && !n.read);
    if (note.type === "update" && last && this.now() - Date.parse(last.at) < MERGE_MS) {
      last.at = note.at;
      last.count = (last.count ?? 1) + 1;
      last.by = note.by;
      last.title = note.title;
      return;
    }
    list.unshift({ id: randomUUID().slice(0, 8), read: false, ...note });
    list.length = Math.min(list.length, MAX_NOTES);
  }

  // 有人改了文档：通知关注者（不通知自己）。不知道是谁改的就不发——分不清是不是关注者自己。
  docUpdated(docId, meta, visitor, mayNotify = () => true, assignments = [], reviews = []) {
    const by = who(visitor) ?? null;
    if (!meta || !by?.id) return Promise.resolve();
    return this.serial((d) => {
      const notified = new Set();
      for (const { actor, accepted, recipients, blockId, threadId, quote } of reviews) {
        for (const uid of recipients) {
          if (uid === actor.id || !mayNotify(uid)) continue;
          notified.add(uid);
          this.push(d, uid, { type: "review", docId, title: meta.title ?? "", at: this.iso(),
            by: who(actor), accepted, blockId, threadId, quote });
        }
      }
      if (!meta.isTemplate && !meta.versionOf) for (const { task, reason } of assignments) {
        const uid = task.owner.id;
        if (uid === by.id || !mayNotify(uid)) continue;
        notified.add(uid);
        this.push(d, uid, {
          type: "task", docId, title: meta.title ?? "", by, at: this.iso(),
          blockId: task.taskId, text: task.title.slice(0, 200), due: task.due, reason,
        });
      }
      for (const uid of this.followers(d, docId, meta)) {
        if (uid === by.id || notified.has(uid) || !mayNotify(uid)) continue;
        this.push(d, uid, { type: "update", docId, title: meta.title ?? "", by, at: this.iso() });
      }
    });
  }

  // 评论 / 回复：通知关注者和被 @ 的人。mentions 是被 @ 的人的 id。
  commented(docId, meta, { text, quote, mentions = [], threadId }, visitor, participants = [], mayNotify = () => true) {
    if (!meta) throw notFound("文档不存在");
    return this.serial((d) => {
      const by = who(visitor) ?? null;
      const targets = new Map();
      for (const uid of this.followers(d, docId, meta)) targets.set(uid, "comment");
      // 独立偏好只调整旁听的讨论，直接参与、被提及或收到回应仍会提醒。
      for (const [uid, prefs] of Object.entries(d.commentPrefs)) {
        if (prefs[docId] === "all") targets.set(uid, "comment");
        if (prefs[docId] === "involved") targets.delete(uid);
      }
      for (const uid of participants) targets.set(uid, "comment");
      for (const uid of mentions) targets.set(String(uid), "mention");
      let sent = 0;
      for (const [uid, type] of targets) {
        if (uid === by?.id || !mayNotify(uid)) continue;
        this.push(d, uid, {
          type,
          docId,
          title: meta.title ?? "",
          by,
          at: this.iso(),
          text: String(text ?? "").slice(0, 200),
          quote: quote ? String(quote).slice(0, 120) : null,
          threadId: threadId ?? null,
        });
        sent++;
      }
      return { sent };
    });
  }

  // 正文里 @ 的人（飞书 ⋯「提及的人」：未通知 / 已通知，「全部通知」）。通知过的记在 mentioned[docId][uid]。
  mentionState(docId) {
    return this.serial((d) => ({ docId, notified: Object.keys(d.mentioned?.[docId] ?? {}) }), false);
  }

  notifyMentions(docId, meta, ids, visitor) {
    if (!meta) throw notFound("文档不存在");
    return this.serial((d) => {
      const by = who(visitor) ?? null;
      const done = ((d.mentioned ??= {})[docId] ??= {});
      let sent = 0;
      for (const raw of Array.isArray(ids) ? ids.slice(0, 200) : []) {
        const uid = String(raw ?? "").slice(0, 128);
        if (!uid || done[uid]) continue;
        done[uid] = this.iso();
        if (by && uid === by.id) continue;
        this.push(d, uid, { type: "mention", docId, title: meta.title ?? "", by, at: this.iso(), text: "", quote: null, threadId: null, inDoc: true });
        sent++;
      }
      return { docId, sent, notified: Object.keys(done) };
    });
  }

  // 直接给某人发一条通知（转移所有权、权限申请结果等）。
  notify(uid, note) {
    return this.serial((d) => {
      this.push(d, uid, { at: this.iso(), ...note });
    });
  }

  // ---- 权限申请（飞书「申请云文档权限」）：发给所有者，同一人对同一文档同一权限的待处理申请只留一条 ----

  requestAccess(ownerId, note) {
    return this.serial((d) => {
      this.inboxes.add(ownerId);
      const list = (d.notes[ownerId] ??= []);
      const dup = list.find((n) => n.type === "request" && !n.status && n.docId === note.docId && n.perm === note.perm && n.by?.id === note.by?.id);
      if (dup) {
        Object.assign(dup, { at: this.iso(), text: note.text, title: note.title, read: false });
        return dup;
      }
      const item = { id: randomUUID().slice(0, 8), read: false, at: this.iso(), ...note, type: "request" };
      list.unshift(item);
      list.length = Math.min(list.length, MAX_NOTES);
      return item;
    });
  }

  // 所有者处理申请：check(notice) 里校验所有权并授予权限，失败就不改状态。申请人收到结果通知。
  settleRequest(visitor, noticeId, approve, check) {
    return this.serial(async (d) => {
      const n = (d.notes[visitor.id] ?? []).find((x) => x.id === noticeId && x.type === "request");
      if (!n) throw notFound("没有这条申请");
      if (n.status) return n;
      await check?.(n);
      n.status = approve ? "approved" : "rejected";
      this.inboxes.add(visitor.id);
      n.read = true;
      n.settledAt = this.iso();
      if (n.by?.id) {
        this.push(d, n.by.id, { type: approve ? "granted" : "denied", docId: n.docId, title: n.title, perm: n.perm, by: who(visitor) ?? null, at: this.iso() });
      }
      return n;
    });
  }

  notes(visitor, docId, visible = () => true) {
    return this.serial((d) => {
      const list = (d.notes[visitor.id] ?? []).filter(visible);
      const items = docId ? list.filter((n) => n.docId === docId) : list;
      return { items, unread: list.filter((n) => !n.read).length };
    }, false);
  }

  markRead(visitor, ids, visible = () => true) {
    return this.serial((d) => {
      const list = (d.notes[visitor.id] ?? []).filter(visible);
      const all = !Array.isArray(ids);
      for (const n of list) if (!n.read && (all || ids.includes(n.id))) {
        n.read = true;
        this.inboxes.add(visitor.id);
      }
      return { unread: list.filter((n) => !n.read).length };
    });
  }

  // 文档删了：私有评论和关注跟着清掉。
  forgetDoc(docId) {
    return this.serial((d) => {
      delete d.private[docId];
      d.reminders = d.reminders.filter((r) => r.docId !== docId);
      for (const m of [d.follows, d.unfollows, d.commentPrefs]) for (const docs of Object.values(m)) delete docs[docId];
    });
  }
}
