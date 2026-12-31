import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join } from "node:path";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const MAX_FILE = 96 * 1024 * 1024;
export const types =
  /\.(pptx|potx|ppsx|pptm|potm|ppsm|ppt|pot|pps|odp|otp|deckcraft)$/i;
export const failure = (status, message) =>
  Object.assign(new Error(message), { status });
export const hash = (buffer) =>
  createHash("sha256").update(buffer).digest("hex");

export function fileName(value) {
  if (typeof value !== "string") throw failure(400, "请输入文稿名称。");
  const name = value.trim().normalize("NFC");
  if (
    !name ||
    name.startsWith(".") ||
    /[/\\\x00-\x1f\x7f]/.test(name) ||
    Buffer.byteLength(name) > 220 ||
    !types.test(name)
  ) {
    throw failure(400, "请使用有效的演示文稿文件名。");
  }
  return name;
}

function regularFile(path) {
  let fd;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw failure(400, "请选择一个演示文稿文件。");
    if (stat.size > MAX_FILE) throw failure(413, "单份文稿最多支持 96 MB。");
    return readFileSync(fd);
  } catch (error) {
    if (error.code === "ENOENT") throw failure(404, "找不到这份文稿。");
    if (error.code === "ELOOP") throw failure(400, "无法读取符号链接。");
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export class Library {
  constructor(folder, data) {
    this.folder = folder;
    mkdirSync(folder, { recursive: true });
    mkdirSync(data, { recursive: true });
    this.db = new DatabaseSync(join(data, "slides.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS stars (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS revisions (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL, saved INTEGER NOT NULL,
        bytes BLOB NOT NULL, UNIQUE(name,digest)
      );
      CREATE INDEX IF NOT EXISTS revision_name ON revisions(name,id);
      CREATE TABLE IF NOT EXISTS trash (id TEXT PRIMARY KEY, name TEXT NOT NULL, bytes BLOB NOT NULL, removed INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS writes (id TEXT PRIMARY KEY, signature TEXT NOT NULL, result TEXT NOT NULL, saved INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS imports (path TEXT NOT NULL, digest TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(path,digest));
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value BLOB NOT NULL);
      INSERT OR IGNORE INTO settings VALUES('draft_seed', randomblob(32));
    `);
  }

  draftKey(visitor) {
    const seed = this.db
      .prepare("SELECT value FROM settings WHERE key='draft_seed'")
      .get().value;
    return createHmac("sha256", seed)
      .update(JSON.stringify([visitor?.kind, visitor?.id]))
      .digest("base64");
  }

  // Reusing one write ID after a network interruption must return the first acknowledgement.
  // The synchronous commit also checks again after any asynchronous OOXML conversion.
  writeOnce(id, signature, action) {
    if (!id) return action();
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
      throw failure(400, "保存标识无效。");
    const old = this.db
      .prepare("SELECT signature,result FROM writes WHERE id=?")
      .get(id);
    if (old) {
      if (old.signature !== signature)
        throw failure(409, "保存内容已经改变，请重新保存。");
      return JSON.parse(old.result);
    }
    const value = action();
    this.db
      .prepare("INSERT INTO writes VALUES(?,?,?,?)")
      .run(id, signature, JSON.stringify(value), Date.now());
    this.db
      .prepare(
        "DELETE FROM writes WHERE rowid <= (SELECT MAX(rowid)-512 FROM writes)",
      )
      .run();
    return value;
  }

  baseRevision(name, digest) {
    const current = this.read(name);
    if (hash(current) === digest) return current;
    const past = this.db
      .prepare("SELECT bytes FROM revisions WHERE name=? AND digest=?")
      .get(name, digest);
    if (past) return Buffer.from(past.bytes);
    throw failure(409, "原始版本已不在历史记录中，请下载修改的文字。");
  }

  fromFile(path, name, bytes) {
    if (
      typeof path !== "string" ||
      path.length > 2048 ||
      path.includes("\\") ||
      path.split("/").some((p) => !p || p === ".." || p === ".") ||
      basename(path).normalize("NFC") !== name
    )
      throw failure(400, "文稿来源路径无效。");
    const digest = hash(bytes);
    const previous = this.db
      .prepare("SELECT name FROM imports WHERE path=? AND digest=?")
      .get(path, digest);
    if (previous) {
      try {
        return {
          name: previous.name,
          revision: hash(this.read(previous.name)),
        };
      } catch (issue) {
        if (issue.status !== 404) throw issue;
      }
    }
    const result = this.create(name, bytes);
    this.db
      .prepare("INSERT OR REPLACE INTO imports VALUES(?,?,?)")
      .run(path, digest, result.name);
    return result;
  }

  list() {
    const starred = new Set(
      this.db
        .prepare("SELECT name FROM stars")
        .all()
        .map((row) => row.name),
    );
    return readdirSync(this.folder, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          !entry.name.startsWith(".") &&
          types.test(entry.name),
      )
      .map((entry) => {
        const stat = statSync(join(this.folder, entry.name));
        return {
          name: entry.name,
          size: stat.size,
          modified: stat.mtimeMs,
          starred: starred.has(entry.name),
        };
      })
      .sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
  }

  read(name) {
    return regularFile(join(this.folder, fileName(name)));
  }

  // A hard link publishes a fully written file only if the destination is still free.
  create(name, bytes) {
    const desired = fileName(name);
    const temp = join(this.folder, ".new-" + randomUUID());
    writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
    const ext = extname(desired);
    const stem = basename(desired, ext);
    try {
      for (let n = 1; ; n++) {
        const suffix = (n === 1 ? "" : " (" + n + ")") + ext;
        const points = [...stem];
        while (Buffer.byteLength(points.join("") + suffix) > 220) points.pop();
        const candidate = points.join("") + suffix;
        try {
          linkSync(temp, join(this.folder, candidate));
          return { name: candidate, revision: hash(bytes) };
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
        }
      }
    } finally {
      unlinkSync(temp);
    }
  }

  previous(name, bytes, digest) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO revisions(name,digest,saved,bytes) VALUES(?,?,?,?)",
      )
      .run(name, digest, Date.now(), bytes);
    // Keep the imported original and the five most recent saved predecessors.
    this.db
      .prepare(
        `DELETE FROM revisions WHERE name=? AND id<>(SELECT MIN(id) FROM revisions WHERE name=?)
      AND id NOT IN (SELECT id FROM revisions WHERE name=? ORDER BY id DESC LIMIT 5)`,
      )
      .run(name, name, name);
  }

  save(name, bytes, expected) {
    name = fileName(name);
    const before = this.read(name);
    const revision = hash(before);
    if (expected !== revision)
      throw failure(409, "另一处已修改这份文稿。请将当前编辑另存为副本。");
    const next = hash(bytes);
    if (next === revision) return { name, revision };
    this.previous(name, before, revision);
    const path = join(this.folder, name);
    const temp = join(this.folder, ".save-" + randomUUID());
    try {
      writeFileSync(temp, bytes, {
        flag: "wx",
        mode: lstatSync(path).mode & 0o777,
      });
      renameSync(temp, path);
    } finally {
      rmSync(temp, { force: true });
    }
    return { name, revision: next };
  }

  history(name) {
    return this.db
      .prepare(
        "SELECT id, digest, saved, length(bytes) AS size FROM revisions WHERE name=? ORDER BY id DESC",
      )
      .all(fileName(name));
  }

  revision(name, id) {
    const row = this.db
      .prepare("SELECT bytes FROM revisions WHERE name=? AND id=?")
      .get(fileName(name), id);
    if (!row) throw failure(404, "找不到这个历史版本。");
    return Buffer.from(row.bytes);
  }

  star(name, selected) {
    name = fileName(name);
    if (selected) this.read(name);
    this.db
      .prepare(
        selected
          ? "INSERT OR IGNORE INTO stars VALUES(?)"
          : "DELETE FROM stars WHERE name=?",
      )
      .run(name);
  }

  rename(name, next) {
    name = fileName(name);
    next = fileName(next);
    if (extname(name).toLowerCase() !== extname(next).toLowerCase())
      throw failure(400, "重命名时请保留文件格式。");
    if (name === next) return { name };
    this.read(name);
    const destination = join(this.folder, next);
    try {
      linkSync(join(this.folder, name), destination);
    } catch (error) {
      if (error.code === "EEXIST") throw failure(409, "已有同名文稿。");
      throw error;
    }
    try {
      unlinkSync(join(this.folder, name));
    } catch (error) {
      unlinkSync(destination);
      throw error;
    }
    this.db
      .prepare("UPDATE OR REPLACE stars SET name=? WHERE name=?")
      .run(next, name);
    this.db
      .prepare("UPDATE OR REPLACE revisions SET name=? WHERE name=?")
      .run(next, name);
    this.db.prepare("UPDATE imports SET name=? WHERE name=?").run(next, name);
    return { name: next };
  }

  remove(name, expected) {
    name = fileName(name);
    const bytes = this.read(name);
    if (hash(bytes) !== expected)
      throw failure(409, "文稿已经更改，请刷新后重试。");
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO trash VALUES(?,?,?,?)")
      .run(id, name, bytes, Date.now());
    unlinkSync(join(this.folder, name));
    this.star(name, false);
    this.db.prepare("UPDATE revisions SET name=? WHERE name=?").run(id, name);
    this.db.prepare("DELETE FROM imports WHERE name=?").run(name);
    return { id };
  }

  trashed() {
    return this.db
      .prepare(
        "SELECT id, name, removed, length(bytes) AS size FROM trash ORDER BY removed DESC",
      )
      .all();
  }

  restore(id) {
    const row = this.db
      .prepare("SELECT name,bytes FROM trash WHERE id=?")
      .get(id);
    if (!row) throw failure(404, "回收站中找不到这份文稿。");
    const result = this.create(row.name, row.bytes);
    this.db
      .prepare("UPDATE OR REPLACE revisions SET name=? WHERE name=?")
      .run(result.name, id);
    this.db.prepare("DELETE FROM trash WHERE id=?").run(id);
    return result;
  }
}
