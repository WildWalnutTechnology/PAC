// 文档元数据存储 + 旧版 mock 数据迁移。
// /data/docs/<id>.json 是元数据（标题/父级/排序/时间/操作人），正文在 <id>.ydoc（Yjs）。
// 二期预留：<id>.comments.json、history/<id>/。

import { who as whoOf } from "../shared/who.js";
import { mkdir, readdir, readFile, rename, writeFile, unlink, rm } from "node:fs/promises";
import { linkedAudioDir } from "./linkedAudio.js";
import { commentImageDir } from "./commentImages.js";
import { join } from "node:path";
import { randomUUID } from "../shared/random.js";
import { markdownToJson } from "../shared/markdown.js";
import { appSource } from "@t3tools/pac-app-sdk/browser";

const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;
export const validId = (id) => typeof id === "string" && SAFE_ID.test(id);

async function atomicWrite(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

export function newDocId() {
  return randomUUID().slice(0, 8);
}

export class DocStore {
  constructor(dataDir) {
    this.docsDir = join(dataDir, "docs");
    this.assetsDir = join(dataDir, "assets");
    this.metas = new Map();
    this.writes = new Map();
    // 待迁移的旧文档：{ id, json }（PM JSON），由 collab 层消费写入 .ydoc。
    this.pendingMigrations = [];
  }

  async init() {
    await mkdir(this.docsDir, { recursive: true });
    await mkdir(this.assetsDir, { recursive: true });
    for (const name of await readdir(this.docsDir)) {
      if (!name.endsWith(".json")) continue;
      let meta;
      try {
        meta = JSON.parse(await readFile(join(this.docsDir, name), "utf8"));
      } catch {
        continue;
      }
      if (!meta || typeof meta.id !== "string" || !validId(meta.id)) continue;
      // 旧版 mock：<id>.json 里有 content（markdown）且没有 .ydoc → 排队迁移。
      if (typeof meta.content === "string") {
        const content = meta.content;
        delete meta.content;
        if (!(await this.hasYdoc(meta.id))) {
          this.pendingMigrations.push({ id: meta.id, json: markdownToJson(content) });
        } else await this.saveMeta(normalizeMeta(meta));
      }
      this.metas.set(meta.id, normalizeMeta(meta));
    }
  }

  ydocPath(id) {
    return join(this.docsDir, `${id}.ydoc`);
  }
  metaPath(id) {
    return join(this.docsDir, `${id}.json`);
  }
  async hasYdoc(id) {
    return (await this.readYdoc(id)) !== null;
  }
  async readYdoc(id) {
    try {
      return await readFile(this.ydocPath(id));
    } catch (error) {
      if (error.code === "ENOENT" && !this.metas.has(id)) return null;
      throw error;
    }
  }
  async writeYdoc(id, update) {
    await atomicWrite(this.ydocPath(id), Buffer.from(update));
  }
  async removeYdoc(id) {
    await unlink(this.ydocPath(id)).catch(() => undefined);
  }
  async saveMeta(meta) {
    await atomicWrite(this.metaPath(meta.id), JSON.stringify(meta, null, 2));
  }

  serialized(key, fn) {
    const prev = this.writes.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.catch(() => undefined);
    this.writes.set(key, settled);
    settled.then(() => {
      if (this.writes.get(key) === settled) this.writes.delete(key);
    });
    return run;
  }

  get(id) {
    return this.metas.get(id) ?? null;
  }

  // 回收站里的文档不出现在树、搜索、镜像里；get() 仍能取到（回收站预览/恢复用）。
  list() {
    return [...this.metas.values()].filter((m) => !m.trashedAt);
  }

  // 回收站：只列被直接删除的那一层（子文档跟着它一起恢复）。
  trashed() {
    return [...this.metas.values()]
      .filter((m) => m.trashedAt && m.trashRoot === m.id)
      .sort((a, b) => String(b.trashedAt).localeCompare(String(a.trashedAt)));
  }

  children(parentId) {
    return this.list()
      .filter((m) => (m.parentId ?? null) === (parentId ?? null))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title, "zh"));
  }

  descendants(id) {
    const out = [];
    const walk = (pid) => {
      for (const m of this.children(pid)) {
        out.push(m.id);
        walk(m.id);
      }
    };
    walk(id);
    return out;
  }

  // parentId 链上不能成环。
  wouldCycle(id, parentId) {
    let cur = parentId;
    while (cur) {
      if (cur === id) return true;
      cur = this.get(cur)?.parentId ?? null;
    }
    return false;
  }

  async create({ id, title, parentId = null, isFolder, order, visitor, afterId, source, ydoc }) {
    const now = new Date().toISOString();
    const siblings = this.children(parentId);
    if (order === undefined) {
      if (afterId) {
        const idx = siblings.findIndex((s) => s.id === afterId);
        order = idx >= 0 ? siblings[idx].order + 0.5 : siblings.length;
      } else {
        order = siblings.length ? Math.max(...siblings.map((s) => s.order ?? 0)) + 1 : 0;
      }
    }
    const meta = {
      id,
      title: title || "未命名文档",
      ...(isFolder ? { isFolder: true } : {}),
      parentId,
      order,
      ...(source ? { source } : {}),
      createdAt: now,
      createdBy: who(visitor),
      updatedAt: now,
      updatedBy: who(visitor),
    };
    return this.serialized(`meta:${id}`, async () => {
      if (this.metas.has(id)) throw new Error("文档 ID 已被占用");
      // Metadata is the discovery point, including after a restart. Publish it last.
      await this.writeYdoc(id, ydoc);
      try {
        await this.saveMeta(meta);
      } catch (error) {
        await this.removeYdoc(id);
        throw error;
      }
      this.metas.set(id, meta);
      return meta;
    });
  }

  async mutateMeta(id, mutate) {
    return this.serialized(`meta:${id}`, async () => {
      const current = this.metas.get(id);
      if (!current) return null;
      const meta = { ...current };
      mutate(meta);
      await this.saveMeta(meta);
      this.metas.set(id, meta);
      return meta;
    });
  }

  async update(id, patch, visitor, check) {
    const apply = () => this.mutateMeta(id, (meta) => {
      check?.(meta);
      if (patch.title !== undefined) meta.title = patch.title || "未命名文档";
      if (patch.parentId !== undefined) meta.parentId = patch.parentId;
      if (patch.order !== undefined) meta.order = patch.order;
      for (const key of DECOR_KEYS) {
        if (patch[key] === undefined) continue;
        if (patch[key] === null || patch[key] === "" || patch[key] === false) delete meta[key];
        else meta[key] = patch[key];
      }
      // 收藏、打开、点赞这类不算"修改文档"，不刷新修改时间。
      const edits = Object.keys(patch).some((k) => !QUIET_KEYS.has(k));
      if (edits) {
        meta.updatedAt = new Date().toISOString();
        meta.updatedBy = who(visitor);
      }
    });
    // Concurrent moves must validate the parent chain after the last move is visible.
    return patch.parentId === undefined ? apply() : this.serialized("tree", apply);
  }

  // 移到回收站：自己和所有子孙打上同一个 trashRoot，恢复时整组回来。
  async trash(id, visitor) {
    const ids = [id, ...this.descendants(id)];
    const at = new Date().toISOString();
    for (const docId of ids) {
      await this.mutateMeta(docId, (meta) => {
        meta.trashedAt = at;
        meta.trashRoot = id;
        meta.trashedBy = who(visitor);
      });
    }
    return ids;
  }

  async restore(id) {
    const ids = [...this.metas.values()].filter((meta) => meta.trashRoot === id).map((meta) => meta.id);
    for (const docId of ids) {
      await this.mutateMeta(docId, (meta) => {
        delete meta.trashedAt;
        delete meta.trashRoot;
        delete meta.trashedBy;
        if (docId === id && meta.parentId) {
          const parent = this.metas.get(meta.parentId);
          if (!parent || parent.trashedAt) meta.parentId = null;
        }
      });
    }
    return ids;
  }

  async touch(id, visitor) {
    return this.mutateMeta(id, (meta) => {
      meta.updatedAt = new Date().toISOString();
      if (visitor) meta.updatedBy = who(visitor);
    });
  }

  async remove(id) {
    const grouped = [...this.metas.values()]
      .filter((m) => m.trashRoot && m.trashRoot === id && m.id !== id)
      .map((m) => m.id);
    const ids = [...new Set([id, ...this.descendants(id), ...grouped])];
    for (const docId of ids) {
      await this.serialized(`meta:${docId}`, async () => {
        await unlink(this.metaPath(docId));
        this.metas.delete(docId);
        await this.removeYdoc(docId);
        await rm(linkedAudioDir(this.assetsDir, docId), { recursive: true, force: true });
        await rm(commentImageDir(this.assetsDir, docId), { recursive: true, force: true });
      });
    }
    return ids;
  }
}

// 文档的外观与个人状态字段（飞书：图标、封面、收藏、页面宽度、点赞、最近打开）。
const DECOR_KEYS = ["icon", "cover", "coverY", "starred", "viewedAt", "visitForgotten", "isTemplate", "likes", "width", "fontSize", "headingNumbers", "hideInfo", "source", "versionOf", "versionName",
  // 所有权、密级、权限设置、头像可见范围、访问次数（settings.js）
  "owner", "classification", "perms", "allow", "hideAvatars", "visitCount",
  // 快捷方式指向的文档
  "shortcutOf",
  // 协作者、链接分享（sharing.js）
  "members", "share"];
const QUIET_KEYS = new Set(["starred", "viewedAt", "visitForgotten", "isTemplate", "likes", "order", "parentId", "owner", "classification", "perms", "allow", "hideAvatars", "visitCount"]);

function who(visitor) {
  return whoOf(visitor) ?? undefined;
}

function normalizeMeta(m) {
  if (m.source !== undefined) m.source = appSource(m.source) ?? undefined;
  return {
    id: m.id,
    // 飞书叫「未命名文档」；「无标题」是旧版本的默认名
    title: !m.title || m.title === "无标题" ? "未命名文档" : m.title,
    parentId: m.parentId ?? null,
    ...(m.isFolder === true ? { isFolder: true } : {}),
    order: m.order ?? 0,
    createdAt: m.createdAt ?? new Date().toISOString(),
    createdBy: m.createdBy,
    updatedAt: m.updatedAt ?? m.createdAt ?? new Date().toISOString(),
    updatedBy: m.updatedBy,
    ...Object.fromEntries(DECOR_KEYS.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])),
    ...(m.trashedAt ? { trashedAt: m.trashedAt, trashRoot: m.trashRoot ?? m.id, trashedBy: m.trashedBy } : {}),
  };
}
