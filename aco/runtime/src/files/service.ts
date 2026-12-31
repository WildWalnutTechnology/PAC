// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- The file service works on the real disk with node:fs.
/**
 * 05 文件: the file service (list, Range download, streamed folder tar,
 * resumable uploads, ops, versions, trash, tags, sources, outputs, search).
 * files.sqlite holds metadata; <dataDir>/versions, trash and uploads the bytes.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import { PAC_UPLOADS_DIR } from "@t3tools/pac-contracts";
import type {
  EverythingQueryRequest,
  EverythingQueryResponse,
  FileArtifact,
  FileEntry,
  FileListResponse,
  FileMeta,
  FileOp,
  FileOpExtra,
  FileRoot,
  FileSearchRequest,
  FileSearchResult,
  FileSource,
  FileVersion,
  UploadCommit,
  UploadStart,
  UploadState,
} from "@t3tools/pac-contracts";

import type { PacCaller, PacProject } from "../module.ts";
import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { claimDiskSpace, requireDiskSpace, withDiskSpace } from "../system/diskBudget.ts";
import { KeyedMutex, PacHttpError, nowIso, randomId } from "../util.ts";
import {
  ARTIFACT_METADATA_MIGRATION,
  type ArtifactDetails,
  artifactPaths,
  artifactSnippet,
  contentStamp,
  documentHeading,
} from "./artifactMetadata.ts";
import { removeTree, scanTree, type TreeScan, type Removal } from "./cleanupTree.ts";
import { EverythingIndex } from "./everything.ts";
import { availableName, HomePaths, isTextName, mimeFor } from "./paths.ts";
import {
  SEARCH_MIGRATIONS,
  SearchIndex,
  isContentSkipped,
  isGeneratedName,
  isMinifiedText,
} from "./searchIndex.ts";
import { tarDirectory } from "./tar.ts";
import { taggedCache } from "./toolCache.ts";
import { ChangeHub } from "./watch.ts";

export const VERSION_KEEP_COUNT = 20;
const MAX_VERSION_LINKS = 128;
export const VERSION_KEEP_MS = 30 * 24 * 3600 * 1000;
export const TRASH_KEEP_MS = 30 * 24 * 3600 * 1000;
export const UPLOAD_STALE_MS = 24 * 3600 * 1000;
const CLEARABLE_VERSIONS =
  "FROM versions WHERE version_id NOT IN (SELECT version_id FROM artifacts WHERE version_id IS NOT NULL AND at_ms >= ?)";

const MIGRATIONS = [
  `
  CREATE TABLE sources (path TEXT PRIMARY KEY, source TEXT NOT NULL, at_ms INTEGER NOT NULL);
  CREATE TABLE tags (path TEXT PRIMARY KEY, tags TEXT NOT NULL);
  CREATE TABLE uploads (
    upload_id TEXT PRIMARY KEY, path TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
    source TEXT, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL
  );
  CREATE TABLE versions (
    version_id TEXT PRIMARY KEY, path TEXT NOT NULL, at TEXT NOT NULL, at_ms INTEGER NOT NULL,
    size INTEGER NOT NULL, source TEXT
  );
  CREATE INDEX versions_by_path ON versions(path, at_ms);
  CREATE TABLE trash (
    trash_id TEXT PRIMARY KEY, original_path TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
    size INTEGER NOT NULL, trashed_at TEXT NOT NULL, trashed_ms INTEGER NOT NULL, source TEXT
  );
  CREATE TABLE artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, title TEXT, description TEXT,
    thread_id TEXT, bot_id TEXT, at TEXT NOT NULL, at_ms INTEGER NOT NULL
  );
  CREATE INDEX artifacts_by_path ON artifacts(path);
  CREATE TABLE recent (path TEXT PRIMARY KEY, at_ms INTEGER NOT NULL);
  `,
  `
  ALTER TABLE versions ADD COLUMN sha256 TEXT;
  ALTER TABLE versions ADD COLUMN reason TEXT;
  ALTER TABLE artifacts ADD COLUMN version_id TEXT;
  ALTER TABLE artifacts ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE artifacts ADD COLUMN source TEXT;
  CREATE INDEX artifacts_by_thread ON artifacts(thread_id, at_ms);
  CREATE INDEX sources_by_at ON sources(at_ms);
  `,
  ...SEARCH_MIGRATIONS,
  ARTIFACT_METADATA_MIGRATION,
  "CREATE INDEX IF NOT EXISTS versions_by_content ON versions(sha256, size) WHERE sha256 IS NOT NULL;",
];

export type FileListView = "recent" | "artifacts" | "trash";
export const FILE_LIST_VIEWS: FileListView[] = ["recent", "artifacts", "trash"];

export type { FileSearchResult } from "@t3tools/pac-contracts";

/** Kinds for search filters (FileSearchRequest.kind). */
export const FILE_KINDS: Record<string, RegExp> = {
  sheet: /\.(xlsx?|csv|tsv|numbers|ods)$/i,
  doc: /\.(docx?|md|markdown|txt|pages|rtf|odt)$/i,
  pdf: /\.pdf$/i,
  image: /\.(png|jpe?g|gif|webp|svg|heic|avif|bmp|tiff?)$/i,
  audio: /\.(mp3|wav|m4a|ogg|flac|aac)$/i,
  video: /\.(mp4|mov|webm|mkv|avi)$/i,
  archive: /\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$/i,
  code: /\.(ts|tsx|js|jsx|mjs|py|go|rs|java|kt|c|h|cpp|hpp|rb|php|swift|sh|sql|vue|svelte|lua|cs|dart|zig)$/i,
  slides: /\.(pptx?|key|odp)$/i,
};

export interface FilesServiceOptions {
  homeDir: string;
  dataDir: string;
  projects?: () => Promise<PacProject[]>;
  now?: () => number;
}

/** What other modules pass when they wrote a file themselves (5.6 来源). */
export interface RecordWriteInput {
  /** Home-relative or absolute path inside home. */
  path: string;
  source: FileSource;
  /** Keep the content that is there now as a history version (deduplicated by hash). */
  snapshot?: boolean;
  /** Also list it under 会话产出 with this title / description. */
  artifact?: ArtifactDetails;
}

export const sourceForCaller = (caller: PacCaller, label?: string): FileSource => {
  const at = nowIso();
  if (caller.kind === "bot") {
    return {
      kind: "bot",
      label: label ?? caller.label ?? caller.botId ?? "Bot",
      defaultLabel: (label ?? caller.label ?? caller.botId) === undefined,
      ...(caller.botId ? { botId: caller.botId } : {}),
      ...(caller.threadId ? { threadId: caller.threadId } : {}),
      at,
    };
  }
  if (caller.kind === "thread") {
    if (caller.botId) {
      return {
        kind: "bot",
        label: label ?? caller.label ?? caller.botId,
        botId: caller.botId,
        ...(caller.threadId ? { threadId: caller.threadId } : {}),
        at,
      };
    }
    return {
      kind: "thread",
      label: label ?? caller.label ?? "会话",
      defaultLabel: (label ?? caller.label) === undefined,
      ...(caller.threadId ? { threadId: caller.threadId } : {}),
      at,
    };
  }
  return { kind: "user", label: label ?? "你", at };
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Name order of a folder listing. Building this per comparison was most of a big listing's cost. */
const listingOrder = new Intl.Collator("zh-Hans-CN", { numeric: true, sensitivity: "base" });
/** Entries read before their metadata is looked up in one query; the event loop runs in between. */
const LISTING_BATCH = 500;
/** Kept below Node's four file threads, so a stalled disk leaves some for other requests. */
const LISTING_LSTATS = 2;
/** Shortest PATH_MAX of the systems PAC runs on (macOS). Longer paths fail to lstat. */
const LISTING_MAX_PATH = 1023;

const isBot = (caller?: PacCaller) => caller?.kind === "bot" || !!caller?.botId;

const isErrno = (error: unknown, ...codes: string[]) =>
  codes.includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");

async function exists(path: string): Promise<boolean> {
  try {
    await NodeFS.promises.lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** rename, falling back to copy + remove across devices. */
async function moveAcross(from: string, to: string): Promise<void> {
  try {
    await NodeFS.promises.rename(from, to);
  } catch (error) {
    if (!isErrno(error, "EXDEV")) throw error;
    await NodeFS.promises.cp(from, to, {
      recursive: true,
      errorOnExist: true,
      force: false,
      verbatimSymlinks: true,
    });
    await NodeFS.promises.rm(from, { recursive: true, force: true });
  }
}

const parseJson = <T>(text: unknown): T | undefined => {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
};

export class FilesService {
  readonly paths: HomePaths;
  readonly dataDir: string;
  private readonly dataRoots: readonly string[];
  readonly db: PacDb;
  private readonly uploadsDir: string;
  private readonly versionsDir: string;
  private readonly trashDir: string;
  private readonly uploadLocks = new KeyedMutex();
  private readonly versionLocks = new KeyedMutex();
  private readonly artifactDigests = new Map<string, string>();
  private readonly trashLocks = new KeyedMutex();
  private readonly moveLocks = new KeyedMutex();
  private readonly projects: (() => Promise<PacProject[]>) | undefined;
  private readonly now: () => number;
  /** Running sha256 of uploads whose bytes all arrived in this process (saves re-reading at commit). */
  private readonly uploadHashes = new Map<string, { hash: NodeCrypto.Hash; bytes: number }>();
  readonly changes = new ChangeHub();
  private readonly background = new Set<Promise<void>>();
  readonly index: SearchIndex;
  readonly everythingIndex: EverythingIndex;
  readonly cacheDir: string;

  constructor(options: FilesServiceOptions) {
    this.paths = new HomePaths(options.homeDir);
    this.dataDir = options.dataDir;
    this.uploadsDir = NodePath.join(options.dataDir, "uploads");
    this.versionsDir = NodePath.join(options.dataDir, "versions");
    this.trashDir = NodePath.join(options.dataDir, "trash");
    for (const dir of [this.uploadsDir, this.versionsDir, this.trashDir])
      NodeFS.mkdirSync(dir, { recursive: true });
    this.db = openPacDb(options.dataDir, "files.sqlite", "files", MIGRATIONS);
    this.projects = options.projects;
    this.now = options.now ?? (() => Date.now());
    this.cacheDir = NodePath.join(options.dataDir, "cache");
    // The data dir (~/.t3/pac) usually sits inside home; never index our own versions / trash.
    const excluded = [
      ...new Set([NodePath.resolve(options.dataDir), NodeFS.realpathSync(options.dataDir)]),
    ];
    this.dataRoots = excluded;
    this.index = new SearchIndex(this.db, this.paths.home, excluded, true);
    this.everythingIndex = new EverythingIndex(this.paths.home, excluded);
  }

  // PAC file tools run outside the model process. Only the host can identify a private turn.
  resolveForCaller(path: string, caller: PacCaller | undefined, access: "read" | "write") {
    if (!caller || !isBot(caller)) return this.paths.resolve(path);
    const { homeBotId, homeThreadId } = caller;
    const verified =
      caller.kind === "bot" &&
      caller.botId &&
      !caller.spaceProjectId &&
      homeBotId &&
      homeThreadId &&
      /^[\w-]{1,128}$/.test(homeBotId) &&
      /^[\w-]{1,128}$/.test(homeThreadId);
    return this.paths.resolve(path, (abs) => {
      for (const root of this.dataRoots) {
        if (
          root !== abs &&
          !root.startsWith(abs + NodePath.sep) &&
          !abs.startsWith(root + NodePath.sep)
        )
          continue;
        if (verified) {
          const home = NodePath.join(root, "openmausbot", "home");
          const task = NodePath.join(home, "task-workspaces", homeBotId, homeThreadId);
          const workspace = NodePath.join(home, "workspaces", homeBotId);
          if (abs.startsWith(task + NodePath.sep)) continue;
          if (access === "read" && abs.startsWith(workspace + NodePath.sep)) continue;
        }
        throw new PacHttpError(403, "forbidden", "Bot cannot access this internal path.");
      }
    });
  }

  private async canManageTrash(path: string, caller?: PacCaller) {
    if (!isBot(caller)) return true;
    return this.resolveForCaller(path, caller, "write").then(
      () => true,
      () => false,
    );
  }

  /** Resolves when background work started by recordSource / writes has finished (tests, shutdown). */
  async settle(): Promise<void> {
    while (this.background.size > 0) await Promise.all(this.background);
    await this.index.flushPending();
  }

  /** 来源 for a caller; a session's label is its title when the index knows it. */
  sourceFor(caller: PacCaller, userLabel?: string): FileSource {
    if (caller.kind === "user") return sourceForCaller(caller, userLabel);
    const title = caller.threadId ? this.index.titleOf(caller.threadId) : undefined;
    return sourceForCaller(caller, caller.label ?? title);
  }

  /** Tells watchers and the search index that `rel` changed. */
  private changed(rel: string) {
    this.changes.changed(rel);
    this.index.touch(rel);
    void this.everythingIndex.touch(rel);
  }

  close() {
    this.index.close();
    this.everythingIndex.close();
    this.db.close();
  }

  async entry(rel: string, abs = this.paths.absolute(rel)): Promise<FileEntry> {
    let stat: NodeFS.Stats;
    try {
      stat = await NodeFS.promises.lstat(abs);
    } catch (error) {
      if (isErrno(error, "ENOENT", "ENOTDIR"))
        throw new PacHttpError(404, "not_found", PacHttpError.text`No such file: ${rel}`);
      throw error;
    }
    return this.toEntry(rel, stat);
  }

  private toEntry(
    rel: string,
    stat: NodeFS.Stats,
    extras: { source?: FileSource; tags?: string[] } = {},
    recorded?: { source: string | null; tags: string | null },
  ): FileEntry {
    const name = rel === "" ? NodePath.basename(this.paths.home) : NodePath.posix.basename(rel);
    const type = stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "dir" : "file";
    const mime = type === "file" ? mimeFor(name) : undefined;
    const source =
      extras.source ?? (recorded ? parseJson<FileSource>(recorded.source) : this.sourceOf(rel));
    const tags = extras.tags ?? (recorded ? parseJson<string[]>(recorded.tags) : this.tagsOf(rel));
    return {
      path: rel,
      name,
      type,
      size: type === "file" ? stat.size : 0,
      mtime: stat.mtime.toISOString(),
      ...(mime ? { mime } : {}),
      ...(source ? { source } : {}),
      ...(tags && tags.length > 0 ? { tags } : {}),
    };
  }

  sourceOf(rel: string): FileSource | undefined {
    const row = this.db.get<{ source: string }>("SELECT source FROM sources WHERE path = ?", rel);
    return row ? parseJson<FileSource>(row.source) : undefined;
  }

  tagsOf(rel: string): string[] | undefined {
    const row = this.db.get<{ tags: string }>("SELECT tags FROM tags WHERE path = ?", rel);
    return row ? parseJson<string[]>(row.tags) : undefined;
  }

  /**
   * Public (5.6): other modules record who wrote a file (device photos, app
   * exports, browser downloads ...). A file a device delivered is also a
   * session output (5.7 设备的照片), with a snapshot so its card keeps working.
   */
  recordSource(path: string, source: FileSource): void {
    const rel = this.paths.normalize(path);
    this.setSource(rel, source);
    this.changed(rel);
    if (source.kind === "device" && !rel.split("/").some((part) => part.startsWith("."))) {
      const work = this.registerArtifactInternal(rel, { title: source.label }, source, true).then(
        () => undefined,
        () => undefined,
      );
      this.background.add(work);
      void work.finally(() => this.background.delete(work));
    }
  }

  /** Records 来源 without side effects (no artifact, no change event). */
  setSource(rel: string, source: FileSource) {
    this.db.run(
      "INSERT INTO sources (path, source, at_ms) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET source = excluded.source, at_ms = excluded.at_ms",
      rel,
      JSON.stringify(source),
      this.now(),
    );
    this.touchRecent(rel);
  }

  /** Whether a source was recorded for `rel` within `ms` (the file service wrote it). */
  recentlyRecorded(rel: string, ms = 10_000): boolean {
    const row = this.db.get<{ at_ms: number }>("SELECT at_ms FROM sources WHERE path = ?", rel);
    return row !== undefined && this.now() - row.at_ms < ms;
  }

  /**
   * Public (5.6): a module wrote a file directly and tells us who it was.
   * Optionally keeps a version of the content and lists it under 会话产出.
   */
  async recordWrite(input: RecordWriteInput): Promise<{ path: string; versionId?: string }> {
    const { rel } = await this.paths.resolve(input.path);
    let versionId: string | undefined;
    if (input.snapshot || input.artifact) {
      versionId = (await this.saveVersion(rel, input.source, "snapshot", { dedupe: true }))
        ?.versionId;
    }
    this.setSource(rel, input.source);
    if (input.artifact) {
      await this.registerArtifactInternal(rel, input.artifact, input.source, false, versionId);
    }
    this.changed(rel);
    return { path: rel, ...(versionId ? { versionId } : {}) };
  }

  /** Public (5.6): call before overwriting a file yourself; keeps the old content as a version. */
  async beforeWrite(path: string, source?: FileSource): Promise<string | undefined> {
    const { rel } = await this.paths.resolve(path);
    return (
      await this.saveVersion(rel, source ?? this.sourceOf(rel), "before-write", { dedupe: true })
    )?.versionId;
  }

  private touchRecent(rel: string) {
    this.db.run(
      "INSERT INTO recent (path, at_ms) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET at_ms = excluded.at_ms",
      rel,
      this.now(),
    );
    this.db.run(
      "DELETE FROM recent WHERE path NOT IN (SELECT path FROM recent ORDER BY at_ms DESC LIMIT 200)",
    );
  }

  /** Keeps metadata attached when a file or folder moves. */
  private movePathMetadata(fromRel: string, toRel: string) {
    const tables = ["sources", "tags", "versions", "artifacts", "recent"];
    this.db.transaction(() => {
      for (const table of tables) {
        if (table === "sources" || table === "tags" || table === "recent") {
          this.db.run(
            `DELETE FROM ${table} WHERE path = ? OR path LIKE ? ESCAPE '\\'`,
            toRel,
            `${escapeLike(toRel)}/%`,
          );
        }
        this.db.run(`UPDATE ${table} SET path = ? WHERE path = ?`, toRel, fromRel);
        this.db.run(
          `UPDATE ${table} SET path = ? || substr(path, ?) WHERE path LIKE ? ESCAPE '\\'`,
          toRel,
          fromRel.length + 1,
          `${escapeLike(fromRel)}/%`,
        );
      }
    });
  }

  private copyPathMetadataAndIndex(fromRel: string, toRel: string) {
    this.copyPathMetadata(fromRel, toRel);
    this.changed(toRel);
  }

  private copyPathMetadata(fromRel: string, toRel: string) {
    const tags = this.tagsOf(fromRel);
    if (tags)
      this.db.run(
        "INSERT OR REPLACE INTO tags (path, tags) VALUES (?, ?)",
        toRel,
        JSON.stringify(tags),
      );
  }

  async list(input: {
    path?: string | null;
    cursor?: string | null;
    limit?: number;
    sort?: string | null;
    showHidden?: boolean;
  }): Promise<FileListResponse> {
    // The App lists virtual roots as ":recent", ":artifacts", ":trash" (apps/web/src/pac/README.md).
    const virtual = (input.path ?? "").startsWith(":") ? (input.path ?? "").slice(1) : undefined;
    if (virtual !== undefined) {
      if (!FILE_LIST_VIEWS.includes(virtual as FileListView)) {
        throw new PacHttpError(404, "not_found", PacHttpError.text`No such view: ${virtual}`);
      }
      return this.listView(virtual as FileListView, input.limit ?? 200);
    }
    const { rel, abs } = await this.paths.resolve(input.path);
    let stat: NodeFS.Stats;
    try {
      stat = await NodeFS.promises.stat(abs);
    } catch {
      throw new PacHttpError(404, "not_found", PacHttpError.text`No such folder: ${rel}`);
    }
    if (!stat.isDirectory())
      throw new PacHttpError(400, "not_a_directory", PacHttpError.text`${rel} is not a folder.`);
    const all = await NodeFS.promises.readdir(abs, { withFileTypes: true });
    const dirents = input.showHidden ? all : all.filter((dirent) => !dirent.name.startsWith("."));
    const offset = Math.max(0, Number.parseInt(input.cursor ?? "0", 10) || 0);
    const limit = Math.min(Math.max(1, input.limit ?? 200), 1000);
    if (input.sort !== "mtime" && dirents.length > limit) {
      const entries = await this.listPage(rel, abs, dirents, offset, limit);
      if (entries) {
        return {
          path: rel,
          entries,
          ...(offset + limit < dirents.length ? { nextCursor: String(offset + limit) } : {}),
        };
      }
    }
    const entries = (await this.childEntries(rel, abs, dirents)).filter(
      (entry) => entry !== undefined,
    );
    const byName = (left: FileEntry, right: FileEntry) =>
      listingOrder.compare(left.name, right.name);
    if (input.sort === "mtime") {
      entries.sort((left, right) => right.mtime.localeCompare(left.mtime) || byName(left, right));
    } else {
      entries.sort((left, right) => {
        const leftDir = left.type === "dir" ? 0 : 1;
        const rightDir = right.type === "dir" ? 0 : 1;
        return leftDir - rightDir || byName(left, right);
      });
    }
    const page = entries.slice(offset, offset + limit);
    return {
      path: rel,
      entries: page,
      ...(offset + limit < entries.length ? { nextCursor: String(offset + limit) } : {}),
    };
  }

  /**
   * One page of a folder too big for it, reading only that page's files. Undefined when the names
   * and types from readdir may not be the whole truth; the caller then reads every file.
   */
  private async listPage(
    rel: string,
    abs: string,
    dirents: NodeFS.Dirent[],
    offset: number,
    limit: number,
  ): Promise<FileEntry[] | undefined> {
    // Files that never lstat are left out of a listing, which moves every later page:
    // names that are not valid UTF-8, paths over the limit, and anything on Windows (locks).
    if (NodePath.sep === "\\") return undefined;
    const base = Buffer.byteLength(abs) + 1;
    for (const { name } of dirents) {
      if (name.includes("\uFFFD") || base + Buffer.byteLength(name) > LISTING_MAX_PATH)
        return undefined;
    }
    const folders = dirents.filter((dirent) => dirent.isDirectory());
    const byName = (left: NodeFS.Dirent, right: NodeFS.Dirent) =>
      listingOrder.compare(left.name, right.name);
    const page = [
      ...folders.toSorted(byName),
      ...dirents.filter((dirent) => !dirent.isDirectory()).sort(byName),
    ].slice(offset, offset + limit);
    const entries: FileEntry[] = [];
    for (const [index, entry] of (await this.childEntries(rel, abs, page)).entries()) {
      if (!entry || (entry.type === "dir") !== page[index]!.isDirectory()) return undefined;
      entries.push(entry);
    }
    // A dead mount is a folder that does not lstat, so check the folders on other pages too.
    const onPage = new Set(page);
    const others = folders.filter((dirent) => !onPage.has(dirent));
    const stats = await this.lstatChildren(abs, others);
    return stats.every((stat) => stat?.isDirectory()) ? entries : undefined;
  }

  /** The entry of each child, in the same order; undefined for one that vanished since readdir. */
  private async childEntries(
    rel: string,
    abs: string,
    dirents: readonly NodeFS.Dirent[],
  ): Promise<(FileEntry | undefined)[]> {
    const entries: (FileEntry | undefined)[] = [];
    for (let start = 0; start < dirents.length; start += LISTING_BATCH) {
      const batch = dirents.slice(start, start + LISTING_BATCH);
      const stats = await this.lstatChildren(abs, batch);
      const paths = batch.map(({ name }) => (rel === "" ? name : `${rel}/${name}`));
      const recorded = this.recordedFor(paths);
      for (const [index, path] of paths.entries()) {
        const stat = stats[index];
        let entry: FileEntry | undefined;
        try {
          if (stat) entry = this.toEntry(path, stat, {}, recorded?.[index]);
        } catch {
          // no usable metadata: left out, like a file that vanished
        }
        entries.push(entry);
      }
    }
    return entries;
  }

  private async lstatChildren(abs: string, dirents: readonly NodeFS.Dirent[]) {
    const stats: (NodeFS.Stats | undefined)[] = Array.from({ length: dirents.length });
    let next = 0;
    const work = async () => {
      while (next < dirents.length) {
        const index = next++;
        try {
          stats[index] = await NodeFS.promises.lstat(NodePath.join(abs, dirents[index]!.name));
        } catch {
          // vanished between readdir and lstat
        }
      }
    };
    await Promise.all(Array.from({ length: LISTING_LSTATS }, work));
    return stats;
  }

  /** Recorded source and tags of each path, in order. Undefined: look them up one by one. */
  private recordedFor(paths: string[]) {
    try {
      const rows = this.db.all<{ source: string | null; tags: string | null }>(
        `SELECT s.source, t.tags FROM json_each(?) p
         LEFT JOIN sources s ON s.path = p.value LEFT JOIN tags t ON t.path = p.value
         ORDER BY p.key`,
        JSON.stringify(paths),
      );
      return rows.length === paths.length ? rows : undefined;
    } catch {
      return undefined;
    }
  }

  /** Virtual views: recent, artifacts (会话产出), trash. */
  async listView(
    view: FileListView,
    limit = 200,
    since?: number,
    caller?: PacCaller,
  ): Promise<FileListResponse> {
    if (view === "trash") {
      const rows = this.db.all<{
        trash_id: string;
        original_path: string;
        name: string;
        type: string;
        size: number;
        trashed_at: string;
        trashed_ms: number;
        source: string | null;
      }>("SELECT * FROM trash ORDER BY trashed_ms DESC LIMIT ?", limit);
      let visible = rows;
      if (isBot(caller)) {
        const allowed = await Promise.all(
          rows.map((row) => this.canManageTrash(row.original_path, caller)),
        );
        visible = rows.filter((_, index) => allowed[index]);
      }
      return {
        path: ":trash",
        entries: visible.map((row) => {
          const source = parseJson<FileSource>(row.source);
          return {
            path: row.original_path,
            name: row.name,
            type: row.type === "dir" ? "dir" : row.type === "symlink" ? "symlink" : "file",
            size: row.size,
            mtime: row.trashed_at,
            trashId: row.trash_id,
            originalPath: row.original_path,
            purgeAt: new Date(row.trashed_ms + TRASH_KEEP_MS).toISOString(),
            ...(source ? { source } : {}),
            ...(mimeFor(row.name) ? { mime: mimeFor(row.name)! } : {}),
          };
        }),
      };
    }
    if (view === "artifacts") {
      const entries: FileEntry[] = [];
      for (const artifact of this.artifacts({
        limit,
        latestPerPath: true,
        ...(since === undefined ? {} : { since }),
      })) {
        try {
          entries.push({ ...(await this.entry(artifact.path)), artifact });
        } catch {
          // gone from disk: the card can still open its version, the view skips it
        }
      }
      return { path: ":artifacts", entries };
    }
    const rows = this.db.all<{ path: string }>(
      "SELECT path FROM recent ORDER BY at_ms DESC LIMIT ?",
      limit,
    );
    const entries: FileEntry[] = [];
    for (const row of rows) {
      try {
        entries.push(await this.entry(row.path));
      } catch {
        // moved or deleted outside the file service
      }
    }
    return { path: ":recent", entries };
  }

  /** Verify the exact archive, never the live file or a newer version. */
  async verifyVersion(versionId: string): Promise<boolean> {
    const row = this.db.get<{ size: number; sha256: string | null }>(
      "SELECT size,sha256 FROM versions WHERE version_id=?",
      versionId,
    );
    if (!row?.sha256) return false;
    try {
      const path = this.versionBlob(versionId);
      const stat = await NodeFS.promises.lstat(path);
      return stat.isFile() && stat.size === row.size && (await sha256File(path)) === row.sha256;
    } catch {
      return false;
    }
  }

  async content(input: {
    path?: string | null;
    range?: string | null;
    ifRange?: string | null;
    inline?: boolean;
    versionId?: string | null;
  }): Promise<Response> {
    const { rel, abs: liveAbs } = await this.paths.resolve(input.path);
    let abs = liveAbs;
    if (input.versionId) {
      // The version id alone names the content; `path` may be stale after a move (chat cards keep the old one).
      const row = this.db.get<{ path: string }>(
        "SELECT path FROM versions WHERE version_id = ?",
        input.versionId,
      );
      if (!row) throw new PacHttpError(404, "not_found", "No such version (it may have expired).");
      abs = this.versionBlob(input.versionId);
    }
    let stat: NodeFS.Stats;
    try {
      stat = await NodeFS.promises.stat(abs);
    } catch {
      throw new PacHttpError(404, "not_found", PacHttpError.text`No such file: ${rel}`);
    }
    const name = input.versionId
      ? NodePath.posix.basename(
          this.db.get<{ path: string }>(
            "SELECT path FROM versions WHERE version_id = ?",
            input.versionId,
          )!.path,
        )
      : rel === ""
        ? "home"
        : NodePath.posix.basename(rel);
    if (stat.isDirectory() && !input.versionId) {
      return new Response(tarDirectory(abs, name), {
        status: 200,
        headers: {
          "content-type": "application/x-tar",
          "content-disposition": contentDisposition(`${name}.tar`, false),
          "cache-control": "no-store, no-transform",
          "accept-ranges": "none",
        },
      });
    }
    if (!stat.isFile())
      throw new PacHttpError(400, "not_a_file", PacHttpError.text`${rel} is not a regular file.`);
    return fileResponse(abs, name, stat, input);
  }

  async uploadStart(input: UploadStart, caller: PacCaller): Promise<UploadState> {
    if (typeof input?.path !== "string" || input.path.trim() === "") {
      throw new PacHttpError(400, "invalid_argument", "path is required.");
    }
    if (!Number.isSafeInteger(input.size) || input.size < 0) {
      throw new PacHttpError(400, "invalid_argument", "size must be a non-negative integer.");
    }
    const sha = typeof input.sha256 === "string" ? input.sha256.toLowerCase() : "";
    if (!SHA256_HEX.test(sha))
      throw new PacHttpError(400, "invalid_argument", "sha256 must be 64 hex characters.");
    const { rel } = await this.paths.resolve(input.path);
    if (rel === "")
      throw new PacHttpError(400, "invalid_argument", "Cannot upload onto the home folder.");
    requireDiskSpace(this.uploadsDir, input.size);
    const uploadId = randomId(16);
    const now = this.now();
    await NodeFS.promises.writeFile(this.partPath(uploadId), new Uint8Array(0));
    this.uploadHashes.set(uploadId, { hash: NodeCrypto.createHash("sha256"), bytes: 0 });
    this.db.run(
      "INSERT INTO uploads (upload_id, path, size, sha256, source, created_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
      uploadId,
      rel,
      input.size,
      sha,
      JSON.stringify(this.sourceFor(caller, "你上传")),
      now,
      now,
    );
    return { uploadId, path: rel, size: input.size, received: 0 };
  }

  private partPath(uploadId: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(uploadId))
      throw new PacHttpError(404, "not_found", "No such upload.");
    return NodePath.join(this.uploadsDir, `${uploadId}.part`);
  }

  private uploadRow(uploadId: string) {
    const row = this.db.get<{
      upload_id: string;
      path: string;
      size: number;
      sha256: string;
      source: string | null;
    }>("SELECT * FROM uploads WHERE upload_id = ?", uploadId);
    if (!row)
      throw new PacHttpError(
        404,
        "not_found",
        "No such upload (finished, expired or never started).",
      );
    return row;
  }

  async uploadState(uploadId: string): Promise<UploadState> {
    const row = this.uploadRow(uploadId);
    const received = await this.receivedBytes(uploadId);
    return { uploadId, path: row.path, size: row.size, received };
  }

  private async receivedBytes(uploadId: string): Promise<number> {
    try {
      return (await NodeFS.promises.stat(this.partPath(uploadId))).size;
    } catch {
      return 0;
    }
  }

  /** Appends the body at `offset`, which must equal the bytes received so far. */
  uploadChunk(
    uploadId: string,
    offset: number,
    body: ReadableStream<Uint8Array> | null,
  ): Promise<UploadState> {
    return this.uploadLocks.run(uploadId, async () => {
      const row = this.uploadRow(uploadId);
      const part = this.partPath(uploadId);
      const received = await this.receivedBytes(uploadId);
      if (!Number.isSafeInteger(offset) || offset !== received) {
        throw new PacHttpError(
          409,
          "offset_mismatch",
          PacHttpError.text`Expected offset ${received}.`,
          {
            received,
          },
        );
      }
      const handle = await NodeFS.promises.open(part, "r+");
      let position = offset;
      let failure: unknown;
      const running = this.uploadHashes.get(uploadId);
      if (running && running.bytes !== offset) this.uploadHashes.delete(uploadId);
      try {
        await handle.truncate(offset);
        if (body) {
          const reader = body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value || value.byteLength === 0) continue;
              if (position + value.byteLength > row.size) {
                throw new PacHttpError(
                  413,
                  "too_large",
                  PacHttpError.text`Upload would exceed the declared size ${row.size}.`,
                  {
                    received: position,
                  },
                );
              }
              const release = claimDiskSpace(this.uploadsDir, value.byteLength);
              try {
                let written = 0;
                while (written < value.byteLength) {
                  const result = await handle.write(
                    value,
                    written,
                    value.byteLength - written,
                    position,
                  );
                  written += result.bytesWritten;
                  position += result.bytesWritten;
                }
              } finally {
                release();
              }
              const running = this.uploadHashes.get(uploadId);
              if (running && running.bytes === position - value.byteLength) {
                running.hash.update(value);
                running.bytes = position;
              } else if (running) {
                this.uploadHashes.delete(uploadId);
              }
            }
          } finally {
            reader.releaseLock();
          }
        }
      } catch (error) {
        failure = error;
      } finally {
        await handle.close();
      }
      this.db.run("UPDATE uploads SET updated_ms = ? WHERE upload_id = ?", this.now(), uploadId);
      if (failure instanceof PacHttpError) {
        if (failure.code === "too_large") await NodeFS.promises.truncate(part, position);
        throw failure;
      }
      // A dropped connection keeps what was written; the client resumes from `received`.
      const state = {
        uploadId,
        path: row.path,
        size: row.size,
        received: await this.receivedBytes(uploadId),
      };
      if (failure) {
        throw new PacHttpError(
          400,
          "upload_interrupted",
          "The chunk was cut off; resume from received.",
          state,
        );
      }
      return state;
    });
  }

  uploadCommit(
    uploadId: string,
    input: UploadCommit,
    caller: PacCaller,
  ): Promise<FileEntry & { skipped?: boolean }> {
    return this.uploadLocks.run(uploadId, async () => {
      const row = this.uploadRow(uploadId);
      const part = this.partPath(uploadId);
      const received = await this.receivedBytes(uploadId);
      if (received !== row.size) {
        throw new PacHttpError(
          409,
          "incomplete",
          PacHttpError.text`Received ${received} of ${row.size} bytes.`,
          {
            received,
          },
        );
      }
      const running = this.uploadHashes.get(uploadId);
      this.uploadHashes.delete(uploadId);
      const digest =
        running && running.bytes === row.size ? running.hash.digest("hex") : await sha256File(part);
      if (digest !== row.sha256) {
        await this.dropUpload(uploadId);
        throw new PacHttpError(
          422,
          "sha_mismatch",
          "The uploaded bytes do not match sha256; upload again.",
          {
            expected: row.sha256,
            actual: digest,
          },
        );
      }
      const policy = input?.onConflict ?? "fail";
      if (!["keep-both", "replace", "skip", "fail"].includes(policy)) {
        throw new PacHttpError(
          400,
          "invalid_argument",
          "onConflict must be keep-both, replace, skip or fail.",
        );
      }
      let { rel, abs } = await this.paths.resolve(row.path);
      const directory = NodePath.dirname(abs);
      await NodeFS.promises.mkdir(directory, { recursive: true });
      // mkdir may have followed a symlink; check the real location again.
      await this.paths.resolve(rel);
      let existing: NodeFS.Stats | undefined;
      try {
        existing = await NodeFS.promises.lstat(abs);
      } catch {
        existing = undefined;
      }
      if (existing) {
        if (policy === "fail") {
          throw new PacHttpError(409, "conflict", PacHttpError.text`${rel} already exists.`, {
            existing: this.toEntry(rel, existing),
            options: ["keep-both", "replace", "skip"],
          });
        }
        if (policy === "skip") {
          await this.dropUpload(uploadId);
          return { ...this.toEntry(rel, existing), skipped: true };
        }
        if (policy === "keep-both") {
          const name = await availableName(directory, NodePath.basename(abs));
          rel = NodePath.posix.join(NodePath.posix.dirname(rel), name).replace(/^\.\//, "");
          abs = NodePath.join(directory, name);
        } else {
          if (existing.isDirectory()) {
            throw new PacHttpError(
              409,
              "conflict",
              PacHttpError.text`${rel} is a folder; it cannot be replaced by a file.`,
            );
          }
          if (existing.isFile()) await this.saveVersion(rel, this.sourceOf(rel), "before-replace");
        }
      }
      await placeFile(part, abs);
      this.db.run("DELETE FROM uploads WHERE upload_id = ?", uploadId);
      const source = parseJson<FileSource>(row.source) ?? this.sourceFor(caller, "你上传");
      this.setSource(rel, { ...source, at: nowIso() });
      this.changed(rel);
      return this.entry(rel, abs);
    });
  }

  private async dropUpload(uploadId: string) {
    this.uploadHashes.delete(uploadId);
    this.db.run("DELETE FROM uploads WHERE upload_id = ?", uploadId);
    await NodeFS.promises.rm(this.partPath(uploadId), { force: true });
  }

  versionBlob(versionId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(versionId))
      throw new PacHttpError(404, "not_found", "No such version.");
    return NodePath.join(this.versionsDir, versionId);
  }

  /**
   * Copies the current content of a file into the version store. With
   * `dedupe`, an identical newest version is reused instead of a new copy.
   * Files inside a code repository are versioned by Git and workspace checkpoints
   * (5.6), so `skipRepos` leaves them out.
   */
  async saveVersion(
    rel: string,
    source?: FileSource,
    reason = "before-write",
    options: { dedupe?: boolean; skipRepos?: boolean } = {},
  ): Promise<FileVersion | undefined> {
    const abs = this.paths.absolute(rel);
    if (options.skipRepos && (await insideGitRepo(abs, this.paths.home))) return undefined;
    // A concurrent writer can replace the source while its digest is queued behind another
    // delivery. Retry once. Never publish a version whose bytes belong to a different digest.
    for (let attempt = 0; ; attempt++) {
      const stat = await NodeFS.promises.stat(abs).catch(() => undefined);
      if (!stat?.isFile()) return undefined;
      const digest = await sha256File(abs);
      try {
        return await this.versionLocks.run(digest, () =>
          this.storeVersion(rel, stat, digest, source, reason, options.dedupe),
        );
      } catch (error) {
        if (attempt || !(error instanceof PacHttpError && error.code === "file_changed"))
          throw error;
      }
    }
  }

  /** Verify every name for the inode belongs to our archives. Bound the work per delivery. */
  private async reusableVersion(
    id: string,
    stat: NodeFS.Stats,
    digest: string,
    use: "existing" | "link",
  ) {
    const blob = this.versionBlob(id);
    const previous = await NodeFS.promises.lstat(blob).catch(() => undefined);
    if (
      !previous?.isFile() ||
      previous.nlink + (use === "link" ? 1 : 0) > MAX_VERSION_LINKS ||
      previous.mode !== stat.mode ||
      previous.uid !== stat.uid ||
      previous.gid !== stat.gid ||
      (previous.dev === stat.dev && previous.ino === stat.ino)
    )
      return undefined;
    if (previous.nlink > 1) {
      // Each group was appended to the latest matching version. A repeat delivery can
      // point into an older, full group, outside the latest MAX_VERSION_LINKS rows.
      let names = 1;
      for (const newer of [false, true]) {
        if (names === previous.nlink) break;
        const peers = this.db.all<{ version_id: string }>(
          `SELECT version_id FROM versions WHERE sha256 = ? AND size = ?
           AND rowid ${newer ? ">" : "<"} (SELECT rowid FROM versions WHERE version_id = ?)
           ORDER BY rowid ${newer ? "ASC" : "DESC"} LIMIT ?`,
          digest,
          stat.size,
          id,
          previous.nlink - names,
        );
        for (let i = 0; i < peers.length; i += 16) {
          const entries = await Promise.all(
            peers
              .slice(i, i + 16)
              .map((peer) =>
                NodeFS.promises.lstat(this.versionBlob(peer.version_id)).catch(() => undefined),
              ),
          );
          for (const entry of entries) {
            if (entry?.isFile() && entry.dev === previous.dev && entry.ino === previous.ino)
              names++;
          }
        }
      }
      if (names !== previous.nlink) return undefined;
    }
    return (await this.verifyVersion(id)) ? previous : undefined;
  }

  /** Link only verified archive entries. Editable originals and restores always have their own inode. */
  private async linkVersion(target: string, stat: NodeFS.Stats, digest: string) {
    const prior = this.db.get<{ version_id: string }>(
      "SELECT version_id FROM versions WHERE sha256 = ? AND size = ? ORDER BY rowid DESC LIMIT 1",
      digest,
      stat.size,
    );
    if (!prior) return false;
    const previous = await this.reusableVersion(prior.version_id, stat, digest, "link");
    if (!previous) return false;
    try {
      await NodeFS.promises.link(this.versionBlob(prior.version_id), target);
    } catch (error) {
      if (isErrno(error, "EEXIST")) throw error;
      return false;
    }
    // Pruning or an external replacement may have raced verification.
    const linked = await NodeFS.promises.lstat(target).catch(() => undefined);
    if (
      linked?.isFile() &&
      linked.dev === previous.dev &&
      linked.ino === previous.ino &&
      linked.nlink === previous.nlink + 1 &&
      linked.size === stat.size &&
      linked.mtimeMs === previous.mtimeMs &&
      linked.mode === stat.mode
    )
      return true;
    await NodeFS.promises.unlink(target);
    return false;
  }

  private async storeVersion(
    rel: string,
    stat: NodeFS.Stats,
    digest: string,
    source: FileSource | undefined,
    reason: string,
    dedupe?: boolean,
  ): Promise<FileVersion> {
    const checkSource = async () => {
      const now = await NodeFS.promises.stat(this.paths.absolute(rel)).catch(() => undefined);
      if (
        !now?.isFile() ||
        now.dev !== stat.dev ||
        now.ino !== stat.ino ||
        now.size !== stat.size ||
        now.ctimeMs !== stat.ctimeMs ||
        now.mtimeMs !== stat.mtimeMs
      )
        throw new PacHttpError(409, "file_changed", "File changed while saving its version.");
    };
    if (dedupe) {
      const latest = this.db.get<{
        version_id: string;
        at: string;
        size: number;
        source: string | null;
        sha256: string | null;
        reason: string | null;
      }>(
        "SELECT version_id, at, size, source, sha256, reason FROM versions WHERE path = ? ORDER BY at_ms DESC, rowid DESC LIMIT 1",
        rel,
      );
      if (
        latest &&
        latest.sha256 === digest &&
        (await this.reusableVersion(latest.version_id, stat, digest, "existing"))
      ) {
        await checkSource();
        return this.versionFromRow(latest);
      }
    }
    const versionId = randomId(12);
    const target = this.versionBlob(versionId);
    const delivery = reason === "artifact" || reason === "turn";
    const linked = await withDiskSpace(
      this.versionsDir,
      0,
      () => this.linkVersion(target, stat, digest),
      delivery,
    );
    if (!linked)
      await withDiskSpace(
        this.versionsDir,
        stat.size,
        () =>
          NodeFS.promises.copyFile(
            this.paths.absolute(rel),
            target,
            NodeFS.constants.COPYFILE_FICLONE | NodeFS.constants.COPYFILE_EXCL,
          ),
        delivery,
      );
    const atMs = this.now();
    const at = new Date(atMs).toISOString();
    try {
      await checkSource();
      this.db.run(
        "INSERT INTO versions (version_id, path, at, at_ms, size, source, sha256, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        versionId,
        rel,
        at,
        atMs,
        stat.size,
        source ? JSON.stringify(source) : null,
        digest,
        reason,
      );
    } catch (error) {
      await NodeFS.promises.unlink(target).catch(() => undefined);
      throw error;
    }
    await this.pruneVersions(rel);
    return {
      versionId,
      at,
      size: stat.size,
      sha256: digest,
      reason,
      ...(source ? { source } : {}),
    };
  }

  private versionFromRow(row: {
    version_id: string;
    at: string;
    size: number;
    source: string | null;
    sha256: string | null;
    reason: string | null;
  }): FileVersion {
    const source = parseJson<FileSource>(row.source);
    return {
      versionId: row.version_id,
      at: row.at,
      size: row.size,
      ...(source ? { source } : {}),
      ...(row.sha256 ? { sha256: row.sha256 } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
    };
  }

  versions(rel: string): FileVersion[] {
    return this.db
      .all<{
        version_id: string;
        at: string;
        size: number;
        source: string | null;
        sha256: string | null;
        reason: string | null;
      }>(
        "SELECT version_id, at, size, source, sha256, reason FROM versions WHERE path = ? ORDER BY at_ms DESC, rowid DESC",
        rel,
      )
      .map((row) => this.versionFromRow(row));
  }

  async pruneVersions(rel?: string) {
    const cutoff = this.now() - VERSION_KEEP_MS;
    const paths =
      rel === undefined
        ? this.db.all<{ path: string }>("SELECT DISTINCT path FROM versions").map((row) => row.path)
        : [rel];
    for (const path of paths) {
      const rows = this.db.all<{ version_id: string; at_ms: number }>(
        "SELECT version_id, at_ms FROM versions WHERE path = ? ORDER BY at_ms DESC, rowid DESC",
        path,
      );
      // Versions a chat card points at (会话产出) survive the count limit, not the 30 days.
      const pinned = new Set(
        this.db
          .all<{ version_id: string }>(
            "SELECT version_id FROM artifacts WHERE path = ? AND version_id IS NOT NULL",
            path,
          )
          .map((row) => row.version_id),
      );
      let kept = 0;
      const drop = rows.filter((row) => {
        if (row.at_ms < cutoff) return true;
        if (pinned.has(row.version_id)) return false;
        kept++;
        return kept > VERSION_KEEP_COUNT;
      });
      for (const row of drop) {
        this.db.run("DELETE FROM versions WHERE version_id = ?", row.version_id);
        await NodeFS.promises.rm(NodePath.join(this.versionsDir, row.version_id), { force: true });
      }
    }
  }

  async restoreVersion(path: string, versionId: string, caller: PacCaller): Promise<FileEntry> {
    const { rel, abs } = await this.resolveForCaller(path, caller, "write");
    const row = this.db.get<{ path: string; sha256: string | null; size: number }>(
      "SELECT path, sha256, size FROM versions WHERE version_id = ?",
      versionId,
    );
    if (!row || row.path !== rel)
      throw new PacHttpError(404, "not_found", "No such version for this file.");
    const blob = this.versionBlob(versionId);
    const stored = await NodeFS.promises.lstat(blob).catch(() => undefined);
    if (!stored?.isFile()) throw new PacHttpError(404, "not_found", "The version content is gone.");
    // Stage an independent copy before the new history entry can prune the one being restored.
    const parent = NodePath.dirname(abs);
    await NodeFS.promises.mkdir(parent, { recursive: true });
    const temp = NodePath.join(parent, `.pac-restore-${randomId(6)}`);
    await withDiskSpace(
      parent,
      stored.size,
      () =>
        NodeFS.promises.copyFile(
          blob,
          temp,
          NodeFS.constants.COPYFILE_FICLONE | NodeFS.constants.COPYFILE_EXCL,
        ),
      true,
    );
    try {
      if (stored.size !== row.size || (row.sha256 && (await sha256File(temp)) !== row.sha256))
        throw new PacHttpError(409, "version_corrupt", "The archived version failed verification.");
      await this.saveVersion(rel, this.sourceOf(rel), "before-restore", { dedupe: true });
      await NodeFS.promises.rename(temp, abs);
    } catch (error) {
      await NodeFS.promises.unlink(temp).catch(() => undefined);
      throw error;
    }
    this.setSource(rel, this.sourceFor(caller, "你恢复的版本"));
    this.changed(rel);
    return this.entry(rel, abs);
  }

  async trash(path: string, caller: PacCaller): Promise<{ trashId: string; entry: FileEntry }> {
    const { rel, abs } = await this.resolveForCaller(path, caller, "write");
    if (rel === "")
      throw new PacHttpError(400, "invalid_argument", "Cannot trash the home folder.");
    const entry = await this.entry(rel, abs);
    const trashId = randomId(12);
    const holder = NodePath.join(this.trashDir, trashId);
    await NodeFS.promises.mkdir(holder, { recursive: true });
    await moveAcross(abs, NodePath.join(holder, entry.name));
    const atMs = this.now();
    this.db.run(
      "INSERT INTO trash (trash_id, original_path, name, type, size, trashed_at, trashed_ms, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      trashId,
      rel,
      entry.name,
      entry.type,
      entry.size,
      new Date(atMs).toISOString(),
      atMs,
      JSON.stringify(this.sourceFor(caller)),
    );
    this.db.run(
      "DELETE FROM recent WHERE path = ? OR path LIKE ? ESCAPE '\\'",
      rel,
      `${escapeLike(rel)}/%`,
    );
    this.changed(rel);
    return { trashId, entry };
  }

  restoreTrash(trashId: string, caller: PacCaller): Promise<FileEntry> {
    return this.trashLocks.run(trashId, () => this.restoreTrashItem(trashId, caller));
  }

  private async restoreTrashItem(trashId: string, caller: PacCaller): Promise<FileEntry> {
    const row = this.db.get<{ trash_id: string; original_path: string; name: string }>(
      "SELECT trash_id, original_path, name FROM trash WHERE trash_id = ?",
      trashId,
    );
    if (!row) throw new PacHttpError(404, "not_found", "No such item in the trash.");
    let { rel, abs } = await this.resolveForCaller(row.original_path, caller, "write");
    const held = NodePath.join(this.trashDir, row.trash_id, row.name);
    if (!(await exists(held))) {
      this.db.run("DELETE FROM trash WHERE trash_id = ?", trashId);
      throw new PacHttpError(404, "not_found", "The trashed content is gone.");
    }
    const directory = NodePath.dirname(abs);
    await NodeFS.promises.mkdir(directory, { recursive: true });
    if (await exists(abs)) {
      const name = await availableName(directory, NodePath.basename(abs));
      rel = NodePath.posix.join(NodePath.posix.dirname(rel), name).replace(/^\.\//, "");
      abs = NodePath.join(directory, name);
    }
    await this.resolveForCaller(rel, caller, "write");
    await moveAcross(held, abs);
    await NodeFS.promises.rm(NodePath.join(this.trashDir, row.trash_id), {
      recursive: true,
      force: true,
    });
    this.db.run("DELETE FROM trash WHERE trash_id = ?", trashId);
    // Only preserve path metadata when restored to its original path (if renamed to avoid a collision,
    // a newer file now owns row.original_path and must keep its own tags/versions).
    this.touchRecent(rel);
    this.changed(rel);
    return this.entry(rel, abs);
  }

  /** Deletes one trashed item for good. */
  purgeTrashItem(trashId: string, caller?: PacCaller): Promise<void> {
    return this.trashLocks.run(trashId, async () => {
      if (!(await this.purgeOne(trashId, caller)))
        throw new PacHttpError(404, "not_found", "No such item in the trash.");
    });
  }

  private async purgeOne(id: string, caller?: PacCaller, bulk = false) {
    const row = this.db.get<{ original_path: string }>(
      "SELECT original_path FROM trash WHERE trash_id = ?",
      id,
    );
    if (!row) return false;
    if (!(await this.canManageTrash(row.original_path, caller))) {
      if (bulk) return false;
      throw new PacHttpError(403, "forbidden", "Bot cannot purge this item.");
    }
    await NodeFS.promises.rm(NodePath.join(this.trashDir, id), { recursive: true, force: true });
    this.db.run("DELETE FROM trash WHERE trash_id = ?", id);
    return true;
  }

  /** Purges items older than 30 days (or everything with `all`). */
  async purgeTrash(all = false, caller?: PacCaller): Promise<number> {
    const cutoff = all ? Number.MAX_SAFE_INTEGER : this.now() - TRASH_KEEP_MS;
    const rows = this.db.all<{ trash_id: string }>(
      "SELECT trash_id FROM trash WHERE trashed_ms < ?",
      cutoff,
    );
    let removed = 0;
    for (const { trash_id: id } of rows) {
      if (await this.trashLocks.run(id, () => this.purgeOne(id, caller, true))) removed++;
    }
    return removed;
  }

  /** A trash ID remains stable even when an open file in a trashed folder is still being written. */
  async scanTrash() {
    const items: { id: string; scan: TreeScan }[] = [];
    const rows = this.db.all<{ trash_id: string }>("SELECT trash_id FROM trash");
    for (const { trash_id: id } of rows) {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
      const scan = await scanTree({
        root: this.dataDir,
        path: NodePath.join(this.trashDir, id),
        trash: true,
      });
      if (scan) items.push({ id, scan });
    }
    return items;
  }

  removeScannedTrash({ id, scan }: { id: string; scan: TreeScan }): Promise<Removal> {
    return this.trashLocks.run(id, async () => {
      if (
        scan.path !== NodePath.join(this.trashDir, id) ||
        !this.db.get("SELECT trash_id FROM trash WHERE trash_id = ?", id)
      )
        return { freed: 0, skipped: true };
      const result = await removeTree(scan);
      if (!result.error && !result.skipped) this.db.run("DELETE FROM trash WHERE trash_id = ?", id);
      return result;
    });
  }

  private staleUploads(cutoff: number) {
    return this.db
      .all<{ upload_id: string; updated_ms: number }>(
        "SELECT upload_id, updated_ms FROM uploads WHERE updated_ms < ?",
        cutoff,
      )
      .filter(({ upload_id }) => !this.uploadLocks.isBusy(upload_id));
  }

  async idleUploads(staleMs: number) {
    const entries = [];
    for (const row of this.staleUploads(this.now() - staleMs)) {
      const bytes = await this.receivedBytes(row.upload_id);
      entries.push({ id: row.upload_id, updated: row.updated_ms, bytes });
    }
    return entries;
  }

  async staleUploadBytes(staleMs: number): Promise<number> {
    const rows = await this.idleUploads(staleMs);
    return rows.reduce((total, row) => total + row.bytes, 0);
  }

  /** Never wait for an active transfer and then erase what it just wrote. */
  async removeIdleUpload(item: { id: string; updated: number; bytes: number }, staleMs: number) {
    const { id, updated, bytes } = item;
    if (this.uploadLocks.isBusy(id)) return false;
    return this.uploadLocks.run(id, async () => {
      const row = this.db.get<{ updated_ms: number }>(
        "SELECT updated_ms FROM uploads WHERE upload_id = ?",
        id,
      );
      if (!row || row.updated_ms !== updated || row.updated_ms >= this.now() - staleMs)
        return false;
      if ((await this.receivedBytes(id)) !== bytes) return false;
      await NodeFS.promises.unlink(this.partPath(id)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" || bytes > 0) throw error;
      });
      this.uploadHashes.delete(id);
      this.db.run("DELETE FROM uploads WHERE upload_id = ?", id);
      return true;
    });
  }

  async purgeUploads(staleMs = UPLOAD_STALE_MS): Promise<number> {
    let removed = 0;
    for (const item of await this.idleUploads(staleMs)) {
      if (await this.removeIdleUpload(item, staleMs)) removed++;
    }
    return removed;
  }

  clearableVersions() {
    return this.db.all<{ version_id: string; size: number }>(
      `SELECT version_id, size ${CLEARABLE_VERSIONS}`,
      this.now() - VERSION_KEEP_MS,
    );
  }

  /** Recheck the artifact pin even when a version was eligible in the preview. */
  async removeVersion(id: string): Promise<number | undefined> {
    const blob = this.versionBlob(id);
    const stat = await NodeFS.promises.lstat(blob).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (
      !stat?.isFile() ||
      !this.db.get(
        `SELECT version_id ${CLEARABLE_VERSIONS} AND version_id = ?`,
        this.now() - VERSION_KEEP_MS,
        id,
      )
    )
      return undefined;
    await NodeFS.promises.unlink(blob);
    this.db.run("DELETE FROM versions WHERE version_id = ?", id);
    return stat.nlink === 1 ? stat.size : 0;
  }

  async housekeeping() {
    await this.purgeUploads();
    await this.purgeTrash();
    await this.pruneVersions();
    // Keep first-run full-text search available early. Later passes reuse file stats
    // from this sweep while retaining each index's own exclusions and traversal budget.
    if (!this.index.ready) {
      await this.index.crawl().catch(() => 0);
      await this.everythingIndex.crawl().catch(() => 0);
      return;
    }
    const fresh = await this.everythingIndex.crawlMetadata().catch(() => undefined);
    await this.index.crawl(undefined, fresh).catch(() => 0);
  }

  async op(
    op: FileOp | FileOpExtra,
    caller: PacCaller,
  ): Promise<{ ok: true; entry?: FileEntry; trashId?: string; count?: number }> {
    switch (op?.op) {
      case "purge":
        await this.purgeTrashItem(op.trashId, caller);
        return { ok: true };
      case "emptyTrash":
        return { ok: true, count: await this.purgeTrash(true, caller) };
      case "import": {
        const { importArchive } = await import("./usage.ts");
        return { ok: true, entry: await importArchive(this, op.archive, op.to, caller) };
      }
      case "mkdir": {
        const { rel, abs } = await this.paths.resolve(op.path);
        try {
          if (rel !== "") await NodeFS.promises.mkdir(NodePath.dirname(abs), { recursive: true });
          await NodeFS.promises.mkdir(abs);
        } catch (error) {
          if (!isErrno(error, "EEXIST")) throw error;
          if (op.exclusive || !(await NodeFS.promises.lstat(abs)).isDirectory())
            throw new PacHttpError(409, "conflict", PacHttpError.text`${rel} already exists.`);
          return { ok: true, entry: await this.entry(rel, abs) };
        }
        await this.paths.resolve(rel);
        this.setSource(rel, this.sourceFor(caller));
        this.changed(rel);
        return { ok: true, entry: await this.entry(rel, abs) };
      }
      case "rename": {
        if (
          typeof op.name !== "string" ||
          op.name === "" ||
          op.name.includes("/") ||
          op.name.includes("\\") ||
          op.name.includes("\0") ||
          op.name === "." ||
          op.name === ".."
        ) {
          throw new PacHttpError(400, "invalid_argument", "name must be a plain file name.");
        }
        const from = await this.paths.resolve(op.path);
        if (from.rel === "")
          throw new PacHttpError(400, "invalid_argument", "Cannot rename the home folder.");
        const parent = NodePath.posix.dirname(from.rel);
        const toRel = parent === "." ? op.name : `${parent}/${op.name}`;
        return {
          ok: true,
          entry: await this.moveLocks.run(toRel, () => this.moveInternal(from.rel, toRel, caller)),
        };
      }
      case "move": {
        const from = await this.paths.resolve(op.from);
        const to = await this.destination(from.rel, op.to, op.intoDirectory);
        return {
          ok: true,
          entry: await this.moveLocks.run(to, () =>
            this.moveInternal(from.rel, to, caller, op.intoDirectory),
          ),
        };
      }
      case "copy": {
        const from = await this.paths.resolve(op.from);
        const toRel = await this.destination(from.rel, op.to);
        const to = await this.paths.resolve(toRel);
        if (await exists(to.abs))
          throw new PacHttpError(409, "conflict", PacHttpError.text`${to.rel} already exists.`);
        if (isInside(from.rel, to.rel))
          throw new PacHttpError(400, "invalid_argument", "Cannot copy a folder into itself.");
        await this.entry(from.rel, from.abs);
        await NodeFS.promises.mkdir(NodePath.dirname(to.abs), { recursive: true });
        await NodeFS.promises.cp(from.abs, to.abs, {
          recursive: true,
          errorOnExist: true,
          force: false,
          verbatimSymlinks: true,
        });
        this.copyPathMetadataAndIndex(from.rel, to.rel);
        this.setSource(to.rel, this.sourceFor(caller));
        return { ok: true, entry: await this.entry(to.rel, to.abs) };
      }
      case "trash": {
        const { trashId, entry } = await this.trash(op.path, caller);
        return { ok: true, entry, trashId };
      }
      case "restore":
        return { ok: true, entry: await this.restoreTrash(op.trashId, caller) };
      case "restoreVersion":
        return { ok: true, entry: await this.restoreVersion(op.path, op.versionId, caller) };
      case "tag": {
        const { rel, abs } = await this.paths.resolve(op.path);
        if (!Array.isArray(op.tags) || op.tags.some((tag) => typeof tag !== "string")) {
          throw new PacHttpError(400, "invalid_argument", "tags must be an array of strings.");
        }
        await this.entry(rel, abs);
        const tags = [...new Set(op.tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0))];
        if (tags.length === 0) this.db.run("DELETE FROM tags WHERE path = ?", rel);
        else
          this.db.run(
            "INSERT OR REPLACE INTO tags (path, tags) VALUES (?, ?)",
            rel,
            JSON.stringify(tags),
          );
        this.changes.changed(rel);
        return { ok: true, entry: await this.entry(rel, abs) };
      }
      default:
        throw new PacHttpError(400, "invalid_argument", "Unknown file operation.");
    }
  }

  /** `to` names the destination; an existing folder means "into that folder". */
  private async destination(fromRel: string, to: string, intoDirectory = false): Promise<string> {
    const target = await this.paths.resolve(to);
    try {
      const stat = await NodeFS.promises.stat(target.abs);
      if (stat.isDirectory()) {
        const name = NodePath.posix.basename(fromRel);
        return target.rel === "" ? name : `${target.rel}/${name}`;
      }
    } catch {
      // does not exist: it is the new name
    }
    if (intoDirectory)
      throw new PacHttpError(404, "not_found", "The destination folder is no longer available.");
    return target.rel;
  }

  private async moveInternal(
    fromRel: string,
    toRel: string,
    caller: PacCaller,
    existingParent = false,
  ): Promise<FileEntry> {
    if (fromRel === "")
      throw new PacHttpError(400, "invalid_argument", "Cannot move the home folder.");
    if (fromRel === toRel) return this.entry(fromRel);
    if (isInside(fromRel, toRel))
      throw new PacHttpError(400, "invalid_argument", "Cannot move a folder into itself.");
    const from = await this.paths.resolve(fromRel);
    const to = await this.paths.resolve(toRel);
    await this.entry(from.rel, from.abs);
    if (await exists(to.abs)) {
      // Case-only renames on case-insensitive disks see the source as the target.
      const same = await sameFile(from.abs, to.abs);
      if (!same)
        throw new PacHttpError(409, "conflict", PacHttpError.text`${to.rel} already exists.`);
    }
    if (!existingParent) await NodeFS.promises.mkdir(NodePath.dirname(to.abs), { recursive: true });
    await this.paths.resolve(to.rel);
    await moveAcross(from.abs, to.abs);
    this.movePathMetadata(from.rel, to.rel);
    this.touchRecent(to.rel);
    this.changes.changed(from.rel);
    this.changed(to.rel);
    this.index.touch(from.rel);
    void this.everythingIndex.touch(from.rel);
    void caller;
    return this.entry(to.rel, to.abs);
  }

  /** Fast path for unchanged outputs. Verify moved, restored and legacy files by content. */
  private async currentArtifact(rel: string, abs: string): Promise<FileArtifact | undefined> {
    const latest = this.db.get<{
      content_sha256: string | null;
      content_stamp: string | null;
    }>(
      "SELECT content_sha256, content_stamp FROM artifacts WHERE path = ? ORDER BY id DESC LIMIT 1",
      rel,
    );
    if (!latest) return undefined;
    const stamp = await contentStamp(abs);
    if (!stamp) return undefined;
    let digest =
      stamp.key === latest.content_stamp
        ? latest.content_sha256
        : this.artifactDigests.get(stamp.key);
    if (!digest) {
      if (
        !this.db.get(
          "SELECT 1 FROM artifacts WHERE path = ? AND content_size = ? LIMIT 1",
          rel,
          stamp.size,
        )
      )
        return undefined;
      digest = await sha256File(abs);
      if (stamp.key !== (await contentStamp(abs))?.key) return undefined;
      if (this.artifactDigests.size >= 512) this.artifactDigests.clear();
      this.artifactDigests.set(stamp.key, digest);
    }
    return this.artifacts({ path: rel, digest, limit: 1 })[0];
  }

  async meta(path: string, caller?: PacCaller): Promise<FileMeta> {
    const { rel, abs } = await this.resolveForCaller(path, caller, "read");
    const entry = await this.entry(rel, abs);
    const artifacts = this.artifacts({ path: rel, limit: 20 });
    const currentArtifact =
      entry.type === "file" && artifacts.length
        ? await this.currentArtifact(rel, abs).catch(() => undefined)
        : undefined;
    return {
      entry,
      versions: this.versions(rel),
      ...(artifacts.length > 0 ? { artifacts } : {}),
      ...(currentArtifact && { currentArtifact }),
    };
  }

  /**
   * 5.7 明确登记: the agent lists a file as an output of its task. The current
   * content is kept as a version so the chat card can open it later even if
   * the file changes.
   */
  async registerArtifact(
    path: string,
    input: ArtifactDetails & { runId?: string },
    caller: PacCaller,
  ): Promise<FileEntry & { artifact: FileArtifact }> {
    const { rel, abs } = await this.resolveForCaller(path, caller, "write");
    const entry = await this.entry(rel, abs);
    if (entry.type !== "file")
      throw new PacHttpError(400, "not_a_file", PacHttpError.text`${rel} is not a file.`);
    const source =
      caller.kind === "user" ? sourceForCaller(caller, input.title) : this.sourceFor(caller);
    if (input.runId) source.runId = input.runId;
    const artifact = await this.registerArtifactInternal(rel, input, source, false);
    this.setSource(rel, source);
    this.changed(rel);
    return { ...entry, source, artifact };
  }

  /** Records an output row (and a deduplicated snapshot unless `versionId` is given). */
  async registerArtifactInternal(
    rel: string,
    input: ArtifactDetails,
    source: FileSource,
    auto: boolean,
    versionId?: string,
  ): Promise<FileArtifact> {
    const abs = this.paths.absolute(rel);
    const stamp = versionId ? undefined : (await contentStamp(abs))?.key;
    // Do not hash a large deliverable a second time at the end of the same turn.
    if (auto && stamp && source.threadId) {
      const registered = this.db.get<{ version_id: string }>(
        `SELECT a.version_id FROM artifacts a JOIN versions v ON a.version_id = v.version_id
           WHERE a.path = ? AND a.content_stamp = ? AND a.thread_id = ? AND a.bot_id IS ?
           AND a.auto = 0 ORDER BY a.id DESC LIMIT 1`,
        rel,
        stamp,
        source.threadId,
        source.botId ?? null,
      );
      if (registered && (await exists(this.versionBlob(registered.version_id))))
        versionId = registered.version_id;
    }
    const snapshot = versionId
      ? this.db.get<{ versionId: string; sha256: string | null; size: number }>(
          "SELECT version_id AS versionId, sha256, size FROM versions WHERE version_id = ? AND path = ?",
          versionId,
          rel,
        )
      : await this.saveVersion(rel, source, auto ? "turn" : "artifact", { dedupe: true });
    const version = snapshot?.versionId;
    const title = input.title?.trim() || NodePath.posix.basename(rel);
    const purpose = input.purpose?.trim() || undefined;
    const stable = stamp && stamp === (await contentStamp(abs))?.key ? stamp : null;
    // A tool call and the end-of-turn observer often report the same bytes.
    // Preserve the agent's explanation and add the verified run and model.
    if (auto && version && source.threadId) {
      const latest = this.artifacts({ path: rel, limit: 1 })[0];
      if (
        latest &&
        !latest.auto &&
        latest.versionId === version &&
        latest.threadId === source.threadId &&
        latest.botId === source.botId &&
        (!latest.source?.runId || latest.source.runId === source.runId)
      ) {
        const enriched = { ...latest.source, ...source };
        this.db.run(
          `UPDATE artifacts SET source = ?, purpose = COALESCE(purpose, ?),
           project_id = COALESCE(project_id, ?), project_title = COALESCE(project_title, ?) WHERE id = ?`,
          JSON.stringify(enriched),
          purpose ?? null,
          input.projectId ?? null,
          input.projectTitle ?? null,
          latest.id,
        );
        this.changes.emit("", []);
        return this.artifacts({ path: rel, limit: 1 })[0]!;
      }
    }
    const description =
      input.description?.trim() ||
      (version ? await documentHeading(rel, this.versionBlob(version)) : undefined);
    const atMs = this.now();
    const at = new Date(atMs).toISOString();
    const result = this.db.run(
      `INSERT INTO artifacts (path, title, description, thread_id, bot_id, at, at_ms, version_id, auto, source,
        purpose, project_id, project_title, content_sha256, content_size, content_stamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rel,
      title,
      description ?? null,
      source.threadId ?? null,
      source.botId ?? null,
      at,
      atMs,
      version ?? null,
      auto ? 1 : 0,
      JSON.stringify(source),
      purpose ?? null,
      input.projectId ?? null,
      input.projectTitle ?? null,
      snapshot?.sha256 ?? null,
      snapshot?.size ?? null,
      stable,
    ) as unknown as { lastInsertRowid?: number | bigint };
    this.changes.emit("", []);
    return {
      id: Number(result.lastInsertRowid ?? 0),
      path: rel,
      title,
      ...(description && { description }),
      ...(purpose && { purpose }),
      ...(input.projectId && { projectId: input.projectId }),
      ...(input.projectTitle && { projectTitle: input.projectTitle }),
      ...(source.threadId ? { threadId: source.threadId } : {}),
      ...(source.botId ? { botId: source.botId } : {}),
      ...(version ? { versionId: version } : {}),
      auto,
      at,
      source,
      exists: true,
    };
  }

  /** Session outputs, newest first; filter by thread and/or path. */
  artifacts(
    input: {
      threadId?: string | null;
      path?: string | null;
      limit?: number;
      latestPerPath?: boolean;
      digest?: string;
      since?: number;
    } = {},
  ): FileArtifact[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (input.since !== undefined && Number.isFinite(input.since)) {
      where.push("at_ms >= ?");
      params.push(input.since);
    }
    if (input.threadId) {
      where.push("thread_id = ?");
      params.push(input.threadId);
    }
    if (input.path) {
      where.push("path = ?");
      params.push(this.paths.normalize(input.path));
    }
    if (input.digest) {
      where.push("content_sha256 = ?");
      params.push(input.digest);
      // Older runtimes appended a filename-only row after the agent registered the same version.
      where.push(`(auto = 0 OR NOT EXISTS (
        SELECT 1 FROM artifacts original WHERE original.path = artifacts.path
          AND original.version_id = artifacts.version_id AND original.auto = 0
          AND original.thread_id IS artifacts.thread_id AND original.bot_id IS artifacts.bot_id
      ))`);
    }
    const limit = Math.min(Math.max(1, input.limit ?? 200), 1000);
    const filter = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const sql = input.latestPerPath
      ? `SELECT * FROM artifacts WHERE id IN (SELECT MAX(id) FROM artifacts ${filter} GROUP BY path) ORDER BY at_ms DESC, id DESC LIMIT ?`
      : `SELECT * FROM artifacts ${filter} ORDER BY at_ms DESC, id DESC LIMIT ?`;
    const rows = this.db.all<{
      id: number;
      path: string;
      title: string | null;
      description: string | null;
      purpose: string | null;
      project_id: string | null;
      project_title: string | null;
      thread_id: string | null;
      bot_id: string | null;
      at: string;
      version_id: string | null;
      auto: number;
      source: string | null;
    }>(sql, ...params, limit);
    return rows.map((row) => {
      const source = parseJson<FileSource>(row.source);
      return {
        id: row.id,
        path: row.path,
        ...(row.title ? { title: row.title } : {}),
        ...(row.description ? { description: row.description } : {}),
        ...(row.purpose && { purpose: row.purpose }),
        ...(row.project_id && { projectId: row.project_id }),
        ...(row.project_title && { projectTitle: row.project_title }),
        ...(row.thread_id ? { threadId: row.thread_id } : {}),
        ...(row.bot_id ? { botId: row.bot_id } : {}),
        ...(row.version_id ? { versionId: row.version_id } : {}),
        auto: row.auto === 1,
        at: row.at,
        ...(source ? { source } : {}),
        exists: NodeFS.existsSync(this.paths.absolute(row.path)),
      };
    });
  }

  /** Every tag in use with how many entries carry it, most used first (the 标签 chips). */
  tagSummary(): { name: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const row of this.db.all<{ tags: string }>("SELECT tags FROM tags")) {
      for (const tag of parseJson<string[]>(row.tags) ?? [])
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts]
      .map(([name, count]) => ({ name, count }))
      .toSorted(
        (left, right) =>
          right.count - left.count || left.name.localeCompare(right.name, "zh-Hans-CN"),
      );
  }

  artifactsOf(path: string) {
    return this.artifacts({ path });
  }

  /** Native Everything-syntax instant file & folder search. */
  async everything(input: EverythingQueryRequest): Promise<EverythingQueryResponse> {
    const page = await this.everythingIndex.query(input ?? {});
    if (!page.results.length) return page;
    const started = performance.now();
    const rows = this.db.all<{ path: string; source: string | null; tags: string | null }>(
      `SELECT p.value AS path, s.source, t.tags FROM json_each(?) p
       LEFT JOIN sources s ON s.path = p.value LEFT JOIN tags t ON t.path = p.value`,
      JSON.stringify(page.results.map((item) => item.path)),
    );
    const metadata = new Map(rows.map((row) => [row.path, row]));
    for (const item of page.results) {
      const row = metadata.get(item.path);
      const source = parseJson<FileSource>(row?.source);
      const tags = parseJson<string[]>(row?.tags);
      const mime = item.type === "file" ? mimeFor(item.name) : undefined;
      if (mime) item.mime = mime;
      if (source) item.source = source;
      if (tags?.length) item.tags = tags;
    }
    page.durationMs = Math.round((page.durationMs + performance.now() - started) * 10) / 10;
    return page;
  }

  /**
   * 5.10: name / content through the FTS index (a bounded live walk while the
   * index is still being built), tags and source labels from the index db,
   * then the filters (source, tag, kind, time, folder).
   */
  async search(
    input: FileSearchRequest & { query?: unknown; limit?: unknown },
    caller?: PacCaller,
    options: { indexedOnly?: boolean } = {},
  ): Promise<{ results: FileSearchResult[] }> {
    const query = typeof input?.query === "string" ? input.query.trim() : "";
    const hasFilter = Boolean(
      input?.source || input?.tag || input?.kind || input?.since || input?.until || input?.under,
    );
    if (query.length === 0 && !hasFilter)
      throw new PacHttpError(400, "invalid_argument", "query or a filter is required.");
    const limit = Math.min(Math.max(1, typeof input.limit === "number" ? input.limit : 50), 200);
    const accept = this.searchFilter(input);
    const results: FileSearchResult[] = [];
    const seen = new Set<string>();
    const outdated = new Set<string>();
    const push = async (rel: string, match: FileSearchResult["match"], snippet?: string) => {
      if (seen.has(rel) || results.length >= limit) return;
      try {
        if (isBot(caller) || match === "metadata") await this.resolveForCaller(rel, caller, "read");
        const entry = await this.entry(rel);
        if (!accept(entry)) return;
        if (match === "metadata") {
          const current = await this.currentArtifact(rel, this.paths.absolute(rel));
          snippet = current && artifactSnippet(current, query);
          if (!snippet) {
            outdated.add(rel);
            return;
          }
        } else if (outdated.has(rel)) {
          // The old task title doubles as a source label. Neither it nor a cached
          // copy of the old heading should bring back an overwritten output.
          if (match === "source") return;
          if (match === "content" && snippet) {
            snippet = await this.index.liveSnippet(rel, query);
            if (!snippet) return;
          }
        }
        seen.add(rel);
        results.push({ ...entry, match, ...(snippet ? { snippet } : {}) });
      } catch {
        // stale index row
      }
    };

    if (query.length === 0) {
      // Filters only: newest writes first.
      if (input.tag) {
        for (const row of this.db.all<{ path: string }>("SELECT path FROM tags")) {
          await push(row.path, "filter");
          if (results.length >= limit) break;
        }
        return { results };
      }
      for (const row of this.db.all<{ path: string }>(
        "SELECT path FROM sources ORDER BY at_ms DESC LIMIT 5000",
      )) {
        await push(row.path, "filter");
        if (results.length >= limit) return { results };
      }
      for (const row of this.db.all<{ path: string }>(
        `SELECT path FROM ${this.index.schema}.fts_index_docs ORDER BY mtime_ms DESC LIMIT 5000`,
      )) {
        await push(row.path, "filter");
        if (results.length >= limit) return { results };
      }
      return { results };
    }

    const needle = query.toLowerCase();
    const under = input.under ? this.paths.normalize(input.under) : "";
    const indexed = this.index.query(query, limit * 2, under);
    for (const hit of indexed) {
      if (hit.match === "name") await push(hit.path, hit.match);
      if (results.length >= limit) return { results };
    }
    for (const rel of artifactPaths(
      this.db,
      query,
      Math.max(50, limit * 2),
      under,
      this.index.schema,
    )) {
      await push(rel, "metadata");
      if (results.length >= limit) return { results };
    }
    if (!options.indexedOnly) {
      for (const row of this.db.all<{ path: string; tags: string }>(
        "SELECT path, tags FROM tags",
      )) {
        if ((parseJson<string[]>(row.tags) ?? []).some((tag) => tag.toLowerCase().includes(needle)))
          await push(row.path, "tag");
        if (results.length >= limit) return { results };
      }
      for (const row of this.db.all<{ path: string; source: string }>(
        "SELECT path, source FROM sources ORDER BY at_ms DESC LIMIT 5000",
      )) {
        const source = parseJson<FileSource>(row.source);
        if (source && source.label.toLowerCase().includes(needle)) await push(row.path, "source");
        if (results.length >= limit) return { results };
      }
    }
    for (const hit of indexed) {
      await push(hit.path, hit.match, hit.snippet);
      if (results.length >= limit) return { results };
    }
    if (!options.indexedOnly && !this.index.ready && results.length < limit)
      await this.walkSearch(query, limit, under, push);
    return { results };
  }

  private searchFilter(input: FileSearchRequest): (entry: FileEntry) => boolean {
    const sourceText = typeof input.source === "string" ? input.source.trim().toLowerCase() : "";
    const tag = typeof input.tag === "string" ? input.tag.trim().toLowerCase() : "";
    const kind =
      typeof input.kind === "string" ? FILE_KINDS[input.kind.trim().toLowerCase()] : undefined;
    const since = input.since ? Date.parse(input.since) : Number.NaN;
    const until = input.until ? Date.parse(input.until) : Number.NaN;
    const under = input.under ? this.paths.normalize(input.under) : "";
    const kinds = new Set(["user", "thread", "bot", "device", "browser", "app", "unknown"]);
    return (entry) => {
      if (sourceText) {
        const source = entry.source;
        if (!source) return false;
        if (
          kinds.has(sourceText)
            ? source.kind !== sourceText
            : !source.label.toLowerCase().includes(sourceText)
        )
          return false;
      }
      if (tag && !(entry.tags ?? []).some((candidate) => candidate.toLowerCase() === tag))
        return false;
      if (input.kind && (!kind || entry.type !== "file" || !kind.test(entry.name))) return false;
      const writtenMs = Date.parse(entry.source?.at ?? entry.mtime);
      if (!Number.isNaN(since) && writtenMs < since) return false;
      if (!Number.isNaN(until) && writtenMs > until) return false;
      if (under && entry.path !== under && !entry.path.startsWith(`${under}/`)) return false;
      return true;
    };
  }

  /** Bounded walk of home used until the first index crawl finishes. */
  private async walkSearch(
    query: string,
    limit: number,
    under: string,
    push: (rel: string, match: FileSearchResult["match"], snippet?: string) => Promise<void>,
  ) {
    const needle = query.toLowerCase();
    const tokens = needle.split(/\s+/).filter((token) => token.length > 0);
    const deadline = this.now() + 3000;
    const contentCandidates: string[] = [];
    const queue: string[] = [""];
    let visited = 0;
    let found = 0;
    while (queue.length > 0 && visited < 50_000 && found < limit && this.now() < deadline) {
      const dirRel = queue.shift()!;
      let dirents: NodeFS.Dirent[];
      try {
        dirents = await NodeFS.promises.readdir(this.paths.absolute(dirRel), {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      if (dirRel && (await taggedCache(this.paths.absolute(dirRel), dirents))) continue;
      for (const dirent of dirents) {
        visited++;
        if (dirent.name.startsWith(".") || SKIP_DIRS.has(dirent.name)) continue;
        const rel = dirRel === "" ? dirent.name : `${dirRel}/${dirent.name}`;
        if (this.dataRoots.includes(this.paths.absolute(rel))) continue;
        if (under && rel !== under && !rel.startsWith(under + "/")) {
          if (dirent.isDirectory() && under.startsWith(rel + "/")) queue.push(rel);
          continue;
        }
        const lower = dirent.name.toLowerCase();
        if (tokens.every((token) => lower.includes(token))) {
          await push(rel, "name");
          found++;
        }
        if (dirent.isDirectory()) queue.push(rel);
        else if (
          dirent.isFile() &&
          isTextName(dirent.name) &&
          !isGeneratedName(dirent.name) &&
          !isContentSkipped(rel) &&
          contentCandidates.length < 2000
        )
          contentCandidates.push(rel);
      }
    }
    let read = 0;
    for (const rel of contentCandidates) {
      if (found >= limit || read >= 400 || this.now() >= deadline + 2000) break;
      const abs = this.paths.absolute(rel);
      try {
        const stat = await NodeFS.promises.stat(abs);
        if (stat.size > 512 * 1024) continue;
        read++;
        const text = await NodeFS.promises.readFile(abs, "utf8");
        if (isMinifiedText(text)) continue;
        const index = text.toLowerCase().indexOf(needle);
        if (index >= 0) {
          const start = Math.max(0, index - 40);
          const snippet = text
            .slice(start, index + needle.length + 60)
            .replace(/\s+/g, " ")
            .trim();
          await push(rel, "content", snippet);
          found++;
        }
      } catch {
        // unreadable
      }
    }
  }

  async roots(): Promise<{ roots: FileRoot[] }> {
    const roots: FileRoot[] = [
      { id: "desktop", label: "桌面", path: "Desktop" },
      { id: "documents", label: "文稿", path: "Documents" },
      { id: "downloads", label: "下载", path: "Downloads" },
      { id: "uploads", label: "上传", path: PAC_UPLOADS_DIR },
    ];
    if (this.projects) {
      try {
        for (const project of await this.projects()) {
          const rel = this.paths.toRel(project.path);
          if (rel === undefined || rel === "") continue;
          roots.push({ id: `project:${project.id}`, label: project.title, path: rel });
        }
      } catch {
        // Skip projects when the server cannot list them.
      }
    }
    roots.push(
      { id: "recent", label: "最近" },
      { id: "artifacts", label: "会话产出" },
      { id: "trash", label: "回收站" },
    );
    return { roots };
  }

  ensureStandardFolders() {
    for (const name of ["Desktop", "Documents", "Downloads"]) {
      try {
        NodeFS.mkdirSync(NodePath.join(this.paths.home, name), { recursive: true });
      } catch {
        // read-only home: the roots still list them
      }
    }
  }
}

const SKIP_DIRS = new Set([
  "node_modules",
  "Library",
  "__pycache__",
  "venv",
  ".venv",
  "dist",
  "build",
  "target",
]);

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

const isInside = (parent: string, child: string) =>
  parent !== "" && (child === parent || child.startsWith(`${parent}/`));

async function sameFile(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([NodeFS.promises.lstat(left), NodeFS.promises.lstat(right)]);
    return a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
}

/** Atomically puts the finished upload at `target` (same-directory temp + rename across devices). */
async function placeFile(part: string, target: string): Promise<void> {
  try {
    await NodeFS.promises.rename(part, target);
  } catch (error) {
    if (!isErrno(error, "EXDEV")) throw error;
    const temp = NodePath.join(NodePath.dirname(target), `.pac-upload-${randomId(6)}`);
    await withDiskSpace(
      NodePath.dirname(target),
      (await NodeFS.promises.stat(part)).size,
      async () => {
        try {
          await NodeFS.promises.copyFile(part, temp, NodeFS.constants.COPYFILE_EXCL);
          await NodeFS.promises.rename(temp, target);
        } catch (error) {
          if (!isErrno(error, "EEXIST"))
            await NodeFS.promises.rm(temp, { force: true }).catch(() => undefined);
          throw error;
        }
      },
    );
    await NodeFS.promises.rm(part, { force: true });
  }
}

export async function sha256File(path: string): Promise<string> {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function fileStream(path: string, start: number, end: number): ReadableStream<Uint8Array> {
  return NodeStream.Readable.toWeb(
    NodeFS.createReadStream(path, { start, end, highWaterMark: 256 * 1024 }),
  ) as unknown as ReadableStream<Uint8Array>;
}

export function parseRange(
  header: string,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!match) return null; // multi-range or garbage: serve the whole file
  const [, startText, endText] = match;
  if (startText === "" && endText === "") return null;
  if (size === 0) return "unsatisfiable";
  if (startText === "") {
    const suffix = Number(endText);
    if (suffix === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(startText);
  const end = endText === "" ? size - 1 : Math.min(Number(endText), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

export function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const DOCUMENT_NAME =
  /\.(pdf|docx?|xlsx?|pptx?|md|markdown|csv|tsv|txt|rtf|odt|ods|odp|pages|numbers|key)$/i;
export const isDocumentName = (name: string) => DOCUMENT_NAME.test(name);

const repoCache = new Map<string, { at: number; repo: boolean }>();

/** Whether `abs` sits in a Git work tree below `home` (a `.git` in an ancestor folder). */
export async function insideGitRepo(abs: string, home: string): Promise<boolean> {
  let dir = NodePath.dirname(abs);
  const visited: string[] = [];
  let repo = false;
  for (;;) {
    const cached = repoCache.get(dir);
    if (cached && Date.now() - cached.at < 60_000) {
      repo = cached.repo;
      break;
    }
    visited.push(dir);
    if (await exists(NodePath.join(dir, ".git"))) {
      repo = true;
      break;
    }
    const parent = NodePath.dirname(dir);
    if (parent === dir || dir === home || !dir.startsWith(home)) break;
    dir = parent;
  }
  for (const folder of visited) repoCache.set(folder, { at: Date.now(), repo });
  return repo;
}

/** Serves one regular file with Range / If-Range support, streamed from disk. */
export function fileResponse(
  abs: string,
  name: string,
  stat: NodeFS.Stats,
  input: { range?: string | null; ifRange?: string | null; inline?: boolean },
  extraHeaders: Record<string, string> = {},
): Response {
  const size = stat.size;
  const etag = `"${size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const mime = mimeFor(name) ?? "application/octet-stream";
  const inlineSafe =
    input.inline === true &&
    /^(image\/(png|jpeg|gif|webp)|application\/pdf|audio\/|video\/|text\/plain|text\/markdown|text\/csv)/.test(
      mime,
    );
  const baseHeaders: Record<string, string> = {
    ...extraHeaders,
    "content-type":
      inlineSafe || !mime.startsWith("text/html") ? mime : "text/plain; charset=utf-8",
    "accept-ranges": "bytes",
    etag,
    "last-modified": stat.mtime.toUTCString(),
    "content-disposition": contentDisposition(name, inlineSafe),
    "cache-control": "no-store, no-transform",
    "x-content-type-options": "nosniff",
    // Browsers refuse to show a PDF under a sandbox CSP; their PDF viewer is sandboxed itself.
    ...(inlineSafe && mime === "application/pdf" ? {} : { "content-security-policy": "sandbox" }),
  };
  let range = input.range ?? null;
  if (range && input.ifRange && input.ifRange !== etag) range = null;
  const parsed = range ? parseRange(range, size) : null;
  if (parsed === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...baseHeaders, "content-range": `bytes */${size}` },
    });
  }
  if (parsed) {
    const { start, end } = parsed;
    return new Response(fileStream(abs, start, end), {
      status: 206,
      headers: {
        ...baseHeaders,
        "content-range": `bytes ${start}-${end}/${size}`,
        "content-length": String(end - start + 1),
      },
    });
  }
  return new Response(size === 0 ? null : fileStream(abs, 0, size - 1), {
    status: 200,
    headers: { ...baseHeaders, "content-length": String(size) },
  });
}
