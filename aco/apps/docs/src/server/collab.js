// Hocuspocus 协同层：Yjs 文档加载/持久化 + 服务端（MCP）编辑入口。
// 服务端编辑走 openDirectConnection：Y.XmlFragment → PM doc → 变换 → updateYFragment
// 最小差异写回，在线编辑器实时收到更新，用户光标不受影响。

import { Hocuspocus } from "@hocuspocus/server";
import { McpToolError } from "@t3tools/pac-app-sdk";
import * as Y from "yjs";
import {
  yXmlFragmentToProseMirrorRootNode,
  updateYFragment,
  prosemirrorJSONToYDoc,
} from "y-prosemirror";
import { readDocsVisitor as readVisitor } from "./visitor.js";

import { schema } from "../shared/schema.js";
import { listTasks } from "../shared/tasks.js";
import { reviewChanges } from "./reviewChanges.js";

export const FRAGMENT = "default";

// 只比较同一次保存前后的任务。普通正文没有任务，不必为此额外转换整个文档。
function assignments(document) {
  const fragment = document.getXmlFragment(FRAGMENT);
  if (fragment.createTreeWalker((n) => n.nodeName === "taskItem").next().done) return new Map();
  const pm = yXmlFragmentToProseMirrorRootNode(fragment, schema());
  return new Map(listTasks(pm).filter(({ task }) => task.taskId && task.owner?.id)
    .map(({ task }) => [task.taskId, task]));
}

function taskChanges(before, after) {
  const changes = [];
  const owners = new Set();
  for (const [id, old] of before) {
    if (after.get(id)?.owner.id !== old.owner.id) owners.add(old.owner.id);
  }
  for (const [id, task] of after) {
    const old = before.get(id);
    if (!old || old.owner.id !== task.owner.id || old.title !== task.title || old.section !== task.section ||
      old.blockId !== task.blockId || old.pending !== task.pending || old.done !== task.done || old.due !== task.due) {
      owners.add(task.owner.id);
    }
    if (task.pending || task.done) continue;
    if (old?.owner.id !== task.owner.id) changes.push({ task, reason: "assigned" });
    else if (old.due !== task.due) changes.push({ task, reason: "due" });
  }
  return { changes, owners };
}

export class Collab {
  constructor(store, { history, onDocChanged, onDocSaved } = {}) {
    this.store = store;
    this.history = history;
    this.onDocSaved = onDocSaved ?? (() => {});
    this.onDocChanged = onDocChanged ?? (() => {});
    this.commits = new WeakMap();
    // (documentName, visitor) → "manage" | "edit" | "view" | null，由 server.js 接上 sharing.role。
    this.access = null;
    this.hocuspocus = new Hocuspocus({
      name: "pac.docs",
      quiet: true,
      debounce: 800,
      maxDebounce: 5000,
      unloadImmediately: true,
      // 浏览器连接：无权访问的拒绝；只有阅读权限的连成只读（服务端丢弃它发来的修改）。
      // 服务端自己的 openDirectConnection 不走这个钩子。
      onConnect: async ({ documentName, context, connectionConfig }) => {
        const visitor = context?.visitor;
        if (!this.access || !visitor) return;
        const role = this.access(documentName, visitor);
        if (!role) throw Object.assign(new Error("forbidden"), { reason: "permission-denied" });
        if (role === "view") connectionConfig.readOnly = true;
      },
      onLoadDocument: async ({ documentName, document }) => {
        const update = await this.store.readYdoc(documentName);
        if (update) Y.applyUpdate(document, update);
        const state = { revision: 0, saved: 0, contentRevision: 0, tasks: assignments(document), reviews: new Map() };
        this.commits.set(document, state);
        document.getMap("reviewResults").observe((event, transaction) => {
          const actor = transaction.origin?.connection?.context?.visitor;
          if (actor?.kind !== "user") return;
          for (const id of event.keysChanged) {
            const accepted = event.target.get(id);
            if (typeof accepted === "boolean") state.reviews.set(id, { actor, accepted });
            else state.reviews.delete(id);
          }
        });
        document.on("update", (_update, origin) => {
          state.revision++;
          // 评论也会写入 Y.Doc，但不应把读者列为正文编辑者，或重复发送更新通知。
          // 同批保存中若还有正文改动，保留最后一位正文编辑者。
          const context = origin?.connection?.context ?? origin?.context;
          if (!context?.discussion) {
            state.contentRevision = state.revision;
            state.visitor = context?.visitor;
          }
        });
        return document;
      },
      onChange: async ({ documentName, context }) => {
        if (!context?.discussion) this.history?.noteEditor(documentName, context?.visitor);
        this.onDocChanged(documentName);
      },
      onStoreDocument: async ({ documentName, document }) => {
        // Hocuspocus also runs store hooks on read-only disconnects and rejected writes.
        const state = this.commits.get(document);
        if (!state || state.revision === state.saved || !this.store.get(documentName)) return;
        const { revision, visitor } = state;
        const changed = state.contentRevision > state.saved;
        const tasks = changed ? assignments(document) : state.tasks;
        const snapshot = Y.encodeStateAsUpdate(document);
        const decisions = state.reviews;
        state.reviews = new Map();
        // 只有发生审阅时才比较保存前后的修订。普通输入和评论没有额外读盘。
        let reviews = [];
        if (decisions.size) {
          try {
            reviews = reviewChanges(await this.store.readYdoc(documentName), snapshot, decisions);
          } catch (error) {
            console.error("[docs] review notification comparison failed", error);
          }
        }
        await this.store.writeYdoc(documentName, snapshot);
        state.saved = revision;
        if (changed) {
          await this.store.touch(documentName, visitor);
          const { changes, owners } = taskChanges(state.tasks, tasks);
          this.onDocSaved(documentName, visitor, changes, reviews, owners, tasks);
          state.tasks = tasks;
          await this.history?.maybeAutoSnapshot(documentName, document);
        }
        this.onDocChanged(documentName);
      },
    });
  }

  // 分享设置变化后即时收回读写能力，保留阅读权限时不打断光标和滚动位置。
  dropRevoked() {
    if (!this.access) return;
    for (const document of this.hocuspocus.documents.values()) {
      for (const connection of document.getConnections()) {
        const visitor = connection.context?.visitor;
        if (!visitor) continue;
        const role = this.access(document.name, visitor);
        connection.readOnly = !role || role === "view";
        if (!role) connection.close({ code: 4403, reason: "permission-denied" });
      }
    }
  }

  // 旧版 markdown → ydoc 迁移（store.init 收集的 pendingMigrations）。
  async runMigrations() {
    for (const { id, json } of this.store.pendingMigrations.splice(0)) {
      const ydoc = prosemirrorJSONToYDoc(schema(), { type: "doc", content: json.content }, FRAGMENT);
      await this.store.writeYdoc(id, Y.encodeStateAsUpdate(ydoc));
      // Keep legacy Markdown intact on disk until its replacement was successfully persisted.
      await this.store.saveMeta(this.store.get(id));
    }
  }

  // 把 markdown 创建出的全新文档直接落成 ydoc（文档还没人打开，无需广播）。
  async createYdocFromJson(json) {
    const ydoc = prosemirrorJSONToYDoc(schema(), { type: "doc", content: json.content }, FRAGMENT);
    return Y.encodeStateAsUpdate(ydoc);
  }

  // 优先用内存里加载中的文档；否则读盘上的 .ydoc（搜索等高频读不走连接）。
  async pmDoc(id) {
    const loaded = this.hocuspocus.documents?.get(id);
    if (loaded) {
      return yXmlFragmentToProseMirrorRootNode(loaded.getXmlFragment(FRAGMENT), schema());
    }
    const update = await this.store.readYdoc(id);
    const ydoc = new Y.Doc();
    if (update) Y.applyUpdate(ydoc, update);
    const pm = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment(FRAGMENT), schema());
    ydoc.destroy();
    return pm;
  }

  // 读：拿到当前 PM doc（经 hocuspocus，保证包含未落盘的在线修改）。
  async readDoc(id, project) {
    const conn = await this.hocuspocus.openDirectConnection(id, { readonly: true });
    try {
      const fragment = conn.document.getXmlFragment(FRAGMENT);
      const doc = yXmlFragmentToProseMirrorRootNode(fragment, schema());
      return project ? project(doc, conn.document) : doc;
    } finally {
      await conn.disconnect({ unloadImmediately: false });
    }
  }

  async finishWrite(conn) {
    // Store-hook exceptions are logged and swallowed by Hocuspocus. Never acknowledge those writes.
    const state = this.commits.get(conn.document);
    const revision = state?.revision;
    await conn.disconnect();
    if (!state || state.saved < revision) {
      throw Object.assign(
        new McpToolError("保存结果待核对，请先检查文档，切勿自动重试。", { next: "review" }),
        { code: "save_unconfirmed", status: 503 },
      );
    }
  }

  // 写：fn({doc: pmNode, document: Y.Doc}) → { doc: newPmNode, result, afterApply? }。
  async editDoc(id, visitor, fn, capture) {
    const conn = await this.hocuspocus.openDirectConnection(id, { visitor });
    try {
      const fragment = conn.document.getXmlFragment(FRAGMENT);
      const before = yXmlFragmentToProseMirrorRootNode(fragment, schema());
      const out = fn({ doc: before, document: conn.document, fragment });
      const next = out?.doc ?? out;
      if (next && next !== before) {
        await conn.transact((document) => {
          updateYFragment(document, fragment, next, { mapping: new Map(), isOMark: new Map() });
          out.afterApply?.(document, next);
          // Pin the exact post-edit state before a websocket edit or disconnect can change it.
          if (capture) capture(Y.encodeStateAsUpdate(document));
        });
      }
      return out?.result;
    } finally {
      await this.finishWrite(conn);
    }
  }

  // 评论等直接操作 Y map 的场景。
  async transactDoc(id, visitor, fn) {
    const conn = await this.hocuspocus.openDirectConnection(id, { visitor, discussion: true });
    try {
      let result;
      await conn.transact((document) => {
        result = fn(document);
      });
      return result;
    } finally {
      await this.finishWrite(conn);
    }
  }

  async flush() {
    this.hocuspocus.flushPendingStores();
  }

  handleConnection(socket, req) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) headers.set(k, v.join(","));
      else if (v !== undefined) headers.set(k, v);
    }
    const request = new Request(`http://localhost${req.url ?? "/collab"}`, { headers });
    const context = { visitor: readVisitor(req) };
    const conn = this.hocuspocus.handleConnection(socket, request, context);
    // handleConnection 只管协议；消息/关闭要自己接（跟官方 crossws 适配器一样）。
    socket.on("message", (data) => {
      conn.handleMessage(data instanceof Uint8Array ? data : new Uint8Array(data));
    });
    socket.on("close", (event) => conn.close(event));
    socket.on("pong", () => conn.touch());
  }
}
