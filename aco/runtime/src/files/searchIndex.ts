// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- The index crawls the real disk with node:fs.
/**
 * 5.10 搜索: SQLite FTS5 (trigram, so Chinese works) over file names, paths
 * and text (≤ 1 MB), and over T3 session titles and messages. Incremental
 * crawl by size + mtime; writes through the file service re-index at once.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { PacDb } from "../store/sqlite.ts";
import { BULK_FLOOR, requireDiskSpace } from "../system/diskBudget.ts";
import { isTextName } from "./paths.ts";
import { inToolCache, taggedCache } from "./toolCache.ts";

export const SEARCH_MIGRATIONS = [
  `
  CREATE TABLE fts_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0
  );
  CREATE VIRTUAL TABLE fts_files USING fts5(name, path, body, tokenize = 'trigram');
  CREATE TABLE fts_session_rows (
    key TEXT PRIMARY KEY, thread_id TEXT NOT NULL, row_id INTEGER NOT NULL
  );
  CREATE TABLE fts_session_meta (thread_id TEXT PRIMARY KEY, title TEXT, updated_ms INTEGER NOT NULL, bytes INTEGER NOT NULL DEFAULT 0);
  CREATE VIRTUAL TABLE fts_sessions USING fts5(thread_id UNINDEXED, title, body, tokenize = 'trigram');
  `,
  "CREATE INDEX fts_docs_by_mtime ON fts_docs(mtime_ms DESC);",
  // Rebuild only the disposable file index. Unchanged files would otherwise keep
  // old copies of generated text and backups indefinitely.
  `
  DROP TABLE fts_files;
  DELETE FROM fts_docs;
  ALTER TABLE fts_docs ADD COLUMN name TEXT NOT NULL DEFAULT '';
  ALTER TABLE fts_docs ADD COLUMN body_id INTEGER;
  ALTER TABLE fts_docs ADD COLUMN digest BLOB;
  CREATE INDEX fts_docs_by_digest ON fts_docs(digest) WHERE digest IS NOT NULL;
  CREATE INDEX fts_docs_by_body ON fts_docs(body_id) WHERE body_id IS NOT NULL;
  CREATE VIRTUAL TABLE fts_paths USING fts5(name, path, content='fts_docs', content_rowid='id', tokenize='trigram');
  CREATE VIRTUAL TABLE fts_bodies USING fts5(body, tokenize='trigram');
  CREATE TRIGGER fts_docs_insert AFTER INSERT ON fts_docs BEGIN
    INSERT INTO fts_paths(rowid, name, path) VALUES (new.id, new.name, new.path);
  END;
  CREATE TRIGGER fts_docs_delete AFTER DELETE ON fts_docs BEGIN
    INSERT INTO fts_paths(fts_paths, rowid, name, path) VALUES ('delete', old.id, old.name, old.path);
    DELETE FROM fts_bodies WHERE rowid = old.body_id
      AND NOT EXISTS (SELECT 1 FROM fts_docs WHERE body_id = old.body_id);
  END;
  CREATE TRIGGER fts_docs_change AFTER UPDATE OF body_id ON fts_docs
    WHEN old.body_id IS NOT NULL AND new.body_id IS NOT old.body_id BEGIN
    DELETE FROM fts_bodies WHERE rowid = old.body_id
      AND NOT EXISTS (SELECT 1 FROM fts_docs WHERE body_id = old.body_id);
  END;
  `,
  // Keep a separate, empty cache for rollback. The old crawler skips unchanged
  // paths if it sees our metadata, even though it cannot read our split index.
  `
  ALTER TABLE fts_docs RENAME TO fts_index_docs;
  DROP TABLE fts_paths;
  CREATE VIRTUAL TABLE fts_paths USING fts5(name, path, content='fts_index_docs', content_rowid='id', tokenize='trigram');
  INSERT INTO fts_paths(fts_paths) VALUES ('rebuild');
  CREATE TABLE fts_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0
  );
  CREATE VIRTUAL TABLE fts_files USING fts5(name, path, body, tokenize = 'trigram');
  `,
];

const MIB = 1024 * 1024;
export const MAX_TEXT_BYTES = MIB;
const MAX_SESSION_BYTES = 400 * 1024;
const MAX_MESSAGE_CHARS = 20_000;
const SKIP_DIRS = new Set([
  "node_modules",
  "Library",
  "__pycache__",
  "venv",
  ".venv",
  "dist",
  "build",
  "target",
  ".git",
]);
const EXTRA_TEXT = /\.(txt|md|csv|json|log)$/i;

export interface IndexHit {
  path: string;
  match: "name" | "content";
  snippet?: string;
}

export interface SessionHit {
  threadId: string;
  title: string;
  snippet?: string;
  /** Last activity (ISO). */
  at?: string;
}

const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

type FileMetadata = ReadonlyMap<string, { type: "file" | "dir"; size: number; mtimeMs: number }>;

function primarySpace(db: PacDb) {
  return db.get<{ unused: number; remaining: number }>(
    `SELECT freelist_count * page_size AS unused, (page_count - freelist_count) * page_size AS remaining
     FROM pragma_page_size, pragma_page_count, pragma_freelist_count`,
  );
}

function canCompact(stats: { unused: number; remaining: number }) {
  return stats.unused >= Math.max(8 * MIB, stats.remaining) && stats.remaining <= 128 * MIB;
}

// DROP frees pages for reuse but does not shrink files.sqlite. Compact before
// repopulating it, and only when the remaining metadata is small enough to copy.
function reclaimOldIndex(db: PacDb) {
  if (db.path === ":memory:") return;
  try {
    const stats = primarySpace(db);
    if (!stats || !canCompact(stats)) return;
    const disk = NodeFS.statfsSync(db.path);
    if (disk.bavail * disk.bsize < 2 * stats.remaining + 64 * MIB) return;
    db.db.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // A busy database or a full disk can still reuse the free pages on the next crawl.
  }
}

/**
 * The updater snapshots top-level application databases. File names and text can be rebuilt
 * from home, while session search, provenance, tags and artifact cards must stay in files.sqlite.
 * Use a separate directory from the user-clearable cache: never unlink an open SQLite database.
 */
function fileIndexSchema(db: PacDb): "main" | "file_search" {
  if (db.path === ":memory:") return "main";
  const directory = NodePath.join(NodePath.dirname(db.path), "file-search");
  const path = NodePath.join(directory, "index.sqlite");
  try {
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const folder = NodeFS.lstatSync(directory);
    if (!folder.isDirectory() || folder.dev !== NodeFS.statSync(db.path).dev) return "main";
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const stat = NodeFS.lstatSync(path + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) return "main";
    }
    const populated = !!db.get("SELECT 1 FROM fts_index_docs LIMIT 1");
    if (populated) {
      // Include committed WAL pages. Defer migration until there is room to rebuild the cache.
      const primary = primarySpace(db);
      if (!primary) return "main";
      requireDiskSpace(db.path, 2 * (primary.unused + primary.remaining));
    }
    // Initialize and check the derived store before retiring even one old index row.
    if (!NodeFS.existsSync(path)) {
      const cache = new PacDb(path, "file-search", SEARCH_MIGRATIONS);
      cache.close();
    }
    NodeFS.accessSync(path, NodeFS.constants.R_OK | NodeFS.constants.W_OK);
    NodeFS.accessSync(directory, NodeFS.constants.W_OK);
    db.db.prepare("ATTACH DATABASE ? AS file_search").run(path);
    const format = db.get<{ version: number }>(
      "SELECT version FROM file_search._pac_migrations WHERE scope = 'file-search'",
    );
    if (format?.version !== SEARCH_MIGRATIONS.length) throw new Error("Unknown file search cache");
    db.db.exec(`PRAGMA file_search.journal_size_limit = ${32 * MIB}`);
    db.get("SELECT 1 FROM file_search.fts_index_docs LIMIT 1");
    db.get("SELECT 1 FROM file_search.fts_bodies LIMIT 1");
    db.get("SELECT 1 FROM file_search.fts_paths LIMIT 1");
    if (populated) {
      // A newer ACO may have changed the schema. Do not modify unfamiliar data on rollback.
      const definition = (schema: "main" | "file_search") =>
        db
          .all<{ sql: string }>(`SELECT sql FROM ${schema}.sqlite_schema
          WHERE tbl_name IN ('fts_index_docs','fts_bodies','fts_paths') AND sql IS NOT NULL
          ORDER BY name`)
          .map((row) => row.sql.replace(/[\s"]/g, ""))
          .join("\n");
      if (definition("main") !== definition("file_search"))
        throw new Error("File index schema differs");
      // Leave the original tables and triggers ready for a rollback. Row-by-row FTS
      // deletes would retokenize the entire home and create a very large WAL.
      db.transaction(() => {
        db.db.exec(`
          DROP TRIGGER main.fts_docs_delete;
          DELETE FROM main.fts_index_docs;
          INSERT INTO main.fts_paths(fts_paths) VALUES ('delete-all');
          DROP TABLE main.fts_bodies;
          CREATE VIRTUAL TABLE main.fts_bodies USING fts5(body, tokenize='trigram');
          CREATE TRIGGER main.fts_docs_delete AFTER DELETE ON fts_index_docs BEGIN
            INSERT INTO fts_paths(fts_paths, rowid, name, path) VALUES ('delete', old.id, old.name, old.path);
            DELETE FROM fts_bodies WHERE rowid = old.body_id
              AND NOT EXISTS (SELECT 1 FROM fts_index_docs WHERE body_id = old.body_id);
          END;
        `);
        // Roll back the eviction if it would leave a large, unshrinkable hole in the primary.
        const projected = primarySpace(db);
        if (!projected || (projected.unused >= 8 * MIB && !canCompact(projected)))
          throw new Error("Keep using the original search pages");
      });
    }
    reclaimOldIndex(db);
    // A concurrent reader can veto VACUUM even after a successful transaction.
    if (populated && (primarySpace(db)?.unused ?? 0) >= 8 * MIB)
      throw new Error("Reuse the free pages before allocating another index");
    return "file_search";
  } catch {
    // Unsupported storage, a read-only cache, or an interrupted upgrade: keep searching in place.
    if (db.get("SELECT 1 FROM pragma_database_list WHERE name = 'file_search'"))
      db.db.exec("DETACH DATABASE file_search");
    return "main";
  }
}

function hasAncestorIn(path: string, unscanned: ReadonlySet<string>) {
  for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
    if (unscanned.has(path.slice(0, slash))) return true;
  }
  return false;
}

/** Lower-cased tokens; quotes for FTS. */
export function tokensOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[\s,，。、;；:：!！?？"'“”‘’()（）]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
    .slice(0, 8);
}

const hasTrigram = (token: string) => /^.{3}/u.test(token);
const ftsQuote = (token: string) => `"${token.replaceAll('"', '""')}"`;

export function snippetAround(text: string, tokens: string[], radius = 60): string | undefined {
  const lower = text.toLowerCase();
  for (const token of tokens) {
    const index = lower.indexOf(token);
    if (index < 0) continue;
    const start = Math.max(0, index - radius);
    const end = Math.min(text.length, index + token.length + radius);
    const excerpt = text.slice(start, end).replace(/\s+/g, " ").trim();
    // A V8 string slice can keep the entire document alive for the lifetime of the result.
    const copy = text.length > 4096 ? Buffer.from(excerpt, "utf16le").toString("utf16le") : excerpt;
    return `${start > 0 ? "…" : ""}${copy}${end < text.length ? "…" : ""}`;
  }
  return undefined;
}

export class SearchIndex {
  private crawling: Promise<number> | undefined;
  private lastGeneration: number | undefined;
  private readonly updatedDuringCrawl = new Set<string>();
  private pending = new Set<string>();
  private flushing: Promise<void> | undefined;
  private closed = false;
  ready = false;

  /** Stops background work (the db is about to close). */
  close() {
    this.closed = true;
    this.pending.clear();
  }

  private readonly db: PacDb;
  readonly schema: "main" | "file_search";
  private readonly home: string;
  /** Absolute folders never indexed (the PAC data dir when it lives inside home). */
  private readonly exclude: string[];

  constructor(db: PacDb, home: string, exclude: string[] = [], separateFiles = false) {
    this.db = db;
    this.schema = separateFiles ? fileIndexSchema(db) : "main";
    this.home = home;
    this.exclude = exclude;
    // FTS segment merges can leave a large WAL behind after checkpointing.
    db.db.exec(`PRAGMA journal_size_limit = ${32 * MIB}`);
    this.ready = this.db.get(`SELECT 1 FROM ${this.schema}.fts_index_docs LIMIT 1`) !== undefined;
    if (this.schema === "main" && !this.ready) reclaimOldIndex(db);
  }

  private excluded(abs: string) {
    return this.exclude.some((dir) => abs === dir || abs.startsWith(dir + NodePath.sep));
  }

  /** A full-text crawl can grow several times larger than its inputs. Give deliveries and
   * uploads the last GiB, including space they reserved but have not written yet. */
  private canIndex() {
    if (this.db.path === ":memory:") return true;
    try {
      requireDiskSpace(this.db.path, 1024 * MIB - BULK_FLOOR);
      return true;
    } catch {
      return false;
    }
  }

  /** Full incremental crawl of home. Returns how many files were (re)indexed. */
  crawl(maxEntries = 200_000, fresh?: FileMetadata): Promise<number> {
    this.crawling ??= this.doCrawl(maxEntries, fresh).finally(() => {
      this.updatedDuringCrawl.clear();
      this.crawling = undefined;
    });
    return this.crawling;
  }

  private async doCrawl(maxEntries: number, fresh?: FileMetadata): Promise<number> {
    if (this.closed || !this.canIndex()) return 0;
    // The RTC can jump during first boot. Continue from the on-disk watermark, including
    // older indexes whose generations were wall time. Touches join the current crawl.
    this.lastGeneration ??=
      this.db.get<{ seen: number }>(
        `SELECT COALESCE(MAX(seen), 0) AS seen FROM ${this.schema}.fts_index_docs`,
      )?.seen ?? 0;
    const generation = ++this.lastGeneration;
    const metadata = this.db.db.prepare(
      `SELECT id, size, mtime_ms FROM ${this.schema}.fts_index_docs WHERE path = ?`,
    );
    // Keep unchanged row IDs in memory so a quiet crawl never dirties the SQLite WAL.
    const unchanged = new Set<number>();
    const queue: string[] = [""];
    const unscanned = new Set<string>();
    let visited = 0;
    let changed = 0;
    let batch: { rel: string; abs: string; stat: NodeFS.Stats }[] = [];
    let batchBytes = 0;
    const flushBatch = async () => {
      const work = batch;
      batch = [];
      batchBytes = 0;
      const prepared: { rel: string; stat: NodeFS.Stats; body: string }[] = [];
      for (const item of work)
        prepared.push({ ...item, body: await readText(item.abs, item.rel, item.stat) });
      if (this.closed || !this.canIndex()) return false;
      this.db.transaction(() => {
        // A service write or subtree deletion can finish while the batch awaits I/O.
        const updated = this.updatedDuringCrawl;
        for (const item of prepared) {
          if (updated.size && (updated.has(item.rel) || hasAncestorIn(item.rel, updated))) continue;
          this.put(item.rel, item.stat, item.body, generation);
          changed++;
        }
      });

      await yieldLoop();
      return true;
    };
    let next = 0;
    while (next < queue.length && visited < maxEntries && !this.closed) {
      const dirRel = queue[next++]!;
      const dirAbs = dirRel === "" ? this.home : NodePath.join(this.home, ...dirRel.split("/"));
      let dirents: NodeFS.Dirent[];
      try {
        dirents = await NodeFS.promises.readdir(dirAbs, { withFileTypes: true });
      } catch {
        if (dirRel === "") return changed;
        unscanned.add(dirRel);
        continue;
      }
      if (dirRel && (await taggedCache(dirAbs, dirents))) continue;
      for (const dirent of dirents) {
        visited++;
        if (fresh && visited % 256 === 0) await yieldLoop();
        if (this.closed) return changed;
        if (dirent.name.startsWith(".") || SKIP_DIRS.has(dirent.name)) continue;
        const rel = dirRel === "" ? dirent.name : `${dirRel}/${dirent.name}`;
        const abs = NodePath.join(dirAbs, dirent.name);
        if (this.excluded(abs)) continue;
        if (dirent.isDirectory()) {
          queue.push(rel);
          continue;
        }
        if (!dirent.isFile()) continue;
        const row = metadata.get(rel);
        const file = fresh?.get(rel);
        if (file?.type === "file" && row?.size === file.size && row.mtime_ms === file.mtimeMs) {
          unchanged.add(Number(row.id));
          continue;
        }
        let stat: NodeFS.Stats;
        try {
          stat = await NodeFS.promises.stat(abs);
        } catch {
          // Gone between the listing and now, or unreadable: keep what was indexed until next time.
          if (row) unchanged.add(Number(row.id));
          continue;
        }
        if (this.closed) return changed;
        if (row && row.size === stat.size && row.mtime_ms === Math.floor(stat.mtimeMs)) {
          unchanged.add(Number(row.id));
          continue;
        }
        batch.push({ rel, abs, stat });
        if (stat.size <= MAX_TEXT_BYTES) batchBytes += stat.size;
        if ((batch.length >= 200 || batchBytes >= MAX_TEXT_BYTES) && !(await flushBatch()))
          return changed;
      }
      if (visited % 2000 < dirents.length) await yieldLoop();
    }
    if (batch.length > 0 && !(await flushBatch())) return changed;
    if (this.closed || next === 0) return changed;
    // Large homes hit the budget on every crawl. Protect just the unexplored
    // subtrees so removed directories don't accumulate forever.
    for (; next < queue.length; next++) unscanned.add(queue[next]!);
    if (
      changed > 0 ||
      this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${this.schema}.fts_index_docs`)?.n !==
        unchanged.size
    ) {
      // Concurrent touches set seen >= generation. Read and delete each page without
      // yielding in between, then give connection handlers a turn before the next page.
      const older = this.db.db.prepare(
        `SELECT id, path FROM ${this.schema}.fts_index_docs WHERE id > ? AND seen < ? ORDER BY id LIMIT 512`,
      );
      const removeDoc = this.db.db.prepare(
        `DELETE FROM ${this.schema}.fts_index_docs WHERE id = ?`,
      );
      let cursor = 0;
      while (!this.closed) {
        const page = older.all(cursor, generation);
        if (!page.length) break;
        cursor = Number(page.at(-1)!.id);
        const gone = page.filter(
          (row) => !unchanged.has(Number(row.id)) && !hasAncestorIn(String(row.path), unscanned),
        );
        if (gone.length) {
          this.db.transaction(() => {
            for (const row of gone) removeDoc.run(row.id!);
          });
        }
        await yieldLoop();
      }
    }
    this.ready = true;
    return changed;
  }

  private put(rel: string, stat: NodeFS.Stats, body: string, generation: number) {
    const digest = body ? NodeCrypto.createHash("sha256").update(body).digest() : null;
    let bodyId: number | bigint | null = null;
    if (digest) {
      const shared = this.db.get<{ body_id: number }>(
        `SELECT body_id FROM ${this.schema}.fts_index_docs WHERE digest = ? LIMIT 1`,
        digest,
      );
      bodyId =
        shared?.body_id ??
        this.db.db.prepare(`INSERT INTO ${this.schema}.fts_bodies (body) VALUES (?)`).run(body)
          .lastInsertRowid;
    }
    this.db.run(
      `INSERT INTO ${this.schema}.fts_index_docs (path, name, size, mtime_ms, seen, digest, body_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms,
         seen = excluded.seen, digest = excluded.digest, body_id = excluded.body_id`,
      rel,
      NodePath.posix.basename(rel),
      stat.size,
      Math.floor(stat.mtimeMs),
      generation,
      digest,
      bodyId,
    );
  }

  /** Re-index (or drop) one path soon. Folders re-index what is below them. */
  touch(rel: string) {
    if (this.closed) return;
    // Creating or removing a marker changes the eligibility of previously indexed siblings.
    this.pending.add(rel.endsWith("/CACHEDIR.TAG") ? NodePath.posix.dirname(rel) : rel);
    this.flushing ??= (async () => {
      await yieldLoop();
      while (this.pending.size > 0 && !this.closed) {
        const paths = [...this.pending];
        this.pending.clear();
        const tags = new Map<string, boolean>();
        for (const path of paths) {
          if (this.closed) break;
          try {
            await this.reindex(path, tags);
          } catch {
            // the file changed again or the db closed; the next crawl catches up
          }
        }
      }
    })().finally(() => {
      this.flushing = undefined;
      // Something touched between the loop's last check and here: run again.
      const next = this.pending.values().next();
      if (!next.done) this.touch(next.value);
    });
  }

  /** Resolves when every touched path is indexed. */
  async flushPending() {
    while (this.flushing) await this.flushing;
  }

  private async reindex(rel: string, tags?: Map<string, boolean>) {
    const abs = NodePath.join(this.home, ...rel.split("/"));
    let stat: NodeFS.Stats | undefined;
    try {
      // A touched path can pass through a symlink even though the crawler skips links.
      if (
        !this.excluded(abs) &&
        !this.excluded(await NodeFS.promises.realpath(abs)) &&
        (!tags || !(await inToolCache(this.home, rel, tags)))
      ) {
        stat = await NodeFS.promises.stat(abs);
      }
    } catch {
      stat = undefined;
    }
    const room = this.canIndex();
    if (!room || !stat || !stat.isFile()) {
      // Gone, or a folder: drop rows at and below it, then add what is there now.
      this.db.run(
        `DELETE FROM ${this.schema}.fts_index_docs WHERE path = ? OR (path >= ? AND path < ?)`,
        rel,
        `${rel}/`,
        `${rel}0`,
      );
      if (this.crawling) this.updatedDuringCrawl.add(rel);
      if (
        room &&
        stat?.isDirectory() &&
        !["node_modules", "__pycache__"].includes(NodePath.basename(abs))
      )
        await this.indexTree(rel, abs);
      return;
    }
    const body = await readText(abs, rel, stat);
    this.db.transaction(() => this.put(rel, stat, body, this.lastGeneration ?? 0));
    if (this.crawling) this.updatedDuringCrawl.add(rel);
  }

  private async indexTree(rel: string, abs: string, budget = { left: 5000 }) {
    let dirents: NodeFS.Dirent[];
    try {
      dirents = await NodeFS.promises.readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    if (rel && (await taggedCache(abs, dirents))) return;
    for (const dirent of dirents) {
      if (budget.left-- <= 0) return;
      if (dirent.name.startsWith(".") || SKIP_DIRS.has(dirent.name)) continue;
      const childRel = `${rel}/${dirent.name}`;
      const childAbs = NodePath.join(abs, dirent.name);
      if (dirent.isDirectory()) await this.indexTree(childRel, childAbs, budget);
      else if (dirent.isFile()) await this.reindex(childRel);
    }
  }

  /** Moves index rows with a renamed path (cheap; content unchanged). */
  move(fromRel: string, toRel: string) {
    this.touch(fromRel);
    this.touch(toRel);
  }

  /** A stale output can also have a stale FTS body until the next crawl. */
  async liveSnippet(rel: string, query: string) {
    const abs = NodePath.join(this.home, rel);
    const stat = await NodeFS.promises.lstat(abs);
    if (!stat.isFile() || this.excluded(await NodeFS.promises.realpath(abs))) return undefined;
    const body = await readText(abs, rel, stat);
    const tokens = tokensOf(query);
    const text = (rel + "\n" + body).toLowerCase();
    if (tokens.every((token) => text.includes(token))) return snippetAround(body, tokens);
    return undefined;
  }

  /** Name / path / content hits, best first. */
  query(text: string, limit = 50, under = ""): IndexHit[] {
    const tokens = tokensOf(text);
    const [first, ...rest] = tokens.toSorted((a, b) => b.length - a.length);
    if (!first) return [];
    const hits: IndexHit[] = [];
    const seen = new Set<string>();
    const push = (path: string, match: IndexHit["match"], snippet?: string) => {
      if (seen.has(path) || hits.length >= limit) return;
      seen.add(path);
      hits.push({ path, match, ...(snippet ? { snippet } : {}) });
    };
    const long = tokens.every(hasTrigram);
    const scope = under ? " AND (path = ? OR instr(path, ?) = 1)" : "";
    const folder = under ? [under, under + "/"] : [];
    const nameRows = long
      ? this.db.all<{ path: string }>(
          `SELECT path FROM ${this.schema}.fts_paths WHERE fts_paths MATCH ?${scope} ORDER BY rank LIMIT ?`,
          tokens.map((token) => `name : ${ftsQuote(token)}`).join(" AND "),
          ...folder,
          limit,
        )
      : this.db.all<{ path: string }>(
          `SELECT path FROM ${this.schema}.fts_index_docs WHERE ${tokens.map(() => "name LIKE ? ESCAPE '\\'").join(" AND ")}${scope} LIMIT ?`,
          ...tokens.map((token) => `%${escapeLike(token)}%`),
          ...folder,
          limit,
        );
    for (const row of nameRows) push(row.path, "name");
    if (hits.length >= limit) return hits;

    // Start with the longest term. A path and its text can match different terms.
    const indexed = hasTrigram(first);
    const value = indexed ? ftsQuote(first) : `%${escapeLike(first)}%`;
    const params = [value, value];
    const filters: string[] = rest.map((token) => {
      if (hasTrigram(token)) {
        params.push(ftsQuote(token), ftsQuote(token));
        return `(d.id IN (SELECT rowid FROM ${this.schema}.fts_paths WHERE fts_paths MATCH ?)
              OR d.body_id IN (SELECT rowid FROM ${this.schema}.fts_bodies WHERE fts_bodies MATCH ?))`;
      }
      const pattern = `%${escapeLike(token)}%`;
      params.push(pattern, pattern);
      return `(d.path LIKE ? ESCAPE '\\' OR (SELECT body FROM ${this.schema}.fts_bodies WHERE rowid = d.body_id) LIKE ? ESCAPE '\\')`;
    });
    // LIMIT -1 keeps SQLite from flattening away the rank order before filtering.
    const matches = indexed
      ? `SELECT rowid AS id, rank FROM ${this.schema}.fts_paths WHERE fts_paths MATCH ?
         UNION ALL
         SELECT d.id, fts_bodies.rank FROM ${this.schema}.fts_bodies CROSS JOIN ${this.schema}.fts_index_docs d ON d.body_id = fts_bodies.rowid
           WHERE fts_bodies MATCH ? ORDER BY rank LIMIT -1`
      : `SELECT id FROM ${this.schema}.fts_index_docs WHERE path LIKE ? ESCAPE '\\'
         UNION ALL
         SELECT d.id FROM ${this.schema}.fts_bodies CROSS JOIN ${this.schema}.fts_index_docs d ON d.body_id = fts_bodies.rowid
           WHERE body LIKE ? ESCAPE '\\'`;
    if (under) {
      filters.push("(d.path = ? OR instr(d.path, ?) = 1)");
      params.push(...folder);
    }
    const rows = this.db.db
      .prepare(
        `SELECT d.path, d.body_id FROM (${matches}) hits CROSS JOIN ${this.schema}.fts_index_docs d ON d.id = hits.id
       ${filters.length ? "WHERE " + filters.join(" AND ") : ""}`,
      )
      .iterate(...params);
    const readBody = this.db.db.prepare(
      `SELECT body FROM ${this.schema}.fts_bodies WHERE rowid = ?`,
    );
    const snippets = new Map<number, string | undefined>();
    for (const row of rows) {
      const path = String(row.path);
      if (seen.has(path)) continue;
      const id = Number(row.body_id);
      if (id && !snippets.has(id))
        snippets.set(id, snippetAround(String(readBody.get(id)?.body ?? ""), tokens));
      push(path, "content", snippets.get(id));
      if (hits.length >= limit) break;
    }
    return hits;
  }

  sessionTitle(threadId: string, title: string) {
    const now = Date.now();
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO fts_session_meta (thread_id, title, updated_ms) VALUES (?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title, updated_ms = excluded.updated_ms",
        threadId,
        title,
        now,
      );
      this.replaceSessionRow(`${threadId}#title`, threadId, title, "");
    });
  }

  sessionMessage(threadId: string, messageId: string, text: string) {
    const meta = this.db.get<{ title: string | null; bytes: number }>(
      "SELECT title, bytes FROM fts_session_meta WHERE thread_id = ?",
      threadId,
    );
    if (meta && meta.bytes > MAX_SESSION_BYTES) return;
    const body = text.length > MAX_MESSAGE_CHARS ? text.slice(0, MAX_MESSAGE_CHARS) : text;
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO fts_session_meta (thread_id, title, updated_ms, bytes) VALUES (?, NULL, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET updated_ms = excluded.updated_ms, bytes = bytes + excluded.bytes",
        threadId,
        Date.now(),
        body.length,
      );
      this.replaceSessionRow(`${threadId}#${messageId}`, threadId, "", body);
    });
  }

  dropSession(threadId: string) {
    const rows = this.db.all<{ row_id: number }>(
      "SELECT row_id FROM fts_session_rows WHERE thread_id = ?",
      threadId,
    );
    this.db.transaction(() => {
      for (const row of rows) this.db.run("DELETE FROM fts_sessions WHERE rowid = ?", row.row_id);
      this.db.run("DELETE FROM fts_session_rows WHERE thread_id = ?", threadId);
      this.db.run("DELETE FROM fts_session_meta WHERE thread_id = ?", threadId);
    });
  }

  private replaceSessionRow(key: string, threadId: string, title: string, body: string) {
    const existing = this.db.get<{ row_id: number }>(
      "SELECT row_id FROM fts_session_rows WHERE key = ?",
      key,
    );
    if (existing) this.db.run("DELETE FROM fts_sessions WHERE rowid = ?", existing.row_id);
    const result = this.db.run(
      "INSERT INTO fts_sessions (thread_id, title, body) VALUES (?, ?, ?)",
      threadId,
      title,
      body,
    ) as unknown as {
      lastInsertRowid?: number | bigint;
    };
    this.db.run(
      "INSERT INTO fts_session_rows (key, thread_id, row_id) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET row_id = excluded.row_id",
      key,
      threadId,
      Number(result.lastInsertRowid ?? 0),
    );
  }

  titleOf(threadId: string): string | undefined {
    return (
      this.db.get<{ title: string | null }>(
        "SELECT title FROM fts_session_meta WHERE thread_id = ?",
        threadId,
      )?.title ?? undefined
    );
  }

  querySessions(text: string, limit = 10): SessionHit[] {
    const tokens = tokensOf(text);
    if (tokens.length === 0) return [];
    const long = tokens.every((token) => token.length >= 3);
    const rows = long
      ? this.db.db
          .prepare(
            "SELECT thread_id, title, body FROM fts_sessions WHERE fts_sessions MATCH ? ORDER BY rank LIMIT ?",
          )
          .iterate(tokens.map(ftsQuote).join(" AND "), limit * 4)
      : this.db.db
          .prepare(
            `SELECT thread_id, title, body FROM fts_sessions WHERE ${tokens.map(() => "(body LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')").join(" AND ")} LIMIT ?`,
          )
          .iterate(
            ...tokens.flatMap((token) => [`%${escapeLike(token)}%`, `%${escapeLike(token)}%`]),
            limit * 4,
          );
    const hits: SessionHit[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const threadId = String(row.thread_id);
      if (seen.has(threadId)) continue;
      seen.add(threadId);
      const title = row.title ? String(row.title) : this.titleOf(threadId) || "会话";
      const snippet = snippetAround(String(row.body || row.title), tokens);
      const updated = this.db.get<{ updated_ms: number }>(
        "SELECT updated_ms FROM fts_session_meta WHERE thread_id = ?",
        threadId,
      );
      hits.push({
        threadId,
        title,
        ...(snippet ? { snippet } : {}),
        ...(updated ? { at: new Date(updated.updated_ms).toISOString() } : {}),
      });
      if (hits.length >= limit) break;
    }
    return hits;
  }
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

/** Source maps and `.min.*` files: generated, never worth a content match. */
const GENERATED_NAME = /\.(map|min\.(js|mjs|css))$/i;
export const isGeneratedName = (name: string) => GENERATED_NAME.test(name);

/**
 * Home folders whose text duplicates what is indexed elsewhere (repo snapshots in
 * `backups/`) or is toolchain cache (Go modules, SDK installs): names stay
 * searchable, contents are not indexed.
 */
const NO_CONTENT_DIRS = /^(backups|go\/pkg\/mod|sdk\/go[^/]*)\//;
export const isContentSkipped = (rel: string) => NO_CONTENT_DIRS.test(rel);
const MINIFIED_MIN_BYTES = 16 * 1024;
const MINIFIED_AVG_LINE = 500;

/**
 * Minified bundles (built `assets/` copied around, e.g. into backups) are a few
 * very long lines. Their trigram rows grew one index to 12 GB with no useful hits,
 * so only their name and path are indexed.
 */
export function isMinifiedText(text: string): boolean {
  if (text.length < MINIFIED_MIN_BYTES) return false;
  let lines = 1;
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1)) lines++;
  return text.length / lines > MINIFIED_AVG_LINE;
}

/** Text of a text-like file (≤ 1 MB, no NUL bytes, not minified), else "". */
async function readText(abs: string, rel: string, stat: NodeFS.Stats): Promise<string> {
  const name = NodePath.posix.basename(rel);
  if (stat.size === 0 || stat.size > MAX_TEXT_BYTES) return "";
  if (isGeneratedName(name) || isContentSkipped(rel)) return "";
  if (!isTextName(name) && !EXTRA_TEXT.test(name)) return "";
  try {
    const buffer = await NodeFS.promises.readFile(abs);
    if (buffer.includes(0)) return "";
    const text = buffer.toString("utf8");
    return isMinifiedText(text) ? "" : text;
  } catch {
    return "";
  }
}
