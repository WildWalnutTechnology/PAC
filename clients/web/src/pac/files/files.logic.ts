/**
 * The 文件 page without React: where the URL points, the breadcrumb, which column entry is
 * current, filters, kinds, selection, sources and the way times and sizes read.
 */
import type {
  FileEntry,
  FileRoot,
  FileShare,
  FileSharesResponse,
  FileSource,
} from "@t3tools/pac-contracts";
import type { PacConnection } from "../api";
import { formatFixed } from "~/lib/formatBytes";
import { fileNameCollator } from "./fileNameCollator";
import { fileFormat, type FileFormat } from "./fileFormat";

export const APP_SHORTCUT_EXTENSION = ".pacapp";
export const isAppShortcut = (entry: Pick<FileEntry, "name" | "type" | "size">) =>
  entry.type === "file" &&
  entry.name.length > APP_SHORTCUT_EXTENSION.length &&
  entry.name.endsWith(APP_SHORTCUT_EXTENSION) &&
  entry.size > 0 &&
  entry.size <= 1024;

export const fileDisplayName = (entry: FileEntry) =>
  isAppShortcut(entry) ? entry.name.slice(0, -APP_SHORTCUT_EXTENSION.length) : entry.name;

export const renamedFileName = (entry: FileEntry, title: string) =>
  isAppShortcut(entry) ? title + APP_SHORTCUT_EXTENSION : title;

/** What `/pac/files/<subpath>` shows. Folders are home-relative; "" is the home folder. */
export type FilesLocation =
  | { readonly kind: "folder"; readonly path: string }
  | { readonly kind: "recent" }
  | { readonly kind: "artifacts" }
  | { readonly kind: "trash" }
  /** 我共享的: the download links made with 共享… */
  | { readonly kind: "shares" }
  | { readonly kind: "tag"; readonly tag: string };

/** The upload destination when browsing a virtual view. */
export const DEFAULT_FOLDER = "Documents";
export const folderListingQuery = (path: string) => ({ path, limit: 1000 });
export const RECENT_FILES_QUERY = { view: "recent", limit: 500 } as const;
export const PHONE_RECENT_QUERY = { view: "recent", limit: 8 } as const;
export const PHONE_RECENT_SIZE = 320;
const HOME_SUBPATH = "~";

export function parseFilesLocation(subpath: string): FilesLocation {
  const trimmed = subpath.replace(/^\/+|\/+$/g, "");
  if (trimmed === "" || trimmed === HOME_SUBPATH) return { kind: "folder", path: "" };
  if (trimmed === ":recent") return { kind: "recent" };
  if (trimmed === ":artifacts") return { kind: "artifacts" };
  if (trimmed === ":trash") return { kind: "trash" };
  if (trimmed === ":shares") return { kind: "shares" };
  if (trimmed.startsWith(":tag/") && trimmed.length > ":tag/".length) {
    return { kind: "tag", tag: trimmed.slice(":tag/".length) };
  }
  const parts = trimmed.split("/").filter((part) => part !== "" && part !== "." && part !== "..");
  return { kind: "folder", path: parts.join("/") };
}

export function filesSubpath(location: FilesLocation): string {
  switch (location.kind) {
    case "folder":
      return location.path === "" ? HOME_SUBPATH : location.path;
    case "tag":
      return `:tag/${location.tag}`;
    default:
      return `:${location.kind}`;
  }
}

export const sameLocation = (left: FilesLocation, right: FilesLocation) =>
  filesSubpath(left) === filesSubpath(right);

const isUnder = (path: string, folder: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`);

/** The root (桌面, 文稿, 下载, a project) a folder sits in: the longest matching one. */
export function rootOf(path: string, roots: ReadonlyArray<FileRoot>): FileRoot | null {
  let best: FileRoot | null = null;
  for (const root of roots) {
    if (root.path === undefined || root.path === "") continue;
    if (!isUnder(path, root.path)) continue;
    if (best === null || root.path.length > (best.path ?? "").length) best = root;
  }
  return best;
}

export interface Crumb {
  /** null for the home folder (the computer's name). */
  readonly root: FileRoot | null;
  /** A plain folder name when `root` is null and this is not home. */
  readonly name: string | null;
  readonly path: string;
}

/** 我的工作电脑 › 文稿 › 0916 报告: home, then the root, then each folder below it. */
export function breadcrumb(path: string, roots: ReadonlyArray<FileRoot>): Crumb[] {
  const crumbs: Crumb[] = [{ root: null, name: null, path: "" }];
  const root = rootOf(path, roots);
  let rest = path;
  let prefix = "";
  if (root?.path) {
    crumbs.push({ root, name: null, path: root.path });
    rest = path.slice(root.path.length).replace(/^\//, "");
    prefix = root.path;
  }
  for (const part of rest.split("/").filter((segment) => segment.length > 0)) {
    prefix = prefix === "" ? part : `${prefix}/${part}`;
    crumbs.push({ root: null, name: part, path: prefix });
  }
  return crumbs;
}

/** The column entry to highlight: a view, a tag, or the root the folder sits in. */
export function activeColumnKey(
  location: FilesLocation,
  roots: ReadonlyArray<FileRoot>,
): string | null {
  switch (location.kind) {
    case "folder":
      return rootOf(location.path, roots)?.id ?? null;
    case "tag":
      return `tag:${location.tag}`;
    default:
      return location.kind;
  }
}

/** 共享…: how long a link may work (hours). */
export const SHARE_DURATIONS = [1, 24, 72, 168] as const;

/** Only the cookie session on this computer's own web address can publish its local links here. */
export function webShareOrigin(
  connection: PacConnection | undefined,
  origin: string,
  verifiedOrigin: string | null,
) {
  if (
    connection?.authorization !== null ||
    (connection.baseUrl !== origin && connection.baseUrl !== `${origin}/`) ||
    origin !== verifiedOrigin ||
    !origin.startsWith("https://")
  ) {
    return undefined;
  }
  return origin;
}

/** A native client needs an active public entry. A verified web origin serves files directly. */
export function canCreateDownloadLink(
  status: Pick<FileSharesResponse, "ingress" | "publicMaxBytes"> | undefined,
  origin: string | undefined,
  size: number,
): boolean {
  if (!status) return false;
  return (
    !!origin ||
    (status.ingress.configured && status.ingress.connected && size <= status.publicMaxBytes)
  );
}

export function fileShareUrl(
  share: Pick<FileShare, "status" | "url" | "localPath">,
  origin: string | undefined,
): string | undefined {
  if (share.status !== "active") return undefined;
  if (!origin) return share.url;
  const name = /^\/pac\/share\/[\w-]{16}\.[0-9a-z]{1,12}\.[\w-]{24}\/([^/]+)$/.exec(
    share.localPath,
  )?.[1];
  if (!name) return share.url;
  try {
    const decoded = decodeURIComponent(name);
    if (
      decoded === "." ||
      decoded === ".." ||
      /[/\\\x00-\x1f\x7f]/.test(decoded) ||
      encodeURIComponent(decoded) !== name
    )
      return share.url;
    return origin + share.localPath.slice(4);
  } catch {
    return share.url;
  }
}

/** Time a share link has left, in the largest whole unit. */
export function shareTimeLeft(
  expiresAt: string,
  now: number,
): { readonly unit: "days" | "hours" | "under-hour"; readonly count: number } {
  const hours = (Date.parse(expiresAt) - now) / 3_600_000;
  if (hours >= 48) return { unit: "days", count: Math.floor(hours / 24) };
  if (hours >= 1) return { unit: "hours", count: Math.floor(hours) };
  return { unit: "under-hour", count: 0 };
}

export const parentPath = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

export const baseName = (path: string) =>
  path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;

export const joinPath = (folder: string, name: string) =>
  folder === "" ? name : `${folder}/${name}`;

export type FileKind = "folder" | FileFormat;

export function fileKind(entry: Pick<FileEntry, "name" | "type">): FileKind {
  return entry.type === "dir" ? "folder" : fileFormat(entry.name);
}

/** 全部 / 表格 / 文档. */
export type FileFilter = "all" | "sheet" | "doc" | "image" | "pdf";
export const FILE_FILTERS: ReadonlyArray<FileFilter> = ["all", "sheet", "doc"];

export const isAgentSource = (source: FileSource | undefined) =>
  source?.kind === "thread" || source?.kind === "bot";

export function matchesFilter(
  entry: Pick<FileEntry, "name" | "type">,
  filter: FileFilter,
): boolean {
  if (filter === "all") return true;
  if (entry.type === "dir") return false;
  const kind = fileKind(entry);
  if (filter !== "doc") return kind === filter;
  return kind === "doc" || kind === "pdf" || kind === "slides";
}

/** How the 来源 column reads. Labels the server wrote for you map to translated words. */
export type SourceDisplay =
  | { readonly kind: "agent"; readonly label: string; readonly threadId?: string }
  | { readonly kind: "you"; readonly action: "upload" | "edit" | "restore" | "import" | "other" }
  | { readonly kind: "other"; readonly label: string };

const YOUR_ACTIONS: Record<string, "upload" | "edit" | "restore" | "import" | "other"> = {
  你上传: "upload",
  你编辑: "edit",
  你恢复的版本: "restore",
  你导入: "import",
  你: "other",
};

export function sourceDisplay(source: FileSource | undefined): SourceDisplay | null {
  if (!source) return null;
  if (source.kind === "thread" || source.kind === "bot") {
    return {
      kind: "agent",
      label: source.label,
      ...(source.threadId ? { threadId: source.threadId } : {}),
    };
  }
  if (source.kind === "user") return { kind: "you", action: YOUR_ACTIONS[source.label] ?? "other" };
  return { kind: "other", label: source.label };
}

export interface Selection {
  readonly paths: ReadonlySet<string>;
  /** Where a shift-click range starts. */
  readonly anchor: string | null;
}

export const EMPTY_SELECTION: Selection = { paths: new Set(), anchor: null };

/** Click, ⌘-click (toggle) and shift-click (range from the anchor) over the listed order. */
export function selectEntry(
  selection: Selection,
  path: string,
  modifiers: { readonly toggle?: boolean; readonly range?: boolean },
  order: ReadonlyArray<string>,
): Selection {
  if (modifiers.range && selection.anchor !== null) {
    const from = order.indexOf(selection.anchor);
    const to = order.indexOf(path);
    if (from >= 0 && to >= 0) {
      const [start, end] = from <= to ? [from, to] : [to, from];
      return { paths: new Set(order.slice(start, end + 1)), anchor: selection.anchor };
    }
  }
  if (modifiers.toggle) {
    const paths = new Set(selection.paths);
    if (paths.has(path)) paths.delete(path);
    else paths.add(path);
    return { paths, anchor: path };
  }
  return { paths: new Set([path]), anchor: path };
}

/** Arrow keys move a single selection through the listed order. */
export function moveSelection(
  selection: Selection,
  order: ReadonlyArray<string>,
  step: 1 | -1,
): Selection {
  if (order.length === 0) return selection;
  const current = selection.anchor === null ? -1 : order.indexOf(selection.anchor);
  const next =
    current < 0
      ? step === 1
        ? 0
        : order.length - 1
      : Math.min(order.length - 1, Math.max(0, current + step));
  const path = order[next]!;
  return { paths: new Set([path]), anchor: path };
}

/** Keeps only selected paths that are still listed. */
export function pruneSelection(selection: Selection, order: ReadonlyArray<string>): Selection {
  const listed = new Set(order);
  const paths = new Set([...selection.paths].filter((path) => listed.has(path)));
  if (paths.size === selection.paths.size) return selection;
  return {
    paths,
    anchor: selection.anchor !== null && listed.has(selection.anchor) ? selection.anchor : null,
  };
}

/** Updates selected paths and anchor immediately when an item or parent folder is renamed. */
export function remapSelectionPath(
  selection: Selection,
  fromPath: string,
  toPath: string,
): Selection {
  if (fromPath === toPath) return selection;
  const remap = (path: string) =>
    path === fromPath
      ? toPath
      : path.startsWith(`${fromPath}/`)
        ? `${toPath}${path.slice(fromPath.length)}`
        : path;
  let changed = false;
  const paths = new Set<string>();
  for (const path of selection.paths) {
    const next = remap(path);
    if (next !== path) changed = true;
    paths.add(next);
  }
  const anchor = selection.anchor === null ? null : remap(selection.anchor);
  if (anchor !== selection.anchor) changed = true;
  return changed ? { paths, anchor } : selection;
}

export interface OptimisticFilePatch {
  readonly id: number;
  /** Original path replaced by `entry`, or null for a newly created item not yet in `entries`. */
  readonly fromPath: string | null;
  readonly entry: FileEntry;
  /** Listing snapshot visible when the operation started. */
  readonly baseListing?: ReadonlyArray<FileEntry> | undefined;
  /** True once the server confirms the operation and a reload has been triggered. */
  readonly settled?: boolean | undefined;
}

/** Applies pending or awaiting-reload file renames and creations without waiting for a list round-trip. */
export function applyOptimisticFilePatches<T extends FileEntry>(
  entries: ReadonlyArray<T>,
  patches: ReadonlyArray<OptimisticFilePatch>,
): ReadonlyArray<T> {
  const active = patches.filter((patch) => !patch.settled || patch.baseListing === entries);
  if (active.length === 0) return entries;
  let list: T[] = [...entries];
  for (const patch of active) {
    if (patch.fromPath === null) {
      if (!list.some((item) => item.path === patch.entry.path)) {
        list.push(patch.entry as T);
      }
      continue;
    }
    const { fromPath } = patch;
    const toPath = patch.entry.path;
    const alreadyRefreshed =
      fromPath !== toPath &&
      list.some((item) => item.path === toPath) &&
      !list.some((item) => item.path === fromPath);
    if (alreadyRefreshed) {
      list = list.map((item) => (item.path === toPath ? { ...item, ...patch.entry } : item));
      continue;
    }
    list = list.map((item) => {
      if (item.path === fromPath) return { ...item, ...patch.entry };
      if (fromPath !== toPath && item.path.startsWith(`${fromPath}/`)) {
        return { ...item, path: `${toPath}${item.path.slice(fromPath.length)}` };
      }
      return item;
    });
  }
  return list;
}

/** Drops settled patches once a newer listing array has been read from the server. */
export function pruneOptimisticFilePatches(
  patches: ReadonlyArray<OptimisticFilePatch>,
  entries: ReadonlyArray<FileEntry> | undefined,
): ReadonlyArray<OptimisticFilePatch> {
  if (entries === undefined || patches.length === 0) return patches;
  const next = patches.filter((patch) => !patch.settled || patch.baseListing === entries);
  return next.length === patches.length ? patches : next;
}

const KB = 1024;

/** 6 KB, 48 KB, 1.2 MB, 860 KB. */
export function formatSize(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / KB;
  let unit = 0;
  while (value >= KB && unit < units.length - 1) {
    value /= KB;
    unit += 1;
  }
  // KB as whole numbers (48 KB); larger units keep one decimal under 10 (1.2 MB).
  const rounded = unit > 0 && value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  const text = formatFixed(rounded, Number.isInteger(rounded) ? 0 : 1);
  return `${text} ${units[unit]}`;
}

const DAY_MS = 24 * 3600 * 1000;

const startOfDay = (ms: number) => {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

/** Which words a time takes: 今天 14:31, 昨天 18:20, or a date (with the year when not this year). */
export type DayStamp =
  | { readonly day: "today" | "yesterday"; readonly at: Date }
  | { readonly day: "date"; readonly at: Date; readonly withYear: boolean };

export function dayStamp(iso: string, now: number): DayStamp {
  const at = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(at.getTime())) / DAY_MS);
  if (days === 0) return { day: "today", at };
  if (days === 1) return { day: "yesterday", at };
  return { day: "date", at, withYear: at.getFullYear() !== new Date(now).getFullYear() };
}

/** Whole calendar days since `iso` (回收站「16 天前」). */
export const daysAgo = (iso: string, now: number) =>
  Math.max(0, Math.round((startOfDay(now) - startOfDay(Date.parse(iso))) / DAY_MS));

/** Days left before a trashed item is purged, at least 0 (「剩 2 天」). */
export const daysLeft = (purgeAt: string, now: number) =>
  Math.max(0, Math.ceil((Date.parse(purgeAt) - now) / DAY_MS));

export const weekAgoIso = (now: number) => new Date(now - 7 * DAY_MS).toISOString();

/** `now` at the start of its hour, so a "since" built from it asks the same question all hour. */
export const thisHour = (now: number) => now - (now % (DAY_MS / 24));

const TAG_TONES = ["neutral", "amber", "emerald", "red", "blue", "violet"] as const;
export type TagTone = (typeof TAG_TONES)[number];

/** A tag's dot colour, stable per name. */
export function tagTone(name: string): TagTone {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return TAG_TONES[hash % TAG_TONES.length]!;
}

/** Back / forward over the page's own visits. */
export interface NavHistory {
  readonly entries: ReadonlyArray<string>;
  readonly index: number;
}

export const EMPTY_HISTORY: NavHistory = { entries: [], index: -1 };

/** Records arriving at `href`: a step back, a step forward, or a new visit that drops the forward part. */
export function visit(history: NavHistory, href: string): NavHistory {
  if (history.entries[history.index] === href) return history;
  if (history.entries[history.index - 1] === href) return { ...history, index: history.index - 1 };
  if (history.entries[history.index + 1] === href) return { ...history, index: history.index + 1 };
  const entries = [...history.entries.slice(0, history.index + 1), href].slice(-100);
  return { entries, index: entries.length - 1 };
}

export const canGoBack = (history: NavHistory) => history.index > 0;
export const canGoForward = (history: NavHistory) => history.index < history.entries.length - 1;

/** The list's order when a column header was clicked; null keeps the order the computer sent. */
export type SortKey = "name" | "kind" | "mtime" | "size";
export interface FileSort {
  readonly key: SortKey;
  readonly descending: boolean;
}

/** A header click: the same column flips; a new one starts A→Z, newest first, largest first. */
export const nextSort = (current: FileSort | null, key: SortKey): FileSort =>
  current?.key === key
    ? { key, descending: !current.descending }
    : { key, descending: key === "mtime" || key === "size" };

/** Folders stay on top; ties fall back to the name so the order is stable. */
export function sortEntries(
  entries: ReadonlyArray<FileEntry>,
  sort: FileSort | null,
): ReadonlyArray<FileEntry> {
  if (sort === null) return entries;
  const byName = fileNameCollator();
  const direction = sort.descending ? -1 : 1;
  return entries.toSorted((left, right) => {
    const folders = Number(right.type === "dir") - Number(left.type === "dir");
    if (folders !== 0) return folders;
    const primary =
      sort.key === "size"
        ? left.size - right.size
        : sort.key === "mtime"
          ? Date.parse(left.mtime) - Date.parse(right.mtime)
          : sort.key === "kind"
            ? byName.compare(fileKind(left), fileKind(right))
            : byName.compare(left.name, right.name);
    return primary !== 0 ? primary * direction : byName.compare(left.name, right.name);
  });
}

/** Bytes of the listed files (folders count as nothing: their size is not known). */
export const totalSize = (entries: ReadonlyArray<Pick<FileEntry, "size" | "type">>) =>
  entries.reduce((sum, entry) => sum + (entry.type === "dir" ? 0 : entry.size), 0);

/**
 * Why `entries` cannot move into `folder`: every one is already there ("same"), or the folder
 * is one of them or sits inside one ("inside"). Null when the move does something.
 */
export function moveBlocked(
  entries: ReadonlyArray<Pick<FileEntry, "path" | "type">>,
  folder: string,
): "same" | "inside" | null {
  if (entries.length === 0) return "same";
  if (
    entries.some(
      (entry) =>
        entry.type === "dir" && (folder === entry.path || folder.startsWith(`${entry.path}/`)),
    )
  )
    return "inside";
  return entries.every((entry) => parentPath(entry.path) === folder) ? "same" : null;
}

/**
 * Uploads on their way into `folder` that the listing does not show yet, as the name the folder
 * will get: the file itself, or the top folder of a dropped tree (once).
 */
export function uploadsInto<
  Item extends { readonly targetPath: string; readonly size: number; readonly loaded: number },
>(
  items: ReadonlyArray<Item>,
  folder: string,
  listed: ReadonlySet<string>,
): ReadonlyArray<{
  readonly path: string;
  readonly name: string;
  readonly folder: boolean;
  readonly size: number;
  readonly loaded: number;
}> {
  const rows = new Map<
    string,
    { path: string; name: string; folder: boolean; size: number; loaded: number }
  >();
  const prefix = folder === "" ? "" : `${folder}/`;
  for (const item of items) {
    if (!item.targetPath.startsWith(prefix)) continue;
    const rest = item.targetPath.slice(prefix.length);
    if (rest === "") continue;
    const name = rest.split("/", 1)[0]!;
    const path = joinPath(folder, name);
    if (listed.has(path)) continue;
    const row = rows.get(path);
    if (row) {
      row.size += item.size;
      row.loaded += item.loaded;
    } else {
      rows.set(path, {
        path,
        name,
        folder: rest.includes("/"),
        size: item.size,
        loaded: item.loaded,
      });
    }
  }
  return [...rows.values()];
}
