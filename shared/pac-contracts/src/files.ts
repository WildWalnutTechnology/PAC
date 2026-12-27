/** 05 文件: file service routes and types (list, upload, ops, versions, outputs, search, devices). */

export const FILES = {
  list: "/pac/files/list", // GET ?path=&cursor=&limit=&sort=name|mtime&showHidden=0 ; or ?view=recent|artifacts|trash (virtual roots), artifacts also &since=<ISO>
  content: "/pac/files/content", // GET ?path=&inline=1&version= (supports Range / If-Range) ; folder => streamed .tar
  uploads: "/pac/files/uploads", // POST UploadStart -> UploadState
  uploadChunk: (id: string) => `/pac/files/uploads/${id}`, // PUT ?offset= raw bytes -> UploadState ; GET -> UploadState
  uploadCommit: (id: string) => `/pac/files/uploads/${id}/commit`, // POST UploadCommit -> FileEntry
  ops: "/pac/files/ops", // POST FileOp -> { ok: true, entry?: FileEntry, trashId?: string }
  meta: "/pac/files/meta", // GET ?path= -> FileMeta
  search: "/pac/files/search", // POST FileSearchRequest -> { results: FileSearchResult[] }
  roots: "/pac/files/roots", // GET -> { roots: FileRoot[] }
} as const;

/**
 * One folder for everything the user uploads, home-relative: the Bot page puts files there, and files
 * attached to a workspace message are copied in when the message is sent.
 */
export const PAC_UPLOADS_DIR = "Documents/PAC/上传";

export type FileSourceKind = "user" | "thread" | "bot" | "device" | "browser" | "app" | "unknown";
export interface FileSource {
  kind: FileSourceKind;
  label: string; // "你上传", thread title, bot name, device name...
  /** Distinguish a generic fallback from a real title that happens to match it. */
  defaultLabel?: boolean;
  threadId?: string;
  botId?: string;
  /** Captured from the run that wrote this version, never from current thread settings. */
  runId?: string;
  model?: string;
  deviceId?: string;
  at: string; // ISO time
}
export interface FileEntry {
  path: string; // relative to the pac user's home, posix
  name: string;
  type: "file" | "dir" | "symlink";
  size: number;
  mtime: string;
  mime?: string;
  source?: FileSource;
  tags?: string[];
  /** Set on entries of the trash view (list?view=trash): restore with { op: "restore", trashId }. */
  trashId?: string;
  originalPath?: string;
  /** Trash view: when the item is purged for good (ISO). */
  purgeAt?: string;
  /** Session-output view (会话产出): the registration behind this entry. */
  artifact?: FileArtifact;
}
export interface FileRoot {
  id:
    | "desktop"
    | "documents"
    | "downloads"
    | "projects"
    | "recent"
    | "artifacts"
    | "trash"
    | string;
  label: string;
  path?: string;
}
export interface FileListResponse {
  path: string;
  entries: FileEntry[];
  nextCursor?: string;
}
export interface UploadStart {
  path: string; // target path relative to home
  size: number;
  sha256: string; // hex of the whole file
}
export interface UploadState {
  uploadId: string;
  path: string;
  size: number;
  received: number; // bytes received so far (resume from here)
}
export interface UploadCommit {
  onConflict?: "keep-both" | "replace" | "skip" | "fail"; // default fail -> 409
}
export type FileOp =
  | { op: "mkdir"; path: string; exclusive?: boolean }
  | { op: "rename"; path: string; name: string }
  | { op: "move"; from: string; to: string; intoDirectory?: boolean }
  | { op: "copy"; from: string; to: string }
  | { op: "trash"; path: string }
  | { op: "restore"; trashId: string }
  | { op: "restoreVersion"; path: string; versionId: string }
  | { op: "tag"; path: string; tags: string[] };
export interface FileVersion {
  versionId: string;
  at: string;
  size: number;
  source?: FileSource;
  sha256?: string;
  /** Why it was kept: before-replace | before-restore | before-write | turn | artifact | snapshot */
  reason?: string;
}
export interface FileMeta {
  entry: FileEntry;
  versions: FileVersion[];
  /** Only set if the current bytes still match a registered output. */
  currentArtifact?: FileArtifact;
  /** Session outputs (会话产出) registered for this path, newest first. */
  artifacts?: FileArtifact[];
}

/**
 * 05 文件: routes and types beyond the basic list / upload / ops set in
 * index.ts (FILES). Versions, session outputs, search and 问 PAC, preview and
 * open-with, other computers' files, capacity and export, change events.
 */

export const FILE_ROUTES = {
  /** GET text/event-stream ?path= : FileWatchEvent frames for that folder (and "*" for any change). */
  watch: "/pac/files/watch",
  /** GET ?path=&size=256 : image thumbnail (falls back to the image itself), 404 when none. */
  thumb: "/pac/files/thumb",
  /** GET ?path= -> FileOpenWith */
  openWith: "/pac/files/open-with",
  /** POST FileOpenRequest -> { ok: true, window?, note? } */
  open: "/pac/files/open",
  /** GET ?threadId=&path=&limit= -> { artifacts: FileArtifact[] } */
  artifacts: "/pac/files/artifacts",
  /** POST FileAskRequest -> FileAskAnswer (read-only) */
  ask: "/pac/files/ask",
  /** GET -> FileTagsResponse: every tag in use, most used first */
  tags: "/pac/files/tags",
  /** GET -> FileUsage */
  usage: "/pac/files/usage",
  /** POST { previewId, target } from MAINTENANCE.cleanup?includeFiles=1, single use. */
  cleanup: "/pac/files/cleanup",
  /** GET ?path= -> application/gzip stream (<name>.tar.gz with .pac-export.json inside) */
  export: "/pac/files/export",
  /** GET -> { devices: FileDeviceRoot[] } (devices that lend file access) */
  devices: "/pac/files/devices",
  /** GET ?device=&path= -> FileDeviceListing (path "" = the granted folders) */
  deviceList: "/pac/files/devices/list",
  /** GET ?device=&path= -> the file's bytes (pulled on demand, cached; x-pac-stale: 1 when offline) */
  deviceContent: "/pac/files/devices/content",
  /** POST { device, path, from } -> DeviceCallResult-like { ok, ... } : write a cloud file back to the device */
  devicePush: "/pac/files/devices/push",
  /** POST FileDeviceImportRequest -> FileDeviceImportResponse : pull a device file into a cloud folder */
  deviceImport: "/pac/files/devices/import",
  /** GET -> FileSharesResponse (我共享的) ; POST FileShareCreate -> FileShare (共享…) */
  shares: "/pac/files/shares",
  /** DELETE -> FileShare : 撤销 (the link stops at once) */
  share: (id: string) => `/pac/files/shares/${encodeURIComponent(id)}`,
  /** POST EverythingQueryRequest -> EverythingQueryResponse : instant Everything-syntax index search. */
  everything: "/pac/files/everything",
} as const;

export type EverythingCategory =
  | "all"
  | "folder"
  | "document"
  | "code"
  | "image"
  | "video"
  | "audio"
  | "archive";

export type EverythingSortKey = "name" | "path" | "size" | "mtime";

export interface EverythingQueryRequest {
  query?: string;
  category?: EverythingCategory;
  matchCase?: boolean;
  matchPath?: boolean;
  regex?: boolean;
  includeHidden?: boolean;
  sort?: EverythingSortKey;
  descending?: boolean;
  limit?: number;
  /** When true, triggers an immediate index refresh before querying. */
  refresh?: boolean;
}

export interface EverythingQueryResponse {
  results: FileEntry[];
  total: number;
  indexedCount: number;
  indexing: boolean;
  durationMs: number;
}

/**
 * 共享…: a time-limited download link for one file. There is one user per computer, so this is
 * the whole meaning of sharing: anyone with the link can download the file until it expires or is
 * revoked. Served at /pac/share/<token>/<name> without a session; from outside through the
 * computer's public entry (<publicBase>/share/<token>/<name>).
 */
export interface FileShare {
  shareId: string;
  path: string;
  name: string;
  size: number;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  downloads: number;
  lastDownloadAt?: string;
  status: "active" | "expired" | "revoked";
  /** The public link, while active and when the computer has a public entry. */
  url?: string;
  /** The same link on the runtime itself (/pac/share/...). */
  localPath: string;
}

export interface FileShareCreate {
  path: string;
  /** Default 72, at most 720 (30 days). */
  expiresInHours?: number;
}

export interface FileSharesResponse {
  shares: FileShare[];
  /** The public entry: links open from outside only while it is connected. */
  ingress: { configured: boolean; connected: boolean };
  /** Largest file the public entry passes in one response. */
  publicMaxBytes: number;
}

/** Extra file operations (POST FILES.ops), on top of FileOp in index.ts. */
export type FileOpExtra =
  | { op: "purge"; trashId: string } // delete one trashed item for good
  | { op: "emptyTrash" }
  | { op: "import"; archive: string; to: string }; // unpack an exported .tar.gz / .tar into a folder

export interface FileTagsResponse {
  tags: { name: string; count: number }[];
}

export interface FileSearchRequest {
  query?: string;
  limit?: number;
  /** Source kind ("bot") or a label fragment ("数据 Bot"). */
  source?: FileSourceKind | string;
  tag?: string;
  /** File kind: sheet | doc | image | pdf | code | text | audio | video | archive */
  kind?: string;
  /** ISO times; filter on the last write. */
  since?: string;
  until?: string;
  /** Only under this folder (home-relative). */
  under?: string;
}

export interface FileSearchResult extends FileEntry {
  match: "name" | "content" | "metadata" | "tag" | "source" | "filter";
  snippet?: string;
}

export interface FileArtifact {
  id: number;
  path: string;
  title?: string;
  description?: string;
  /** Intended use at creation time, distinct from what the file contains. */
  purpose?: string;
  projectId?: string;
  projectTitle?: string;
  threadId?: string;
  botId?: string;
  /** Snapshot taken when the artifact was registered: the card opens this version. */
  versionId?: string;
  /** true when found from the turn's change list, false when the agent registered it. */
  auto: boolean;
  at: string;
  source?: FileSource;
  /** The file still exists at `path`. */
  exists?: boolean;
}

export interface FileOpenWith {
  path: string;
  /** Built-in preview the App can show, if any. */
  preview: "image" | "pdf" | "markdown" | "code" | "text" | "audio" | "video" | null;
  /** Desktop apps (06) that open this kind of file. */
  apps: { appId: string; title: string; installed: boolean }[];
  /** Can be opened inside the Agent 电脑 (07). */
  computer: boolean;
}

export interface FileOpenRequest {
  path: string;
  /** "preview" (文件 window), "locate" (file page at the folder), an app id, or "computer". */
  with?: string;
}

export interface FileAskRequest {
  question: string;
  limit?: number;
}

export type FileCitation =
  | {
      kind: "file";
      path: string;
      name: string;
      snippet?: string;
      versionId?: string;
      /** The file as listed now (source, size, time), when it still exists. */
      entry?: FileEntry;
    }
  | {
      kind: "session";
      threadId: string;
      title: string;
      snippet?: string;
      /** Last activity (ISO). */ at?: string;
    };

export interface FileAskAnswer {
  question: string;
  answer: string;
  citations: FileCitation[];
  /** "memory" when EverOS answered or retrieved; "search" for the plain index summary. */
  engine: "memory" | "search";
  /** Always true: 问 PAC never changes files or runs commands. */
  readOnly: true;
  read: { files: number; sessions: number };
}

export type FileCleanupTarget = "trash" | "versions" | "cache" | "uploads";
/** "docker": build cache only. "docker-images": all unused images, including untagged ones. */
export type FileDockerCleanupTarget = "docker" | "docker-images";

export interface FileUsage {
  disk: { total: number; used: number; free: number };
  /** Bytes PAC itself keeps: trash, history versions, device cache, thumbnails, unfinished uploads. */
  pac: { trash: number; versions: number; cache: number; uploads: number };
  /**
   * Docker build cache in `reclaimable` and all unused images in `unusedImages`.
   */
  docker?: { reclaimable: number; unusedImages?: number };
  /** Disk at or above 90 %. */
  warn: boolean;
  cleanable: {
    target: FileCleanupTarget | FileDockerCleanupTarget;
    label: string;
    bytes: number;
    /** Costs something to get back (a download), so it is offered but not chosen ahead. */
    optIn?: boolean;
  }[];
  /** Reminder shown with the subscription notice (5.12). */
  exportHint: string;
}

export interface FileDeviceRoot {
  deviceId: string;
  name: string;
  online: boolean;
  /** Folders the device granted; empty until it was reached once. */
  roots: { path: string; mode: "ro" | "rw" | string }[];
}

export interface FileDeviceEntry {
  /** Absolute path on the device. */
  path: string;
  name: string;
  type: "file" | "dir" | "symlink" | "other";
  size: number;
  mtime: string;
  /** Cached copy on the cloud computer (home-relative when inside home). */
  cached?: boolean;
}

export interface FileDeviceListing {
  deviceId: string;
  name: string;
  path: string;
  entries: FileDeviceEntry[];
  /** The device is offline: this is the last listing we saw. */
  stale: boolean;
  cachedAt?: string;
  truncated?: boolean;
}

export interface FileDeviceImportRequest {
  device: string;
  path: string;
  targetDir?: string;
  onConflict?: "keep-both" | "replace" | "skip" | "fail";
}

export interface FileDeviceImportResponse {
  path: string;
  name: string;
  size: number;
  skipped?: boolean;
  entry: FileEntry;
}

export type FileWatchEvent =
  | { type: "hello"; path: string }
  | { type: "changed"; path: string; names?: string[] };

/** The catalog install and the single-computer custom install share the Slides file protocol. */
export const PAC_SLIDES_APP = "pac.slides";
export const PAC_SLIDES_LOCAL_APP = "custom.pac-slides";
export const isSlidesApp = (id: string) => id === PAC_SLIDES_APP || id === PAC_SLIDES_LOCAL_APP;
export const SLIDES_FILE = /\.(pptx|ppsx|potx|pptm|ppsm|potm|ppt|pps|pot|odp|otp|deckcraft)$/i;
