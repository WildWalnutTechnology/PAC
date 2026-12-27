// 私人模板使用网关用户标识分区。列表只读元数据，内容与附件在选中模板时才加载。
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { VersionedStore, VersionConflictError } from "@t3tools/pac-app-sdk";

import { copyTitle, withCopiedFiles } from "./workbookCopy.js";

export const personalId = (id) => typeof id === "string" && /^mt_[a-f0-9]{32}$/.test(id);

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const absent = () => fail(404, "not_found", "找不到该模板");
const changed = () => fail(409, "template_changed", "模板已被修改或删除，请刷新模板列表后重试");

function prefix(visitor) {
  if (visitor?.kind !== "user" || !visitor.id) throw fail(403, "forbidden", "请使用 PAC 用户身份管理个人模板");
  return createHash("sha256").update(visitor.id).digest("hex") + "_";
}

function keyFor(visitor, id) {
  if (!personalId(id)) throw absent();
  return prefix(visitor) + id;
}

function summary({ id, title, description, sheetNames, updatedAt, version }) {
  return { id, title, description, sheetNames, updatedAt, version };
}

function details(input, defaults) {
  const title = copyTitle(input.title, defaults.title);
  const description = input.description === undefined ? defaults.description ?? "" : input.description;
  if (typeof description !== "string" || description.length > 200)
    throw fail(400, "bad_description", "模板说明最多 200 个字符");
  return { title, description: description.trim() };
}

function requireVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1)
    throw fail(400, "bad_version", "请重新选择模板后再试");
  return version;
}

async function guarded(action) {
  try {
    return await action();
  } catch (error) {
    // SDK 的冲突含有最新文档，不能把内部存储字段随错误返回。
    if (error instanceof VersionConflictError) throw changed();
    throw error;
  }
}

export class PersonalTemplates {
  constructor(dataDir, books) {
    this.dir = join(dataDir, "templates");
    this.catalog = new VersionedStore(join(this.dir, "catalog"));
    this.books = books;
  }

  async init() {
    await this.catalog.init();
    return this;
  }

  async list(visitor) {
    const start = prefix(visitor);
    const result = [];
    for (const name of await readdir(this.catalog.dir)) {
      if (!name.startsWith(start) || !name.endsWith(".json") || !personalId(name.slice(start.length, -5))) continue;
      const record = await this.catalog.read(name.slice(0, -5));
      if (record) result.push(summary(record));
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async entry(key, version) {
    const meta = await this.catalog.read(key);
    if (!meta) throw absent();
    if (typeof meta.content !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(meta.content)) {
      throw fail(500, "invalid_template", "模板内容目录无效");
    }
    if (version !== undefined && meta.version !== version) throw changed();
    return meta;
  }

  // 读取和使用共用目录锁。更新/删除等待读取完成后才回收旧附件。
  async read(visitor, id, version, use) {
    const key = keyFor(visitor, id);
    return this.catalog.serialize(key, async () => {
      const meta = await this.entry(key, version);
      const path = join(this.dir, meta.content);
      const sheets = JSON.parse(await readFile(join(path, "sheets.json"), "utf8"));
      return use(meta, sheets, join(path, "files"));
    });
  }

  preview(visitor, id) {
    return this.read(visitor, id, undefined, (meta, preview) => ({ ...summary(meta), preview }));
  }

  use(visitor, id, version, title, workbookId) {
    return this.read(visitor, id, requireVersion(version), (meta, sheets, sourceFiles) =>
      this.books.create(copyTitle(title, meta.title), visitor, { sheets, sourceFiles }, workbookId));
  }

  async save(visitor, workbookId, versionId, input) {
    const id = input.templateId ?? "mt_" + randomUUID().replaceAll("-", "");
    const key = keyFor(visitor, id);
    const previous = input.templateId == null ? null : await this.entry(key, requireVersion(input.templateVersion));
    const source = await this.books.copySource(workbookId, visitor, versionId, input.expectedVersion);
    const fields = details(input, previous ?? source);
    const content = randomUUID();
    const dir = join(this.dir, content);
    await mkdir(dir);
    // 保存独立快照，待所有文件写完后再原子替换目录项，失败时保留旧模板。
    let saved;
    try {
      await withCopiedFiles(source.sheets, source.sourceFiles, join(dir, "files"), () =>
        writeFile(join(dir, "sheets.json"), JSON.stringify(source.sheets), { flag: "wx" }));
      saved = await guarded(() => this.catalog.write(key, previous?.version ?? 0, () => ({
        id, ...fields, content, sheetNames: source.sheets.map((s) => s.name),
      })));
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
    if (previous) await this.discard(previous);
    return summary(saved);
  }

  async rename(visitor, id, input) {
    const key = keyFor(visitor, id);
    const meta = await this.entry(key, requireVersion(input.version));
    const fields = details(input, meta);
    return summary(await guarded(() => this.catalog.write(key, meta.version, () => ({ ...meta, ...fields }))));
  }

  async remove(visitor, id, version) {
    const key = keyFor(visitor, id);
    const meta = await this.entry(key, requireVersion(version));
    await guarded(() => this.catalog.remove(key, meta.version));
    await this.discard(meta);
  }

  async discard(meta) {
    try {
      await rm(join(this.dir, meta.content), { recursive: true, force: true });
    } catch (error) {
      // 目录变更已经生效，不能让客户端重复提交。
      console.error("清理旧模板内容失败", meta.id, error.code);
    }
  }
}
