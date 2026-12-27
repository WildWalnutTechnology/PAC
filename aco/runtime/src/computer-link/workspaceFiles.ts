// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error, effecttsgo/global-date -- SFTP over ssh, outside Effect like sftp.ts.
/**
 * File panel operations for a device link folder run on the device over sftp: the project lives
 * there, and the link folder here only holds the instructions for the Agent. Paths stay inside
 * the linked project. SFTP uses forward slashes, including for Windows drive paths.
 */
import * as NodeChildProcess from "node:child_process";

import {
  isWindowsDrivePath,
  stripSlashPrefixedWindowsDrive,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import { isProjectFaviconPath } from "@t3tools/shared/projectFavicon";
import { scoreSubsequenceMatch } from "@t3tools/shared/searchRanking";

import {
  isDirectory,
  SFTP_OPEN,
  SFTP_STATUS,
  SftpClient,
  SftpError,
  spawnSftpProcess,
  type SftpTransport,
} from "./sftp.ts";
import { joinRemotePath, remoteDirectoryWord, type LinkedDeviceFolder } from "./linkedDeviceGit.ts";

export type LinkedDeviceFileErrorCode =
  /** Nothing at the path. */
  | "missing"
  /** The path is not a regular file (a directory, a socket, …). */
  | "not-file"
  /** The path escapes the linked project or names its git data. */
  | "escape"
  /** The device could not be reached or answered. */
  | "failure";

export class LinkedDeviceFileError extends Error {
  readonly code: LinkedDeviceFileErrorCode;
  constructor(code: LinkedDeviceFileErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const failure = (slug: string, cause: unknown): LinkedDeviceFileError => {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new LinkedDeviceFileError(
    "failure",
    `cannot reach device ${slug}${detail ? `: ${detail}` : "."}`,
  );
};

const asFileError = (slug: string, cause: unknown): LinkedDeviceFileError => {
  if (cause instanceof LinkedDeviceFileError) return cause;
  if (cause instanceof SftpError && cause.code === SFTP_STATUS.noSuchFile) {
    return new LinkedDeviceFileError("missing", cause.message);
  }
  return failure(slug, cause);
};

// Sessions: one pooled sftp session per device, spawned again when it breaks.

export type LinkedDeviceSftpSpawn = (slug: string) => SftpTransport;

let spawnOverride: LinkedDeviceSftpSpawn | null = null;

/** Tests substitute the ssh process; production always uses `ssh -s <slug> sftp`. */
export function setLinkedDeviceSftpSpawn(spawn: LinkedDeviceSftpSpawn | null): void {
  spawnOverride = spawn;
}

const sessions = new Map<string, Promise<SftpClient>>();

function deviceSession(slug: string): Promise<SftpClient> {
  const pooled = sessions.get(slug);
  if (pooled !== undefined) {
    return pooled.then(
      (client) => {
        if (!client.broken) return client;
        sessions.delete(slug);
        return deviceSession(slug);
      },
      () => {
        sessions.delete(slug);
        return deviceSession(slug);
      },
    );
  }
  const started = SftpClient.start((spawnOverride ?? spawnSftpProcess)(slug));
  sessions.set(slug, started);
  // A session nobody could start is not pooled: the next operation tries again.
  started.catch(() => {
    if (sessions.get(slug) === started) sessions.delete(slug);
  });
  return started;
}

/** Ends every pooled session; for tests. */
export function closeLinkedDeviceSftpSessions(): void {
  for (const session of sessions.values()) {
    void session.then(
      (client) => client.close(),
      () => undefined,
    );
  }
  sessions.clear();
}

// Paths: the device root of the linked project, and containment inside it.

const BASE_TTL_MS = 5 * 60_000;
const bases = new Map<string, { readonly base: string; readonly at: number }>();

const joinRemote = (root: string, sub: string): string =>
  sub === "" ? root : `${root.replace(/\/+$/u, "")}/${sub}`;

/** Use OpenSSH drive notation for Windows project markers and realpath replies. */
function sftpDrivePath(path: string): string {
  const drive = stripSlashPrefixedWindowsDrive(path);
  return isWindowsDrivePath(drive) ? "/" + drive.replaceAll("\\", "/") : path;
}

/** The linked project root as the device sees it: `~` expanded, links resolved, then subPath. */
async function remoteBase(client: SftpClient, folder: LinkedDeviceFolder): Promise<string> {
  const key = JSON.stringify([folder.slug, folder.remotePath, folder.subPath]);
  const cached = bases.get(key);
  if (cached && Date.now() - cached.at < BASE_TTL_MS) return cached.base;
  let remote = folder.remotePath;
  if (remote === "~" || remote.startsWith("~/")) {
    const home = await client.realpath(".");
    remote = remote === "~" ? home : `${home.replace(/\/+$/u, "")}/${remote.slice(2)}`;
  }
  const root = sftpDrivePath(await client.realpath(sftpDrivePath(remote)));
  if (!root.startsWith("/")) {
    throw new LinkedDeviceFileError("failure", `the device answered a relative path for ${remote}`);
  }
  const base = joinRemote(root, folder.subPath);
  bases.set(key, { base, at: Date.now() });
  return base;
}

/** Forgets resolved device roots; for tests and after linking or unlinking a project. */
export function clearLinkedDeviceFileCaches(): void {
  bases.clear();
}

/**
 * `relativePath` inside the project as one device path, or null when it escapes the root or
 * names git data. Lexical only: the device resolves links as it serves the path.
 */
export function resolveDeviceFilePath(
  base: string,
  relativePath: string,
  logicalBase = base,
): string | null {
  if (/[\u0000-\u001f\u007f]/u.test(relativePath)) return null;
  const windows = /^\/[a-z]:($|\/)/iu.test(base);
  const requested = windows ? relativePath.replaceAll("\\", "/") : relativePath;
  const absolute =
    requested.startsWith("/") ||
    isWindowsDrivePath(requested) ||
    requested === "~" ||
    requested.startsWith("~/");
  const path = absolute
    ? (workspaceRelativeFilePath(requested, logicalBase) ??
      workspaceRelativeFilePath(requested, base))
    : requested;
  if (path === null) return null;
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    if (
      segment === ".git" ||
      (windows &&
        (/[<>:"|?*]|[. ]$/u.test(segment) ||
          /^(?:\.git$|git~1$|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))/iu.test(segment)))
    )
      return null;
    segments.push(segment);
  }
  return joinRemote(base, segments.join("/"));
}

async function deviceFileLocation(client: SftpClient, folder: LinkedDeviceFolder, path: string) {
  const base = await remoteBase(client, folder);
  const logical = joinRemote(sftpDrivePath(folder.remotePath), folder.subPath);
  let target = resolveDeviceFilePath(base, path, logical);
  if (target === null && (path === "~" || path.startsWith("~/"))) {
    const home = sftpDrivePath(await client.realpath("."));
    target = resolveDeviceFilePath(base, joinRemote(home, path.slice(2)), logical);
  }
  return { base, target };
}

// Listing, for the file tree.

export interface DeviceDirectoryListing {
  /** Immediate children, in the device order, kinds resolved through links where possible. */
  readonly entries: ReadonlyArray<{
    /** The child name alone, not a path. */
    readonly name: string;
    readonly kind: "file" | "directory";
  }>;
  /** The listed directory is reached through a link, so git cannot classify beyond it. */
  readonly throughSymlink: boolean;
  /**
   * `/`-separated ancestor prefixes of the listed directory whose `.git` exists on the device;
   * the nearest is a nested repository the ignore check must run in.
   */
  readonly nestedGitRoots: ReadonlyArray<string>;
}

const SYMLINK_RESOLVE_BATCH = 16;

export async function listDeviceDirectory(
  folder: LinkedDeviceFolder,
  directoryPath: string,
): Promise<DeviceDirectoryListing> {
  try {
    const client = await deviceSession(folder.slug);
    const { base, target } = await deviceFileLocation(client, folder, directoryPath);
    if (target === null) throw new LinkedDeviceFileError("escape", directoryPath);
    const segments = target.slice(base.length).split("/").filter(Boolean);
    const children = await client.list(target);
    const realTarget = await client.realpath(target).catch(() => target);

    // Real paths of the listed directory and its ancestors down to the project root, so an
    // expansion cannot circle through a link back onto one of them.
    let visited: Promise<ReadonlyArray<string>> | undefined;
    const loadVisited = () =>
      (visited ??= (async () => {
        const folders: string[] = [];
        let current = base;
        folders.push(await client.realpath(current).catch(() => current));
        for (const segment of segments) {
          current = `${current}/${segment}`;
          folders.push(await client.realpath(current).catch(() => current));
        }
        return folders;
      })());

    const contains = (parent: string, child: string) =>
      child === parent || child.startsWith(`${parent.replace(/\/+$/u, "")}/`);

    const resolveLinkKind = async (name: string): Promise<"file" | "directory" | undefined> => {
      const resolved = await client.realpath(`${target}/${name}`).catch(() => undefined);
      if (resolved === undefined || resolved.split("/").includes(".git")) return undefined;
      const attrs = await client.stat(resolved).catch(() => undefined);
      if (attrs === undefined || attrs.permissions === null) return undefined;
      if ((attrs.permissions & 0o170000) === 0o100000) return "file";
      if (!isDirectory(attrs)) return undefined;
      const folders = await loadVisited();
      // A link at or inside the chain back to the root would expand forever.
      return folders.some((ancestor) => contains(resolved, ancestor)) ? undefined : "directory";
    };

    const entries: DeviceDirectoryListing["entries"][number][] = [];
    for (let offset = 0; offset < children.length; offset += SYMLINK_RESOLVE_BATCH) {
      const batch = await Promise.all(
        children.slice(offset, offset + SYMLINK_RESOLVE_BATCH).map(async (child) => {
          if (child.name === ".git") return undefined;
          const permissions = child.attrs.permissions;
          if (permissions !== null) {
            if (isDirectory(child.attrs)) return { name: child.name, kind: "directory" as const };
            if ((permissions & 0o170000) === 0o100000) {
              return { name: child.name, kind: "file" as const };
            }
          }
          const kind = await resolveLinkKind(child.name);
          return kind === undefined ? undefined : { name: child.name, kind };
        }),
      );
      for (const entry of batch) if (entry !== undefined) entries.push(entry);
    }

    // Ancestor prefixes that are their own repository (a `.git` of either kind exists there).
    const nestedGitRoots: string[] = [];
    for (let index = 1; index <= segments.length; index += 1) {
      const prefix = segments.slice(0, index).join("/");
      const dotGit = await client.exists(`${base}/${prefix}/.git`).catch(() => null);
      if (dotGit !== null) nestedGitRoots.push(prefix);
    }

    return {
      entries,
      throughSymlink: realTarget !== target,
      nestedGitRoots,
    };
  } catch (cause) {
    throw asFileError(folder.slug, cause);
  }
}

// Reading and writing regular files.

export interface DeviceFileRead {
  readonly bytes: Buffer;
  /** The whole file, also when only part of it fits `maxBytes`. */
  readonly size: number;
  readonly truncated: boolean;
}

export async function readDeviceFile(
  folder: LinkedDeviceFolder,
  relativePath: string,
  maxBytes: number,
): Promise<DeviceFileRead> {
  try {
    const client = await deviceSession(folder.slug);
    const { target } = await deviceFileLocation(client, folder, relativePath);
    if (target === null) throw new LinkedDeviceFileError("escape", relativePath);
    const handle = await client.open(target, SFTP_OPEN.read);
    try {
      const attrs = await client.fstat(handle);
      if (attrs.permissions !== null && (attrs.permissions & 0o170000) !== 0o100000) {
        throw new LinkedDeviceFileError("not-file", relativePath);
      }
      const size = attrs.size ?? 0;
      const bytesToRead = Math.min(size, maxBytes);
      const parts: Buffer[] = [];
      for await (const piece of client.readAll(handle, bytesToRead)) parts.push(piece);
      return {
        bytes: Buffer.concat(parts, bytesToRead),
        size,
        truncated: size > maxBytes,
      };
    } finally {
      await client.closeHandle(handle).catch(() => undefined);
    }
  } catch (cause) {
    throw asFileError(folder.slug, cause);
  }
}

/** `mkdir -p` the parent chain of a device path. */
async function makeDeviceParents(client: SftpClient, directory: string): Promise<void> {
  const segments = directory.split("/").filter(Boolean);
  let current = "";
  for (const segment of segments) {
    current = `${current}/${segment}`;
    const attrs = await client.exists(current);
    if (attrs !== null) {
      if (!isDirectory(attrs)) throw new LinkedDeviceFileError("not-file", current);
      continue;
    }
    await client.mkdir(current);
  }
}

async function* once(contents: Uint8Array): AsyncGenerator<Uint8Array> {
  yield contents;
}

export async function writeDeviceFile(
  folder: LinkedDeviceFolder,
  relativePath: string,
  contents: Uint8Array,
): Promise<void> {
  try {
    const client = await deviceSession(folder.slug);
    const { target } = await deviceFileLocation(client, folder, relativePath);
    if (target === null) throw new LinkedDeviceFileError("escape", relativePath);
    const parent = target.slice(0, target.lastIndexOf("/")) || "/";
    await makeDeviceParents(client, parent);
    const handle = await client.open(
      target,
      SFTP_OPEN.write | SFTP_OPEN.create | SFTP_OPEN.truncate,
    );
    try {
      await client.writeAll(handle, once(contents));
    } finally {
      await client.closeHandle(handle).catch(() => undefined);
    }
    invalidateDeviceProjectPaths(folder);
  } catch (cause) {
    throw asFileError(folder.slug, cause);
  }
}

/** An empty file that must not exist yet, as the new-file action of the panel creates it. */
export async function createDeviceFile(
  folder: LinkedDeviceFolder,
  relativePath: string,
): Promise<void> {
  try {
    const client = await deviceSession(folder.slug);
    const { target } = await deviceFileLocation(client, folder, relativePath);
    if (target === null) throw new LinkedDeviceFileError("escape", relativePath);
    const handle = await client.open(
      target,
      SFTP_OPEN.write | SFTP_OPEN.create | SFTP_OPEN.exclusive,
    );
    await client.closeHandle(handle).catch(() => undefined);
    invalidateDeviceProjectPaths(folder);
  } catch (cause) {
    throw asFileError(folder.slug, cause);
  }
}

/** The first `length` bytes of a file, for a mime guess or the byte order mark; null when absent. */
export async function readDeviceFileHead(
  folder: LinkedDeviceFolder,
  relativePath: string,
  length: number,
): Promise<Buffer | null> {
  try {
    const client = await deviceSession(folder.slug);
    const { target } = await deviceFileLocation(client, folder, relativePath);
    if (target === null) return null;
    const handle = await client.open(target, SFTP_OPEN.read);
    try {
      const first = await client.read(handle, 0, length);
      return first ?? Buffer.alloc(0);
    } finally {
      await client.closeHandle(handle).catch(() => undefined);
    }
  } catch (cause) {
    if (cause instanceof SftpError && cause.code === SFTP_STATUS.noSuchFile) return null;
    throw asFileError(folder.slug, cause);
  }
}

export interface DevicePathStat {
  readonly kind: "file" | "directory" | "other";
  readonly size: number;
}

/** What is at a device path inside the project, or null when nothing is. */
export async function statDevicePath(
  folder: LinkedDeviceFolder,
  relativePath: string,
): Promise<DevicePathStat | null> {
  try {
    const client = await deviceSession(folder.slug);
    const { target } = await deviceFileLocation(client, folder, relativePath);
    if (target === null) return null;
    const attrs = await client.exists(target);
    if (attrs === null || attrs.permissions === null) return null;
    const type = attrs.permissions & 0o170000;
    return {
      kind: type === 0o100000 ? "file" : isDirectory(attrs) ? "directory" : "other",
      size: attrs.size ?? 0,
    };
  } catch (cause) {
    throw asFileError(folder.slug, cause);
  }
}

// Path search, for the tree's search field and the mention picker: one listing of the
// project's files over ssh, ranked here with the same subsequence scoring the index merge uses.

const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"] as const;

const sshExec = (
  slug: string,
  script: string,
): Promise<{ readonly code: number | null; readonly stdout: Buffer }> =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "ssh",
      [...SSH_OPTIONS, "--", slug, script],
      { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 },
      (error, stdout, stderr) => {
        void stderr;
        if (error && typeof error.code !== "number") {
          reject(error);
          return;
        }
        resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout });
      },
    );
  });

export interface DeviceProjectPaths {
  /** `/`-separated paths of the files, relative to the project root. */
  readonly files: ReadonlyArray<string>;
}

const PATHS_TTL_MS = 4_000;
const projectPathsCache = new Map<
  string,
  { readonly at: number; readonly value: Promise<DeviceProjectPaths> }
>();

/** The shell word of the linked project's root: `~` expands on the device, links stay logical. */
function remoteShellRoot(folder: LinkedDeviceFolder): string {
  return joinRemotePath(folder.remotePath, folder.subPath);
}

const nulSplit = (bytes: Buffer): string[] =>
  bytes
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0);

async function listDeviceProjectFiles(folder: LinkedDeviceFolder): Promise<DeviceProjectPaths> {
  const root = remoteDirectoryWord(remoteShellRoot(folder));
  // Tracked and untracked-but-not-ignored files; outside a repository everything find names,
  // without the noise folders git would ignore anyway.
  const listed = await sshExec(
    folder.slug,
    `cd ${root} && git -c core.fsmonitor=false ls-files -z --cached --others --exclude-standard --`,
  ).catch(() => null);
  if (listed !== null && listed.code === 0) {
    return { files: nulSplit(listed.stdout) };
  }
  const found = await sshExec(
    folder.slug,
    `cd ${root} && find . \\( -name .git -o -name node_modules \\) -prune -o -type f -print0`,
  );
  if (found.code !== 0) {
    throw new LinkedDeviceFileError(
      "failure",
      `the device could not list ${remoteShellRoot(folder)}`,
    );
  }
  return {
    files: nulSplit(found.stdout).map((entry) => entry.replace(/^\.\//u, "")),
  };
}

function deviceProjectPaths(folder: LinkedDeviceFolder): Promise<DeviceProjectPaths> {
  const key = `${folder.slug} ${folder.remotePath} ${folder.subPath}`;
  const cached = projectPathsCache.get(key);
  if (cached && Date.now() - cached.at < PATHS_TTL_MS) return cached.value;
  const value = listDeviceProjectFiles(folder);
  projectPathsCache.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (projectPathsCache.get(key)?.value === value) projectPathsCache.delete(key);
  });
  return value;
}

/** Writes through the panel change the listing, so the next search reads it again. */
function invalidateDeviceProjectPaths(folder: LinkedDeviceFolder): void {
  const prefix = `${folder.slug} `;
  for (const key of projectPathsCache.keys()) {
    if (key.startsWith(prefix)) projectPathsCache.delete(key);
  }
}

export interface DevicePathSearchInput {
  /** Already trimmed and lowercased, as normalizeSearchQuery prepares it. */
  readonly query: string;
  readonly limit: number;
  readonly kind?: "file" | "directory";
  readonly imageOnly?: boolean;
}

export interface DevicePathSearchResult {
  readonly entries: ReadonlyArray<{ readonly path: string; readonly kind: "file" | "directory" }>;
  readonly truncated: boolean;
}

export async function searchDeviceFiles(
  folder: LinkedDeviceFolder,
  input: DevicePathSearchInput,
): Promise<DevicePathSearchResult> {
  const { files } = await deviceProjectPaths(folder);
  const directories = new Set<string>();
  for (const file of files) {
    const segments = file.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      directories.add(segments.slice(0, index).join("/"));
    }
  }
  const candidates: Array<{ readonly path: string; readonly kind: "file" | "directory" }> = [];
  if (input.kind !== "directory") {
    for (const file of files) {
      if (input.imageOnly === true && !isProjectFaviconPath(file)) continue;
      candidates.push({ path: file, kind: "file" });
    }
  }
  if (input.kind !== "file" && input.imageOnly !== true) {
    for (const directory of directories) candidates.push({ path: directory, kind: "directory" });
  }
  if (input.query === "") {
    const entries = candidates
      .toSorted((left, right) => left.path.localeCompare(right.path))
      .slice(0, input.limit);
    return { entries, truncated: candidates.length > input.limit };
  }
  const scored = candidates.flatMap((candidate) => {
    const score = scoreSubsequenceMatch(candidate.path.toLowerCase(), input.query);
    return score === null ? [] : [{ candidate, score }];
  });
  scored.sort(
    (left, right) =>
      left.score - right.score || left.candidate.path.localeCompare(right.candidate.path),
  );
  return {
    entries: scored.slice(0, input.limit).map((entry) => entry.candidate),
    truncated: scored.length > input.limit,
  };
}
