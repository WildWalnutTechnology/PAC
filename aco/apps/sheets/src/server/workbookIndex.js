import { readdir, stat } from "node:fs/promises";
import { VersionedStore } from "@t3tools/pac-app-sdk";

export function summary(doc) {
  return {
    id: doc.id,
    title: doc.title,
    version: doc.version,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedBy,
    createdAt: doc.createdAt,
    createdBy: doc.createdBy,
    settings: doc.settings,
    starred: !!doc.starred,
    deletedAt: doc.deletedAt ?? null,
    viewedAt: doc.viewedAt ?? null,
    sheets: (doc.sheets ?? []).map((s) => s.name),
  };
}

// 索引只保留最近一次待发时间。收件人、正文和坐标都从实际提交的那一版读取。
export function* reminders(doc, until = Infinity) {
  if (doc.deletedAt) return;
  for (const sheet of doc.sheets ?? []) {
    for (const ref in sheet.styles) {
      const remind = sheet.styles[ref]?.remind;
      if (!remind?.on || remind.sentAt || !remind.at || !Array.isArray(remind.users) ||
          !remind.users.length || typeof sheet.cells?.[ref] !== "number") continue;
      const time = new Date(remind.at).getTime();
      if (time <= until) yield { time, sheet, ref, remind };
    }
  }
}

export function indexRecord(doc) {
  let next = Infinity;
  for (const { time } of reminders(doc)) next = Math.min(next, time);
  return { book: summary(doc), next };
}

async function signature(path) {
  const s = await stat(path, { bigint: true });
  return { key: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/"), size: Number(s.size) };
}

// SDK 在 rename 时提交。目录查询只 stat 文件，冷启动和外部文件变化才逐个读入正文。
// 索引锁覆盖写入和读取文件标识之间的间隙，避免把旧摘要配给并发提交的新文件。
export class WorkbookStore extends VersionedStore {
  #cache = new Map();

  async indexedWrite(id, write, record = indexRecord) {
    return this.serialize("catalog:" + id, async () => {
      const doc = await write();
      this.#cache.delete(id);
      if (doc) {
        // 正文已经提交，索引读取失败不能让调用方重放一次操作。
        try {
          const { key } = await signature(this.pathFor(id));
          this.#cache.set(id, { key, entry: structuredClone(record(doc)) });
        } catch { /* 下次查询按需重建 */ }
      }
      return doc;
    });
  }

  write(id, ...args) {
    return this.indexedWrite(id, () => super.write(id, ...args));
  }

  remove(id, expectedVersion) {
    return this.indexedWrite(id, () => super.remove(id, expectedVersion));
  }

  async entry(id, includeSize = false) {
    return this.serialize("catalog:" + id, async () => {
      let file;
      try {
        file = await signature(this.pathFor(id));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        this.#cache.delete(id);
        return null;
      }
      let cached = this.#cache.get(id);
      if (cached?.key !== file.key) {
        const doc = await this.read(id);
        if (!doc) return null;
        cached = { key: file.key, entry: indexRecord(doc) };
        this.#cache.set(id, cached);
      }
      const entry = structuredClone(cached.entry);
      if (includeSize) entry.book.size = file.size;
      return entry;
    });
  }

  async catalog(includeSize = false) {
    const names = await readdir(this.dir);
    const ids = new Set(names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)));
    for (const id of this.#cache.keys()) if (!ids.has(id)) this.#cache.delete(id);
    const entries = [];
    for (const id of ids) {
      const entry = await this.entry(id, includeSize);
      if (entry) entries.push(entry);
    }
    return entries;
  }
}
