// 文档的所有权、密级、权限设置与存储空间（飞书「查看云文档创建者、所有者和协作者」「转移云文档所有权」
// 「为云文档设置密级」「设置云文档分享、复制、下载、评论等权限」「申请云文档权限」「查看并管理云文档存储空间」）。
//
// 元数据字段（都在 <id>.json 里，见 store.js 的 DECOR_KEYS）：
//   owner          所有者（访客对象）；没有时用创建者（仅当创建者是人）。
//   classification 密级 public / internal / confidential / secret；没有就是未设置。
//   perms          { copy, export, comment }："all" 所有人 / "owner" 仅所有者；没设的项继承上级文档。
//   allow          { copy: [id], export: [id], comment: [id] }：申请后被所有者同意的人。
//   hideAvatars    点赞者和访问者头像只对所有者可见，其他人只看到人数。
//   visitCount     打开次数。

import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import * as Y from "yjs";
import { McpToolError } from "@t3tools/pac-app-sdk";

import { who } from "../shared/who.js";

export const PERM_KEYS = ["copy", "export", "comment"];
export const LEVELS = ["public", "internal", "confidential", "secret"];
export const LEVEL_NAMES = { public: "公开", internal: "内部", confidential: "机密", secret: "绝密" };
export const PERM_NAMES = { copy: "复制内容", export: "创建副本、打印、导出和下载", comment: "评论" };
// 机密、绝密文档：复制和导出至少是「仅所有者」。
const STRICT_LEVELS = new Set(["confidential", "secret"]);
const ASSET_RE = /api\/assets\/([a-f0-9]{32}\.[a-z0-9]{1,8})/g;

const fail = (code, message, status, data) => Object.assign(new McpToolError(message), { code, status, ...(data ? { data } : {}) });
const forbidden = (message, data) => fail("permission_denied", message, 403, data);
const bad = (message) => fail("invalid_args", message, 400);
const notFound = (id) => fail("not_found", `没有这份文档：${id}`, 404);

const personOf = (v) => {
  if (!v || typeof v !== "object" || typeof v.id !== "string" || !v.id) return null;
  return { kind: "user", id: v.id.slice(0, 128), label: String(v.label ?? v.id).slice(0, 64) };
};
const key = (v) => `${v.kind ?? "user"}:${v.id}`;

export class DocSettings {
  constructor({ store, history, personal, collab, dataDir, graceMs }) {
    this.store = store;
    this.history = history;
    this.personal = personal;
    this.collab = collab;
    this.dataDir = dataDir;
    // 刚上传、还没写进文档的附件不清理。
    this.graceMs = graceMs ?? Number(process.env.PAC_DOCS_ASSET_GRACE_MS ?? 10 * 60 * 1000);
  }

  meta(id) {
    const m = this.store.get(id);
    if (!m) throw notFound(id);
    return m;
  }

  // ---- 所有者 ----

  ownerOf(meta) {
    if (meta?.owner?.id) return meta.owner;
    const c = meta?.createdBy;
    return c?.id && (c.kind ?? "user") === "user" ? c : null;
  }

  // 没有所有者的文档（旧文档、Agent 创建的）任何人都能管理，转移所有权就是认领。
  isOwner(meta, visitor) {
    if (!visitor?.id || visitor.kind !== "user") return false;
    const owner = this.ownerOf(meta);
    return !owner || owner.id === visitor.id;
  }

  requireOwner(meta, visitor) {
    if (!this.isOwner(meta, visitor)) {
      throw forbidden("只有文档所有者可以进行此操作", { docId: meta.id, owner: this.ownerOf(meta) });
    }
  }

  // ---- 权限 ----

  chain(meta) {
    const out = [];
    const seen = new Set();
    let cur = meta;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.push(cur);
      cur = cur.parentId ? this.store.get(cur.parentId) : null;
    }
    return out;
  }

  // 某项权限的设置：自己没设就沿父文档往上找（文件夹的设置应用到子文档）。
  setting(meta, perm) {
    for (const m of this.chain(meta)) {
      const value = m.perms?.[perm];
      if (value === "all" || value === "owner") return { value, from: m.id, inherited: m.id !== meta.id };
    }
    return { value: "all", from: null, inherited: false };
  }

  effective(meta, perm) {
    const s = this.setting(meta, perm);
    if (perm !== "comment" && STRICT_LEVELS.has(meta.classification) && s.value === "all") {
      return { value: "owner", from: meta.id, inherited: false, byLevel: true };
    }
    return s;
  }

  allowListed(meta, perm, visitor) {
    if (!visitor?.id) return false;
    return this.chain(meta).some((m) => (m.allow?.[perm] ?? []).some((p) => p.id === visitor.id));
  }

  can(meta, visitor, perm) {
    if (this.isOwner(meta, visitor)) return true;
    if (this.effective(meta, perm).value === "all") return true;
    return this.allowListed(meta, perm, visitor);
  }

  assert(id, visitor, perm) {
    const meta = this.meta(id);
    if (this.can(meta, visitor, perm)) return meta;
    const eff = this.effective(meta, perm);
    const why = eff.byLevel ? `该文档密级为「${LEVEL_NAMES[meta.classification]}」，` : "";
    throw forbidden(`${why}文档所有者已限制${PERM_NAMES[perm]}，可以向所有者申请权限`, {
      docId: id, perm, owner: this.ownerOf(meta), requestable: !!this.ownerOf(meta),
    });
  }

  // ---- 读：文档信息 + 权限设置 ----

  async view(id, visitor) {
    const meta = this.meta(id);
    const isOwner = this.isOwner(meta, visitor);
    const perms = {};
    const can = {};
    for (const p of PERM_KEYS) {
      perms[p] = this.effective(meta, p);
      can[p] = this.can(meta, visitor, p);
    }
    return {
      docId: id,
      owner: this.ownerOf(meta),
      creator: meta.createdBy ?? null,
      isOwner,
      classification: meta.classification ?? null,
      perms,
      ownPerms: meta.perms ?? {},
      can,
      hideAvatars: !!meta.hideAvatars,
      visitCount: meta.visitCount ?? 0,
      likeCount: (meta.likes ?? []).length,
      allow: isOwner ? meta.allow ?? {} : undefined,
      collaborators: await this.collaborators(meta),
    };
  }

  // 协作者：编辑过（历史版本作者、最近修改者）或评论过的人和 Agent，按最近出现排序。
  async collaborators(meta) {
    const out = new Map();
    const add = (v, at, role) => {
      if (!v?.id) return;
      const k = key(v);
      const cur = out.get(k);
      if (!cur) out.set(k, { ...who(v), at: at ?? null, roles: [role] });
      else {
        if (at && (!cur.at || at > cur.at)) cur.at = at;
        if (!cur.roles.includes(role)) cur.roles.push(role);
      }
    };
    add(meta.createdBy, meta.createdAt, "edit");
    add(meta.updatedBy, meta.updatedAt, "edit");
    for (const e of (await this.history?.index(meta.id).catch(() => [])) ?? []) {
      for (const a of e.authors ?? []) add(a, e.at, "edit");
    }
    try {
      await this.collab.readDoc(meta.id, (_pm, document) => {
        document.getMap("comments").forEach((t) => {
          for (const m of t?.messages ?? []) add(m.author, m.createdAt, "comment");
        });
      });
    } catch {}
    return [...out.values()].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
  }

  // 认识的人：在文档、历史、通知里出现过的用户（转移所有权时从中挑选）。
  async people() {
    const out = new Map();
    const add = (v) => {
      if (!v?.id || (v.kind ?? "user") !== "user") return;
      out.set(v.id, { kind: "user", id: v.id, label: v.label ?? v.id });
    };
    for (const m of this.store.metas.values()) {
      [m.createdBy, m.updatedBy, m.owner, m.trashedBy, ...(m.likes ?? [])].forEach(add);
      for (const list of Object.values(m.allow ?? {})) list.forEach(add);
      for (const e of (await this.history?.index(m.id).catch(() => [])) ?? []) (e.authors ?? []).forEach(add);
    }
    const data = await this.personal?.load().catch(() => null);
    for (const [uid, notes] of Object.entries(data?.notes ?? {})) {
      for (const n of notes) add(n.by);
      if (!out.has(uid)) {
        const self = notes.find((n) => n.by?.id === uid);
        if (self) add(self.by);
      }
    }
    return [...out.values()].sort((a, b) => a.label.localeCompare(b.label, "zh"));
  }

  // ---- 写（只有所有者）----

  async update(id, visitor, body = {}) {
    const meta = this.meta(id);
    this.requireOwner(meta, visitor);
    const patch = {};
    if (body.classification !== undefined) {
      if (body.classification !== null && body.classification !== "" && !LEVELS.includes(body.classification)) throw bad("未知的密级");
      patch.classification = body.classification || null;
    }
    if (body.perms && typeof body.perms === "object") {
      const next = { ...(meta.perms ?? {}) };
      for (const p of PERM_KEYS) {
        if (!(p in body.perms)) continue;
        const v = body.perms[p];
        if (v === null || v === "" || v === "inherit") delete next[p];
        else if (v === "all" || v === "owner") next[p] = v;
        else throw bad(`权限 ${p} 只能是 all / owner`);
      }
      patch.perms = Object.keys(next).length ? next : null;
    }
    if (body.hideAvatars !== undefined) patch.hideAvatars = body.hideAvatars ? true : null;
    if (Array.isArray(body.revoke)) {
      // 收回之前同意过的申请：[{ perm, id }]
      const allow = structuredClone(meta.allow ?? {});
      for (const r of body.revoke) if (allow[r?.perm]) allow[r.perm] = allow[r.perm].filter((p) => p.id !== r.id);
      for (const p of Object.keys(allow)) if (!allow[p].length) delete allow[p];
      patch.allow = Object.keys(allow).length ? allow : null;
    }
    if (Object.keys(patch).length) await this.store.update(id, patch, visitor);
    return this.view(id, visitor);
  }

  async grant(id, perm, person) {
    if (!PERM_KEYS.includes(perm)) throw bad("未知的权限");
    const p = personOf(person);
    if (!p) throw bad("缺少申请人");
    const meta = this.meta(id);
    const allow = structuredClone(meta.allow ?? {});
    const list = allow[perm] ?? [];
    if (!list.some((x) => x.id === p.id)) list.push({ ...p, at: new Date().toISOString() });
    allow[perm] = list;
    return this.store.update(id, { allow });
  }

  // 转移所有权：单篇或批量。不是所有者的文档跳过并说明原因。
  async transfer(ids, visitor, target) {
    const owner = personOf(target);
    if (!owner) throw bad("请选择新的所有者");
    const list = [...new Set((Array.isArray(ids) ? ids : [ids]).filter((x) => typeof x === "string"))];
    if (!list.length) throw bad("请选择要转移的文档");
    const transferred = [];
    const skipped = [];
    for (const id of list) {
      const meta = this.store.get(id);
      if (!meta) {
        skipped.push({ id, reason: "文档不存在" });
        continue;
      }
      if (!this.isOwner(meta, visitor)) {
        skipped.push({ id, title: meta.title, reason: "你不是这篇文档的所有者" });
        continue;
      }
      await this.store.update(id, { owner: { ...owner, at: undefined } }, visitor);
      transferred.push(id);
      if (owner.id !== visitor.id) {
        await this.personal?.notify(owner.id, { type: "owner", docId: id, title: meta.title, by: who(visitor) }).catch(() => {});
      }
    }
    return { transferred, skipped, owner };
  }

  // 申请权限：通知所有者。
  async request(id, visitor, perm, text) {
    if (!PERM_KEYS.includes(perm)) throw bad("未知的权限");
    const meta = this.meta(id);
    if (!visitor?.id) throw forbidden("请先登录");
    if (this.can(meta, visitor, perm)) return { already: true };
    const owner = this.ownerOf(meta);
    if (!owner) throw bad("这篇文档没有所有者");
    const notice = await this.personal.requestAccess(owner.id, {
      docId: id, title: meta.title, perm, by: who(visitor), text: String(text ?? "").slice(0, 200),
    });
    return { sent: true, owner, requestId: notice.id };
  }

  // ---- 存储空间 ----

  async walk(dir, visit) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) await this.walk(full, visit);
      else if (e.isFile()) await visit(full, e.name);
    }
  }

  async scan() {
    await this.collab?.flush?.().catch?.(() => {});
    const sizes = { docs: 0, history: 0, assets: 0, other: 0 };
    // asset → { docs:Set, history:Set, other:boolean }
    const refs = new Map();
    const ref = (name) => {
      let r = refs.get(name);
      if (!r) refs.set(name, (r = { docs: new Set(), history: new Set(), other: false }));
      return r;
    };
    const assetsDir = this.store.assetsDir;
    const assets = [];
    const scanText = (buf, fn) => {
      const text = buf.toString("latin1");
      for (const m of text.matchAll(ASSET_RE)) fn(ref(m[1]));
    };
    await this.walk(this.dataDir, async (full, name) => {
      const st = await stat(full).catch(() => null);
      if (!st) return;
      const rel = relative(this.dataDir, full).split(sep);
      const top = rel.length > 1 ? rel[0] : "";
      if (full.startsWith(assetsDir + sep)) {
        sizes.assets += st.size;
        if (rel.length === 2) assets.push({ name, size: st.size, mtime: st.mtimeMs });
        return;
      }
      if (name.endsWith(".tmp")) return;
      const bucket = top === "docs" ? "docs" : top === "history" ? "history" : "other";
      sizes[bucket] += st.size;
      if (st.size > 64 * 1024 * 1024) return;
      const buf = await readFile(full).catch(() => null);
      if (!buf) return;
      if (bucket === "docs") {
        const docId = name.replace(/\.(json|ydoc)$/, "");
        scanText(buf, (r) => r.docs.add(docId));
      } else if (bucket === "history") {
        scanText(buf, (r) => r.history.add(rel[1]));
      } else scanText(buf, (r) => (r.other = true));
    });
    // 正在编辑、还没落盘的内容
    for (const [docId, document] of this.collab?.hocuspocus?.documents ?? []) {
      try {
        scanText(Buffer.from(Y.encodeStateAsUpdate(document)), (r) => r.docs.add(docId));
      } catch {}
    }
    return { sizes, refs, assets };
  }

  unreferenced(asset, refs, now = Date.now()) {
    const r = refs.get(asset.name);
    const used = r && (r.docs.size || r.history.size || r.other);
    return !used && now - asset.mtime >= this.graceMs;
  }

  async storage({ limit = 30 } = {}) {
    const { sizes, refs, assets } = await this.scan();
    const now = Date.now();
    const docInfo = (id) => {
      const m = this.store.get(id);
      return { id, title: m?.title ?? "（已删除的文档）", trashed: !!m?.trashedAt, missing: !m };
    };
    let unusedCount = 0;
    let unusedSize = 0;
    let historyOnlyCount = 0;
    let historyOnlySize = 0;
    let recent = 0;
    const rows = assets.map((a) => {
      const r = refs.get(a.name);
      const docs = [...(r?.docs ?? [])].map(docInfo);
      const historyOnly = !docs.length && !r?.other && !!r?.history.size;
      const unused = this.unreferenced(a, refs, now);
      if (unused) {
        unusedCount++;
        unusedSize += a.size;
      } else if (!r && now - a.mtime < this.graceMs) recent++;
      if (historyOnly) {
        historyOnlyCount++;
        historyOnlySize += a.size;
      }
      return {
        name: a.name, url: `api/assets/${a.name}`, size: a.size, at: new Date(a.mtime).toISOString(),
        docs, historyDocs: [...(r?.history ?? [])].map(docInfo), historyOnly, unused,
      };
    });
    rows.sort((a, b) => b.size - a.size);
    const total = sizes.docs + sizes.history + sizes.assets + sizes.other;
    return {
      total, ...sizes,
      docCount: this.store.metas.size,
      assetCount: assets.length,
      unused: { count: unusedCount, size: unusedSize },
      historyOnly: { count: historyOnlyCount, size: historyOnlySize },
      recent,
      graceMinutes: Math.round(this.graceMs / 60000),
      largest: rows.slice(0, limit),
    };
  }

  // 只删没有任何文档（含回收站）、历史版本、模板引用的附件。
  async cleanup() {
    const { refs, assets } = await this.scan();
    const now = Date.now();
    let removed = 0;
    let freed = 0;
    for (const a of assets) {
      if (!this.unreferenced(a, refs, now)) continue;
      try {
        await unlink(join(this.store.assetsDir, a.name));
        removed++;
        freed += a.size;
      } catch {}
    }
    return { removed, freed };
  }
}
