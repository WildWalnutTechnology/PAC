// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- File operations and timestamped exports run directly on disk outside Effect.
/**
 * 5.12 容量、备份: disk and PAC usage, cleanup, project export as a streamed
 * .tar.gz with a manifest (sources, tags), and import that refuses absolute
 * paths, `..` and links.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeZlib from "node:zlib";

import type {
  FileCleanupTarget,
  FileDockerCleanupTarget,
  FileEntry,
  FileSource,
  FileUsage,
} from "@t3tools/pac-contracts";

import type { PacCaller } from "../module.ts";
import { isRecord, PacHttpError, randomId } from "../util.ts";
import { removeTree, scanTree, type Removal } from "./cleanupTree.ts";
import {
  applyDockerCleanup,
  dockerSpace,
  localDocker,
  scanDockerCleanup,
} from "./dockerCleanup.ts";
export { parseDockerSize, parseDockerDf } from "./dockerCleanup.ts";
import { availableName } from "./paths.ts";
import { contentDisposition, sourceForCaller, type FilesService } from "./service.ts";
import { tarDirectory } from "./tar.ts";

export const DISK_WARN_RATIO = 0.9;
const CLEANUP_UPLOAD_IDLE_MS = 3_600_000;
export const EXPORT_HINT =
  "订阅到期后云电脑上的数据会被清除。到期前请在文件页用「导出」把项目打包下载。";

export async function dirBytes(dir: string, budget = { left: 200_000 }): Promise<number> {
  let total = 0;
  let dirents: NodeFS.Dirent[];
  try {
    dirents = await NodeFS.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const dirent of dirents) {
    if (budget.left-- <= 0) break;
    const abs = NodePath.join(dir, dirent.name);
    if (dirent.isDirectory()) total += await dirBytes(abs, budget);
    else {
      try {
        total += (await NodeFS.promises.lstat(abs)).size;
      } catch {
        // vanished
      }
    }
  }
  return total;
}

function cleanableItems(
  trash: number,
  versions: number,
  cache: number,
  uploads: number,
  docker: { reclaimable: number; unusedImages: number } | undefined,
): FileUsage["cleanable"] {
  const items: FileUsage["cleanable"] = [
    { target: "trash", label: "回收站", bytes: trash },
    { target: "versions", label: "历史版本", bytes: versions },
    { target: "cache", label: "缓存", bytes: cache },
    { target: "uploads", label: "已闲置一小时以上的上传", bytes: uploads },
    { target: "docker", label: "Docker 构建缓存", bytes: docker?.reclaimable ?? 0 },
    {
      target: "docker-images",
      label: "未使用的镜像（含无标签镜像）",
      bytes: docker?.unusedImages ?? 0,
      optIn: true,
    },
  ];
  return items.filter((item) => item.bytes > 0);
}

const snapshots = new WeakMap<FilesService, { at: number; result: Promise<FileUsage> }>();

/** A pinned card (or a link outside the store) can keep all the bytes of an otherwise clearable group. */
async function versionSpace(files: FilesService) {
  const eligible = new Set(files.clearableVersions().map((row) => row.version_id));
  const shared = new Map<string, { ids: string[]; links: number; size: number }>();
  const ids: string[] = [];
  let total = 0;
  let clearable = 0;
  const dir = NodePath.join(files.dataDir, "versions");
  const entries = await NodeFS.promises.readdir(dir).catch(() => []);
  for (const id of entries.slice(0, 200_000)) {
    const stat = await NodeFS.promises.lstat(NodePath.join(dir, id)).catch(() => undefined);
    if (!stat?.isFile()) continue;
    if (stat.nlink === 1) {
      total += stat.size;
      if (eligible.has(id)) {
        clearable += stat.size;
        ids.push(id);
      }
      continue;
    }
    const key = `${stat.dev}:${stat.ino}`;
    let group = shared.get(key);
    if (!group) {
      group = { ids: [], links: stat.nlink, size: stat.size };
      shared.set(key, group);
      total += stat.size;
    }
    if (eligible.has(id)) group.ids.push(id);
  }
  for (const group of shared.values()) {
    if (group.ids.length !== group.links) continue;
    clearable += group.size;
    for (const id of group.ids) ids.push(id);
  }
  return { ids, total, clearable };
}

export async function usage(
  files: FilesService,
  extra: { cacheBytes?: () => number } = {},
  fresh = false,
): Promise<FileUsage> {
  const cached = snapshots.get(files);
  const at = Date.now();
  if (!fresh && cached && at - cached.at < 30_000) return cached.result;
  // Cache the in-flight scan too. A late completion must not undo a cleanup's invalidation.
  const snapshot = { at, result: readUsage(files, extra) };
  snapshots.set(files, snapshot);
  try {
    return await snapshot.result;
  } catch (error) {
    if (snapshots.get(files) === snapshot) snapshots.delete(files);
    throw error;
  }
}

async function readUsage(
  files: FilesService,
  extra: { cacheBytes?: () => number },
): Promise<FileUsage> {
  const stat = await NodeFS.promises.statfs(files.paths.home);
  const total = stat.blocks * stat.bsize;
  const free = stat.bavail * stat.bsize;
  const used = total - stat.bfree * stat.bsize;
  const [trash, versions, uploads, staleUploads, cacheDisk, docker] = await Promise.all([
    dirBytes(NodePath.join(files.dataDir, "trash")),
    versionSpace(files),
    dirBytes(NodePath.join(files.dataDir, "uploads")),
    files.staleUploadBytes(CLEANUP_UPLOAD_IDLE_MS),
    dirBytes(files.cacheDir),
    dockerSpace(),
  ]);
  const cache = Math.max(cacheDisk, extra.cacheBytes?.() ?? 0);
  return {
    disk: { total, used, free },
    pac: { trash, versions: versions.total, cache, uploads },
    ...(docker !== undefined ? { docker } : {}),
    warn: total > 0 && used / total >= DISK_WARN_RATIO,
    cleanable: cleanableItems(trash, versions.clearable, cache, staleUploads, docker),
    exportHint: EXPORT_HINT,
  };
}

type CleanupTarget = FileCleanupTarget | FileDockerCleanupTarget;

export interface FileCleanupScan {
  items: FileUsage["cleanable"];
  automatic?: true;
  skipped?: string[];
  apply: (target: CleanupTarget, stillIdle?: () => Promise<boolean>) => Promise<Removal>;
}

async function removeEntries<T>(
  items: readonly T[],
  remove: (item: T) => Promise<number | Removal | undefined>,
) {
  const result: Removal = { freed: 0 };
  for (const item of items) {
    try {
      const bytes = await remove(item);
      if (bytes === undefined) result.skipped = true;
      else if (typeof bytes === "number") result.freed += bytes;
      else {
        result.freed += bytes.freed;
        if (bytes.skipped) result.skipped = true;
        if (bytes.error) result.error ??= bytes.error;
      }
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === "ENOENT" ||
        (error instanceof PacHttpError && error.code === "not_found")
      ) {
        result.skipped = true;
      } else result.error ??= error instanceof Error ? error.message : String(error);
    }
  }
  return result;
}

/** Only the server keeps the identities. A later upload, trash item or version cannot join a scan. */
export async function scanFileCleanup(
  files: FilesService,
  forgetMissingCache?: () => void,
  options?: { automatic: true },
): Promise<FileCleanupScan> {
  const automatic = options?.automatic === true;
  const skipped: string[] = [];
  const run = automatic ? localDocker : undefined;
  // Offline device copies share the general cache. Only PAC's generated JPEGs are disposable.
  const thumbnails = async () => {
    const skip = () => {
      skipped.push("files:cache");
    };
    return scanTree(
      {
        root: files.dataDir,
        path: NodePath.join(files.cacheDir, "thumbs"),
        automatic: "thumbs",
        before: Date.now() - 3_600_000,
      },
      undefined,
      skip,
    ).catch(() => {
      skip();
      return undefined;
    });
  };
  const [trash, uploads, cache, docker, versions] = await Promise.all([
    automatic ? [] : files.scanTrash(),
    automatic ? [] : files.idleUploads(CLEANUP_UPLOAD_IDLE_MS),
    automatic
      ? thumbnails()
      : scanTree({ root: files.dataDir, path: files.cacheDir, skipIncoming: true }),
    scanDockerCleanup(run, automatic).catch((error) => {
      if (!automatic) throw error;
      skipped.push("files:docker");
      return undefined;
    }),
    automatic ? undefined : versionSpace(files),
  ]);
  const items = cleanableItems(
    trash.reduce((sum, item) => sum + item.scan.bytes, 0),
    versions?.clearable ?? 0,
    cache?.bytes ?? 0,
    uploads.reduce((sum, row) => sum + row.bytes, 0),
    docker,
  );
  return {
    items,
    ...(automatic && { automatic: true as const, skipped }),
    async apply(target, stillIdle) {
      if (!items.some((item) => item.target === target)) {
        throw new PacHttpError(400, "invalid_argument", "This item was not in the cleanup scan.");
      }
      try {
        switch (target) {
          case "trash":
            return await removeEntries(trash, (item) => files.removeScannedTrash(item));
          case "versions":
            return await removeEntries(versions?.ids ?? [], (id) => files.removeVersion(id));
          case "uploads":
            return await removeEntries(uploads, async (item) =>
              (await files.removeIdleUpload(item, CLEANUP_UPLOAD_IDLE_MS)) ? item.bytes : undefined,
            );
          case "cache": {
            if (!cache) return { freed: 0, skipped: true };
            const result = await removeTree(cache);
            if (!automatic) forgetMissingCache?.();
            return result;
          }
          case "docker":
          case "docker-images":
            if (!docker) return { freed: 0, skipped: true };
            try {
              return { freed: await applyDockerCleanup(docker, target, run, stillIdle) };
            } catch (error) {
              if (error instanceof PacHttpError && error.code === "preview_changed") {
                return { freed: 0, skipped: true };
              }
              const details = error instanceof PacHttpError ? error.details : null;
              const freed =
                isRecord(details) && typeof details.freedBytes === "number"
                  ? details.freedBytes
                  : 0;
              return { freed, error: error instanceof Error ? error.message : String(error) };
            }
        }
      } finally {
        snapshots.delete(files);
      }
    },
  };
}

interface ExportManifest {
  pac: "export";
  version: 1;
  root: string;
  exportedAt: string;
  sources: Record<string, FileSource>;
  tags: Record<string, string[]>;
}

const MANIFEST = ".pac-export.json";

/** GET /pac/files/export?path= : the folder as <name>.tar.gz, streamed. */
export async function exportResponse(files: FilesService, path: string | null): Promise<Response> {
  const { rel, abs } = await files.paths.resolve(path);
  const stat = await NodeFS.promises.stat(abs).catch(() => undefined);
  if (!stat?.isDirectory())
    throw new PacHttpError(400, "not_a_directory", "Export takes a folder (a project).");
  const name = rel === "" ? "home" : NodePath.posix.basename(rel);
  const prefix = rel === "" ? "" : `${rel}/`;
  const manifest: ExportManifest = {
    pac: "export",
    version: 1,
    root: rel,
    exportedAt: new Date().toISOString(),
    sources: {},
    tags: {},
  };
  const under = (row: { path: string }) =>
    rel === "" || row.path === rel || row.path.startsWith(prefix);
  for (const row of files.db
    .all<{ path: string; source: string }>("SELECT path, source FROM sources")
    .filter(under)) {
    try {
      manifest.sources[row.path.slice(prefix.length) || "."] = JSON.parse(row.source) as FileSource;
    } catch {
      // skip
    }
  }
  for (const row of files.db
    .all<{ path: string; tags: string }>("SELECT path, tags FROM tags")
    .filter(under)) {
    try {
      manifest.tags[row.path.slice(prefix.length) || "."] = JSON.parse(row.tags) as string[];
    } catch {
      // skip
    }
  }
  const tar = tarDirectory(abs, name, [
    { name: MANIFEST, data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
  ]);
  const gzip = NodeStream.Readable.fromWeb(
    tar as unknown as import("node:stream/web").ReadableStream,
  ).pipe(NodeZlib.createGzip({ level: 6 }));
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(NodeStream.Readable.toWeb(gzip) as unknown as ReadableStream<Uint8Array>, {
    status: 200,
    headers: {
      "content-type": "application/gzip",
      "content-disposition": contentDisposition(`${name}-${stamp}.tar.gz`, false),
      "cache-control": "no-store, no-transform",
    },
  });
}

function run(command: string, args: string[], timeout = 600_000): Promise<string> {
  return new Promise((resolve, reject) =>
    NodeChildProcess.execFile(
      command,
      args,
      { timeout, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error
          ? reject(
              new PacHttpError(
                400,
                "bad_archive",
                PacHttpError.text`tar failed: ${String(stderr || error.message).slice(0, 300)}`,
              ),
            )
          : resolve(stdout),
    ),
  );
}

/** Unpacks an archive in home into the folder `to` (created; "name (1)" if taken). */
export async function importArchive(
  files: FilesService,
  archive: string,
  to: string,
  caller: PacCaller,
): Promise<FileEntry> {
  const source = await files.paths.resolve(archive);
  if (!/\.(tar|tar\.gz|tgz)$/i.test(source.rel))
    throw new PacHttpError(400, "invalid_argument", "Import takes a .tar, .tar.gz or .tgz file.");
  const gz = /\.(tar\.gz|tgz)$/i.test(source.rel);
  // Check every member first: no absolute paths, no "..", no links.
  const listing = await run("tar", [gz ? "-tvzf" : "-tvf", source.abs]);
  for (const line of listing.split("\n")) {
    if (!line.trim()) continue;
    if (/^[lh]/.test(line))
      throw new PacHttpError(400, "bad_archive", "The archive contains links; refusing to import.");
  }
  const names = await run("tar", [gz ? "-tzf" : "-tf", source.abs]);
  for (const name of names.split("\n")) {
    if (!name) continue;
    if (name.startsWith("/") || name.split("/").includes("..")) {
      throw new PacHttpError(
        400,
        "bad_archive",
        PacHttpError.text`Unsafe path in the archive: ${name}`,
      );
    }
  }
  const target = await files.paths.resolve(to);
  if (target.rel === "")
    throw new PacHttpError(400, "invalid_argument", "Choose a folder to import into.");
  const parent = NodePath.dirname(target.abs);
  await NodeFS.promises.mkdir(parent, { recursive: true });
  await files.paths.resolve(
    NodePath.posix.dirname(target.rel) === "." ? "" : NodePath.posix.dirname(target.rel),
  );
  const staging = NodePath.join(parent, `.pac-import-${randomId(6)}`);
  await NodeFS.promises.mkdir(staging);
  try {
    await run("tar", [gz ? "-xzf" : "-xf", source.abs, "-C", staging, "--no-same-owner"]);
    // An export holds one top folder; unwrap it.
    const top = (await NodeFS.promises.readdir(staging)).filter((name) => name !== ".DS_Store");
    const content =
      top.length === 1 &&
      (await NodeFS.promises.stat(NodePath.join(staging, top[0]!))).isDirectory()
        ? NodePath.join(staging, top[0]!)
        : staging;
    let manifest: ExportManifest | undefined;
    try {
      manifest = JSON.parse(
        await NodeFS.promises.readFile(NodePath.join(content, MANIFEST), "utf8"),
      ) as ExportManifest;
      await NodeFS.promises.rm(NodePath.join(content, MANIFEST), { force: true });
    } catch {
      manifest = undefined;
    }
    let finalAbs = target.abs;
    let finalRel = target.rel;
    if (NodeFS.existsSync(finalAbs)) {
      const name = await availableName(parent, NodePath.basename(finalAbs));
      finalAbs = NodePath.join(parent, name);
      finalRel = NodePath.posix.join(NodePath.posix.dirname(target.rel), name).replace(/^\.\//, "");
    }
    await NodeFS.promises.rename(content, finalAbs);
    const imported = sourceForCaller(caller, caller.kind === "user" ? "你导入" : undefined);
    files.recordSource(finalRel, imported);
    if (manifest?.pac === "export") {
      for (const [relative, tags] of Object.entries(manifest.tags ?? {})) {
        const path = relative === "." ? finalRel : `${finalRel}/${relative}`;
        if (Array.isArray(tags))
          await files.op({ op: "tag", path, tags }, caller).catch(() => undefined);
      }
      for (const [relative, original] of Object.entries(manifest.sources ?? {})) {
        const path = relative === "." ? finalRel : `${finalRel}/${relative}`;
        if (NodeFS.existsSync(files.paths.absolute(path)))
          files.setSource(path, { ...original, label: `${original.label}（导入）` });
      }
    }
    return files.entry(finalRel);
  } finally {
    await NodeFS.promises.rm(staging, { recursive: true, force: true });
  }
}
