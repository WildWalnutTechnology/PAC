// 文档 (pac.docs) 0.3.1：Tiptap 3 + Yjs(Hocuspocus) 协同文档。
// 一个 HTTP 端口：静态界面 / api REST / /mcp / /healthz / collab(WebSocket)。

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { audioTarget } from "../shared/audio.js";
import { linkedAudioPath, matchesAudio } from "./linkedAudio.js";
import { commentImageDir, discardImages, hasCommentImage, postComment } from "./commentImages.js";
import { isCommentImage } from "../shared/commentImages.js";
import { join, extname, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";

import { WebSocketServer } from "ws";
import { readJsonBody, sendJson } from "@t3tools/pac-app-sdk";

import { DocEvents } from "./docEvents.js";
import { readDocsVisitor } from "./visitor.js";
import { DocStore } from "./store.js";
import { Collab } from "./collab.js";
import { DocsService } from "./docs.js";
import { HistoryStore } from "./history.js";
import { Mirror } from "./mirror.js";
import { createDocsMcp } from "./mcp.js";
import { Snippets } from "./snippets.js";
import { BoardTemplates } from "./boardTemplates.js";
import { Personal } from "./personal.js";
import { TaskReminders } from "./taskReminders.js";
import { DocSettings } from "./settings.js";
import { DocSharing, guestMeta } from "./sharing.js";
import { splitTarget } from "../shared/links.js";
import { findSensitive } from "../shared/sensitive.js";
import { who } from "../shared/who.js";
import { lookup as dictLookup } from "./dict.js";

const here = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = process.env.PAC_DOCS_DIST || join(here, "..", "..", "dist");
const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.PAC_DATA_DIR ?? "/data";

const store = new DocStore(DATA_DIR);
const events = new DocEvents((id, uid) => mayNotify(store.get(id), uid));
await store.init();
const history = new HistoryStore(DATA_DIR);
await history.init();
let docs;
const mirror = new Mirror({
  dir: process.env.PAC_MIRROR_DIR ?? "/mirror",
  store,
  docs: { fullMarkdown: (id) => docs.fullMarkdown(id) },
  log: console,
});
const personal = new Personal(DATA_DIR, { onInbox: (uid) => events.refresh(uid, "inbox") });
const collab = new Collab(store, {
  history,
  onDocSaved: (id, visitor, assignments, reviews, owners, tasks) => {
    if (owners.size) reminders.prune(id, tasks).catch((error) => console.error("[docs] task refresh failed", error));
    for (const uid of owners) if (mayNotify(store.get(id), uid)) events.refresh(uid, "tasks");
    personal.docUpdated(id, store.get(id), visitor, (uid) => mayNotify(store.get(id), uid), assignments, reviews)
      .catch((e) => console.error("[docs] notify failed", e));
  },
  onDocChanged: (id) => {
    docs?.markDirty(id);
    mirror.schedule(id);
  },
});
await collab.runMigrations();
docs = new DocsService(store, collab, events, history, notifyDiscussion);
const TRASH_MS = Number(process.env.PAC_DOCS_TRASH_MS) >= 0 && process.env.PAC_DOCS_TRASH_MS ? Number(process.env.PAC_DOCS_TRASH_MS) : 30 * 24 * 3600 * 1000;
// 树变化（建/删/改名/移动/导入/恢复）也触发镜像重排。
const treeChange = docs.treeChange.bind(docs);
docs.treeChange = () => {
  treeChange();
  collab.dropRevoked();
  reminders.prune().catch((error) => console.error("[docs] reminder access refresh failed", error));
  mirror.schedule();
};
await mirror.init();
const manifest = JSON.parse(await readFile(new URL("../../pac-app.json", import.meta.url), "utf8"));
const mcp = createDocsMcp(docs, manifest);
const INSTANCE = await instanceId(DATA_DIR);
const snippets = new Snippets(DATA_DIR);
const settings = new DocSettings({ store, history, personal, collab, dataDir: DATA_DIR });
const sharing = new DocSharing({ store, settings, personal, dataDir: DATA_DIR });
await sharing.ready;
collab.access = (docId, visitor) => sharing.role(store.get(docId), visitor);
const reminders = new TaskReminders(personal, {
  visibleDoc: ({ docId, uid }) => {
    const meta = store.get(docId);
    return mayNotify(meta, uid) && !meta.isTemplate && !meta.versionOf && !meta.isFolder && !meta.shortcutOf ? meta : null;
  },
  readBody: (id) => collab.pmDoc(id),
  refresh: (uid) => events.refresh(uid, "tasks"),
});
await reminders.start();

// 回复要通知讨论参与者，表情只通知原作者。任何路径都不能把评论发给已无权阅读的人。
function mayNotify(meta, uid) {
  return !!uid && !!meta && !meta.trashedAt && sharing.can(meta, { kind: "user", id: uid }, "view");
}
function visibleNotice(visitor) {
  // 权限申请与审批结果在无正文访问权时也需要能看到。
  const allowed = new Map();
  return (notice) => {
    if (!["comment", "reaction", "mention", "update", "task", "review"].includes(notice.type)) return true;
    const id = notice.docId;
    if (!allowed.has(id)) allowed.set(id, mayNotify(store.get(id), visitor.id));
    return allowed.get(id);
  };
}
async function notifyDiscussion(docId, thread, message, visitor) {
  const meta = store.get(docId);
  if (!meta) return;
  try {
    if (message.emoji) {
      if (mayNotify(meta, message.recipient)) await personal.notify(message.recipient, {
        type: "reaction", docId, title: meta.title, threadId: thread.id, by: who(visitor), text: message.emoji,
      });
      return;
    }
    const participants = thread.messages.filter((m) => m.author?.kind === "user").map((m) => m.author.id);
    await personal.commented(docId, meta, {
      text: message.text || (message.images?.length ? "[图片]" : ""), quote: thread.quote, mentions: message.mentions, threadId: thread.id,
    }, visitor, participants, (uid) => mayNotify(meta, uid));
  } catch (error) {
    // 评论已保存，通知失败时客户端不应重发评论。
    console.error("[docs] comment notification failed", error);
  }
}
const customTemplates = new Snippets(DATA_DIR, "templates.json");
const boardTemplates = new BoardTemplates(DATA_DIR, "board-templates.json");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

const err = (code, message, status = 400) =>
  Object.assign(new Error(message), { code, status });

function contentDisposition(filename) {
  const clean = String(filename ?? "").replace(/[\r\n]/g, "") || "download";
  const ascii = clean.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_") || "download";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

async function readRawBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    // 没读完的请求体还留在连接里，响应后必须关掉连接，否则会污染同一连接上的下一个请求。
    if (size > limit) throw Object.assign(err("too_large", `文件超过 ${Math.round(limit / 1024 / 1024)}MB`, 413), { closeConnection: true });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Editor endpoints cannot enforce MCP write preconditions. Standalone loopback development has
// no gateway, but a missing or malformed header must never turn a production request into a user.
// 访问密码：每个访客每篇文档每分钟最多试 10 次。
const pwTries = new Map();
async function passwordThrottle(visitor, docId) {
  const k = `${visitor?.id}:${docId}`;
  const now = Date.now();
  const list = (pwTries.get(k) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= 10) throw err("rate_limited", "尝试次数过多，请一分钟后再试", 429);
  list.push(now);
  pwTries.set(k, list);
  if (pwTries.size > 5000) pwTries.clear();
}

function editorVisitor(req) {
  const visitor = readDocsVisitor(req);
  if (!req.headers["x-pac-visitor"] && process.env.PAC_LISTEN_HOST === "127.0.0.1" && process.env.NODE_ENV !== "production") {
    return { kind: "user", id: "local", label: "访客" };
  }
  return visitor;
}

// 组织外访客能读的接口。其他接口（包括以后新加的）默认不对外，历史版本、导出和人员名单都不在内。
const GUEST_READS = /^api\/(me|docs|events|notifications|assets\/[^/]+|docs\/[^/]+(\/(share|settings|markdown|outline|comments(\/images\/[^/]+)?|blocks(\/[^/]+)?|follow|private-comments))?)$/;
// 网关总会附上访问者。附了但认不出来的，也按外部访客处理。
const isOutsider = (visitor) => !visitor || visitor.kind === "guest";

// 访客只看得到链接指向的文档，以及它下面的子文档，不会列出其他公开文档。
function guestDocs(metas, visitor, target) {
  const root = target && (store.get(target) ?? store.get(mirror.targetDocId(target)));
  if (!root || !sharing.can(root, visitor, "view")) return [];
  const result = [];
  for (const meta of metas) {
    const chain = sharing.chain(meta);
    const depth = chain.findIndex((m) => m.id === root.id);
    if (depth < 0 || !chain.slice(0, depth).every((m) => sharing.can(m, visitor, "view"))) continue;
    result.push({ ...guestMeta(meta), parentId: depth ? meta.parentId : null });
  }
  return result;
}

// 旧文档里的附件是相对路径。来源页只用来定位文档，权限和引用都按服务端当前内容核对。
async function guestAssetAllowed(req, url, visitor, path) {
  const ref = URL.canParse(req.headers.referer) ? new URL(req.headers.referer) : null;
  const id = url.searchParams.get("doc") || ref?.searchParams.get("doc");
  const meta = id && store.get(id);
  if (!meta || !sharing.can(meta, visitor, "view")) return false;
  const matches = (value) => typeof value === "string" && value.split(/[?#]/, 1)[0].replace(/^\.?\//, "") === path;
  const referenced = await collab.readDoc(id, (pm) => {
    let found = false;
    pm.descendants((node) => {
      if (!found) found = Object.values(node.attrs).some(matches) || node.marks.some((mark) => matches(mark.attrs.href));
      return !found;
    });
    return found;
  });
  const current = store.get(id);
  return !!current && sharing.can(current, visitor, "view") && (referenced || matches(current.cover) || matches(current.icon));
}

/** 这台电脑的对外地址。旧版 ACO 不告诉应用有没有设置域名，这时 state 是 unknown。 */
function publicAddress(req) {
  const raw = String(req.headers["x-pac-guest-url"] ?? "");
  const url = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/pac\/app\/[A-Za-z0-9._%-]+\/~guest\/$/.test(raw) ? raw : null;
  let access = null;
  try {
    access = JSON.parse(String(req.headers["x-pac-public-access"] ?? ""));
  } catch {}
  const known = ["none", "pending", "error", "ready"].includes(access?.state);
  const setup = known && typeof access.setupUrl === "string" && /^https?:\/\//i.test(access.setupUrl) ? access.setupUrl : null;
  return { url, state: known ? access.state : !req.headers["x-pac-public-access"] && url ? "ready" : "unknown", setupUrl: setup };
}

async function api(req, res, url) {
  const visitor = editorVisitor(req);
  // 组织外的访客（guest）只能输入访问密码
  const guestUnlock = visitor?.kind === "guest" && req.method === "POST" && /^\/?api\/docs\/[A-Za-z0-9._-]{1,128}\/unlock\/?$/.test(url.pathname);
  if (req.method !== "GET" && visitor?.kind !== "user" && !guestUnlock) {
    throw err("user_required", "请通过 MCP 提交带版本的修改。", 403);
  }
  const p = url.pathname.replace(/^\/+|\/+$/g, "");
  const seg = p.split("/").filter(Boolean); // ['api', ...]
  const outsider = isOutsider(visitor);
  if (outsider && !guestUnlock && !GUEST_READS.test(p)) throw err("permission_denied", "公开链接只能查看", 403);

  if (p === "api/events") return events.handle(req, res, visitor);
  if (p === "api/me" && req.method === "GET") {
    return sendJson(res, 200, {
      visitor: visitor ?? { kind: "guest", id: "", label: "访客" },
      canShare: visitor?.kind === "user",
    });
  }

  // 文件页打开 .md：镜像内的路径映射回文档；镜像外的前端提示"不在文档库中"。
  if (p === "api/open" && req.method === "GET") {
    const target = url.searchParams.get("target") ?? "";
    const docId = mirror.targetDocId(target);
    return sendJson(res, 200, { docId, outside: docId === null && !store.get(target) });
  }
  if (p === "api/docs" && req.method === "GET") {
    if (outsider) return sendJson(res, 200, { docs: guestDocs(await docs.list(), visitor, url.searchParams.get("doc")) });
    // 只列出有权访问的文档（协作者、链接分享、上级文件夹给的权限）
    return sendJson(res, 200, { docs: sharing.visible(await docs.list(), visitor) });
  }
  if (p === "api/trash" && req.method === "GET") {
    await docs.purgeExpired(TRASH_MS).catch((e) => console.warn("trash purge failed", e));
    const ttl = (m) => {
      const at = Date.parse(m.trashedAt);
      return Number.isFinite(at) ? { ...m, trashExpiresAt: new Date(at + TRASH_MS).toISOString() } : m;
    };
    return sendJson(res, 200, { docs: docs.trashList().filter((m) => sharing.can(m, visitor, "manage")).map(ttl) });
  }
  if (p === "api/tasks/mine" && req.method === "GET") {
    if (visitor?.kind !== "user" || !visitor.id) throw err("user_required", "请登录后查看我的任务", 403);
    const { tasks } = await docs.myTasks(visitor, (meta) => sharing.role(meta, visitor));
    const result = await reminders.attach(visitor.id, tasks);
    return sendJson(res, 200, { tasks: result.filter((task) => mayNotify(store.get(task.docId), visitor.id)) });
  }
  // 协作者与分享（sharing.js）
  if (p === "api/share/candidates" && req.method === "GET") return sendJson(res, 200, await sharing.candidates(visitor));
  // 「互联网上获得链接的人」用的公网访客入口：PAC 网关在 x-pac-guest-url 里给（pac-app.json 的 ui.guests），电脑没有网页访问地址时为 null。
  if (p === "api/share/guest-url" && req.method === "GET") {
    return sendJson(res, 200, publicAddress(req));
  }
  if (p === "api/groups" && req.method === "GET") return sendJson(res, 200, { groups: await sharing.listGroups() });
  if (p === "api/groups" && req.method === "POST") return sendJson(res, 200, await sharing.createGroup(visitor, (await readJsonBody(req)) ?? {}));
  const groupMatch = p.match(/^api\/groups\/([A-Za-z0-9_-]{1,64})$/);
  if (groupMatch && (req.method === "PUT" || req.method === "PATCH")) {
    const out = await sharing.updateGroup(groupMatch[1], visitor, (await readJsonBody(req)) ?? {});
    docs.treeChange();
    return sendJson(res, 200, out);
  }
  if (groupMatch && req.method === "DELETE") {
    const out = await sharing.removeGroup(groupMatch[1], visitor);
    docs.treeChange();
    return sendJson(res, 200, out);
  }
  const docGate = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})(?:\/(.*))?$/);
  if (docGate && store.get(docGate[1])) {
    const [, gid, rest = ""] = docGate;
    const shareMatch = rest.match(/^(share|share\/stop|members|unlock|sensitive)$/);
    if (shareMatch) {
      const kind = shareMatch[1];
      if (kind === "share" && req.method === "GET") return sendJson(res, 200, sharing.view(gid, visitor));
      if (kind === "sensitive" && req.method === "GET") {
        sharing.assert(gid, visitor, "view");
        const body = await docs.fullMarkdown(gid, { forSensitiveScan: true });
        return sendJson(res, 200, { docId: gid, items: findSensitive(`${store.get(gid)?.title ?? ""}\n${body}`) });
      }
      if (kind === "share" && (req.method === "PUT" || req.method === "PATCH")) {
        const body = (await readJsonBody(req)) ?? {};
        const address = publicAddress(req);
        if (body.link === "anyone" && (address.state !== "ready" || !address.url)) {
          sharing.assert(gid, visitor, "manage");
          throw err("no_public_address", "请先为这台电脑设置域名", 409);
        }
        const out = await sharing.setLink(gid, visitor, body);
        docs.treeChange();
        return sendJson(res, 200, out);
      }
      if (kind === "share/stop" && req.method === "POST") {
        const out = await sharing.stop(gid, visitor);
        docs.treeChange();
        return sendJson(res, 200, out);
      }
      if (kind === "members" && req.method === "POST") {
        const out = await sharing.setMembers(gid, visitor, (await readJsonBody(req)) ?? {});
        docs.treeChange();
        return sendJson(res, 200, out);
      }
      if (kind === "unlock" && req.method === "POST") {
        await passwordThrottle(visitor, gid);
        const out = await sharing.unlock(gid, visitor, (await readJsonBody(req))?.password);
        docs.treeChange();
        return sendJson(res, 200, out);
      }
    }
    // 其余文档接口按角色校验：读要可阅读，改要可编辑，删除和恢复要可管理。
    // 评论、点赞、关注、创建副本、快捷方式只要能看到；权限申请不校验；设置和所有权由 settings.js 校验所有者。
    // 能读当前正文不代表能读已经删掉的内容。历史预览与差异都需要编辑权限。
    let need = /^(history(?:\/\d+)?|diff)$/.test(rest) ? "edit" : "view";
    if (req.method !== "GET") {
      if ((rest === "" && req.method === "DELETE") || rest === "trash" || rest === "restore") need = "manage";
      else if (/^(visit|like|follow|notify|mentions|shortcut|duplicate|private-comments(\/.*)?|comments(\/.*)?|tasks\/[\w.-]+\/reminder)$/.test(rest)) need = "view";
      else if (/^(request|settings|owner)$/.test(rest)) need = null;
      else need = "edit";
    }
    if (need) sharing.assert(gid, visitor, need);
  }
  const reminder = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/tasks\/([\w.-]{1,192})\/reminder$/);
  if (reminder && req.method === "PUT") {
    const [, docId, taskId] = reminder;
    sharing.assert(docId, visitor, "view");
    const params = await readJsonBody(req) ?? {};
    return sendJson(res, 200, await reminders.set({ docId, taskId, uid: visitor.id }, params));
  }
  const myTask = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/tasks\/([\w.-]{1,192})$/);
  if (myTask && req.method === "PUT") {
    const [, docId, taskId] = myTask;
    const { done, expectedRevision } = await readJsonBody(req) ?? {};
    const result = await docs.setTask({ docId, taskId, done, expectedRevision }, visitor, (task) => {
      sharing.assert(docId, visitor, "edit");
      if (task.owner?.id !== visitor.id) throw err("permission_denied", "该任务目前不由你负责", 403);
    });
    return sendJson(res, 200, result);
  }
  // 飞书式文档操作：移到回收站 / 从回收站恢复 / 创建副本 / 记录打开 / 点赞
  const actionMatch = p.match(
    /^api\/docs\/([A-Za-z0-9._-]{1,128})\/(trash|restore|duplicate|visit|like)$/,
  );
  if (actionMatch && req.method === "POST") {
    const [, id, action] = actionMatch;
    if (action === "duplicate") settings.assert(id, visitor, "export");
    if (action === "trash") return sendJson(res, 200, await docs.trash(id, visitor));
    if (action === "restore") return sendJson(res, 200, await docs.restore(id));
    if (action === "duplicate") {
      // 飞书「转换为模板」后的文档在模板库里用：新文档沿用模板标题，建在选定位置
      const body = (await readJsonBody(req)) ?? {};
      if (body.fromTemplate) {
        const parentId = body.parentId && store.get(body.parentId) ? body.parentId : null;
        if (parentId) sharing.assert(parentId, visitor, "edit");
        return sendJson(res, 200, await docs.useDocTemplate(id, parentId, visitor));
      }
      return sendJson(res, 200, await docs.duplicate(id, visitor));
    }
    if (action === "visit") {
      // 飞书「访问记录」偏好关闭时：打开别人的文档不留下访问次数（自己的最近访问照常记录）
      const body = await readJsonBody(req);
      // 飞书删除确认里的「仅移除访问记录」：文档保留，只从「最近访问」里拿掉
      if (body?.forget === true) return sendJson(res, 200, await docs.forgetVisit(id));
      const quiet = body?.private === true && !sharing.isOwner(store.get(id), visitor);
      return sendJson(res, 200, await docs.visit(id, { count: !quiet }));
    }
    const body = await readJsonBody(req);
    return sendJson(res, 200, await docs.like(id, visitor, body?.liked !== false));
  }
  if (p === "api/docs" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (body?.parentId) sharing.assert(body.parentId, visitor, "edit");
    if (body?.isFolder === true && body.content != null) throw err("invalid_args", "文件夹不能包含正文", 400);
    // 「转换为子文档」：直接用选中的内容块（ProseMirror JSON）建文档。
    if (Array.isArray(body?.content)) {
      const meta = await docs.importDoc({ title: body.title || "未命名文档", parentId: body.parentId ?? null, json: docs.cleanCopy({ type: "doc", content: body.content.length ? body.content : [{ type: "paragraph" }] }) }, visitor);
      return sendJson(res, 200, meta);
    }
    const meta = await docs.create(
      {
        title: body?.title ?? "未命名文档",
        parentId: body?.parentId ?? null,
        markdown: body?.markdown,
        isFolder: body?.isFolder === true,
        afterId: body?.afterId,
        source: body?.source,
      },
      visitor,
    );
    return sendJson(res, 200, meta);
  }
  // 局部模板
  if (p === "api/snippets" && req.method === "GET") return sendJson(res, 200, { snippets: await snippets.list() });
  if (p === "api/snippets" && req.method === "POST") return sendJson(res, 200, await snippets.add(await readJsonBody(req), visitor));
  const snippetMatch = p.match(/^api\/snippets\/([A-Za-z0-9-]{1,64})$/);
  if (snippetMatch && req.method === "DELETE") return sendJson(res, 200, await snippets.remove(snippetMatch[1]));
  // 自定义模板：整篇文档存成模板，从模板新建时复制一份
  if (p === "api/templates" && req.method === "GET") {
    const list = await customTemplates.list();
    return sendJson(res, 200, { templates: list.map(({ content, ...t }) => ({ ...t, preview: content.filter((n) => n.type === "heading").slice(0, 3).map((n) => (n.content ?? []).map((c) => c.text ?? "").join("")) })) });
  }
  if (p === "api/templates" && req.method === "POST") return sendJson(res, 200, await customTemplates.add(await readJsonBody(req), visitor));
  const tplMatch = p.match(/^api\/templates\/([A-Za-z0-9-]{1,64})(\/use)?$/);
  if (tplMatch && req.method === "DELETE" && !tplMatch[2]) return sendJson(res, 200, await customTemplates.remove(tplMatch[1]));
  if (tplMatch && req.method === "POST" && tplMatch[2]) {
    const tpl = await customTemplates.get(tplMatch[1]);
    const body = (await readJsonBody(req)) ?? {};
    return sendJson(res, 200, await docs.importDoc({ title: body.title || tpl.name, parentId: body.parentId || null, json: { type: "doc", content: structuredClone(tpl.content) } }, visitor));
  }
  // 画板社区模板：实例内共享；列表不带画板数据，插入时按 id 取
  if (p === "api/board-templates" && req.method === "GET") return sendJson(res, 200, { templates: await boardTemplates.list() });
  if (p === "api/board-templates" && req.method === "POST") return sendJson(res, 200, await boardTemplates.add((await readJsonBody(req)) ?? {}, visitor));
  const boardTplMatch = p.match(/^api\/board-templates\/([A-Za-z0-9-]{1,64})$/);
  if (boardTplMatch && req.method === "GET") return sendJson(res, 200, await boardTemplates.get(boardTplMatch[1]));
  if (boardTplMatch && req.method === "DELETE") return sendJson(res, 200, await boardTemplates.removeOwn(boardTplMatch[1], visitor));
  // 快捷方式
  const shortcutMatch = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/shortcut$/);
  if (shortcutMatch && req.method === "POST") {
    return sendJson(res, 200, await docs.createShortcut(shortcutMatch[1], (await readJsonBody(req))?.parentId ?? null, visitor));
  }
  // 版本管理
  const versionsMatch = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/versions$/);
  if (versionsMatch) {
    if (req.method === "GET") return sendJson(res, 200, { versions: docs.versions(versionsMatch[1]) });
    if (req.method === "POST") return sendJson(res, 200, await docs.createVersion(versionsMatch[1], (await readJsonBody(req))?.name, visitor));
  }
  // 词典
  if (p === "api/dict" && req.method === "GET") {
    return sendJson(res, 200, await dictLookup(url.searchParams.get("q")));
  }
  // 网页链接卡片 / 剪存
  if (p === "api/unfurl" && req.method === "GET") {
    const { unfurl } = await import("./web.js");
    return sendJson(res, 200, await unfurl(url.searchParams.get("url")));
  }
  if (p === "api/clip" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {};
    const { clip } = await import("./web.js");
    const page = await clip(body.url);
    const meta = await docs.importDoc({ title: body.title || page.title || "剪存的网页", parentId: body.parentId || null, json: page.json }, visitor);
    return sendJson(res, 200, { ...meta, card: page.card });
  }
  // 所有权 / 密级 / 权限设置 / 权限申请 / 存储空间（settings.js）
  if (p === "api/people" && req.method === "GET") return sendJson(res, 200, { people: await settings.people() });
  if (p === "api/owner/transfer" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {};
    const out = await settings.transfer(body.ids, visitor, body.owner);
    if (out.transferred.length) docs.treeChange();
    return sendJson(res, 200, out);
  }
  if (p === "api/storage" && req.method === "GET") return sendJson(res, 200, await settings.storage());
  if (p === "api/storage/cleanup" && req.method === "POST") return sendJson(res, 200, await settings.cleanup());
  const requestMatch = p.match(/^api\/requests\/([A-Za-z0-9._-]{1,64})$/);
  if (requestMatch && req.method === "POST") {
    const approve = (await readJsonBody(req))?.approve !== false;
    const n = await personal.settleRequest(visitor, requestMatch[1], approve, async (notice) => {
      const meta = store.get(notice.docId);
      if (!meta) throw err("not_found", "文档已删除", 404);
      settings.requireOwner(meta, visitor);
      if (!approve) return;
      // role:<角色> 加为协作者；move:<目标文件夹> 由所有者执行移动；其余是复制 / 导出 / 评论权限
      if (String(notice.perm).startsWith("role:")) await sharing.grantRole(notice.docId, notice.perm.slice(5), notice.by);
      else if (String(notice.perm).startsWith("move:")) await docs.update({ id: notice.docId, parentId: notice.target ?? null }, visitor);
      else await settings.grant(notice.docId, notice.perm, notice.by);
    });
    if (approve) docs.treeChange();
    return sendJson(res, 200, n);
  }
  const settingsMatch = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/(settings|owner|request)$/);
  if (settingsMatch) {
    const [, id, kind] = settingsMatch;
    if (kind === "settings" && req.method === "GET") {
      const view = await settings.view(id, visitor);
      // 访客看不到参与过的人，也不能评论和导出。复制按文档的设置。
      if (outsider) return sendJson(res, 200, { ...view, owner: null, creator: null, collaborators: [], visitCount: 0, can: { ...view.can, comment: false, export: false } });
      return sendJson(res, 200, view);
    }
    if (kind === "settings" && (req.method === "PUT" || req.method === "PATCH")) {
      const out = await settings.update(id, visitor, (await readJsonBody(req)) ?? {});
      docs.treeChange();
      return sendJson(res, 200, out);
    }
    if (kind === "owner" && req.method === "POST") {
      const out = await settings.transfer([id], visitor, (await readJsonBody(req))?.owner);
      if (!out.transferred.length) throw err("permission_denied", out.skipped[0]?.reason ?? "无法转移", 403);
      docs.treeChange();
      return sendJson(res, 200, out);
    }
    if (kind === "request" && req.method === "POST") {
      const body = (await readJsonBody(req)) ?? {};
      if (body.move !== undefined) return sendJson(res, 200, await sharing.requestMove(id, visitor, body.move, body.text));
      if (body.role) return sendJson(res, 200, await sharing.request(id, visitor, body.role, body.text));
      return sendJson(res, 200, await settings.request(id, visitor, body.perm, body.text));
    }
  }
  // 个人：私有评论 / 关注文档 / 通知（都只对当前访客可见）
  if (p === "api/notifications" && req.method === "GET") {
    if (visitor?.kind !== "user" || !visitor.id) return sendJson(res, 200, { items: [], unread: 0 });
    return sendJson(res, 200, await personal.notes(visitor, url.searchParams.get("docId"), visibleNotice(visitor)));
  }
  if (p === "api/notifications/read" && req.method === "POST") {
    return sendJson(res, 200, await personal.markRead(visitor, (await readJsonBody(req))?.ids, visibleNotice(visitor)));
  }
  const personalMatch = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/(follow|notify|mentions|private-comments)(?:\/([A-Za-z0-9._-]{1,64}))?$/);
  if (personalMatch) {
    const [, id, kind, sub] = personalMatch;
    const meta = store.get(id);
    if (!meta) throw err("not_found", "文档不存在", 404);
    const personalUser = visitor?.kind === "user" && visitor.id;
    if (kind === "follow" && !sub) {
      if (req.method === "GET") return sendJson(res, 200, personalUser ? await personal.followState(id, visitor, meta) : { docId: id, following: false });
      if (req.method === "PUT") return sendJson(res, 200, await personal.setFollow(id, (await readJsonBody(req)) ?? {}, visitor, meta));
    }
    if (kind === "notify" && !sub && req.method === "POST") {
      settings.assert(id, visitor, "comment");
      return sendJson(res, 200, await personal.commented(id, meta, (await readJsonBody(req)) ?? {}, visitor, [], (uid) => mayNotify(meta, uid)));
    }
    if (kind === "mentions" && !sub) {
      if (req.method === "GET") return sendJson(res, 200, await personal.mentionState(id));
      if (req.method === "POST") return sendJson(res, 200, await personal.notifyMentions(id, meta, (await readJsonBody(req))?.ids, visitor));
    }
    if (kind === "private-comments") {
      if (!sub && req.method === "GET") return sendJson(res, 200, { threads: personalUser ? await personal.privateList(id, visitor) : [] });
      if (!sub && req.method === "POST") return sendJson(res, 200, await personal.privateAdd(id, (await readJsonBody(req)) ?? {}, visitor));
      if (sub && req.method === "PATCH") return sendJson(res, 200, await personal.privateUpdate(id, sub, (await readJsonBody(req)) ?? {}, visitor));
      if (sub && req.method === "DELETE") return sendJson(res, 200, await personal.privateUpdate(id, sub, { remove: true }, visitor));
    }
  }
  // 同步块：列出可引用的块 / 读取、写回单个块（ProseMirror JSON）
  const blocksMatch = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/blocks(?:\/([A-Za-z0-9._-]{1,128}))?$/);
  if (blocksMatch) {
    const [, id, blockId] = blocksMatch;
    if (!blockId && req.method === "GET") return sendJson(res, 200, { id, blocks: await docs.blockList(id) });
    const sendBlock = (block) => {
      const meta = sharing.assert(id, visitor, "view");
      if (meta.trashedAt) throw err("not_found", "源文档已删除", 404);
      return sendJson(res, 200, { ...block, editable: sharing.can(meta, visitor, "edit"),
        canCopy: !outsider && settings.can(meta, visitor, "copy"),
        canExport: !outsider && settings.can(meta, visitor, "export") });
    };
    if (blockId && req.method === "GET") return sendBlock(await docs.blockJson(id, blockId));
    if (blockId && req.method === "PUT") {
      const body = await readJsonBody(req);
      return sendBlock(await docs.blockReplace({ docId: id, blockId, node: body?.node, expectedBlockRevision: body?.expectedBlockRevision },
        visitor, () => sharing.assert(id, visitor, "edit")));
    }
  }
  const picture = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/comments\/images\/([^/]+)$/);
  if (picture && req.method === "GET") {
    const [, id, name] = picture;
    if (!isCommentImage(name) || !(await collab.readDoc(id, (_, document) => hasCommentImage(document, name)))) {
      throw err("not_found", "图片已移除", 404);
    }
    const data = await readFile(join(commentImageDir(store.assetsDir, id), name)).catch(() => null);
    const meta = sharing.assert(id, visitor, "view");
    if (!data || meta.trashedAt) throw err("not_found", "图片已移除", 404);
    res.writeHead(200, {
      "content-type": MIME[extname(name)], "content-length": data.length,
      "cache-control": "private, no-store", "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
    });
    return res.end(data);
  }
  const submitComment = (id, threadId) => {
    settings.assert(id, visitor, "comment");
    return postComment(req, readRawBody, commentImageDir(store.assetsDir, id), (body, images) => {
      // 上传期间权限可能被收回。
      sharing.assert(id, visitor, "view");
      settings.assert(id, visitor, "comment");
      return threadId
        ? docs.commentReply({ docId: id, threadId, text: body.text, mentions: body.mentions }, visitor, images)
        : docs.commentAdd({ ...body, docId: id }, visitor, images);
    });
  };
  // 评论回复 / 解决（docMatch 的正则不匹配这类路径，必须在它之前处理）
  const threadMatch = p.match(/^api\/docs\/([A-Za-z0-9._-]{1,128})\/comments\/([A-Za-z0-9._-]+)\/(reply|resolve|react|remove)$/);
  if (threadMatch && req.method === "POST") {
    const [, id, threadId, action] = threadMatch;
    if (action === "reply") return sendJson(res, 200, await submitComment(id, threadId));
    settings.assert(id, visitor, "comment");
    const body = (await readJsonBody(req)) ?? {};
    if (action === "react") {
      return sendJson(res, 200, await docs.commentReact({
        docId: id, threadId, messageId: body.messageId, emoji: body.emoji, active: body.active,
      }, visitor));
    }
    if (action === "remove") {
      const { images, ...result } = await docs.commentRemove({ docId: id, threadId, messageId: body.messageId },
        visitor, sharing.can(store.get(id), visitor, "manage"));
      if (images?.length) await discardImages(commentImageDir(store.assetsDir, id), images);
      return sendJson(res, 200, result);
    }
    return sendJson(res, 200, await docs.commentResolve({ docId: id, threadId, resolved: body.resolved }, visitor));
  }
  // 恢复到此版本
  const restoreMatch = p.match(
    /^api\/docs\/([A-Za-z0-9._-]{1,128})\/history\/(\d+)\/restore$/,
  );
  if (restoreMatch && req.method === "POST") {
    return sendJson(
      res,
      200,
      await docs.historyRestore(restoreMatch[1], Number(restoreMatch[2]), visitor, (await readJsonBody(req))?.expectedRevision),
    );
  }
  const docMatch = p.match(
    /^api\/docs\/([A-Za-z0-9._-]{1,128})(\/markdown|\/outline|\/backlinks|\/comments|\/history(?:\/(\d+))?|\/diff|\/audio|\/export)?$/,
  );
  if (docMatch) {
    const id = docMatch[1];
    if (docMatch[2] === "/markdown" && req.method === "GET") {
      return sendJson(res, 200, { id, markdown: await docs.fullMarkdown(id) });
    }
    if (docMatch[2] === "/outline" && req.method === "GET") {
      return sendJson(res, 200, { id, outline: await docs.outline(id) });
    }
    if (docMatch[2] === "/backlinks" && req.method === "GET") {
      return sendJson(res, 200, { id, docs: await docs.backlinks(id, (m) => m && !m.trashedAt && sharing.can(m, visitor, "view")) });
    }
    if (docMatch[2] === "/comments") {
      if (req.method === "GET")
        return sendJson(res, 200, await docs.commentList(id, true));
      if (req.method === "POST") return sendJson(res, 200, await submitComment(id));
    }
    if (docMatch[2]?.startsWith("/history")) {
      const seq = docMatch[3] ? Number(docMatch[3]) : null;
      if (req.method === "GET" && seq !== null) {
        const pm = await docs.historyDocAt(id, seq);
        return sendJson(res, 200, { id, seq, doc: pm.toJSON() });
      }
      if (req.method === "GET")
        return sendJson(res, 200, { versions: await docs.historyList(id) });
      if (req.method === "POST" && seq === null) {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await docs.historySnapshot(id, body?.name, visitor));
      }
    }
    if (docMatch[2] === "/diff" && req.method === "GET") {
      return sendJson(
        res,
        200,
        await docs.historyDiff(
          id,
          url.searchParams.get("against") ?? "current",
          url.searchParams.get("from"),
        ),
      );
    }
    if (docMatch[2] === "/audio" && (req.method === "GET" || req.method === "PUT")) {
      if (visitor?.kind !== "user") throw err("user_required", "需要登录才能访问云电脑音频", 403);
      if (!store.get(id)) throw err("not_found", "文档不存在", 404);
      const href = url.searchParams.get("href");
      const target = audioTarget(href);
      if (!target) throw err("invalid_audio", "无效音频链接");
      if (req.method === "GET") settings.assert(id, visitor, "export");
      const pm = await collab.readDoc(id);
      let referenced = false;
      pm.descendants((node) => {
        if (node.marks.some((m) => m.type.name === "link" && m.attrs.href === href)) referenced = true;
      });
      if (!referenced) throw err("not_found", "文档未引用该音频", 404);
      const path = linkedAudioPath(store.assetsDir, id, target);
      if (req.method === "PUT") {
        const body = await readRawBody(req, 50 * 1024 * 1024);
        if (!matchesAudio(body, extname(target))) throw err("invalid_audio", "音频内容与文件格式不符");
        await mkdir(dirname(path), { recursive: true });
        const tmp = path + "." + randomUUID() + ".tmp";
        await writeFile(tmp, body);
        await rename(tmp, path);
        return sendJson(res, 200, { size: body.length });
      }
      const info = await stat(path).catch(() => null);
      if (!info) throw err("not_found", "请先将音频添加到文档", 404);
      res.writeHead(200, {
        "content-type": MIME[extname(target).toLowerCase()],
        "content-disposition": contentDisposition(basename(target)),
        "content-length": info.size,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      });
      return createReadStream(path).pipe(res);
    }
    if (docMatch[2] === "/export" && req.method === "GET") {
      settings.assert(id, visitor, "export");
      const format = url.searchParams.get("format") ?? "markdown";
      const sources = new Set();
      const canExport = (sourceId) => {
        const meta = store.get(sourceId);
        return !!meta && !meta.trashedAt && sharing.can(meta, visitor, "view") && settings.can(meta, visitor, "export");
      };
      const out = await docs.exportDoc(id, format, {
        includeLinkedAudio: visitor?.kind === "user",
        portableMarkdown: true,
        canExportSource(sourceId) {
          if (!canExport(sourceId)) return false;
          sources.add(sourceId);
          return true;
        },
      });
      // 大文件打包期间也可能发生撤权。不能发送已经包含无权访问内容的归档。
      if (!canExport(id) || [...sources].some((sourceId) => !canExport(sourceId))) {
        throw err("permission_denied", "导出权限已变更，请重新导出", 403);
      }
      if (format === "markdown") {
        res.writeHead(200, {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": contentDisposition(out.filename),
        });
        return res.end(out.markdown);
      }
      res.writeHead(200, {
        "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "content-disposition": contentDisposition(out.filename),
        "x-pac-missing-audio": String(out.missingAudio ?? 0),
      });
      return res.end(Buffer.from(out.base64, "base64"));
    }
    if (req.method === "GET") {
      const meta = store.get(id);
      if (!meta) throw err("not_found", `没有这份文档：${id}`, 404);
      return sendJson(res, 200, outsider ? guestMeta(meta) : meta);
    }
    if (req.method === "PATCH" || req.method === "PUT") {
      const body = await readJsonBody(req);
      if (body && "parentId" in body) sharing.assertMove(id, visitor, body.parentId ?? null);
      return sendJson(res, 200, await docs.update({ ...body, id }, visitor));
    }
    if (req.method === "DELETE") {
      const out = await docs.delete(id, visitor);
      for (const r of out.removed ?? []) await personal.forgetDoc(r).catch(() => {});
      return sendJson(res, 200, out);
    }
  }
  if (p === "api/import" && req.method === "POST") {
    const format = url.searchParams.get("format") ?? "md";
    const body = await readRawBody(req, 20 * 1024 * 1024);
    const meta = await docs.importDoc(
      {
        title: url.searchParams.get("title") || "导入的文档",
        parentId: url.searchParams.get("parentId") || null,
        markdown: format === "md" ? body.toString("utf8") : undefined,
        docxBase64: format === "docx" ? body.toString("base64") : undefined,
        assets: store.assetsDir,
      },
      visitor,
    );
    return sendJson(res, 200, meta);
  }
  if (p === "api/search" && req.method === "GET") {
    const out = await docs.search(url.searchParams.get("q") ?? "", 60, (m) => sharing.can(m, visitor, "view"));
    const hits = out.hits.filter((h) => sharing.can(store.get(h.docId), visitor, "view")).slice(0, 20);
    return sendJson(res, 200, { ...out, hits });
  }
  if (p === "api/assets" && req.method === "POST") {
    // 图片、附件 10MB；音视频放宽到 50MB（飞书「在文档中插入音视频」）。
    const media = /^(video|audio)\//.test(String(req.headers["content-type"] ?? ""));
    const body = await readRawBody(req, (media ? 50 : 10) * 1024 * 1024);
    if (!body.length) throw err("empty", "空文件");
    const original = url.searchParams.get("name") ?? "";
    let ext = extFromType(req.headers["content-type"]);
    // 附件：类型认不出时用原文件名的扩展名（只留小写字母数字）。
    if (ext === ".bin") {
      const m = original.toLowerCase().match(/\.([a-z0-9]{1,8})$/);
      if (m) ext = `.${m[1]}`;
    }
    const name = `${createHash("sha256").update(body).digest("hex").slice(0, 32)}${ext}`;
    await writeFile(join(store.assetsDir, name), body);
    return sendJson(res, 200, { url: `api/assets/${name}`, name, size: body.length });
  }
  const assetMatch = p.match(/^api\/assets\/([a-f0-9]{32}\.[a-z0-9]{1,8})$/);
  if (assetMatch && req.method === "GET") {
    if (outsider && !(await guestAssetAllowed(req, url, visitor, p))) throw err("permission_denied", "没有附件访问权限", 403);
    const file = join(store.assetsDir, assetMatch[1]);
    const st = await stat(file).catch(() => null);
    if (!st) throw err("not_found", "没有这个资源", 404);
    const type = MIME[extname(file)] ?? "application/octet-stream";
    const download = url.searchParams.get("download");
    const headers = {
      "content-type": type,
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      // 上传的 SVG/HTML 等不能在本域执行脚本。
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      ...(download
        ? { "content-disposition": contentDisposition(download) }
        : {}),
    };
    // 音视频拖动进度（Safari 必须）要支持 Range。
    const range = String(req.headers.range ?? "").match(/^bytes=(\d*)-(\d*)$/);
    if (range && (range[1] || range[2]) && st.size > 0) {
      const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) {
        res.writeHead(416, { "content-range": `bytes */${st.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${st.size}` });
      return createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, "content-length": st.size });
    return createReadStream(file).pipe(res);
  }
  throw err("not_found", "没有这个接口", 404);
}

function extFromType(type) {
  switch (String(type ?? "").split(";")[0]) {
    case "image/png": return ".png";
    case "image/jpeg": return ".jpg";
    case "image/gif": return ".gif";
    case "image/webp": return ".webp";
    case "image/svg+xml": return ".svg";
    case "application/pdf": return ".pdf";
    case "text/plain": return ".txt";
    case "video/mp4": return ".mp4";
    case "audio/mpeg": return ".mp3";
    default: return ".bin";
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (url.pathname === "/healthz") return sendJson(res, 200, { ok: true, app: manifest.id, version: manifest.version });
    if (url.pathname === "/mcp") {
      if (readDocsVisitor(req)?.kind === "guest") throw err("permission_denied", "公开链接只能查看", 403);
      return await mcp.handle(req, res);
    }
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    return await serveStatic(req, res, url);
  } catch (e) {
    const status = e.status ?? (e.code === "not_found" ? 404 : 500);
    if (e.closeConnection) res.setHeader("connection", "close");
    sendJson(res, status, { error: e.code ?? "internal", message: e.message, ...(e.data ? { details: e.data } : {}) });
  }
});

// 首屏只携带当前访问者可见的目标元数据。正文仍由协同连接单独鉴权。
function openingDoc(req, url) {
  const target = url.searchParams.get("pac_target") ?? url.searchParams.get("target") ?? url.searchParams.get("doc");
  if (!target) return "";
  const visitor = editorVisitor(req);
  if (!visitor) return "";
  const { target: id } = splitTarget(target);
  const meta = store.get(id) ?? store.get(mirror.targetDocId(id));
  if (!meta || meta.trashedAt || meta.isFolder || meta.shortcutOf || !sharing.role(meta, visitor)) return "";
  // JSON in a script data block must never contain a literal closing tag.
  const data = JSON.stringify({ target: id, doc: isOutsider(visitor) ? guestMeta(meta) : meta }).replaceAll("<", "\\u003c");
  return `<script type="application/json" id="pac-opening-doc">${data}</script>`;
}

async function serveStatic(req, res, url) {
  let path = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  let file = join(DIST_DIR, path);
  let st = await stat(file).catch(() => null);
  if (!st || !st.isFile()) {
    // SPA 兜底
    file = join(DIST_DIR, "index.html");
    st = await stat(file).catch(() => null);
    if (!st) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end("pac.docs 界面还没构建：先 npm run build");
    }
  }
  if (file.endsWith("index.html")) {
    // 同一浏览器切换身份时不能复用另一人的列表、正文预览和事件频道。
    const visitor = editorVisitor(req);
    const viewer = createHash("sha256").update(JSON.stringify([INSTANCE, visitor?.kind, visitor?.id])).digest("hex");
    const html = (await readFile(file, "utf8")).replace(
      "</head>",
      () => `  <meta name="pac-docs-instance" content="${INSTANCE}" /><meta name="pac-docs-viewer" content="${viewer}" />${isOutsider(visitor) ? '<meta name="pac-docs-guest" />' : ""}${openingDoc(req, url)}\n  </head>`,
    );
    res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" });
    return res.end(html);
  }
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": "public, max-age=31536000, immutable",
  });
  createReadStream(file).pipe(res);
}

/** 这份数据的固定 id：首次启动时生成，存在数据目录里。 */
async function instanceId(dataDir) {
  const file = join(dataDir, "instance");
  const existing = (await readFile(file, "utf8").catch(() => "")).trim();
  if (/^[a-f0-9-]{36}$/.test(existing)) return existing;
  const id = randomUUID();
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, id);
  return id;
}

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  // 组织外的访客也能连：能不能打开、是不是只读，由 collab 的 onConnect 按分享设置决定
  const wsVisitor = editorVisitor(req);
  if (wsVisitor?.kind !== "user" && wsVisitor?.kind !== "guest") {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  if (!url.pathname.endsWith("/collab") && url.pathname !== "/collab") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    collab.handleConnection(ws, req);
  });
});

// 飞书「删除的内容将进入回收站，30 天后自动彻底删除」：启动时和每小时清一次，打开回收站时也清
function purgeTrash() {
  docs.purgeExpired(TRASH_MS).then(
    (ids) => ids.length && console.log(`trash: purged ${ids.length} doc(s) older than ${TRASH_MS} ms`),
    (e) => console.warn("trash purge failed", e),
  );
}
setTimeout(purgeTrash, 5_000).unref();
setInterval(purgeTrash, 3600_000).unref();

server.listen(PORT, process.env.PAC_LISTEN_HOST, () => {
  console.log(`pac.docs listening on :${server.address().port} (data: ${DATA_DIR})`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    collab.flush();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
