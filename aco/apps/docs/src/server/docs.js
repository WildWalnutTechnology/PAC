// 文档业务层：MCP 工具和 REST 共用。块操作通过 collab.editDoc 落到 Yjs。

import { McpToolError } from "@t3tools/pac-app-sdk";
import { appSource } from "@t3tools/pac-app-sdk/browser";
import { who } from "../shared/who.js";
import * as Y from "yjs";
import { yXmlFragmentToProseMirrorRootNode, updateYFragment } from "y-prosemirror";
import { Transform } from "@tiptap/pm/transform";

import { editableTopics } from "@t3tools/pac-mindmap/tree";
import { checkMindQuery, editMindmap, outlineSummary } from "@t3tools/pac-mindmap/edits";
import { indexedTopics, mindRoot, withMindEdit } from "../shared/mindnotes.js";
import { schema, BLOCK_ID_ATTR } from "../shared/schema.js";
import {
  markdownToJson,
  markdownToBlocks,
  jsonToMarkdown,
  exportMarkdown,
  nodeToMarkdown,
  withoutTextSuggestions,
  assignBlockIds,
} from "../shared/markdown.js";
import {
  listBlocks,
  insertBlocks,
  updateBlock,
  deleteBlocks,
  moveBlocks,
  replaceText,
  BlockNotFoundError,
  findBlock,
} from "../shared/blocks.js";
import { randomUUID } from "../shared/random.js";
import { newDocId } from "./store.js";
import { FRAGMENT } from "./collab.js";
import { bodyRevision, metaRevision, commentsRevision, checkRevision } from "./revisions.js";
import { withReview } from "../shared/comments.js";
import { readSelection, suggestText } from "./textSuggestions.js";
import { anchoredComment, commentMessage, currentAnchors, react, updateAnchor } from "./comments.js";
import { resetPendingReviews } from "./reviewChanges.js";
import { listTasks } from "../shared/tasks.js";

function readSource(input) {
  if (input == null) return input;
  const source = appSource(input);
  if (!source) throw Object.assign(new McpToolError("来源必须是有效的应用对象引用。"), {
    code: "invalid_args", status: 400,
  });
  return source;
}

// 界面拿到的元数据：去掉内部的回收站分组字段以外全部透传。
const publicMeta = (m) => (m ? { ...m } : m);

// 复制文档时去掉评论锚点（评论线程不跟着复制）和块 id（重新分配）。
function stripComments(node) {
  if (Array.isArray(node.marks)) {
    node.marks = node.marks.filter((mk) => mk.type !== "comment");
    if (!node.marks.length) delete node.marks;
  }
  if (Array.isArray(node.content)) node.content.forEach(stripComments);
  return node;
}
function dropIds(node) {
  if (node.attrs && BLOCK_ID_ATTR in node.attrs) node.attrs = { ...node.attrs, [BLOCK_ID_ATTR]: null };
  if (Array.isArray(node.content)) node.content.forEach(dropIds);
}

export const notFound = (id) =>
  Object.assign(new McpToolError(`没有这份文档：${id}`), { code: "not_found" });

const blockNotFound = (e) =>
  Object.assign(new McpToolError(e.message), { code: "block_not_found" });

const DOC_CONTENT = (n) => ({ type: "doc", content: n.content ? n.content.toJSON() : [] });

function blockSummary(node, query) {
  const mind = node.type.name === "boardBlock" && mindRoot(node.attrs);
  if (query && mind) {
    const mindmap = outlineSummary(mind, query);
    if (!mindmap) throw Object.assign(new McpToolError("没有找到对应的主题"), { code: "invalid_args" });
    return { id: node.attrs[BLOCK_ID_ATTR], type: node.type.name, revision: bodyRevision(node), mindmap };
  }
  const raw = node.toJSON();
  const original = withoutTextSuggestions(raw);
  return {
    id: node.attrs?.[BLOCK_ID_ATTR] ?? null,
    revision: bodyRevision(node),
    type: node.type.name,
    markdown: nodeToMarkdown(original),
    ...(mind ? { mindmap: outlineSummary(mind) } : {}),
    ...(raw !== original ? { pendingTextSuggestions: true } : {}),
  };
}


function editNoteBlock(node, mindmapOps) {
  const source = node.type.name === "boardBlock" && mindRoot(node.attrs);
  if (!source || !editableTopics(source)) throw Object.assign(new McpToolError("目标块需要是单张可编辑思维导图"), { code: "invalid_args" });
  const { root, results } = editMindmap(source, mindmapOps);
  const block = node.toJSON();
  block.attrs = { ...node.attrs, data: withMindEdit(node.attrs.data, root) };
  return { block, results, mindmap: outlineSummary(root) };
}

export class DocsService {
  constructor(store, collab, events, history, onComment) {
    this.store = store;
    this.collab = collab;
    this.events = events;
    this.history = history;
    this.onComment = onComment;
    // 检索、反向链接和我的任务复用一份索引。只缓存内容，不缓存权限。
    this.index = new Map();
  }

  requireMeta(id) {
    const meta = this.store.get(id);
    if (!meta) throw notFound(id);
    return meta;
  }

  editable(id) {
    const meta = this.requireMeta(id);
    if (meta.trashedAt) throw notFound(id);
    return meta;
  }

  treeChange() {
    // 组织外的访客只订阅 public：知道列表要刷新，但收不到其他文档的编辑动态。
    this.events.publish("public", "tree", { at: new Date().toISOString() });
  }

  markDirty(id) {
    this.index.delete(id);
  }

  async list(parentId) {
    const all = this.store.list();
    const counts = new Map();
    for (const doc of all) {
      if (doc.parentId != null) counts.set(doc.parentId, (counts.get(doc.parentId) ?? 0) + 1);
    }
    const docs = parentId === undefined ? all : all.filter((m) => (m.parentId ?? null) === parentId);
    return docs
      .map((m) => ({ ...publicMeta(m), children: counts.get(m.id) ?? 0 }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title, "zh"));
  }

  async create({ title, parentId = null, markdown, afterId, source, isFolder = false }, visitor) {
    if (parentId) this.editable(parentId);
    if (isFolder && (typeof title !== "string" || !title.trim() || markdown)) {
      throw Object.assign(new McpToolError("文件夹需要名称且不能包含正文"), { code: "invalid_args", status: 400 });
    }
    const id = newDocId();
    const json = markdownToJson(markdown ?? "");
    const meta = await this.store.create({
      id, title, parentId, isFolder, visitor, afterId, source: readSource(source),
      ydoc: await this.collab.createYdocFromJson(json),
    });
    this.markDirty(id);
    this.treeChange();
    return { ...meta, metaRevision: metaRevision(meta) };
  }

  async update({ id, title, parentId, order, afterId, source, expectedMetaRevision, ...decor }, visitor) {
    const meta = this.editable(id);
    const patch = {};
    if (source !== undefined) patch.source = readSource(source);
    if (title !== undefined) patch.title = title;
    for (const key of ["icon", "cover", "coverY", "starred", "width", "fontSize", "headingNumbers", "hideInfo", "versionName"]) {
      if (decor[key] !== undefined) patch[key] = decor[key];
    }
    // 飞书「转换为模板」开关
    if (decor.isTemplate !== undefined) patch.isTemplate = decor.isTemplate ? true : null;
    if (parentId !== undefined) patch.parentId = parentId ?? null;
    if (afterId !== undefined) {
      const pid = patch.parentId !== undefined ? patch.parentId : meta.parentId;
      const siblings = this.store.children(pid).filter((s) => s.id !== id);
      const idx = siblings.findIndex((s) => s.id === afterId);
      patch.order = idx >= 0 ? siblings[idx].order + 0.5 : siblings.length;
    }
    if (order !== undefined) patch.order = order;
    const next = await this.store.update(id, patch, visitor, (current) => {
      this.editable(id);
      checkRevision(metaRevision(current), expectedMetaRevision, visitor, "metaRevision");
      if (patch.parentId) {
        this.editable(patch.parentId);
        if (this.store.wouldCycle(id, patch.parentId)) {
          throw Object.assign(new McpToolError("不能把文档移动到自己或自己的子文档下"), { code: "cycle" });
        }
      }
    });
    if (!next) throw notFound(id);
    this.markDirty(id);
    this.treeChange();
    return { ...next, metaRevision: metaRevision(next) };
  }

  // ---- 回收站 / 副本 / 打开记录 / 点赞（界面用，MCP 不暴露）----

  async trash(id, visitor) {
    const meta = this.requireMeta(id);
    if (meta.trashedAt) return { id, trashed: [] };
    const ids = await this.store.trash(id, visitor);
    for (const r of ids) {
      this.index.delete(r);
    }
    this.treeChange();
    return { id, trashed: ids };
  }

  trashList() {
    return this.store.trashed().map((m) => ({
      ...publicMeta(m),
      descendants: [...this.store.metas.values()].filter(
        (x) => x.trashRoot === m.id && x.id !== m.id,
      ).length,
    }));
  }

  async restore(id) {
    this.requireMeta(id);
    const ids = await this.store.restore(id);
    for (const r of ids) this.markDirty(r);
    this.treeChange();
    return { id, restored: ids };
  }

  // 快捷方式（飞书「添加云文档快捷方式」）：文档树里的一个指向其它文档的条目，自身没有正文。
  // 打开时跳到目标；目标删除后显示为失效；删除快捷方式不影响目标。
  async createShortcut(targetId, parentId, visitor) {
    let target = this.requireMeta(targetId);
    if (target.shortcutOf) target = this.requireMeta(target.shortcutOf);
    if (target.trashedAt) throw Object.assign(new McpToolError("文档在回收站里，不能添加快捷方式"), { code: "invalid_args", status: 400 });
    const pid = parentId || null;
    if (pid) {
      const parent = this.requireMeta(pid);
      if (parent.shortcutOf) throw Object.assign(new McpToolError("不能放在快捷方式下面"), { code: "invalid_args", status: 400 });
    }
    if (pid === target.parentId) throw Object.assign(new McpToolError("文档已经在这个位置，请选择其它文件夹"), { code: "invalid_args", status: 400 });
    if (this.store.children(pid).some((m) => m.shortcutOf === target.id && !m.trashedAt)) {
      throw Object.assign(new McpToolError("这里已经有它的快捷方式"), { code: "conflict", status: 409 });
    }
    const meta = await this.store.create({
      id: newDocId(),
      title: target.title,
      parentId: pid,
      visitor,
      ydoc: await this.collab.createYdocFromJson(markdownToJson("")),
    });
    const next = await this.store.update(meta.id, { shortcutOf: target.id }, visitor);
    this.treeChange();
    return publicMeta(next);
  }

  async duplicate(id, visitor) {
    const meta = this.requireMeta(id);
    const pm = await this.collab.readDoc(id);
    const json = stripComments(DOC_CONTENT(pm));
    // 空文档的 JSON 没有 content。
    for (const n of json.content ?? []) dropIds(n);
    const copy = await this.store.create({
      id: newDocId(),
      isFolder: meta.isFolder,
      title: `${meta.title} 副本`,
      parentId: meta.parentId,
      visitor,
      afterId: id,
      ydoc: await this.collab.createYdocFromJson(assignBlockIds(json)),
    });
    const extra = {};
    for (const key of ["icon", "cover", "coverY", "width", "fontSize", "headingNumbers", "hideInfo"]) {
      if (meta[key] !== undefined) extra[key] = meta[key];
    }
    const next = Object.keys(extra).length ? await this.store.update(copy.id, extra, visitor) : copy;
    this.markDirty(copy.id);
    this.treeChange();
    return publicMeta(next);
  }

  // 飞书「转换为模板」：用模板文档新建——复制内容（不带评论和块 id），标题沿用模板名，放在 parentId 下
  async useDocTemplate(id, parentId, visitor) {
    const meta = this.requireMeta(id);
    if (!meta.isTemplate) throw Object.assign(new McpToolError("这篇文档不是模板"), { code: "invalid_args", status: 400 });
    const copy = await this.duplicate(id, visitor);
    const next = await this.store.update(copy.id, { title: meta.title, parentId: parentId ?? null }, visitor);
    this.markDirty(copy.id);
    this.treeChange();
    return publicMeta(next);
  }

  // 版本管理（飞书「在文档中使用版本管理功能」）：从当前内容创建一个可独立编辑的版本。
  // 版本是主文档的子文档，带 versionOf / versionName，标题旁的版本切换器列出同一组的所有版本。
  async createVersion(id, name, visitor) {
    const meta = this.requireMeta(id);
    const rootId = meta.versionOf && this.store.get(meta.versionOf) ? meta.versionOf : id;
    const root = this.requireMeta(rootId);
    const label = String(name ?? "").trim().slice(0, 40);
    if (!label) throw Object.assign(new McpToolError("请填写版本名称"), { code: "invalid_args", status: 400 });
    if (this.versions(rootId).some((v) => (v.versionName ?? "") === label)) {
      throw Object.assign(new McpToolError("已有同名版本"), { code: "conflict", status: 409 });
    }
    const copy = await this.duplicate(id, visitor);
    const next = await this.store.update(copy.id, { title: root.title, parentId: rootId, versionOf: rootId, versionName: label }, visitor);
    this.markDirty(copy.id);
    this.treeChange();
    return publicMeta(next);
  }

  versions(id) {
    const meta = this.requireMeta(id);
    const rootId = meta.versionOf && this.store.get(meta.versionOf) ? meta.versionOf : id;
    const root = this.requireMeta(rootId);
    const list = this.store.children(rootId).filter((m) => m.versionOf === rootId && !m.trashedAt);
    return [root, ...list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))].map((m) => ({
      id: m.id,
      title: m.title,
      versionName: m.versionOf ? m.versionName : null,
      main: m.id === rootId,
      updatedAt: m.updatedAt,
      createdAt: m.createdAt,
      createdBy: m.createdBy ?? null,
    }));
  }

  async visit(id, { count = true } = {}) {
    const meta = this.requireMeta(id);
    const patch = { viewedAt: new Date().toISOString(), visitForgotten: null };
    if (count) patch.visitCount = (meta.visitCount ?? 0) + 1;
    return publicMeta(await this.store.update(id, patch));
  }

  async forgetVisit(id) {
    this.requireMeta(id);
    // visitForgotten：自己创建的文档默认也在「最近访问」里，移除访问记录后不再显示，直到再次打开
    return publicMeta(await this.store.update(id, { viewedAt: null, visitForgotten: true }));
  }

  async like(id, visitor, liked) {
    const meta = this.requireMeta(id);
    const me = who(visitor) ?? { kind: "user", id: "local", label: "访客" };
    const likes = (meta.likes ?? []).filter((v) => v.id !== me.id);
    if (liked) likes.push({ ...me, at: new Date().toISOString() });
    return publicMeta(await this.store.update(id, { likes: likes.length ? likes : null }));
  }

  async delete(id, visitor) {
    if (visitor?.kind !== "user") {
      throw Object.assign(new McpToolError("请在文档中人工确认删除及子文档范围。"), { code: "user_required", status: 403 });
    }
    this.requireMeta(id);
    const removed = await this.store.remove(id);
    for (const r of removed) {
      this.index.delete(r);
      this.collab.hocuspocus.closeConnections(r);
    }
    this.treeChange();
    return { id, removed };
  }

  // 飞书：删除的内容进入回收站，30 天后自动彻底删除。maxAgeMs 默认 30 天。
  async purgeExpired(maxAgeMs = 30 * 24 * 3600 * 1000, now = Date.now()) {
    const purged = [];
    for (const m of this.store.trashed()) {
      const at = Date.parse(m.trashedAt);
      if (!Number.isFinite(at) || now - at < maxAgeMs || !this.store.get(m.id)) continue;
      const removed = await this.store.remove(m.id);
      for (const r of removed) {
        this.index.delete(r);
        this.collab.hocuspocus.closeConnections(r);
      }
      purged.push(...removed);
    }
    if (purged.length) this.treeChange();
    return purged;
  }

  async readDoc(id, { offset, limit, range, tasksOnly = false, mindmap, expectedRevision } = {}) {
    this.requireMeta(id);
    if (mindmap !== undefined) {
      checkMindQuery(mindmap, true);
      if (range !== undefined || tasksOnly) {
        throw Object.assign(new McpToolError("读取导图时不可同时指定文字选区或任务列表"), { code: "invalid_args" });
      }
    }
    if ((range !== undefined && tasksOnly) ||
        ((range !== undefined || tasksOnly) && (offset !== undefined || limit !== undefined))) {
      throw Object.assign(new McpToolError("选区、任务列表和分页不能同时使用。"), { code: "invalid_args" });
    }
    return this.collab.readDoc(id, (pm, document) => {
      const meta = this.requireMeta(id);
      const all = listBlocks(pm);
      const revision = bodyRevision(pm);
      if (range !== undefined || expectedRevision !== undefined) checkRevision(revision, expectedRevision);
      const blocks = mindmap ? all.filter(({ id, node }) => (!mindmap.blockId || mindmap.blockId === id) &&
        node.type.name === "boardBlock" && mindRoot(node.attrs)) : all;
      if (mindmap?.blockId && !blocks.length) throw Object.assign(new McpToolError("没有找到指定的导图块"), { code: "invalid_args" });
      const selection = range === undefined ? null : readSelection(pm, range);
      const tasks = tasksOnly ? listTasks(pm).map(({ task }) => task) : null;
      const taskBlocks = tasks && new Set(tasks.map((task) => task.blockId));
      const slice = taskBlocks ? blocks.filter(({ id }) => taskBlocks.has(id)) : selection
        ? blocks.filter(({ pos, node }) => pos < selection.to && pos + node.nodeSize > selection.from)
        : blocks.slice(offset ?? 0, limit === undefined ? undefined : (offset ?? 0) + limit);
      if (selection && slice.length > 50) {
        throw Object.assign(new McpToolError("请选择不超过 50 个内容块。"), { code: "invalid_args" });
      }
      return {
        id, title: meta.title, parentId: meta.parentId, order: meta.order,
        ...(meta.source ? { source: meta.source } : {}),
        ...(selection ? { selection } : {}),
        ...(tasks ? { tasks } : {}),
        blocks: slice.map(({ id, node }) => selection || tasks
          ? { id, type: node.type.name, revision: bodyRevision(node) }
          : blockSummary(node, mindmap)),
        total: blocks.length,
        revision, metaRevision: metaRevision(meta),
        commentsRevision: commentsRevision(this.commentsMap(document)),
      };
    });
  }

  async outline(id) {
    this.requireMeta(id);
    const pm = await this.collab.readDoc(id);
    return listBlocks(pm)
      .filter((b) => b.node.type.name === "heading")
      .map((b) => ({ blockId: b.id, level: b.node.attrs.level, text: b.node.textContent }));
  }

  async fullMarkdown(id, { forSensitiveScan = false } = {}) {
    const pm = await this.collab.readDoc(id);
    const body = DOC_CONTENT(pm);
    const original = withoutTextSuggestions(body);
    const markdown = jsonToMarkdown(original);
    // 修订前后的数字若直接相连，两个号码都可能无法识别。两份文字取自同一快照。
    if (forSensitiveScan && original !== body) {
      return markdown + "\n" + jsonToMarkdown(withoutTextSuggestions(body, "proposed"));
    }
    return markdown;
  }

  // 索引条目：标题 + 每块纯文本。优先走内存里的 ydoc，没有就读盘。
  async indexEntry(id) {
    if (this.index.has(id)) return this.index.get(id);
    // 缓存读取中的 Promise，防止异步读盘结束后覆盖刚刚失效的索引。
    const loading = this.buildIndex(id);
    this.index.set(id, loading);
    try {
      return await loading;
    } catch (error) {
      if (this.index.get(id) === loading) this.index.delete(id);
      throw error;
    }
  }

  async buildIndex(id) {
    const meta = this.store.get(id);
    if (!meta) return null;
    const pm = await this.collab.pmDoc(id);
    const tasks = listTasks(pm).flatMap(({ task }) => task.owner?.id ? [task] : []);
    return {
      title: meta.title,
      tasks, revision: tasks.length ? bodyRevision(pm) : null,
      blocks: listBlocks(pm).flatMap((b) => {
        const topics = indexedTopics(b.node);
        if (topics) return topics.map((topic) => ({ id: b.id, type: b.node.type.name, ...topic }));
        // 双向链接：记下这一块引用了哪些文档。
        const links = [];
        b.node.descendants((n) => {
          if (n.type.name === "docMention" && n.attrs.id) links.push(n.attrs.id);
        });
        return [{ id: b.id, text: b.node.textContent, type: b.node.type.name, links }];
      }),
    };
  }

  async myTasks(visitor, roleOf) {
    const rows = [];
    for (const meta of this.store.list()) {
      if (meta.isFolder || meta.shortcutOf || meta.isTemplate || meta.versionOf || meta.trashedAt || !roleOf(meta)) continue;
      const entry = await this.indexEntry(meta.id);
      for (const task of entry?.tasks ?? []) {
        if (task.owner.id === visitor.id) rows.push({ ...task, docId: meta.id, revision: entry.revision });
      }
    }
    // 搜索可能跨多次读盘。返回前再过滤一次，覆盖同时移入回收站或收回访问权限的情况。
    const tasks = rows.flatMap((row) => {
      const current = this.store.get(row.docId);
      const role = current && !current.trashedAt && roleOf(current);
      return role ? [{ ...row, docTitle: current.title, editable: role === "manage" || role === "edit" }] : [];
    });
    tasks.sort((a, b) => Number(a.done) - Number(b.done) ||
      Number(!a.due) - Number(!b.due) || String(a.due ?? "").localeCompare(String(b.due ?? "")) ||
      a.docTitle.localeCompare(b.docTitle, "zh"));
    return { tasks };
  }

  // 双向链接：哪些文档（不含自己、回收站里的）引用了这篇，每篇列出引用所在的块。
  async backlinks(id, visible = () => true) {
    this.requireMeta(id);
    const out = [];
    for (const meta of this.store.list()) {
      if (meta.id === id || meta.trashedAt || !visible(meta)) continue;
      const entry = await this.indexEntry(meta.id);
      const refs = (entry?.blocks ?? []).filter((b) => b.links?.includes(id));
      if (!refs.length) continue;
      out.push({
        docId: meta.id,
        title: meta.title,
        icon: meta.icon ?? null,
        updatedAt: meta.updatedAt,
        refs: refs.slice(0, 5).map((b) => ({
          blockId: b.id, ...(b.topicId ? { topicId: b.topicId } : {}), snippet: b.text.slice(0, 120),
        })),
        count: refs.length,
      });
    }
    out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return out.filter(({ docId }) => visible(this.store.get(docId)));
  }

  async search(query, limit = 20, visible = () => true) {
    const q = String(query ?? "").toLowerCase();
    if (!q) return { hits: [] };
    const hits = [];
    // One large outline should not crowd out the rest of the library.
    const moreTopics = [];
    for (const meta of this.store.list()) {
      if (hits.length >= limit) break;
      if (meta.shortcutOf || !visible(meta)) continue; // 快捷方式没有正文，搜到原文档即可
      if (meta.title.toLowerCase().includes(q)) {
        hits.push({ docId: meta.id, title: meta.title, blockId: null, snippet: meta.title });
      }
      const entry = await this.indexEntry(meta.id);
      if (!entry) continue;
      const maps = new Set();
      for (const b of entry.blocks) {
        if (hits.length >= limit) break;
        const secondary = b.topicId && maps.has(b.id);
        if (secondary && moreTopics.length >= limit) continue;
        const idx = b.text.toLowerCase().indexOf(q);
        if (idx >= 0) {
          if (b.topicId) maps.add(b.id);
          (secondary ? moreTopics : hits).push({
            docId: meta.id,
            title: meta.title,
            blockId: b.id,
            ...(b.topicId ? { topicId: b.topicId } : {}),
            snippet: b.text.slice(Math.max(0, idx - 30), idx + q.length + 30),
          });
        }
      }
    }
    return { hits: hits.concat(moreTopics.slice(0, Math.max(0, limit - hits.length))) };
  }

  // ---- 块操作（经 Yjs，在线客户端实时收到）----

  async edit(id, visitor, fn, blockIds = [], expectedRevision, requireRevision = false) {
    this.editable(id);
    // 写作者是线程/Bot 且和上次不同 → 先存一条 auto 快照
    const agent = visitor && visitor.kind !== "user";
    if (agent) {
      await this.collab.readDoc(id, (doc, document) => {
        checkRevision(bodyRevision(doc), expectedRevision, visitor);
        return this.history.beforeAgentWrite(id, document, visitor);
      });
    }
    try {
      let snapshot;
      const result = await this.collab.editDoc(id, visitor, (input) => {
        this.editable(id);
        checkRevision(bodyRevision(input.doc), expectedRevision, requireRevision ? undefined : visitor);
        const out = fn(input);
        return { doc: out.doc, result: { ...out.result, revision: bodyRevision(out.doc) } };
      }, agent ? (update) => { snapshot = update; } : undefined);
      if (snapshot) await this.history.afterAgentWrite(id, snapshot, visitor);
      this.markDirty(id);
      this.events.publish("*", "agent-edit", {
        docId: id,
        visitor: who(visitor),
        blockIds,
        at: new Date().toISOString(),
      });
      return result;
    } catch (e) {
      if (e instanceof BlockNotFoundError) throw blockNotFound(e);
      throw e;
    }
  }

  async blockInsert({ docId, markdown, afterBlockId, expectedRevision }, visitor) {
    const blocks = markdownToBlocks(markdown);
    if (!blocks.length) throw Object.assign(new McpToolError("markdown 是空的"), { code: "invalid_args" });
    const result = await this.edit(
      docId,
      visitor,
      ({ doc }) => {
        const out = insertBlocks(doc, blocks, afterBlockId);
        return { doc: out.doc, result: out };
      },
      blocks.map((b) => b.attrs?.[BLOCK_ID_ATTR]),
      expectedRevision,
    );
    return { docId, blockIds: result.ids, count: result.ids.length, revision: result.revision };
  }

  async blockPreview({ docId, blockId, markdown, mindmapOps, expectedRevision, expectedBlockRevision }) {
    this.editable(docId);
    if (mindmapOps !== undefined && markdown !== undefined) throw Object.assign(new McpToolError("不能同时传入 markdown 和 mindmapOps"), { code: "invalid_args" });
    const proposed = mindmapOps === undefined ? markdownToBlocks(markdown) : null;
    if (proposed && !proposed.length) throw Object.assign(new McpToolError("markdown 是空的"), { code: "invalid_args" });
    const doc = await this.collab.readDoc(docId);
    const revision = bodyRevision(doc);
    const target = findBlock(doc, blockId);
    const current = target ? blockSummary(target.node, mindmapOps === undefined ? undefined : {}) : null;
    let status = "draft";
    if (!current || (expectedBlockRevision && current.revision !== expectedBlockRevision)) status = "review";
    else if (expectedRevision === revision) status = "ready";
    else if (expectedRevision && expectedBlockRevision === current.revision) status = "recompute";
    return {
      docId, blockId, revision, status, current,
      proposed: proposed?.map((block) => nodeToMarkdown(block)) ?? [],
      ...(!proposed && status !== "review" && target ? { proposedMindmap: editNoteBlock(target.node, mindmapOps).mindmap } : {}),
    };
  }

  async blockUpdate({ docId, blockId, markdown, mindmapOps, expectedRevision, expectedBlockRevision }, visitor) {
    if (mindmapOps !== undefined) {
      if (markdown !== undefined) throw Object.assign(new McpToolError("不能同时传入 markdown 和 mindmapOps"), { code: "invalid_args" });
      const saved = await this.edit(docId, visitor, ({ doc }) => {
        const target = findBlock(doc, blockId);
        if (!target) throw new BlockNotFoundError(blockId);
        if (expectedBlockRevision !== undefined) checkRevision(bodyRevision(target.node), expectedBlockRevision, visitor, "blockRevision");
        const { block, results } = editNoteBlock(target.node, mindmapOps);
        const out = updateBlock(doc, blockId, [block]);
        return { doc: out.doc, result: { results } };
      }, [blockId], expectedRevision, true);
      return { docId, blockIds: [blockId], revision: saved.revision, results: saved.results };
    }
    const blocks = assignBlockIds(markdownToBlocks(markdown));
    if (!blocks.length) throw Object.assign(new McpToolError("markdown 是空的"), { code: "invalid_args" });
    const result = await this.edit(
      docId,
      visitor,
      ({ doc }) => {
        if (expectedBlockRevision !== undefined) {
          const target = findBlock(doc, blockId);
          if (!target) throw new BlockNotFoundError(blockId);
          checkRevision(bodyRevision(target.node), expectedBlockRevision, visitor, "blockRevision");
        }
        const out = updateBlock(doc, blockId, blocks);
        return { doc: out.doc, result: out };
      },
      blocks.map((b) => b.attrs?.[BLOCK_ID_ATTR]),
      expectedRevision,
    );
    return { docId, blockIds: result.ids, revision: result.revision };
  }

  // ---- 同步块（界面用）：按 JSON 读写一个顶层块，格式不丢 ----

  async blockList(id) {
    this.requireMeta(id);
    return this.collab.readDoc(id, (pm) =>
      listBlocks(pm).map((b) => ({ id: b.id, type: b.node.type.name, text: b.node.textContent.slice(0, 120) })),
    );
  }

  async blockJson(id, blockId) {
    const meta = this.requireMeta(id);
    if (meta.trashedAt) throw notFound(id);
    return this.collab.readDoc(id, (pm) => {
      const target = findBlock(pm, blockId);
      if (!target) throw Object.assign(blockNotFound(new BlockNotFoundError(blockId)), { status: 404 });
      return { docId: id, title: meta.title, blockId, node: target.node.toJSON(), blockRevision: bodyRevision(target.node) };
    });
  }

  async blockReplace({ docId, blockId, node, expectedBlockRevision }, visitor, assertWrite) {
    if (!node || typeof node !== "object" || typeof node.type !== "string") {
      throw Object.assign(new McpToolError("node 必须是一个内容块"), { code: "invalid_args", status: 400 });
    }
    // 校验结构，保留源块标识。
    const json = { ...node, attrs: { ...(node.attrs ?? {}), [BLOCK_ID_ATTR]: blockId } };
    schema().nodeFromJSON(json).check();
    const result = await this.edit(
      docId,
      visitor,
      ({ doc }) => {
        assertWrite?.();
        const target = findBlock(doc, blockId);
        if (!target) throw new BlockNotFoundError(blockId);
        checkRevision(bodyRevision(target.node), expectedBlockRevision, undefined, "blockRevision");
        const out = updateBlock(doc, blockId, [json]);
        // 回执要对应这一次写入。再次读取可能已经是下一位编辑者的新版本。
        const saved = findBlock(out.doc, blockId).node;
        return { doc: out.doc, result: { docId, blockId, node: saved.toJSON(), blockRevision: bodyRevision(saved) } };
      },
      [blockId],
    );
    return { ...result, title: this.requireMeta(docId).title };
  }

  async blockDelete({ docId, blockIds, expectedRevision }, visitor) {
    const ids = Array.isArray(blockIds) ? blockIds : [blockIds];
    const result = await this.edit(
      docId,
      visitor,
      ({ doc }) => {
        const out = deleteBlocks(doc, ids);
        return { doc: out.doc, result: out };
      },
      ids,
      expectedRevision,
    );
    return { docId, deleted: ids, revision: result.revision };
  }

  async blockMove({ docId, blockIds, afterBlockId, expectedRevision }, visitor) {
    const ids = Array.isArray(blockIds) ? blockIds : [blockIds];
    const result = await this.edit(
      docId,
      visitor,
      ({ doc }) => {
        const out = moveBlocks(doc, ids, afterBlockId);
        return { doc: out.doc, result: out };
      },
      ids,
      expectedRevision,
    );
    return { docId, moved: ids, revision: result.revision };
  }

  async suggestText({ docId, edits, expectedRevision }, visitor) {
    const changed = [];
    return this.edit(docId, visitor, ({ doc }) => {
      const { doc: next, blockIds, suggestionIds } = suggestText(doc, edits, visitor);
      changed.push(...blockIds);
      return { doc: next, result: { docId, blockIds, suggestionIds } };
    }, changed, expectedRevision, true);
  }

  async setTask({ docId, taskId, done, expectedRevision }, visitor, checkTask) {
    const changed = [];
    return this.edit(docId, visitor, ({ doc }) => {
      const matches = listTasks(doc).filter(({ task }) => task.taskId === taskId);
      if (!taskId || typeof done !== "boolean" || matches.length !== 1) {
        throw Object.assign(new McpToolError("请用 doc.read 的任务列表核对 taskId 和完成状态。"), { code: "invalid_args", status: 400 });
      }
      const { pos, task } = matches[0];
      checkTask?.(task);
      if (task.pending) {
        throw Object.assign(new McpToolError("这条任务有未处理的修订，请先确认修订。"), { code: "invalid_args", status: 409 });
      }
      changed.push(task.blockId);
      const next = task.done === done ? doc : new Transform(doc).setNodeAttribute(pos, "checked", done).doc;
      return { doc: next, result: { docId, taskId, blockId: task.blockId, done } };
    }, changed, expectedRevision, true);
  }

  async replaceText({ docId, find, replace, all, blockId, expectedRevision }, visitor) {
    const result = await this.edit(
      docId,
      visitor,
      ({ doc }) => {
        const out = replaceText(doc, find, replace ?? "", { all: !!all, blockId });
        return { doc: out.doc, result: out };
      },
      blockId ? [blockId] : [],
      expectedRevision,
    );
    return { docId, count: result.count, revision: result.revision };
  }

  // ---- 评论（threads 存在同一个 Y.Doc 的 map 里，实时同步）----

  commentsMap(document) {
    return document.getMap("comments");
  }

  async commentList(docId, includeResolved = true, { threadId, expectedRevision, expectedCommentsRevision } = {}) {
    this.requireMeta(docId);
    return this.collab.readDoc(docId, (pm, document) => {
      const map = this.commentsMap(document);
      const revision = bodyRevision(pm);
      const version = commentsRevision(map);
      if (expectedRevision !== undefined) checkRevision(revision, expectedRevision);
      if (expectedCommentsRevision !== undefined) checkRevision(version, expectedCommentsRevision, undefined, "commentsRevision");
      const threads = [];
      if (threadId !== undefined) {
        const thread = map.get(threadId);
        if (!thread) throw notFound("评论已删除或不可见");
        if (includeResolved || !thread.resolved) threads.push(thread);
      } else {
        map.forEach((t) => {
          if (includeResolved || !t.resolved) threads.push(t);
        });
        const order = new Map(listBlocks(pm).map((b, i) => [b.id, i]));
        threads.sort((a, b) => (order.get(a.blockId) ?? 1e9) - (order.get(b.blockId) ?? 1e9));
      }
      const results = document.getMap("reviewResults");
      return { threads: threads.map((t) => withReview(t, results)), revision, commentsRevision: version };
    });
  }

  // 正文锚点与讨论在同一次 Yjs 事务里提交。通知在持久化成功后才发送。
  async commentAdd(input, visitor, images) {
    const { docId, expectedRevision, expectedCommentsRevision, range, text, mentions } = input;
    this.requireMeta(docId);
    const msg = commentMessage(text, visitor, mentions, images);
    const id = randomUUID().slice(0, 8);
    const result = await this.collab.transactDoc(docId, visitor, (document) => {
      this.editable(docId);
      const fragment = document.getXmlFragment(FRAGMENT);
      const pm = yXmlFragmentToProseMirrorRootNode(fragment, schema());
      const map = this.commentsMap(document);
      checkRevision(bodyRevision(pm), expectedRevision, range === undefined ? visitor : undefined);
      checkRevision(commentsRevision(map), expectedCommentsRevision, visitor, "commentsRevision");
      const { doc, target } = anchoredComment(pm, id, input);
      if (target.suggestionId && [...map.values()].some((t) => !t.resolved && t.suggestionId === target.suggestionId)) {
        throw Object.assign(new McpToolError("该修订已有讨论，请在原讨论下回复。"), { code: "discussion_exists", status: 409 });
      }
      const thread = { id, ...target, resolved: false, createdAt: msg.createdAt, createdBy: msg.author, messages: [msg] };
      if (doc !== pm) updateYFragment(document, fragment, doc, { mapping: new Map(), isOMark: new Map() });
      map.set(id, thread);
      this.markDirty(docId);
      return { ...thread, revision: bodyRevision(doc), commentsRevision: commentsRevision(map) };
    });
    await this.onComment?.(docId, result, msg, visitor);
    return result;
  }

  // 回复、表情和删除从事务内的最新线程计算，避免两个客户端用整条旧讨论相互覆盖。
  async changeComment({ docId, threadId, expectedCommentsRevision }, visitor, change) {
    this.requireMeta(docId);
    return this.collab.transactDoc(docId, visitor, (document) => {
      this.editable(docId);
      const map = this.commentsMap(document);
      checkRevision(commentsRevision(map), expectedCommentsRevision, visitor, "commentsRevision");
      const thread = map.get(threadId);
      if (!thread) throw notFound("评论已删除或不可见");
      const { next, result } = change(thread, document);
      if (next !== thread) {
        if (next) map.set(threadId, next);
        else map.delete(threadId);
        this.markDirty(docId);
      }
      return { threadId, ...result, commentsRevision: commentsRevision(map) };
    });
  }

  async commentReply(input, visitor, images) {
    const message = commentMessage(input.text, visitor, input.mentions, images);
    let previous;
    const result = await this.changeComment(input, visitor, (thread) => {
      if (thread.resolved) throw Object.assign(new McpToolError("请先重新打开已解决的评论。"), { code: "resolved", status: 409 });
      previous = thread;
      return { next: { ...thread, messages: [...thread.messages, message] }, result: { message } };
    });
    await this.onComment?.(input.docId, previous, message, visitor);
    return result;
  }

  async commentResolve(input, visitor) {
    const { threadId, resolved = true, expectedRevision } = input;
    if (typeof resolved !== "boolean") throw Object.assign(new McpToolError("请核对解决状态。"), { code: "invalid_args", status: 400 });
    return this.changeComment(input, visitor, (thread, document) => {
      const fragment = document.getXmlFragment(FRAGMENT);
      const pm = yXmlFragmentToProseMirrorRootNode(fragment, schema());
      checkRevision(bodyRevision(pm), expectedRevision, visitor);
      const doc = updateAnchor(pm, threadId, resolved);
      if (doc !== pm) updateYFragment(document, fragment, doc, { mapping: new Map(), isOMark: new Map() });
      return { next: { ...thread, resolved }, result: { resolved, revision: bodyRevision(doc) } };
    });
  }

  async commentReact(input, visitor) {
    const { messageId, emoji, active } = input;
    let recipient;
    const result = await this.changeComment(input, visitor, (thread) => {
      const msg = thread.messages.find((m) => m.id === messageId);
      if (!msg) throw notFound("评论已被删除");
      const changed = react(msg, emoji, active, visitor);
      if (changed === msg) return { next: thread };
      if (active && msg.author?.kind === "user") recipient = msg.author.id;
      return { next: { ...thread, messages: thread.messages.map((m) => m === msg ? changed : m) } };
    });
    if (recipient && recipient !== visitor.id) await this.onComment?.(input.docId, { id: input.threadId }, { emoji, recipient }, visitor);
    return result;
  }

  async commentRemove(input, visitor, canManage) {
    const { messageId, threadId } = input;
    let images;
    const result = await this.changeComment(input, visitor, (thread, document) => {
      const msg = thread.messages.find((m) => m.id === messageId);
      if (!msg) throw notFound("评论已被删除");
      if (!canManage && (msg.author?.kind !== visitor?.kind || msg.author?.id !== visitor?.id)) {
        throw Object.assign(new McpToolError("只能删除自己的评论。"), { code: "permission_denied", status: 403 });
      }
      images = msg.images;
      const messages = thread.messages.filter((m) => m.id !== messageId);
      if (messages.length) return { next: { ...thread, createdBy: messages[0].author, messages } };
      const fragment = document.getXmlFragment(FRAGMENT);
      const pm = yXmlFragmentToProseMirrorRootNode(fragment, schema());
      const doc = updateAnchor(pm, threadId, null);
      if (doc !== pm) updateYFragment(document, fragment, doc, { mapping: new Map(), isOMark: new Map() });
      return { next: null };
    });
    return { ...result, images };
  }

  // ---- 历史 ----

  async historyList(docId, limit) {
    this.requireMeta(docId);
    return this.history.list(docId, limit);
  }

  async historySnapshot(docId, name, visitor) {
    this.requireMeta(docId);
    const loaded = this.collab.hocuspocus.documents?.get(docId);
    const document = loaded ?? (await this.loadedDoc(docId));
    const entry = await this.history.snapshot(docId, document, {
      reason: "manual",
      name,
      authors: [who(visitor)],
    });
    return entry;
  }

  async loadedDoc(id) {
    const update = await this.store.readYdoc(id);
    const ydoc = new Y.Doc();
    if (update) Y.applyUpdate(ydoc, update);
    return ydoc;
  }

  async historyDocAt(docId, seq) {
    this.requireMeta(docId);
    const pm = await this.history.docAtSeq(docId, seq);
    if (!pm) throw notFound(`版本 ${seq}`);
    return pm;
  }

  async historyDiff(docId, against, fromSeq) {
    this.requireMeta(docId);
    const list = await this.history.index(docId);
    const last = list[list.length - 1];
    let fromEntry = null;
    let fromPm = null;
    if (fromSeq === "current") {
      fromPm = await this.collab.readDoc(docId);
    } else {
      fromEntry =
        fromSeq !== undefined && fromSeq !== null
          ? list.find((e) => e.seq === Number(fromSeq))
          : last;
      if (!fromEntry) return { diff: [], from: null };
      fromPm = await this.historyDocAt(docId, fromEntry.seq);
    }
    const toPm =
      against === "current" || against === undefined || against === null
        ? await this.collab.readDoc(docId)
        : await this.historyDocAt(docId, Number(against));
    const { diff, orderA } = await this.history.diff(docId, fromPm, toPm);
    return { diff, orderA, from: fromEntry,
      ...(fromSeq === "current" ? { currentRevision: bodyRevision(fromPm) } : {}) };
  }

  async historyRestore(docId, seq, visitor, expectedRevision) {
    this.editable(docId);
    const current = await this.collab.readDoc(docId);
    const pinned = bodyRevision(current);
    checkRevision(pinned, expectedRevision, visitor);
    const target = await this.historyDocAt(docId, seq);
    // 1) before-restore 快照
    const cur = this.collab.hocuspocus.documents?.get(docId) ?? (await this.loadedDoc(docId));
    await this.history.snapshot(docId, cur, {
      reason: "before-restore",
      authors: [who(visitor)],
    });
    // 2) 内容整体替换（走 updateYFragment，在线客户端实时刷新）
    let restored;
    const revision = await this.collab.editDoc(docId, visitor, ({ doc, document }) => {
      this.editable(docId);
      checkRevision(bodyRevision(doc), pinned, visitor);
      const next = currentAnchors(target, this.commentsMap(document));
      return { doc: next, result: bodyRevision(next), afterApply: resetPendingReviews };
    }, (update) => { restored = update; });
    // 3) restore 记录
    await this.history.snapshot(docId, restored, {
      reason: "restore",
      authors: [who(visitor)],
    });
    this.markDirty(docId);
    return { docId, restoredTo: seq, revision };
  }

  // ---- 导入导出 ----

  /** 从别处拷来的内容：去掉评论锚点和块 id（重新分配）。 */
  cleanCopy(json) {
    const out = stripComments(structuredClone(json));
    dropIds(out);
    return out;
  }

  async importDoc({ title, parentId = null, markdown, docxBase64, assets, json: given }, visitor) {
    if (parentId) this.editable(parentId);
    let json;
    if (given) {
      json = structuredClone(given);
      schema().nodeFromJSON(json).check();
    } else if (docxBase64) {
      const { importDocx } = await import("./importexport.js");
      json = await importDocx(docxBase64, assets);
    } else {
      json = markdownToJson(markdown ?? "");
    }
    json = assignBlockIds(json);
    const id = newDocId();
    const meta = await this.store.create({
      id,
      title: title || "导入的文档",
      parentId,
      visitor,
      ydoc: await this.collab.createYdocFromJson(json),
    });
    this.markDirty(id);
    this.treeChange();
    return meta;
  }

  async exportDoc(docId, format, { includeLinkedAudio = true, portableMarkdown = false, canExportSource } = {}) {
    const meta = this.requireMeta(docId);
    const pm = await this.collab.readDoc(docId);
    const base = String(meta.title ?? "").replace(/[\\/:*?"<>|\r\n]+/g, "_").trim().replace(/^\.+/, "") || "未命名文档";
    if (format === "markdown") {
      const body = DOC_CONTENT(pm);
      const markdown = portableMarkdown ? exportMarkdown(body, meta.title) : jsonToMarkdown(withoutTextSuggestions(body));
      return { format, markdown, filename: `${base}.md` };
    }
    if (format === "docx") {
      const warnings = { missingAudio: 0 };
      const { exportDocx } = await import("./importexport.js");
      const buf = await exportDocx(
        meta.title, await this.resolveSynced(pm, canExportSource), this.store.assetsDir, includeLinkedAudio ? docId : null, warnings,
      );
      return {
        format,
        base64: buf.toString("base64"),
        ...(warnings.missingAudio ? warnings : {}),
        filename: `${base}.docx`,
      };
    }
    throw Object.assign(new McpToolError(`不支持的导出格式 ${format}`), { code: "invalid_args" });
  }

  // 导出 Word 时把同步块换成源块当前的内容（只展开一层，源不在了就留提示文字）。
  async resolveSynced(pm, canExportSource = () => true) {
    const json = DOC_CONTENT(pm);
    let changed = false;
    const content = [];
    for (const n of json.content) {
      if (n.type !== "syncedBlock") {
        content.push(n);
        continue;
      }
      changed = true;
      const { docId, blockId } = n.attrs ?? {};
      const src = docId && blockId && canExportSource(docId) ? await this.blockJson(docId, blockId).catch(() => null) : null;
      content.push(
        src && src.node.type !== "syncedBlock" && canExportSource(docId)
          ? src.node
          : { type: "paragraph", content: [{ type: "text", text: "（同步块内容不可用或无权导出）" }] },
      );
    }
    return changed ? schema().nodeFromJSON({ type: "doc", content }) : pm;
  }

  async docJson(id) {
    this.requireMeta(id);
    const pm = await this.collab.readDoc(id);
    return pm.toJSON();
  }
}

export { schema };
