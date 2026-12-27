// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Runs tar and streams files outside Effect.
/**
 * 导出: a .tar.gz of the home folder (caches, dependencies, logs and earlier exports left out),
 * written to <dataDir>/exports. The manual stand-in for snapshots: no provider exposes those yet.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import type { PacExportInfo } from "@t3tools/pac-contracts";

import type { PacLogger } from "../module.ts";
import { PacHttpError, randomId } from "../util.ts";

/** Left out of the archive: they refill themselves or are not yours. Home-relative. */
export const EXPORT_EXCLUDES = [
  ".cache",
  ".local/state/aco-portability",
  ".npm",
  ".bun/install/cache",
  "Library/Caches",
  ".local/share/uv",
  ".t3/caches",
  ".t3/tools",
  ".t3/runtime",
  ".t3/userdata/logs",
];

export interface ArchiveExportsOptions {
  homeDir: string;
  dataDir: string;
  t3BaseDir: string;
  log: PacLogger;
  /** Seam for tests. */
  tar?: string;
}

const ID = /^[A-Za-z0-9_-]{6,40}$/;

export class ArchiveExports {
  private readonly options: ArchiveExportsOptions;
  private readonly dir: string;
  private readonly running = new Map<string, NodeChildProcess.ChildProcess>();

  constructor(options: ArchiveExportsOptions) {
    this.options = options;
    this.dir = NodePath.join(options.dataDir, "exports");
  }

  private metaPath(id: string) {
    return NodePath.join(this.dir, `${id}.json`);
  }

  private archivePath(id: string) {
    return NodePath.join(this.dir, `${id}.tar.gz`);
  }

  private read(id: string): PacExportInfo | undefined {
    if (!ID.test(id)) return undefined;
    try {
      const info = JSON.parse(NodeFS.readFileSync(this.metaPath(id), "utf8")) as PacExportInfo;
      const bytes = NodeFS.statSync(this.archivePath(id), { throwIfNoEntry: false })?.size ?? 0;
      // A runtime restart ends an unfinished archive.
      if (info.status === "running" && !this.running.has(id)) {
        return {
          ...info,
          bytes,
          status: "failed",
          error: "The runtime restarted during the export.",
        };
      }
      return { ...info, bytes };
    } catch {
      return undefined;
    }
  }

  private write(info: PacExportInfo) {
    NodeFS.mkdirSync(this.dir, { recursive: true });
    NodeFS.writeFileSync(this.metaPath(info.id), JSON.stringify(info));
  }

  list(): PacExportInfo[] {
    let names: string[] = [];
    try {
      names = NodeFS.readdirSync(this.dir);
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.read(name.slice(0, -".json".length)))
      .filter((info): info is PacExportInfo => info !== undefined)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  get(id: string): PacExportInfo {
    const info = this.read(id);
    if (!info) throw new PacHttpError(404, "not_found", "No such export.");
    return info;
  }

  /** Home-relative paths tar leaves out, including this exports folder when it is under home. */
  excludes(): string[] {
    const own = NodePath.relative(this.options.homeDir, this.dir);
    const extra =
      own.startsWith("..") || NodePath.isAbsolute(own)
        ? []
        : [own, NodePath.join(NodePath.dirname(own), "file-search")];
    return [...EXPORT_EXCLUDES, ...extra];
  }

  start(): PacExportInfo {
    if (this.running.size > 0) {
      throw new PacHttpError(409, "export_running", "An export is already running.");
    }
    const id = `${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomId(6)}`;
    const info: PacExportInfo = {
      id,
      status: "running",
      createdAt: new Date().toISOString(),
      bytes: 0,
      fileName: `pac-home-${id}.tar.gz`,
    };
    this.write(info);
    const args = [
      "-czf",
      this.archivePath(id),
      ...this.excludes().flatMap((path) => [`--exclude=./${path}`]),
      "--exclude=node_modules",
      "-C",
      this.options.homeDir,
      ".",
    ];
    const child = NodeChildProcess.spawn(this.options.tar ?? "tar", args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    this.running.set(id, child);
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-600);
    });
    const finish = (code: number | null, error?: string) => {
      this.running.delete(id);
      // GNU tar exits 1 when a file changed while it was read; the archive is still complete.
      const ok = error === undefined && (code === 0 || code === 1);
      this.write({
        ...info,
        status: ok ? "done" : "failed",
        finishedAt: new Date().toISOString(),
        ...(ok ? {} : { error: error ?? (stderr.trim() || `tar exited with ${code}`) }),
      });
      if (!ok) this.options.log.warn("PAC home export failed", { id, code, stderr });
    };
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => {
      if (this.running.has(id)) finish(code);
    });
    return info;
  }

  remove(id: string) {
    if (!this.read(id)) throw new PacHttpError(404, "not_found", "No such export.");
    this.running.get(id)?.kill();
    this.running.delete(id);
    NodeFS.rmSync(this.archivePath(id), { force: true });
    NodeFS.rmSync(this.metaPath(id), { force: true });
  }

  download(id: string): Response {
    const info = this.get(id);
    if (info.status !== "done") {
      throw new PacHttpError(409, "not_ready", "The export is not finished.");
    }
    const stream = NodeStream.Readable.toWeb(
      NodeFS.createReadStream(this.archivePath(id)),
    ) as ReadableStream<Uint8Array>;
    return new Response(stream, {
      headers: {
        "content-type": "application/gzip",
        "content-length": String(info.bytes),
        "content-disposition": `attachment; filename="${info.fileName}"`,
        "cache-control": "no-store",
      },
    });
  }

  stopAll() {
    for (const child of this.running.values()) child.kill();
    this.running.clear();
  }
}
