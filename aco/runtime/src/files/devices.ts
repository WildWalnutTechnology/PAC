// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Device file cache on the real disk.
/**
 * 5.9 别的电脑上的文件, only through the nodes service (`node.list()`, `invoke()`
 * with file.list / file.read / file.write). Pulled files are cached under
 * <dataDir>/cache/devices; offline devices show the cache, marked stale.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  DeviceCallResult,
  DeviceInfo,
  FileDeviceEntry,
  FileDeviceListing,
  FileDeviceRoot,
} from "@t3tools/pac-contracts";

import type { PacCaller } from "../module.ts";
import { PacHttpError } from "../util.ts";
import { fileResponse, type FilesService } from "./service.ts";

/** The part of the nodes module's service we use (apps/server/src/pac/nodes/index.ts NodesService). */
export interface NodesLike {
  readonly node: { list(): DeviceInfo[] };
  invoke(
    device: string,
    cap: string,
    args: Record<string, unknown>,
    options?: {
      timeoutMs?: number;
      threadId?: string;
      botId?: string;
      initiator?: "user" | "agent" | "bot";
      saveDir?: string;
      sendFile?: string;
    },
  ): Promise<DeviceCallResult>;
}

const MIGRATION = `
  CREATE TABLE IF NOT EXISTS device_listings (
    device_id TEXT NOT NULL, path TEXT NOT NULL, json TEXT NOT NULL, at_ms INTEGER NOT NULL,
    PRIMARY KEY (device_id, path)
  );
  CREATE TABLE IF NOT EXISTS device_files (
    device_id TEXT NOT NULL, path TEXT NOT NULL, cache_path TEXT NOT NULL, size INTEGER NOT NULL,
    at_ms INTEGER NOT NULL, PRIMARY KEY (device_id, path)
  );
`;

const FILE_CAPS = ["file.list", "file.read", "file.write"];
/** A cached copy younger than this is served without asking the device again. */
const FRESH_MS = 60_000;

export class DeviceFiles {
  private readonly cacheRoot: string;
  private readonly files: FilesService;
  private readonly nodes: () => NodesLike | undefined;
  private readonly timeoutMs: number;

  constructor(files: FilesService, nodes: () => NodesLike | undefined, timeoutMs = 30_000) {
    this.files = files;
    this.nodes = nodes;
    this.timeoutMs = timeoutMs;
    this.cacheRoot = NodePath.join(files.cacheDir, "devices");
    files.db.db.exec(MIGRATION);
  }

  private service(): NodesLike {
    const nodes = this.nodes();
    if (!nodes)
      throw new PacHttpError(503, "unavailable", "The device channel (nodes) is not running.");
    return nodes;
  }

  private device(idOrName: string): DeviceInfo {
    const device = this.service()
      .node.list()
      .find((candidate) => candidate.deviceId === idOrName || candidate.name === idOrName);
    if (!device)
      throw new PacHttpError(404, "not_found", PacHttpError.text`No device ${idOrName}.`);
    return device;
  }

  resolveDevice(idOrName: string): DeviceInfo {
    return this.device(idOrName);
  }

  devices(): FileDeviceRoot[] {
    const nodes = this.nodes();
    if (!nodes) return [];
    return nodes.node
      .list()
      .filter(
        (device) =>
          device.caps.some((cap) => FILE_CAPS.includes(cap)) ||
          grantRoots(device.grants).length > 0,
      )
      .map((device) => ({
        deviceId: device.deviceId,
        name: device.name,
        online: device.online,
        roots:
          grantRoots(device.grants).length > 0
            ? grantRoots(device.grants)
            : this.cachedRoots(device.deviceId),
      }));
  }

  private cachedRoots(deviceId: string): FileDeviceRoot["roots"] {
    const row = this.files.db.get<{ json: string }>(
      "SELECT json FROM device_listings WHERE device_id = ? AND path = ''",
      deviceId,
    );
    if (!row) return [];
    try {
      return (JSON.parse(row.json) as FileDeviceEntry[]).map((entry) => ({
        path: entry.path,
        mode: entry.name.endsWith("(rw)") ? "rw" : "ro",
      }));
    } catch {
      return [];
    }
  }

  async list(deviceRef: string, path: string, caller: PacCaller): Promise<FileDeviceListing> {
    const device = this.device(deviceRef);
    const cached = this.files.db.get<{ json: string; at_ms: number }>(
      "SELECT json, at_ms FROM device_listings WHERE device_id = ? AND path = ?",
      device.deviceId,
      path,
    );
    const fromCache = (): FileDeviceListing => {
      if (!cached)
        throw new PacHttpError(
          503,
          "device_offline",
          PacHttpError.text`${device.name} is offline and this folder was never opened.`,
        );
      return {
        deviceId: device.deviceId,
        name: device.name,
        path,
        entries: this.markCached(device.deviceId, JSON.parse(cached.json) as FileDeviceEntry[]),
        stale: true,
        cachedAt: new Date(cached.at_ms).toISOString(),
      };
    };
    if (!device.online) return fromCache();
    const result = await this.service().invoke(device.deviceId, "file.list", path ? { path } : {}, {
      timeoutMs: this.timeoutMs,
      ...callerOptions(caller),
    });
    if (result.status === "offline" || result.status === "timeout") return fromCache();
    if (result.status !== "ok") throw deviceError(result);
    const body = (result.result ?? {}) as {
      roots?: { path: string; mode?: string }[];
      entries?: {
        name: string;
        path: string;
        type: string;
        size: number;
        mod_time?: string;
        modTime?: string;
      }[];
      truncated?: boolean;
    };
    const entries: FileDeviceEntry[] = body.roots
      ? body.roots.map((root) => ({
          path: root.path,
          name: `${NodePath.basename(root.path) || root.path}${root.mode === "rw" ? " (rw)" : ""}`,
          type: "dir",
          size: 0,
          mtime: new Date().toISOString(),
        }))
      : (body.entries ?? []).map((entry) => ({
          path: entry.path,
          name: entry.name,
          type:
            entry.type === "dir" || entry.type === "file" || entry.type === "symlink"
              ? entry.type
              : "other",
          size: entry.size,
          mtime: entry.mod_time ?? entry.modTime ?? new Date(0).toISOString(),
        }));
    entries.sort((left, right) =>
      (left.type === "dir") === (right.type === "dir")
        ? left.name.localeCompare(right.name)
        : left.type === "dir"
          ? -1
          : 1,
    );
    this.files.db.run(
      "INSERT INTO device_listings (device_id, path, json, at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(device_id, path) DO UPDATE SET json = excluded.json, at_ms = excluded.at_ms",
      device.deviceId,
      path,
      JSON.stringify(entries),
      Date.now(),
    );
    return {
      deviceId: device.deviceId,
      name: device.name,
      path,
      entries: this.markCached(device.deviceId, entries),
      stale: false,
      ...(body.truncated ? { truncated: true } : {}),
    };
  }

  private markCached(deviceId: string, entries: FileDeviceEntry[]): FileDeviceEntry[] {
    const cached = new Set(
      this.files.db
        .all<{ path: string }>("SELECT path FROM device_files WHERE device_id = ?", deviceId)
        .map((row) => row.path),
    );
    return entries.map((entry) => (cached.has(entry.path) ? { ...entry, cached: true } : entry));
  }

  /** Pulls `path` from the device into the cache (if needed) and returns the cached copy. */
  async pull(
    deviceRef: string,
    path: string,
    caller: PacCaller,
    options: { refresh?: boolean } = {},
  ): Promise<{ abs: string; stale: boolean; name: string }> {
    if (!path) throw new PacHttpError(400, "invalid_argument", "path is required.");
    const device = this.device(deviceRef);
    const row = this.files.db.get<{ cache_path: string; at_ms: number }>(
      "SELECT cache_path, at_ms FROM device_files WHERE device_id = ? AND path = ?",
      device.deviceId,
      path,
    );
    const cachedOk = row !== undefined && NodeFS.existsSync(row.cache_path);
    const name = NodePath.basename(path.replaceAll("\\", "/"));
    if (cachedOk && (!device.online || (!options.refresh && Date.now() - row.at_ms < FRESH_MS))) {
      return { abs: row.cache_path, stale: !device.online, name };
    }
    if (!device.online)
      throw new PacHttpError(
        503,
        "device_offline",
        PacHttpError.text`${device.name} is offline and this file is not cached.`,
      );
    const holder = NodePath.join(
      this.cacheRoot,
      safe(device.deviceId),
      NodeCrypto.createHash("sha1").update(path).digest("hex"),
    );
    const incoming = NodePath.join(holder, ".incoming");
    NodeFS.mkdirSync(incoming, { recursive: true });
    const result = await this.service().invoke(
      device.deviceId,
      "file.read",
      { path },
      {
        timeoutMs: Math.max(this.timeoutMs, 10 * 60_000),
        saveDir: incoming,
        ...callerOptions(caller),
      },
    );
    if (result.status !== "ok" || !result.artifactPath) {
      NodeFS.rmSync(incoming, { recursive: true, force: true });
      if (cachedOk && (result.status === "offline" || result.status === "timeout"))
        return { abs: row.cache_path, stale: true, name };
      throw deviceError(result);
    }
    const target = NodePath.join(holder, safe(name) || "file");
    NodeFS.rmSync(target, { force: true });
    NodeFS.renameSync(result.artifactPath, target);
    NodeFS.rmSync(incoming, { recursive: true, force: true });
    const size = NodeFS.statSync(target).size;
    this.files.db.run(
      "INSERT INTO device_files (device_id, path, cache_path, size, at_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(device_id, path) DO UPDATE SET cache_path = excluded.cache_path, size = excluded.size, at_ms = excluded.at_ms",
      device.deviceId,
      path,
      target,
      size,
      Date.now(),
    );
    return { abs: target, stale: false, name };
  }

  async content(
    deviceRef: string,
    path: string,
    caller: PacCaller,
    input: { range?: string | null; ifRange?: string | null; inline?: boolean; refresh?: boolean },
  ): Promise<Response> {
    const pulled = await this.pull(deviceRef, path, caller, input.refresh ? { refresh: true } : {});
    const stat = NodeFS.statSync(pulled.abs);
    return fileResponse(
      pulled.abs,
      pulled.name,
      stat,
      input,
      pulled.stale ? { "x-pac-stale": "1" } : {},
    );
  }

  /** Copies a cloud file (home-relative) to `path` on the device; needs a read-write grant there. */
  async push(
    deviceRef: string,
    path: string,
    from: string,
    caller: PacCaller,
  ): Promise<DeviceCallResult> {
    if (!path) throw new PacHttpError(400, "invalid_argument", "path is required.");
    const device = this.device(deviceRef);
    if (!device.online)
      throw new PacHttpError(503, "device_offline", PacHttpError.text`${device.name} is offline.`);
    const source = await this.files.paths.resolve(from);
    const stat = await NodeFS.promises.stat(source.abs).catch(() => undefined);
    if (!stat?.isFile())
      throw new PacHttpError(400, "not_a_file", PacHttpError.text`${source.rel} is not a file.`);
    const result = await this.service().invoke(
      device.deviceId,
      "file.write",
      { path },
      {
        timeoutMs: Math.max(this.timeoutMs, 10 * 60_000),
        sendFile: source.abs,
        ...callerOptions(caller),
      },
    );
    if (result.status !== "ok") throw deviceError(result);
    this.files.db.run(
      "DELETE FROM device_files WHERE device_id = ? AND path = ?",
      device.deviceId,
      path,
    );
    return result;
  }

  /** Bytes in the device cache. */
  cacheBytes(): number {
    return (
      this.files.db.get<{ n: number | null }>("SELECT SUM(size) AS n FROM device_files")?.n ?? 0
    );
  }

  /** The cleaner unlinks only confirmed files. Keep any new or in-flight downloads. */
  forgetMissingCache() {
    for (const { cache_path } of this.files.db.all<{ cache_path: string }>(
      "SELECT cache_path FROM device_files",
    )) {
      if (!NodeFS.existsSync(cache_path)) {
        this.files.db.run("DELETE FROM device_files WHERE cache_path = ?", cache_path);
      }
    }
  }
}

function grantRoots(grants: unknown): FileDeviceRoot["roots"] {
  const files = (
    grants as
      | { grants?: { files?: { allow?: boolean; roots?: { path?: unknown; mode?: unknown }[] } } }
      | undefined
  )?.grants?.files;
  if (!files || files.allow === false || !Array.isArray(files.roots)) return [];
  return files.roots
    .filter((root) => typeof root.path === "string")
    .map((root) => ({
      path: root.path as string,
      mode: typeof root.mode === "string" ? root.mode : "ro",
    }));
}

const callerOptions = (caller: PacCaller) => ({
  ...(caller.threadId ? { threadId: caller.threadId } : {}),
  ...(caller.botId ? { botId: caller.botId } : {}),
  initiator:
    caller.kind === "user"
      ? ("user" as const)
      : caller.botId
        ? ("bot" as const)
        : ("agent" as const),
});

const safe = (value: string) => value.replace(/[^\w.\-一-鿿 ]+/g, "_").slice(0, 120);

function deviceError(result: DeviceCallResult): PacHttpError {
  const status =
    result.status === "denied"
      ? 403
      : result.status === "offline"
        ? 503
        : result.status === "timeout"
          ? 504
          : 502;
  return new PacHttpError(
    status,
    result.errorCode ?? `device_${result.status}`,
    result.errorMessage ?? `The device answered ${result.status}.`,
    {
      callId: result.callId,
      status: result.status,
    },
  );
}
