// 工作簿服务：读写、操作重放、回收站、历史版本、在线协作者。HTTP 接口和 MCP 共用。

import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileMeta, finalizeFiles } from "./attachments.js";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { VersionConflictError, VersionedStore } from "@t3tools/pac-app-sdk";
import { reminders, summary, WorkbookStore } from "./workbookIndex.js";

import { applyOp, newSheet, normalizeWorkbook, sheetById, workbookTag } from "../shared/model.js";
import { prepareImports } from "../shared/imports.js";
import { cachedNetFetch } from "./net.js";
import { rememberCommentChanges, verifyCommentRestore } from "./commentHistory.js";
import { checkCommentFiles } from "./commentFiles.js";
import { noteComment, publishCommentNotices } from "./commentNotices.js";
import { cellHistory, cellImage, logCells, priorCells } from "./cellHistory.js";
import { trackLayout } from "./cellLayout.js";
import { snapshotHeader, VersionArchive } from "./versionArchive.js";
import { allows } from "../shared/permissions.js";
import { reminderFor } from "../shared/reminders.js";
import { buildTemplate, templateMessages, TEMPLATES } from "./templates.js";
import { copiedSheets, copyTitle, withCopiedFiles } from "./workbookCopy.js";

const HISTORY_EVERY_MS = 3 * 60 * 1000;
const HISTORY_KEEP = 200;

const PRESENCE_TTL_MS = 45 * 1000;
const PALETTE = ["#3370ff", "#f54a45", "#ff8800", "#34c724", "#7f3bf5", "#00b2b2", "#d136d1", "#ffc60a"];

export function who(visitor) {
  return visitor ? { kind: visitor.kind, id: visitor.id, label: visitor.label } : undefined;
}

export { summary };

function checkVersion(doc, match) {
  if (match != null && match !== "*" && match !== workbookTag(doc.id, doc.version)) {
    throw Object.assign(new Error("表格已发生变化，请核对最新内容后重新操作"), { status: 412, code: "workbook_changed" });
  }
}

function viewKey(visitor) {
  if (visitor?.kind !== "user" || !visitor.id) return null;
  return createHash("sha256").update(visitor.id).digest("hex");
}

function notFound(id) {
  return Object.assign(new Error(`没有这个工作簿：${id}`), { status: 404, code: "not_found" });
}

// 新建和文件导入都通过 SDK 的版本检查和原子写入，避免复制大工作簿回主线程。
export function writeNewBook(store, id, title, visitor, sheets) {
  return store.write(id, 0, () => normalizeWorkbook({
    id, title, createdAt: new Date().toISOString(), createdBy: who(visitor), sheets,
  }), { updatedBy: who(visitor) });
}

export class WorkbookService {
  constructor(dataDir, events) {
    this.dataDir = dataDir;
    this.events = events;
    this.store = new WorkbookStore(join(dataDir, "workbooks"));
    this.recent = new VersionedStore(join(dataDir, "recent"));
    this.historyDir = join(dataDir, "history");
    this.cellLogDir = join(dataDir, "cellhistory");
    this.versionDir = join(dataDir, "versions");
    this.archive = new VersionArchive(this);
    this.fileDir = join(dataDir, "files");
    this.transfers = new Set();
    this.lastSnapshot = new Map();
    this.presence = new Map(); // workbookId -> Map(clientId -> entry)
    this.reminderListeners = new Set();
  }

  async init() {
    await this.store.init();
    await this.recent.init();
    await mkdir(this.historyDir, { recursive: true });
    await mkdir(this.cellLogDir, { recursive: true });
    await mkdir(this.versionDir, { recursive: true });
    await mkdir(this.fileDir, { recursive: true });
    this.reminderTimer = setInterval(() => void this.checkReminders(), 20000);
    this.reminderTimer.unref?.();
    return this;
  }

  // ------------------------------------------------------------ 读

  async list({ view = "recent", query = "", visitor, includeSize = false } = {}) {
    let all = (await this.store.catalog(includeSize)).map(({ book }) => book);
    all = all.filter((d) => (view === "trash" ? d.deletedAt : !d.deletedAt));
    if (view === "starred") all = all.filter((d) => d.starred);
    if (query) {
      const q = query.toLowerCase();
      all = all.filter((d) => String(d.title).toLowerCase().includes(q));
    }
    // 只在用户的首页使用个人访问时间。MCP 仍以最后一次修改为准。
    const key = view === "recent" && viewKey(visitor);
    if (key) {
      const recent = await this.recent.read(key);
      const times = new Map(recent?.items?.map(({ id, at }) => [id, at]));
      for (const book of all) book.viewedAt = times.get(book.id) ?? null;
    }
    const time = (book) => view === "trash" ? book.deletedAt : key ? book.viewedAt ?? book.updatedAt : book.updatedAt;
    all.sort((a, b) => String(time(b)).localeCompare(String(time(a))));
    return all;
  }

  async metadata(id) {
    const entry = await this.store.entry(id);
    if (!entry) throw notFound(id);
    return entry.book;
  }

  // 访问不是编辑。单独保存本人的近期记录，不改工作簿版本、修改人或网关写入回执。
  async recordView(id, visitor) {
    const key = viewKey(visitor);
    if (!key) return;
    if ((await this.metadata(id)).deletedAt) throw notFound(id);
    await this.recent.write(key, null, (current) => {
      const other = (current?.items ?? []).filter((item) => item.id !== id);
      return { items: [{ id, at: new Date().toISOString() }, ...other.slice(0, 499)] };
    });
  }

  async get(id) {
    const doc = await this.store.read(id);
    if (!doc) throw notFound(id);
    delete doc._commentUndo;
    return normalizeWorkbook(doc);
  }

  /** 在预览、刷新、导出和 MCP 取数时都要逐层检查源表的复制权限。 */
  async getImportSource(id, visitor) {
    const doc = await this.get(id);
    if (doc.deletedAt) throw notFound(id);
    if (!allows(doc, visitor, "copy")) throw Object.assign(new Error("源表格仅允许创建者复制数据，无法引用"), { status: 403, code: "forbidden" });
    return doc;
  }

  async getForExport(id, visitor, versionId = null) {
    const doc = await this.get(id);
    if (doc.deletedAt) throw notFound(id);
    if (!allows(doc, visitor, "export")) throw Object.assign(new Error("表格创建者已关闭创建副本、打印和下载权限"), { status: 403, code: "forbidden" });
    if (versionId === null) return doc;
    // 命名版本只提供内容。沿用源表当前的创建者和权限，找不到快照时不能退回最新版。
    const snapshot = await this.archive.read(id, versionId);
    if (!allows(snapshot, visitor, "export")) throw Object.assign(new Error("表格创建者已关闭创建副本、打印和下载权限"), { status: 403, code: "forbidden" });
    return normalizeWorkbook({ ...doc, title: snapshot.title, sheets: snapshot.sheets });
  }

  /** MCP 省略 workbook 时用最近修改的那份。 */
  async resolveId(id) {
    if (id) return String(id);
    const all = await this.list();
    if (!all.length) throw Object.assign(new Error("还没有工作簿"), { status: 404, code: "not_found" });
    return all[0].id;
  }

  // ------------------------------------------------------------ 写

  // 同一次新建的回执可能在网关丢失。用请求标识和网关身份定位该次写入，
  // 不依赖易变的文件名或最近访问列表。单独的锁覆盖复制附件和版本提交。
  async creation(visitor, key, create, onExisting = (doc) => doc) {
    if (key === undefined && create) return create();
    if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) {
      throw Object.assign(new Error("新建请求标识无效"), { status: 400, code: "bad_creation" });
    }
    const id = createHash("sha256").update(JSON.stringify([visitor?.kind, visitor?.id, key])).digest("hex").slice(0, 32);
    return this.store.serialize("creation:" + id, async () => {
      const previous = await this.store.read(id);
      if (previous?.deletedAt) throw Object.assign(new Error("刚创建的表格已移入回收站"), { status: 409, code: "creation_deleted" });
      if (previous) {
        delete previous._commentUndo;
        return onExisting(previous);
      }
      if (!create) throw notFound(id);
      return create(id);
    });
  }

  async create(title, visitor, { template, sheets, sourceFiles, layout, locale } = {}, id = randomUUID().slice(0, 8)) {
    const ui = templateMessages(locale);
    const tpl = template ? TEMPLATES.find((t) => t.id === template) : null;
    if (template && !tpl) throw Object.assign(new Error("找不到该模板，请刷新后重试"), { status: 400, code: "bad_template" });
    const write = () => writeNewBook(this.store, id, title || ui(tpl?.title || "未命名表格"), visitor,
      sheets ?? (tpl ? buildTemplate(tpl, layout === "phone", ui) : [newSheet("Sheet1", "s1")]));
    const doc = await withCopiedFiles(sheets, sourceFiles, join(this.fileDir, id), write);
    this.events.publish("*list", "list", summary(doc));
    return doc;
  }

  /**
   * 在 expectedVersion 上执行一组操作。版本不一致抛 VersionConflictError（带最新版本）。
   * expectedVersion 为 null 时总是在最新版本上执行（MCP 的 rows.append 等）。
   */
  async apply(id, ops, expectedVersion, visitor, { source = "ui", clientId = null, edit, pivotResults, restoredVersion } = {}) {
    if (!Array.isArray(ops) || ops.length === 0) throw Object.assign(new Error("没有操作"), { status: 400, code: "bad_request" });
    const now = new Date().toISOString();
    let before = null;
    const comments = new Map();
    const layout = new Map();
    const doc = await this.store.write(
      id,
      expectedVersion,
      async (current) => {
        if (!current || current.deletedAt) throw notFound(id);
        // SDK 为本次写锁单独解析 current，回调拒绝时整份丢弃。普通输入只保留变更前的单元格，
        // 结构操作和混合批次仍使用独立副本。快照始终在修改前取值、校验全部通过后才落盘。
        const direct = ops.every((op) => op?.type === "setCells");
        const snapshot = this.prepareSnapshot(current, source === "agent" || source === "restore");
        const next = normalizeWorkbook(direct ? { ...current } : structuredClone(current));
        before = direct ? priorCells(next, ops) : current;
        // 仅保留 PAC 已有的 Agent 工具写入例外。网页、旧版接口和历史还原始终按网关身份检查。
        const automation = source === "agent" && ["bot", "thread"].includes(visitor?.kind);
        const ctx = { visitor, now, automation };
        const sources = new Map();
        for (const [seq, op] of ops.entries()) {
          if (source !== "restore" && op) verifyCommentRestore(next, visitor, op);
          trackLayout(layout, next, op, seq);
          if (op.type === "pivot" && op.pivot !== null) {
            // 批次前面的操作也可能刚写入引用公式。读取来源仍按发起者的复制权限检查。
            const imports = await prepareImports(next, (sourceId) => sourceId === id ? Promise.resolve(null) : this.getImportSource(sourceId, visitor), sources);
            applyOp(next, op, { ...ctx, ...imports, netFetch: cachedNetFetch, importSources: sources, pivotResults });
          } else applyOp(next, op, ctx);
          if (op.type === "comment") {
            const sheet = sheetById(next, op.sheet);
            const cell = op.cell.toUpperCase().replaceAll("$", "");
            const items = sheet.comments[cell]?.items ?? [];
            noteComment(comments, sheet, items, op, cell);
            if (op.action === "restore") await checkCommentFiles(this, id, items);
            else if (op.images?.length && op.action === "edit") await checkCommentFiles(this, id, [items.find((it) => it.id === op.itemId)]);
            else if (op.images?.length && (op.action === "add" || op.action === "reply")) await checkCommentFiles(this, id, [items.at(-1)]);
          }
        }
        rememberCommentChanges(current, next, visitor, ops);
        await finalizeFiles(this, id, visitor, ops);
        // Inside the write lock, after validation and before publishing the new version.
        if (snapshot) await this.saveSnapshot(current, snapshot);
        delete next.version;
        delete next.updatedAt;
        delete next.updatedBy;
        return next;
      },
      { updatedBy: who(visitor), edit },
    );
    delete doc._commentUndo;
    await this.store.serialize("log:" + id, () => logCells(this.cellLogDir, before, doc, ops, visitor, layout, restoredVersion)).catch(() => {});
    this.events.publish(id, "change", { ...summary(doc), ops, source, clientId });
    publishCommentNotices(before, doc, visitor, comments, this.reminderListeners);
    this.events.publish("*list", "list", summary(doc));
    return doc;
  }

  async patchMeta(id, patch, match) {
    const doc = await this.store.write(id, null, (current) => {
      if (!current) throw notFound(id);
      checkVersion({ id, version: current.version }, match);
      const next = { ...current, ...patch };
      delete next.version;
      delete next.updatedAt;
      return next;
    }, { keepEdit: !("deletedAt" in patch) });
    this.events.publish(id, "change", { ...summary(doc), ops: [], source: "meta" });
    this.events.publish("*list", "list", summary(doc));
    return doc;
  }

  async trash(id, match) {
    return this.patchMeta(id, { deletedAt: new Date().toISOString() }, match);
  }
  async restore(id, match) {
    return this.patchMeta(id, { deletedAt: null }, match);
  }
  async purge(id, match) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw notFound(id);
    const doc = await this.get(id);
    checkVersion(doc, match);
    if (!doc.deletedAt) throw Object.assign(new Error("表格不在回收站中"), { status: 409, code: "not_in_trash" });
    // 与恢复并发时只删除用户在回收站中看到的版本。
    await this.store.remove(id, doc.version);
    await Promise.all([
      ...[this.historyDir, this.versionDir, this.fileDir].map((dir) => rm(join(dir, id), { recursive: true, force: true })),
      this.store.serialize("log:" + id, () => Promise.all([
        rm(join(this.cellLogDir, id + ".jsonl"), { force: true }),
        rm(join(this.cellLogDir, id), { recursive: true, force: true }),
      ])),
    ]);
    this.events.publish("*list", "list", { id, removed: true });
  }

  async copySource(id, visitor, versionId, expectedVersion) {
    const src = await this.getForExport(id, visitor, versionId);
    if (!versionId && expectedVersion !== undefined && expectedVersion !== src.version)
      throw Object.assign(new Error("原表已更改，请检查最新内容后重试"), { status: 409, code: "source_changed" });
    return { title: src.title, sheets: copiedSheets(src), sourceFiles: join(this.fileDir, id) };
  }

  async duplicate(id, visitor, versionId = null, { title, expectedVersion } = {}, copyId) {
    const src = await this.copySource(id, visitor, versionId, expectedVersion);
    return this.create(copyTitle(title, src.title.slice(0, 197) + " 副本"), visitor, src, copyId);
  }

  // ------------------------------------------------------------ 历史版本

  prepareSnapshot(doc, force) {
    const last = this.lastSnapshot.get(doc.id) ?? 0;
    if (!force && Date.now() - last < HISTORY_EVERY_MS) return;
    return JSON.stringify({ version: doc.version, at: doc.updatedAt, by: doc.updatedBy, title: doc.title, sheets: doc.sheets });
  }

  async saveSnapshot(doc, snapshot) {
    const dir = join(this.historyDir, doc.id);
    await mkdir(dir, { recursive: true });
    const name = `${String(doc.version).padStart(8, "0")}.json`;
    const temp = join(dir, name + "." + randomUUID() + ".tmp");
    try {
      await writeFile(temp, snapshot);
      await rename(temp, join(dir, name));
    } finally {
      await rm(temp, { force: true });
    }
    this.lastSnapshot.set(doc.id, Date.now());
    const files = (await readdir(dir)).filter((f) => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    for (const f of files.slice(0, Math.max(0, files.length - HISTORY_KEEP))) await rm(join(dir, f), { force: true });
  }

  async history(id) {
    if ((await this.get(id)).deletedAt) throw notFound(id);
    const dir = join(this.historyDir, id);
    let files = [];
    try {
      files = (await readdir(dir)).filter((f) => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const out = [];
    for (const f of files) {
      try {
        const snap = await snapshotHeader(join(dir, f));
        if (snap.version !== parseInt(f, 10) || !Number.isFinite(Date.parse(snap.at))) continue;
        out.push({ id: f.replace(/\.json$/, ""), version: snap.version, at: snap.at, by: snap.by });
      } catch {}
    }
    return out;
  }

  async snapshot(id, snapId) {
    if (!/^\d+$/.test(snapId)) throw notFound(snapId);
    if ((await this.get(id)).deletedAt) throw notFound(id);
    try {
      const snap = JSON.parse(await readFile(join(this.historyDir, id, `${snapId}.json`), "utf8"));
      if (snap.version !== Number(snapId) || !Array.isArray(snap.sheets) || !snap.sheets.length ||
          !Number.isFinite(Date.parse(snap.at)) || snap.sheets.some((s) => !s?.cells || typeof s.cells !== "object" || Array.isArray(s.cells))) {
        throw notFound(snapId);
      }
      return normalizeWorkbook(snap);
    } catch {
      throw notFound(snapId);
    }
  }

  async restoreSnapshot(id, snapId, visitor, expectedVersion) {
    // Older clients omit the revision. Pin it before reading the snapshot in that case.
    const version = expectedVersion ?? (await this.get(id)).version;
    const snap = await this.snapshot(id, snapId);
    return this.apply(id, [{ type: "restoreWorkbook", sheets: snap.sheets, title: snap.title }], version, visitor,
      { source: "restore", restoredVersion: snap.version });
  }

  // ------------------------------------------------------------ 在线协作者

  touchPresence(id, clientId, visitor, data) {
    let room = this.presence.get(id);
    if (!room) this.presence.set(id, (room = new Map()));
    const prev = room.get(clientId);
    const color = prev?.color ?? PALETTE[room.size % PALETTE.length];
    room.set(clientId, {
      clientId,
      color,
      name: visitor?.label ?? data.name ?? "访客",
      kind: visitor?.kind ?? "user",
      visitorId: visitor?.id,
      sheet: data.sheet ?? null,
      sel: data.sel ?? null,
      editing: !!data.editing,
      at: Date.now(),
    });
    this.publishPresence(id);
  }

  leavePresence(id, clientId) {
    this.presence.get(id)?.delete(clientId);
    this.publishPresence(id);
  }

  presenceOf(id) {
    const room = this.presence.get(id);
    if (!room) return [];
    const now = Date.now();
    for (const [k, v] of room) if (now - v.at > PRESENCE_TTL_MS) room.delete(k);
    return [...room.values()];
  }

  publishPresence(id) {
    this.events.publish(id, "presence", { users: this.presenceOf(id) });
  }
}

// ------------------------------------------------------------ 单元格历史记录、版本、附件、日期提醒（追加在类外的实现）

WorkbookService.prototype.cellHistory = async function (id, sheetId, ref) {
  const doc = await this.get(id);
  if (doc.deletedAt || !doc.sheets.some((s) => s.id === sheetId)) throw notFound(sheetId);
  return this.store.serialize("log:" + id, () => cellHistory(this.cellLogDir, id, sheetId, ref));
};
WorkbookService.prototype.cellImage = async function (id, name) {
  if ((await this.get(id)).deletedAt) throw notFound(id);
  const result = await cellImage(this.cellLogDir, id, name);
  if (!result) throw notFound(name);
  return result;
};

WorkbookService.prototype.fileMeta = function (id, fid) {
  return fileMeta(this, id, fid);
};

// 复用工作簿的事件流，仅给当前打开该表、且在提醒名单中的访问者推送弹窗。
WorkbookService.prototype.listenReminders = function (id, res, visitor) {
  if (id.startsWith("*")) return;
  const listener = { id, res, visitor };
  this.reminderListeners.add(listener);
  res.once("close", () => this.reminderListeners.delete(listener));
};

// 日期提醒：样式 remind = { at, users, accounts?, note, on, sentAt }；到点后推送 reminder 事件
WorkbookService.prototype.checkReminders = async function () {
  const now = Date.now();
  let all = [];
  try {
    all = await this.store.catalog();
  } catch {
    return;
  }
  for (const { book: doc, next: time } of all) {
    if (doc.deletedAt || time > now) continue;
    const due = [];
    try {
      // 扫描后如有取消、移动或其他修改，版本检查会中止本次发送。
      const sentAt = new Date(now).toISOString();
      const next = await this.store.write(doc.id, doc.version, (current) => {
        if (!current || current.deletedAt) throw notFound(doc.id);
        for (const { sheet, ref, remind } of reminders(current, now)) {
          due.push({ sheet: sheet.id, sheetName: sheet.name, ref, remind });
          remind.sentAt = sentAt;
        }
        if (!due.length) throw new Error("没有待发送的提醒");
        return current;
      }, { keepEdit: true });
      this.events.publish(doc.id, "change", { ...summary(next), source: "meta", ops: [] });
    } catch {
      continue;
    }
    for (const d of due) {
      const evt = { workbook: doc.id, title: doc.title, sheet: d.sheet, sheetName: d.sheetName, cell: d.ref,
        id: d.remind.id, at: d.remind.at, users: d.remind.users ?? [], note: d.remind.note ?? "" };
      const frame = "event: reminder\ndata: " + JSON.stringify(evt) + "\n\n";
      for (const { id, visitor, res } of this.reminderListeners) {
        if (id === doc.id && !res.destroyed && !res.writableEnded && reminderFor(d.remind, visitor)) res.write(frame);
      }
    }
  }
};

export { VersionConflictError };
