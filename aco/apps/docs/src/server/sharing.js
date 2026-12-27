// 协作者与分享（飞书「云文档和文件夹协作者介绍」「添加用户组为协作者」「分享云文档」「链接分享」
// 「分享文件夹」「对外分享」「加密分享」「停止分享」「云文档移动后，协作者、链接分享和权限设置改变」）。
//
// 元数据字段（<id>.json，见 store.js 的 DECOR_KEYS）：
//   members  [{ kind: "user" | "group", id, label, role: "view" | "edit" | "manage", at, by }]
//            协作者；文件夹（父文档）的协作者对所有子文档生效，取最高的角色。
//   share    { link: "closed" | "org" | "anyone", role: "view" | "edit", hasPassword }
//            链接分享；自己没设就沿父文档往上找。都没设时是「组织内获得链接的人可编辑」（PAC 里原来的行为）。
//
// 访问密码不进元数据（文档列表会原样发给每个人），存在 <dataDir>/share-secrets.json：
//   { <docId>: { password, unlocked: [访客 id] } }。密码只对「互联网上获得链接的人」生效：
//   组织外的访客输入密码后记进 unlocked，改密码时清空。
//
// 用户组存在 <dataDir>/groups.json：{ groups: [{ id, name, owner, members: [{ id, label }], createdAt }] }。
//
// 访问角色从高到低：manage（所有者、可管理的协作者）> edit > view > null（无权访问）。
// Agent（线程、Bot）代用户工作，不受分享设置限制；它们的写入另有版本号约束。

import { randomUUID, randomBytes } from "node:crypto";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { McpToolError } from "@t3tools/pac-app-sdk";

import { who } from "../shared/who.js";

export const ROLES = ["view", "edit", "manage"];
export const ROLE_NAMES = { view: "可阅读", edit: "可编辑", manage: "可管理" };
export const LINKS = ["closed", "org", "anyone"];
const RANK = { view: 1, edit: 2, manage: 3 };
const DEFAULT_SHARE = { link: "org", role: "edit" };

const fail = (code, message, status, data) => Object.assign(new McpToolError(message), { code, status, ...(data ? { data } : {}) });
const forbidden = (message, data) => fail("permission_denied", message, 403, data);
const bad = (message) => fail("invalid_args", message, 400);

const max = (a, b) => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
const clean = (s, n = 64) => String(s ?? "").trim().slice(0, n);
// 组织外的访客：PAC 对外分享链接带来的访客（kind "guest"），或标了 external 的用户。
const isGuest = (v) => !v?.id || v.kind === "guest" || v.external === true;
const person = (v) => v && { kind: v.kind, id: v.label ?? "", label: v.label ?? "" };
const GUEST_META = ["id", "title", "order", "icon", "cover", "coverY", "isFolder", "shortcutOf", "width", "fontSize",
  "headingNumbers", "hideInfo", "perms", "hideAvatars", "classification", "createdAt", "updatedAt"];
/** 给组织外访客的文档信息：只有显示正文要用的字段，不带协作者、账号 id 和打开记录。 */
export const guestMeta = (m) => ({
  ...Object.fromEntries(GUEST_META.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])),
  ...(m.createdBy && !m.hideAvatars ? { createdBy: person(m.createdBy) } : {}),
});
const isAgent = (v) => v && v.id && v.kind !== "user" && v.kind !== "guest";

export class DocSharing {
  constructor({ store, settings, personal, dataDir }) {
    this.store = store;
    this.settings = settings;
    this.personal = personal;
    this.file = join(dataDir, "groups.json");
    this.secretsFile = join(dataDir, "share-secrets.json");
    this.groups = [];
    this.secrets = {};
    this.ready = this.load();
  }

  async load() {
    try {
      this.groups = JSON.parse(await readFile(this.file, "utf8")).groups ?? [];
    } catch {
      this.groups = [];
    }
    try {
      this.secrets = JSON.parse(await readFile(this.secretsFile, "utf8")) ?? {};
    } catch {
      this.secrets = {};
    }
  }

  async writeJson(file, data) {
    await mkdir(join(file, ".."), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2));
    await rename(tmp, file);
  }

  saveGroups() {
    return this.writeJson(this.file, { groups: this.groups });
  }

  saveSecrets() {
    return this.writeJson(this.secretsFile, this.secrets);
  }

  // ---- 计算 ----

  chain(meta) {
    return this.settings.chain(meta);
  }

  isOwner(meta, visitor) {
    return this.settings.isOwner(meta, visitor);
  }

  groupsOf(visitor) {
    if (!visitor?.id) return new Set();
    return new Set(this.groups.filter((g) => g.members.some((m) => m.id === visitor.id)).map((g) => g.id));
  }

  // 链接分享设置：自己的，或最近的上级文件夹的。
  linkSetting(meta) {
    for (const m of this.chain(meta)) {
      if (m.share?.link) {
        const secret = m.share.link === "anyone" ? this.secrets[m.id] : null;
        return { link: m.share.link, role: m.share.role, password: secret?.password ?? null, unlocked: secret?.unlocked ?? [], from: m.id, inherited: m.id !== meta.id };
      }
    }
    return { ...DEFAULT_SHARE, from: null, inherited: false, default: true };
  }

  // 协作者：自己的 + 上级文件夹的（标出来自哪里）。同一个人取最高角色。
  members(meta) {
    const out = new Map();
    for (const m of this.chain(meta)) {
      for (const p of m.members ?? []) {
        const k = `${p.kind}:${p.id}`;
        const cur = out.get(k);
        const entry = { ...p, from: m.id, fromTitle: m.title, inherited: m.id !== meta.id };
        if (!cur || RANK[p.role] > RANK[cur.role]) out.set(k, entry);
      }
    }
    return [...out.values()];
  }

  role(meta, visitor) {
    if (!meta) return null;
    if (isAgent(visitor)) return "edit";
    if (isGuest(visitor)) {
      // 组织外的人只能通过「互联网上获得链接的人」阅读。链接设成可编辑时，只对组织内的人生效。
      const link = this.linkSetting(meta);
      if (link.link !== "anyone" || meta.trashedAt) return null;
      return !link.password || link.unlocked.includes(visitor?.id) ? "view" : null;
    }
    if (this.isOwner(meta, visitor)) return "manage";
    let role = null;
    const groups = this.groupsOf(visitor);
    for (const p of this.members(meta)) {
      if ((p.kind === "user" && p.id === visitor?.id) || (p.kind === "group" && groups.has(p.id))) role = max(role, p.role);
    }
    const link = this.linkSetting(meta);
    // 组织内的人不用输密码。
    if (link.link !== "closed") role = max(role, link.role);
    return role;
  }

  needsPassword(meta, visitor) {
    const link = this.linkSetting(meta);
    return link.link === "anyone" && !!link.password && isGuest(visitor) && !this.role(meta, visitor);
  }

  can(meta, visitor, need) {
    const r = this.role(meta, visitor);
    return !!r && RANK[r] >= RANK[need];
  }

  assert(id, visitor, need) {
    const meta = this.store.get(id);
    if (!meta) throw fail("not_found", `没有这份文档：${id}`, 404);
    if (this.can(meta, visitor, need)) return meta;
    const has = this.role(meta, visitor);
    const owner = this.settings.ownerOf(meta);
    const msg = !has
      ? (this.needsPassword(meta, visitor) ? "这篇文档设置了访问密码" : "你没有这篇文档的访问权限，可以向所有者申请")
      : need === "manage" ? "只有所有者和可管理的协作者可以进行此操作" : "你只有阅读权限，可以向所有者申请编辑权限";
    throw forbidden(msg, { docId: id, need, role: has, owner, requestable: !!owner, password: this.needsPassword(meta, visitor) });
  }

  // 文档列表里只留看得到的。
  visible(metas, visitor) {
    return metas.filter((m) => this.role(m, visitor));
  }

  // ---- 读 ----

  view(id, visitor) {
    const meta = this.store.get(id);
    if (!meta) throw fail("not_found", `没有这份文档：${id}`, 404);
    const role = this.role(meta, visitor);
    const manage = role === "manage";
    const link = this.linkSetting(meta);
    const own = meta.share ?? null;
    if (isGuest(visitor)) {
      const needsPassword = this.needsPassword(meta, visitor);
      // 不公开的文档只回答打不开，不透露它的分享设置和所有者。
      return {
        docId: id, role, owner: null, members: [], needsPassword,
        link: { link: role || needsPassword ? "anyone" : "closed", role: "view", inherited: false, from: null, default: false, hasPassword: needsPassword },
      };
    }
    return {
      docId: id,
      role,
      owner: this.settings.ownerOf(meta),
      members: this.members(meta).map((p) => ({ ...p, groupSize: p.kind === "group" ? this.groups.find((g) => g.id === p.id)?.members.length ?? 0 : undefined })),
      link: {
        link: link.link,
        role: link.role,
        inherited: link.inherited,
        from: link.from,
        fromTitle: link.from ? this.store.get(link.from)?.title : undefined,
        default: !!link.default,
        hasPassword: !!link.password,
        // 只有能管理的人看得到密码（方便复制给别人）
        password: manage ? link.password ?? null : undefined,
      },
      ownLink: manage ? own && { link: own.link, role: own.role, hasPassword: !!own.hasPassword } : undefined,
      needsPassword: this.needsPassword(meta, visitor),
    };
  }

  // 可以添加为协作者的：认识的人 + 用户组。
  async candidates(visitor) {
    await this.ready;
    const people = await this.settings.people();
    return {
      people,
      groups: this.groups.map((g) => ({ kind: "group", id: g.id, label: g.name, size: g.members.length, mine: g.owner?.id === visitor?.id })),
    };
  }

  // ---- 写 ----

  async setMembers(id, visitor, body = {}) {
    const meta = this.assert(id, visitor, "manage");
    const list = structuredClone(meta.members ?? []);
    const at = new Date().toISOString();
    const added = [];
    for (const raw of Array.isArray(body.add) ? body.add : []) {
      const kind = raw?.kind === "group" ? "group" : "user";
      const pid = clean(raw?.id, 128);
      if (!pid) throw bad("缺少协作者");
      const role = ROLES.includes(raw?.role) ? raw.role : "view";
      let label = clean(raw?.label) || pid;
      if (kind === "group") {
        const g = this.groups.find((x) => x.id === pid);
        if (!g) throw bad("没有这个用户组");
        label = g.name;
      }
      const cur = list.find((p) => p.kind === kind && p.id === pid);
      if (cur) cur.role = role;
      else {
        list.push({ kind, id: pid, label, role, at, by: who(visitor) });
        added.push({ kind, id: pid, label, role });
      }
    }
    for (const r of Array.isArray(body.update) ? body.update : []) {
      const cur = list.find((p) => p.kind === (r?.kind ?? "user") && p.id === r?.id);
      if (!cur) continue;
      if (!ROLES.includes(r.role)) throw bad("未知的角色");
      cur.role = r.role;
    }
    const removeKeys = new Set((Array.isArray(body.remove) ? body.remove : []).map((r) => `${r?.kind ?? "user"}:${r?.id}`));
    const next = list.filter((p) => !removeKeys.has(`${p.kind}:${p.id}`));
    await this.store.update(id, { members: next.length ? next : null }, visitor);
    // 通知新加入的人（用户组通知组里每个人）
    const notified = new Set();
    for (const p of added) {
      const ids = p.kind === "group" ? this.groups.find((g) => g.id === p.id)?.members.map((m) => m.id) ?? [] : [p.id];
      for (const uid of ids) {
        if (uid === visitor?.id || notified.has(uid)) continue;
        notified.add(uid);
        await this.personal?.notify?.(uid, { type: "share", docId: id, title: meta.title, role: p.role, by: who(visitor) }).catch(() => {});
      }
    }
    return this.view(id, visitor);
  }

  async setLink(id, visitor, body = {}) {
    await this.ready;
    const meta = this.assert(id, visitor, "manage");
    if (body.inherit) {
      delete this.secrets[id];
      await this.saveSecrets();
      await this.store.update(id, { share: null }, visitor);
      return this.view(id, visitor);
    }
    const cur = this.linkSetting(meta);
    const next = { link: cur.link, role: cur.role };
    let secret = this.secrets[id] ?? (cur.inherited || !cur.password ? null : { password: cur.password, unlocked: cur.unlocked });
    if (body.link !== undefined) {
      if (!LINKS.includes(body.link)) throw bad("链接分享只能是 closed / org / anyone");
      next.link = body.link;
    }
    if (body.role !== undefined) {
      if (body.role !== "view" && body.role !== "edit") throw bad("链接权限只能是 view / edit");
      next.role = body.role;
    }
    if (body.password !== undefined) {
      // true：随机生成；字符串：指定；null / false：关闭
      const pw = body.password === true ? randomBytes(4).toString("hex").slice(0, 6).toUpperCase() : body.password ? clean(body.password, 32) : null;
      if (pw !== null && pw.length < 4) throw bad("密码至少 4 位");
      secret = pw ? { password: pw, unlocked: [] } : null;
    }
    if (next.link !== "anyone" && secret) secret = { ...secret, unlocked: [] };
    if (secret) this.secrets[id] = secret;
    else delete this.secrets[id];
    await this.saveSecrets();
    next.hasPassword = !!secret?.password;
    await this.store.update(id, { share: next }, visitor);
    return this.view(id, visitor);
  }

  // 停止分享：关闭链接、移除自己这一层的协作者。上级文件夹给的权限要到文件夹上停止。
  async stop(id, visitor) {
    await this.ready;
    this.assert(id, visitor, "manage");
    delete this.secrets[id];
    await this.saveSecrets();
    await this.store.update(id, { share: { link: "closed", role: "view", hasPassword: false }, members: null }, visitor);
    return this.view(id, visitor);
  }

  async unlock(id, visitor, password) {
    const meta = this.store.get(id);
    if (!meta) throw fail("not_found", `没有这份文档：${id}`, 404);
    if (this.role(meta, visitor)) return this.view(id, visitor);
    const link = this.linkSetting(meta);
    if (link.link !== "anyone" || !link.password) throw forbidden("你没有这篇文档的访问权限");
    if (!visitor?.id) throw forbidden("请先登录");
    if (clean(password, 32).toUpperCase() !== String(link.password).toUpperCase()) throw fail("bad_password", "密码不正确", 403);
    const secret = this.secrets[link.from];
    secret.unlocked = [...new Set([...(secret.unlocked ?? []), visitor.id])].slice(-500);
    await this.saveSecrets();
    return this.view(id, visitor);
  }

  // 申请访问 / 编辑权限：通知所有者，所有者在通知里同意后加为协作者。
  async request(id, visitor, role, text) {
    const meta = this.store.get(id);
    if (!meta) throw fail("not_found", `没有这份文档：${id}`, 404);
    if (!visitor?.id) throw forbidden("请先登录");
    const want = role === "edit" ? "edit" : role === "manage" ? "manage" : "view";
    if (this.can(meta, visitor, want)) return { already: true };
    const owner = this.settings.ownerOf(meta);
    if (!owner) throw bad("这篇文档没有所有者");
    const notice = await this.personal.requestAccess(owner.id, {
      docId: id, title: meta.title, perm: `role:${want}`, by: who(visitor), text: clean(text, 200),
    });
    return { sent: true, owner, requestId: notice.id };
  }

  // 移动：要对文档「可管理」、对目标文件夹「可编辑」。不够时告诉前端可以申请移动。
  assertMove(id, visitor, parentId) {
    const meta = this.store.get(id);
    if (!meta || (meta.parentId ?? null) === (parentId ?? null)) return;
    if (isAgent(visitor)) return;
    if (parentId) {
      const target = this.store.get(parentId);
      if (target && !this.can(target, visitor, "edit")) throw forbidden(`你没有目标文件夹「${target.title || "未命名文档"}」的编辑权限`, { docId: id, move: true });
    }
    if (!this.can(meta, visitor, "manage")) {
      const owner = this.settings.ownerOf(meta);
      throw forbidden("移动文档需要可管理权限，可以申请所有者移动", { docId: id, move: true, target: parentId ?? null, owner, requestable: !!owner });
    }
  }

  // 申请移动：通知所有者，同意后由所有者执行移动。
  async requestMove(id, visitor, parentId, text) {
    const meta = this.store.get(id);
    if (!meta) throw fail("not_found", `没有这份文档：${id}`, 404);
    if (!visitor?.id) throw forbidden("请先登录");
    const target = parentId ? this.store.get(parentId) : null;
    if (parentId && !target) throw bad("目标文件夹不存在");
    const owner = this.settings.ownerOf(meta);
    if (!owner) throw bad("这篇文档没有所有者");
    const notice = await this.personal.requestAccess(owner.id, {
      docId: id, title: meta.title, perm: `move:${parentId ?? "root"}`, target: parentId ?? null,
      targetTitle: target ? target.title || "未命名文档" : "我的文档库", by: who(visitor), text: clean(text, 200),
    });
    return { sent: true, owner, requestId: notice.id };
  }

  // 同意角色申请：把申请人加为协作者（已有更高角色时不降）。
  async grantRole(id, role, person) {
    const meta = this.store.get(id);
    if (!meta || !person?.id) return;
    const list = structuredClone(meta.members ?? []);
    const cur = list.find((p) => p.kind === "user" && p.id === person.id);
    if (cur) cur.role = max(cur.role, role);
    else list.push({ kind: "user", id: person.id, label: person.label ?? person.id, role, at: new Date().toISOString() });
    await this.store.update(id, { members: list });
  }

  // ---- 用户组 ----

  async listGroups() {
    await this.ready;
    return this.groups;
  }

  async createGroup(visitor, body = {}) {
    await this.ready;
    if (visitor?.kind !== "user") throw forbidden("请先登录");
    const name = clean(body.name, 40);
    if (!name) throw bad("请填写用户组名称");
    if (this.groups.some((g) => g.name === name)) throw fail("conflict", "已有同名用户组", 409);
    const members = this.cleanMembers(body.members);
    const g = { id: `g_${randomUUID().slice(0, 8)}`, name, owner: who(visitor), members, createdAt: new Date().toISOString() };
    this.groups.push(g);
    await this.saveGroups();
    return g;
  }

  cleanMembers(list) {
    const out = new Map();
    for (const m of Array.isArray(list) ? list : []) {
      const id = clean(m?.id, 128);
      if (id) out.set(id, { id, label: clean(m?.label) || id });
    }
    return [...out.values()];
  }

  async updateGroup(gid, visitor, body = {}) {
    await this.ready;
    const g = this.groups.find((x) => x.id === gid);
    if (!g) throw fail("not_found", "没有这个用户组", 404);
    if (g.owner?.id !== visitor?.id) throw forbidden("只有创建者可以修改用户组");
    if (body.name !== undefined) {
      const name = clean(body.name, 40);
      if (!name) throw bad("请填写用户组名称");
      g.name = name;
    }
    if (body.members !== undefined) g.members = this.cleanMembers(body.members);
    await this.saveGroups();
    // 协作者列表里的组名跟着改
    for (const m of this.store.metas.values()) {
      if (!(m.members ?? []).some((p) => p.kind === "group" && p.id === gid && p.label !== g.name)) continue;
      await this.store.update(m.id, { members: m.members.map((p) => (p.kind === "group" && p.id === gid ? { ...p, label: g.name } : p)) });
    }
    return g;
  }

  async removeGroup(gid, visitor) {
    await this.ready;
    const g = this.groups.find((x) => x.id === gid);
    if (!g) throw fail("not_found", "没有这个用户组", 404);
    if (g.owner?.id !== visitor?.id) throw forbidden("只有创建者可以删除用户组");
    this.groups = this.groups.filter((x) => x.id !== gid);
    await this.saveGroups();
    for (const m of this.store.metas.values()) {
      if (!(m.members ?? []).some((p) => p.kind === "group" && p.id === gid)) continue;
      const next = m.members.filter((p) => !(p.kind === "group" && p.id === gid));
      await this.store.update(m.id, { members: next.length ? next : null });
    }
    return { removed: gid };
  }
}
