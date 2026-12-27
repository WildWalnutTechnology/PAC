// 命名版本的正文固定不变。删除期限、名称和修订号与正文一起原子落盘。
// 工作簿写入、存版本和改版本共用同一把锁，检查版本号以后不会混入下一次提交。
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const LIFE = 30 * 24 * 60 * 60 * 1000;
const VALID = /^v[a-z0-9]{1,64}$/;
const missing = () => Object.assign(new Error("版本不存在、已移入回收站或已过期"), { status: 404, code: "version_missing" });
const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "bad_request" });
const stale = (message) => Object.assign(new Error(message), { status: 409, code: "version_conflict" });

// 新快照把元数据放在 sheets 之前。列表仅读取文件开头，旧格式或长标题回退到整个文件。
export async function snapshotHeader(path, named = false) {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096), 0, 4096, 0);
    const head = buffer.toString("utf8", 0, bytesRead);
    const end = head.indexOf(',"sheets":[');
    if (end >= 0) {
      const info = JSON.parse(head.slice(0, end) + "}");
      if (info.at && (named ? info.revision && info.docVersion : info.version)) return info;
    }
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

function summary(v) {
  return { id: v.id, name: v.name, at: v.at, by: v.by, revision: v.revision ?? 1, docVersion: v.docVersion,
    sheetCount: v.sheetCount ?? v.sheets?.length, deletedAt: v.deletedAt ?? null, expiresAt: v.expiresAt ?? null };
}

async function save(dir, v) {
  const file = join(dir, v.id + ".json");
  const tmp = file + "." + randomUUID() + ".tmp";
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(tmp, JSON.stringify({ ...summary(v), title: v.title, sheets: v.sheets }));
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

// 只有用户在新版中按 30 天保留期确认删除的记录才带 expiresAt。旧回收站沿用原规则。
async function load(dir, vid, header, includeDeleted) {
  if (typeof vid !== "string" || !VALID.test(vid)) throw missing();
  const file = join(dir, vid + ".json");
  let v;
  try { v = header ? await snapshotHeader(file, true) : JSON.parse(await readFile(file, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (v?.id !== vid || !Number.isFinite(Date.parse(v.at)) || typeof v.name !== "string" ||
      (!header && (!Array.isArray(v.sheets) || !v.sheets.length || v.sheets.some((s) => !s?.id || !s.cells)))) {
    throw Object.assign(new Error("版本内容不完整，请检查存储"), { status: 422, code: "invalid_version" });
  }
  if (v.deletedAt && v.expiresAt && Date.parse(v.expiresAt) <= Date.now()) {
    await rm(file, { force: true });
    return null;
  }
  if (v.deletedAt && !includeDeleted) return null;
  return header ? summary(v) : { ...summary(v), title: v.title, sheets: v.sheets };
}

function versionName(name, create) {
  if (create && (name == null || name === "")) return new Date().toLocaleString("zh-CN");
  if (typeof name !== "string" || !name.trim() || name.trim().length > 100) throw invalid("版本名称需为 1 至 100 个字符");
  return name.trim();
}

function checkRevision(expected, current, message) {
  if (expected === undefined) return;
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid("版本号无效");
  if (expected !== current) throw stale(message);
}

function requestVersionId(id, visitor, requestId) {
  if (typeof requestId !== "string" || !/^[0-9a-f]{32}$/.test(requestId)) throw invalid("保存请求标识无效");
  return "v" + createHash("sha256").update(JSON.stringify([id, visitor?.kind, visitor?.id, requestId])).digest("hex").slice(0, 32);
}

export class VersionArchive {
  constructor(workbooks) {
    this.service = workbooks;
  }

  withBook(id, run) {
    if (!/^[a-z0-9_-]{1,128}$/i.test(id)) throw missing();
    return this.service.store.serialize(id, async () => {
      const doc = await this.service.get(id);
      if (doc.deletedAt) throw missing();
      return run(join(this.service.versionDir, id), doc);
    });
  }

  list(id) {
    return this.withBook(id, async (dir) => {
      const versions = [];
      const files = await readdir(dir).catch((error) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      let unavailable = 0;
      for (const file of files) {
        if (!file.endsWith(".json") || !VALID.test(file.slice(0, -5))) continue;
        try {
          const v = await load(dir, file.slice(0, -5), true, true);
          if (v) versions.push(v);
        } catch (error) {
          if (!(error instanceof SyntaxError) && error.code !== "invalid_version") throw error;
          unavailable++;
        }
      }
      versions.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
      return { versions, unavailable };
    });
  }

  read(id, vid, header = false) {
    return this.withBook(id, async (dir, doc) => {
      const snapshot = await load(dir, vid, header, false);
      if (!snapshot) throw missing();
      return { ...snapshot, createdBy: doc.createdBy, settings: doc.settings, permissionVersion: doc.version };
    });
  }

  async commit(id, dir, v) {
    await save(dir, v);
    const meta = summary(v);
    this.service.events.publish(id, "versions", meta);
    return meta;
  }

  async receipt(id, requestId, visitor) {
    const saved = await this.read(id, requestVersionId(id, visitor, requestId), true);
    return summary(saved);
  }

  async create(id, { name, expectedVersion, requestId }, visitor) {
    const title = versionName(name, true);
    const vid = requestId !== undefined ? requestVersionId(id, visitor, requestId) : "v" + randomUUID().replaceAll("-", "");
    return this.withBook(id, async (dir, doc) => {
      if (requestId) {
        const previous = await load(dir, vid, true, true);
        if (previous) {
          if (previous.deletedAt || (expectedVersion !== undefined && previous.docVersion !== expectedVersion) ||
              (name && previous.name !== title)) {
            throw stale("该保存请求已完成，请刷新版本列表核对");
          }
          return previous;
        }
      }
      checkRevision(expectedVersion, doc.version, "表格内容已更新，请核对最新内容后再保存版本");
      return this.commit(id, dir, { id: vid, name: title, at: new Date().toISOString(), revision: 1,
        by: visitor?.label ?? "我", title: doc.title, sheets: doc.sheets, docVersion: doc.version });
    });
  }

  async patch(id, vid, patch) {
    if (!patch || typeof patch !== "object" || ("name" in patch) === ("deleted" in patch) ||
        ("deleted" in patch && typeof patch.deleted !== "boolean")) throw invalid("请单独提交重命名、删除或恢复操作");
    return this.withBook(id, async (dir) => {
      const v = await load(dir, vid, false, true);
      if (!v) throw missing();
      checkRevision(patch.expectedRevision, v.revision, "此版本刚刚被修改，请刷新后重试");
      if ("name" in patch) {
        if (v.deletedAt) throw missing();
        const name = versionName(patch.name, false);
        if (name === v.name) return summary(v);
        v.name = name;
      } else {
        if (patch.deleted === !!v.deletedAt) return summary(v);
        const now = Date.now();
        v.deletedAt = patch.deleted ? new Date(now).toISOString() : null;
        v.expiresAt = patch.deleted ? new Date(now + LIFE).toISOString() : null;
      }
      v.revision++;
      return this.commit(id, dir, v);
    });
  }
}
