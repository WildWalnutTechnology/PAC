// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Everything indexes real home files and folders.
/**
 * Native Everything-style instant file & folder search engine for ACO Files.
 * Keeps a fast in-memory table of every file and directory under homeDir, synced on startup,
 * on file writes (`touch`), and on explicit refresh.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  EverythingCategory,
  EverythingQueryRequest,
  EverythingQueryResponse,
  EverythingSortKey,
  FileEntry,
} from "@t3tools/pac-contracts";

const SKIP_DIRS = new Set([
  "node_modules",
  "Library",
  "__pycache__",
  "venv",
  ".venv",
  ".git",
  ".Trash",
]);

const CATEGORY_PATTERNS: Record<Exclude<EverythingCategory, "all" | "folder">, RegExp> = {
  document:
    /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|txt|md|markdown|csv|tsv|pages|numbers|key|epub)$/i,
  code: /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|zsh|bash|sql|json|yaml|yml|toml|xml|html|css|scss|less|vue|svelte|astro|dockerfile|makefile|env|ini|conf|proto|graphql)$/i,
  image: /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|heic|heif|tiff?|psd|ai|fig|raw|cr2|nef)$/i,
  video: /\.(mp4|mov|mkv|avi|webm|m4v|flv|wmv|mpeg|mpg|m2ts|3gp|ogv)$/i,
  audio: /\.(mp3|wav|flac|aac|ogg|opus|m4a|wma|aiff?|alac|mid|midi)$/i,
  archive: /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|zst|dmg|iso|pkg|deb|rpm)$/i,
};

export interface IndexedItem {
  readonly path: string;
  readonly name: string;
  readonly nameLower: string;
  readonly pathLower: string;
  readonly parentLower: string;
  readonly extLower: string;
  readonly type: "file" | "dir";
  readonly size: number;
  readonly mtimeMs: number;
  readonly hidden: boolean;
}

type SizeOp = ">" | ">=" | "<" | "<=" | "=";

type TermMatcher =
  | { kind: "text"; value: string; regex?: RegExp; matchPath?: boolean; matchCase?: boolean }
  | { kind: "ext"; exts: ReadonlySet<string> }
  | { kind: "type"; target: "file" | "dir" }
  | { kind: "size"; op: SizeOp; bytes: number }
  | { kind: "dm"; sinceMs: number; untilMs?: number }
  | { kind: "never" };

interface ParsedTerm {
  readonly negate: boolean;
  readonly matcher: TermMatcher;
}

interface ParsedBranch {
  readonly terms: ReadonlyArray<ParsedTerm>;
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  k: 1024,
  kb: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  t: 1024 ** 4,
  tb: 1024 ** 4,
};

const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wildcardToRegex(pattern: string, matchCase: boolean): RegExp {
  const source = pattern
    .split(/(\*|\?)/)
    .map((part) => (part === "*" ? ".*" : part === "?" ? "." : escapeRegex(part)))
    .join("");
  return new RegExp(`^${source}$`, matchCase ? "" : "i");
}

/** Tokenizes Everything query strings while preserving quoted phrases and `|` OR separators. */
function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || (ch === "'" && current.length === 0)) {
      quote = ch;
      continue;
    }
    if (ch === "|") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      tokens.push("|");
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function parseSizeSpec(raw: string): { op: SizeOp; bytes: number } | null {
  const match = raw
    .trim()
    .toLowerCase()
    .match(/^(>=|<=|>|<|=)?\s*(\d+(?:\.\d+)?)\s*(b|kb|k|mb|m|gb|g|tb|t)?$/);
  if (!match) return null;
  const op = (match[1] as SizeOp | undefined) ?? ">=";
  const value = Number(match[2]);
  const unit = SIZE_UNITS[match[3] ?? "b"];
  if (!Number.isFinite(value) || !unit) return null;
  return { op, bytes: Math.round(value * unit) };
}

function parseDmSpec(raw: string, nowMs: number): { sinceMs: number; untilMs?: number } | null {
  const spec = raw.trim().toLowerCase();
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (spec === "today") return { sinceMs: startOfToday };
  if (spec === "yesterday") {
    return { sinceMs: startOfToday - 86_400_000, untilMs: startOfToday };
  }
  if (spec === "thisweek" || spec === "week") {
    const day = now.getDay();
    const diff = day === 0 ? 6 : day - 1;
    return { sinceMs: startOfToday - diff * 86_400_000 };
  }
  if (spec === "last7days" || spec === "7d") {
    return { sinceMs: nowMs - 7 * 86_400_000 };
  }
  if (spec === "thismonth" || spec === "month") {
    return { sinceMs: new Date(now.getFullYear(), now.getMonth(), 1).getTime() };
  }
  if (spec === "last30days" || spec === "30d") {
    return { sinceMs: nowMs - 30 * 86_400_000 };
  }
  if (spec === "thisyear" || spec === "year") {
    return { sinceMs: new Date(now.getFullYear(), 0, 1).getTime() };
  }
  const ymd = spec.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]) - 1;
    const day = Number(ymd[3]);
    const sinceMs = new Date(year, month, day).getTime();
    if (!Number.isNaN(sinceMs)) {
      return { sinceMs };
    }
  }
  const parsed = Date.parse(spec);
  if (!Number.isNaN(parsed)) return { sinceMs: parsed };
  return null;
}

export function parseEverythingQuery(
  query: string,
  options: { matchCase?: boolean; matchPath?: boolean; regex?: boolean; nowMs?: number } = {},
): ReadonlyArray<ParsedBranch> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const matchCase = options.matchCase === true;
  const matchPath = options.matchPath === true;
  const useRegex = options.regex === true;
  const nowMs = options.nowMs ?? Date.now();

  if (useRegex) {
    try {
      const regex = new RegExp(trimmed, matchCase ? "" : "i");
      return [
        {
          terms: [
            {
              negate: false,
              matcher: { kind: "text", value: trimmed, regex, matchPath, matchCase },
            },
          ],
        },
      ];
    } catch {
      return [
        {
          terms: [
            {
              negate: false,
              matcher: {
                kind: "text",
                value: matchCase ? trimmed : trimmed.toLowerCase(),
                matchPath,
                matchCase,
              },
            },
          ],
        },
      ];
    }
  }

  const tokens = tokenize(trimmed);
  if (tokens.length === 0) return [];

  const branches: ParsedBranch[] = [];
  let current: ParsedTerm[] = [];

  for (const rawToken of tokens) {
    if (rawToken === "|") {
      if (current.length > 0) {
        branches.push({ terms: current });
        current = [];
      }
      continue;
    }
    let negate = false;
    let token = rawToken;
    if (token.startsWith("!") && token.length > 1) {
      negate = true;
      token = token.slice(1);
    }

    const lower = token.toLowerCase();
    if (lower.startsWith("folder:") || lower.startsWith("dir:")) {
      const rest = token.slice(lower.startsWith("folder:") ? 7 : 4);
      current.push({ negate, matcher: { kind: "type", target: "dir" } });
      if (rest.length > 0) {
        const hasWildcard = /[*?]/.test(rest);
        current.push({
          negate,
          matcher: {
            kind: "text",
            value: matchCase ? rest : rest.toLowerCase(),
            matchPath: matchPath || rest.includes("/"),
            matchCase,
            ...(hasWildcard ? { regex: wildcardToRegex(rest, matchCase) } : {}),
          },
        });
      }
      continue;
    }
    if (lower.startsWith("file:")) {
      const rest = token.slice(5);
      current.push({ negate, matcher: { kind: "type", target: "file" } });
      if (rest.length > 0) {
        const hasWildcard = /[*?]/.test(rest);
        current.push({
          negate,
          matcher: {
            kind: "text",
            value: matchCase ? rest : rest.toLowerCase(),
            matchPath: matchPath || rest.includes("/"),
            matchCase,
            ...(hasWildcard ? { regex: wildcardToRegex(rest, matchCase) } : {}),
          },
        });
      }
      continue;
    }
    if (lower.startsWith("ext:")) {
      const exts = new Set(
        lower
          .slice(4)
          .split(/[;,]/)
          .map((item) => item.trim().replace(/^\./, ""))
          .filter((item) => item.length > 0),
      );
      current.push({
        negate,
        matcher: exts.size > 0 ? { kind: "ext", exts } : { kind: "never" },
      });
      continue;
    }
    if (lower.startsWith("size:")) {
      const parsed = parseSizeSpec(token.slice(5));
      current.push({
        negate,
        matcher: parsed ? { kind: "size", ...parsed } : { kind: "never" },
      });
      continue;
    }
    if (lower.startsWith("dm:")) {
      const parsed = parseDmSpec(token.slice(3), nowMs);
      current.push({
        negate,
        matcher: parsed ? { kind: "dm", ...parsed } : { kind: "never" },
      });
      continue;
    }
    if (lower.startsWith("path:")) {
      const value = token.slice(5);
      if (value.length > 0) {
        const hasWildcard = /[*?]/.test(value);
        current.push({
          negate,
          matcher: {
            kind: "text",
            value: matchCase ? value : value.toLowerCase(),
            matchPath: true,
            matchCase,
            ...(hasWildcard ? { regex: wildcardToRegex(value, matchCase) } : {}),
          },
        });
      } else {
        current.push({ negate, matcher: { kind: "never" } });
      }
      continue;
    }

    const hasSlash = token.includes("/");
    const hasWildcard = /[*?]/.test(token);
    current.push({
      negate,
      matcher: {
        kind: "text",
        value: matchCase ? token : lower,
        matchPath: matchPath || hasSlash,
        matchCase,
        ...(hasWildcard ? { regex: wildcardToRegex(token, matchCase) } : {}),
      },
    });
  }

  if (current.length > 0) branches.push({ terms: current });
  return branches;
}

function matchesCategory(item: IndexedItem, category: EverythingCategory): boolean {
  if (category === "all") return true;
  if (category === "folder") return item.type === "dir";
  if (item.type !== "file") return false;
  return CATEGORY_PATTERNS[category].test(item.name);
}

function matchesTerm(item: IndexedItem, matcher: TermMatcher): boolean {
  switch (matcher.kind) {
    case "type":
      return item.type === matcher.target;
    case "ext":
      return item.type === "file" && item.extLower !== "" && matcher.exts.has(item.extLower);
    case "size": {
      if (item.type !== "file") return false;
      if (matcher.op === ">") return item.size > matcher.bytes;
      if (matcher.op === ">=") return item.size >= matcher.bytes;
      if (matcher.op === "<") return item.size < matcher.bytes;
      if (matcher.op === "<=") return item.size <= matcher.bytes;
      return item.size === matcher.bytes;
    }
    case "dm": {
      if (item.mtimeMs < matcher.sinceMs) return false;
      if (matcher.untilMs !== undefined && item.mtimeMs >= matcher.untilMs) return false;
      return true;
    }
    case "never":
      return false;
    case "text": {
      const target = matcher.matchPath
        ? matcher.matchCase
          ? item.path
          : item.pathLower
        : matcher.matchCase
          ? item.name
          : item.nameLower;
      if (matcher.regex) return matcher.regex.test(target);
      return target.includes(matcher.value);
    }
  }
}

export function matchesEverythingBranches(
  item: IndexedItem,
  branches: ReadonlyArray<ParsedBranch>,
): boolean {
  if (branches.length === 0) return true;
  return branches.some((branch) =>
    branch.terms.every((term) => {
      const hit = matchesTerm(item, term.matcher);
      return term.negate ? !hit : hit;
    }),
  );
}

function makeIndexedItem(rel: string, type: "file" | "dir", stat: NodeFS.Stats): IndexedItem {
  const name = NodePath.posix.basename(rel);
  const slash = rel.lastIndexOf("/");
  const parent = slash > 0 ? rel.slice(0, slash) : "";
  const dot = type === "file" ? name.lastIndexOf(".") : -1;
  const extLower = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
  const hidden = rel.split("/").some((segment) => segment.startsWith("."));
  return {
    path: rel,
    name,
    nameLower: name.toLowerCase(),
    pathLower: rel.toLowerCase(),
    parentLower: parent.toLowerCase(),
    extLower,
    type,
    size: type === "dir" ? 0 : stat.size,
    mtimeMs: Math.floor(stat.mtimeMs),
    hidden,
  };
}

const naturalOrder = new Intl.Collator(undefined, { numeric: true });

function compareItems(
  left: IndexedItem,
  right: IndexedItem,
  sort: EverythingSortKey,
  descending: boolean,
): number {
  const dir = descending ? -1 : 1;
  if (sort === "size") {
    if (left.size !== right.size) return (left.size - right.size) * dir;
  } else if (sort === "mtime") {
    if (left.mtimeMs !== right.mtimeMs) return (left.mtimeMs - right.mtimeMs) * dir;
  } else if (sort === "path") {
    const cmp = naturalOrder.compare(left.parentLower, right.parentLower);
    if (cmp !== 0) return cmp * dir;
  } else {
    if (left.type !== right.type) return left.type === "dir" ? -1 : 1;
  }
  return naturalOrder.compare(left.nameLower, right.nameLower) * dir;
}

export class EverythingIndex {
  private readonly home: string;
  private readonly exclude: string[];
  private items = new Map<string, IndexedItem>();
  private crawling: Promise<number> | undefined;
  private pendingTouches: Set<string> | undefined;
  // A direct write can add a child before its parent has ever been indexed.
  private readonly implicitDirs = new Set<string>();
  private indexedOnce = false;
  private closed = false;

  constructor(home: string, exclude: string[] = []) {
    this.home = home;
    this.exclude = exclude;
  }

  close(): void {
    this.closed = true;
    this.items.clear();
    this.pendingTouches = undefined;
    this.implicitDirs.clear();
  }

  get size(): number {
    return this.items.size;
  }

  get isIndexing(): boolean {
    return this.crawling !== undefined;
  }

  private excluded(abs: string): boolean {
    return this.exclude.some((dir) => abs === dir || abs.startsWith(dir + NodePath.sep));
  }

  crawl(maxEntries = 200_000): Promise<number> {
    this.crawling ??= this.doCrawl(maxEntries).finally(() => {
      this.crawling = undefined;
      this.pendingTouches = undefined;
    });
    return this.crawling;
  }

  async crawlMetadata(): Promise<ReadonlyMap<string, IndexedItem>> {
    await this.crawl();
    return this.items;
  }

  private async doCrawl(maxEntries: number): Promise<number> {
    const pending = new Set<string>();
    this.pendingTouches = pending;
    const next = new Map<string, IndexedItem>();
    const queue: string[] = [""];
    let visited = 0;

    for (let i = 0; i < queue.length && visited < maxEntries && !this.closed; i++) {
      const dirRel = queue[i]!;
      const dirAbs = dirRel === "" ? this.home : NodePath.join(this.home, ...dirRel.split("/"));
      let dirents: NodeFS.Dirent[];
      try {
        dirents = await NodeFS.promises.readdir(dirAbs, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const dirent of dirents) {
        visited++;
        if (SKIP_DIRS.has(dirent.name)) continue;
        const rel = dirRel === "" ? dirent.name : `${dirRel}/${dirent.name}`;
        const abs = NodePath.join(dirAbs, dirent.name);
        if (this.excluded(abs)) continue;
        const isDir = dirent.isDirectory();
        const isFile = dirent.isFile();
        if (!isDir && !isFile) continue;
        let stat: NodeFS.Stats;
        try {
          stat = await NodeFS.promises.stat(abs);
        } catch {
          continue;
        }
        const type = isDir ? "dir" : "file";
        const previous = this.items.get(rel);
        if (
          previous?.type === type &&
          previous.size === (isDir ? 0 : stat.size) &&
          previous.mtimeMs === Math.floor(stat.mtimeMs)
        ) {
          next.set(previous.path, previous);
        } else {
          next.set(rel, makeIndexedItem(rel, type, stat));
        }
        if (isDir && !dirent.name.startsWith(".")) {
          queue.push(rel);
        }
      }
      if (visited % 1500 < dirents.length) await yieldLoop();
    }

    if (!this.closed) {
      this.items = next;
      this.indexedOnce = true;
      this.implicitDirs.clear();
      // New touches already target the published map, including during replay.
      this.pendingTouches = undefined;
      for (const rel of pending) {
        if (this.closed) break;
        await this.touch(rel);
      }
    }
    return this.items.size;
  }

  /** Incrementally updates or removes one path (and its subtree if folder). */
  async touch(rel: string): Promise<void> {
    if (this.closed || !rel) return;
    const normalized = rel.replace(/^\/+|\/+$/g, "");
    if (!normalized) return;
    const abs = NodePath.join(this.home, ...normalized.split("/"));
    if (this.excluded(abs)) return;
    this.pendingTouches?.add(normalized);
    let stat: NodeFS.Stats | undefined;
    try {
      if (!this.excluded(await NodeFS.promises.realpath(abs))) {
        stat = await NodeFS.promises.stat(abs);
      }
    } catch {
      stat = undefined;
    }
    if (this.closed) return;
    if (!stat || stat.isFile()) {
      const hasChildren =
        this.items.get(normalized)?.type === "dir" || this.implicitDirs.has(normalized);
      if (!stat) this.items.delete(normalized);
      if (hasChildren) this.removeDescendants(normalized);
      if (!stat) return;
    }
    for (
      let slash = normalized.indexOf("/");
      slash >= 0;
      slash = normalized.indexOf("/", slash + 1)
    ) {
      const parent = normalized.slice(0, slash);
      if (this.items.get(parent)?.type !== "dir") this.implicitDirs.add(parent);
    }
    if (stat.isFile()) {
      this.items.set(normalized, makeIndexedItem(normalized, "file", stat));
    } else if (stat.isDirectory()) {
      this.items.set(normalized, makeIndexedItem(normalized, "dir", stat));
      await this.crawlSubtree(normalized, abs);
    }
  }

  private removeDescendants(normalized: string) {
    const prefix = `${normalized}/`;
    for (const key of this.items.keys()) {
      if (key.startsWith(prefix)) this.items.delete(key);
    }
    this.implicitDirs.delete(normalized);
    for (const key of this.implicitDirs) {
      if (key.startsWith(prefix)) this.implicitDirs.delete(key);
    }
  }

  private async crawlSubtree(root: string, rootAbs: string): Promise<void> {
    const items = this.items;
    // A concurrent touch can add or replace an entry after its parent was read.
    // Only prune entries that predate this walk and are still the same object.
    const prefix = `${root}/`;
    const previous: IndexedItem[] = [];
    for (const item of items.values()) {
      if (item.path.startsWith(prefix)) previous.push(item);
    }
    const seen = new Set<string>();
    const complete = new Set<string>();
    let left = 4000;
    const walk = async (rel: string, abs: string): Promise<void> => {
      let dirents: NodeFS.Dirent[];
      try {
        dirents = await NodeFS.promises.readdir(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (left-- <= 0 || this.closed || items !== this.items) return;
        if (SKIP_DIRS.has(dirent.name)) continue;
        const childRel = `${rel}/${dirent.name}`;
        const childAbs = NodePath.join(abs, dirent.name);
        if (this.excluded(childAbs)) continue;
        const isDir = dirent.isDirectory();
        if (!isDir && !dirent.isFile()) continue;
        try {
          const stat = await NodeFS.promises.stat(childAbs);
          if (this.closed || items !== this.items) return;
          items.set(childRel, makeIndexedItem(childRel, isDir ? "dir" : "file", stat));
          seen.add(childRel);
          if (isDir && !dirent.name.startsWith(".")) await walk(childRel, childAbs);
        } catch {
          // disappeared while walking
        }
      }
      complete.add(rel);
    };
    await walk(root, rootAbs);
    if (this.closed || items !== this.items || !complete.size) return;

    // Incomplete directory listings cannot establish that a child vanished.
    for (const item of previous) {
      const key = item.path;
      if (items.get(key) !== item) continue;
      let parent = root;
      while (parent.length < key.length) {
        const slash = key.indexOf("/", parent.length + 1);
        const child = slash < 0 ? key : key.slice(0, slash);
        if (
          (complete.has(parent) && !seen.has(child)) ||
          (slash >= 0 && seen.has(child) && items.get(child)?.type === "file")
        ) {
          items.delete(key);
          break;
        }
        parent = child;
      }
    }
  }

  async query(request: EverythingQueryRequest): Promise<EverythingQueryResponse> {
    if (request.refresh || !this.indexedOnce) {
      await this.crawl();
    }
    const started = performance.now();
    const rawQuery = typeof request.query === "string" ? request.query.trim() : "";
    const category: EverythingCategory = request.category ?? "all";
    const includeHidden = request.includeHidden === true;
    const sort: EverythingSortKey = request.sort ?? (rawQuery ? "name" : "mtime");
    const descending =
      request.descending !== undefined ? request.descending : sort === "mtime" || sort === "size";
    const limit = Math.trunc(Math.min(Math.max(1, Number(request.limit) || 200), 1500));
    const branches = parseEverythingQuery(rawQuery, {
      ...(request.matchCase ? { matchCase: true } : {}),
      ...(request.matchPath ? { matchPath: true } : {}),
      ...(request.regex ? { regex: true } : {}),
    });

    const compare = (left: IndexedItem, right: IndexedItem) =>
      compareItems(left, right, sort, descending);
    // A touch can replace an entry between slices. Keep a consistent view for this query.
    const snapshot = Array.from(this.items.values());
    const matched: IndexedItem[] = [];
    let cutoff: IndexedItem | undefined;
    let total = 0;
    let sliceStart = performance.now();
    for (let i = 0; i < snapshot.length; i++) {
      if (i % 512 === 0 && performance.now() - sliceStart >= 4) {
        await yieldLoop();
        sliceStart = performance.now();
      }
      const item = snapshot[i]!;
      if (!includeHidden && item.hidden) continue;
      if (!matchesCategory(item, category)) continue;
      if (!matchesEverythingBranches(item, branches)) continue;
      total++;
      // Stable sort keeps earlier ties, so a later tie at the cutoff cannot enter the page.
      if (cutoff && compare(item, cutoff) >= 0) continue;
      matched.push(item);
      if (matched.length >= limit + 512) {
        matched.sort(compare);
        matched.length = limit;
        cutoff = matched[limit - 1];
      }
    }

    matched.sort(compare);
    const slice = matched.slice(0, limit).map((item): FileEntry => ({
      path: item.path,
      name: item.name,
      type: item.type,
      size: item.size,
      mtime: new Date(item.mtimeMs).toISOString(),
    }));

    return {
      results: slice,
      total,
      indexedCount: snapshot.length,
      indexing: this.isIndexing,
      durationMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
    };
  }
}
