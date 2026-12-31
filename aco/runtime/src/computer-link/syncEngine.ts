// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- plain TypeScript sync engine outside the Effect runtime.
/**
 * Cross-platform incremental workspace sync engine for `cloud-primary` mode.
 *
 * Uses Manifest-Diff (`git ls-files` or filtered walk) + streaming `tar.gz` instead of `rsync`
 * (which fails on macOS openrsync GNU flags and is absent on Windows).
 * Supports both `pac-node ws-rpc` (`ws.sync_state` / `ws.sync_apply`) and native SSH tar fallback.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { PacProjectDeviceTarget } from "@t3tools/pac-contracts";

import {
  planDeviceChecks,
  SyncSnapshotStore,
  type SavedFile,
  type SnapshotKey,
} from "./syncSnapshotStore.ts";
import { WsRpcUnsupportedError, type WsRpcClientPool } from "./wsRpcClient.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const DEFAULT_IGNORES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".venv",
  "__pycache__",
  ".turbo",
  ".cache",
  "DerivedData",
  ".DS_Store",
]);

export interface FileManifestEntry {
  size: number;
  mtimeMs: number;
  sha256: string;
  /** Permission bits when the file was hashed. */
  mode?: number;
  /** A symlink to a file: the node does not unpack those, so the device cannot vouch for it. */
  link?: true;
}

export type WorkspaceManifest = Map<string, FileManifestEntry>;

interface SyncSnapshot {
  epochId: string;
  manifest: WorkspaceManifest;
  remoteRoot: string;
  updatedAt: number;
}

export interface SyncWorkspaceOptions {
  projectId: string;
  checkoutKey?: string;
  localRoot: string;
  target: PacProjectDeviceTarget;
  /** Optional base checkout key (e.g. "main") for APFS/reflink CoW clone on first sync. */
  cloneFromCheckoutKey?: string;
  forceFull?: boolean;
}

export interface SyncWorkspaceResult {
  deviceSlug: string;
  remoteRoot: string;
  mode: "noop" | "incremental" | "full";
  transport: "ws-rpc" | "ssh-tar";
  epochId: string;
  totalFiles: number;
  changedFiles: number;
  deletedFiles: number;
  bundleBytes: number;
  scanMs: number;
  transferMs: number;
  totalMs: number;
}

/** Default managed workspace cache path on each OS when `target.remoteRoot` is omitted. */
export function defaultManagedRemoteRoot(
  osKind: PacProjectDeviceTarget["os"],
  projectId: string,
  checkoutKey = "main",
): string {
  const safeProj = projectId.replace(/[^A-Za-z0-9._-]/gu, "_");
  const safeKey = checkoutKey.replace(/[^A-Za-z0-9._-]/gu, "_");
  if (osKind === "darwin") {
    return `~/Library/Caches/PAC/workspaces/${safeProj}/${safeKey}`;
  }
  if (osKind === "windows") {
    return `%LOCALAPPDATA%\\PAC\\workspaces\\${safeProj}\\${safeKey}`;
  }
  return `~/.cache/pac/workspaces/${safeProj}/${safeKey}`;
}

/** Rewrite remote absolute paths in compiler/test output back to cloud-relative POSIX paths. */
export function rewriteRemoteDiagnostics(
  output: string,
  remoteRoot: string,
  platformRoot?: string,
): string {
  if (!output) return output;
  let result = output;
  const rawRoots = [platformRoot, remoteRoot].filter((r): r is string => Boolean(r && r.trim()));
  const expandedRoots: string[] = [];
  for (const r of rawRoots) {
    expandedRoots.push(r);
    if (r.startsWith("/tmp/") || r === "/tmp" || r.startsWith("/var/") || r === "/var") {
      expandedRoots.push(`/private${r}`);
    }
  }
  const roots = Array.from(new Set(expandedRoots)).toSorted((a, b) => b.length - a.length);
  for (const rawRoot of roots) {
    const posixRoot = rawRoot.replace(/\\/gu, "/").replace(/\/+$/u, "");
    if (!posixRoot || posixRoot === "/" || posixRoot === "~") continue;
    const escapedPosix = posixRoot.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    result = result.replace(new RegExp(`${escapedPosix}/`, "gu"), "");
    const winRoot = posixRoot.replace(/\//gu, "\\");
    const escapedWin = winRoot.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    result = result.replace(
      new RegExp(`${escapedWin}\\\\([^\\s:()"']+)`, "giu"),
      (_m, rest: string) => rest.replace(/\\/gu, "/"),
    );
  }
  return result;
}

const posixSingleQuote = (value: string): string => `'${value.replace(/'/gu, "'\\''")}'`;

/** Build a cross-platform non-interactive shell command with working directory + env injection. */
export function buildRemoteExecCommand(
  osKind: PacProjectDeviceTarget["os"],
  remoteDir: string,
  command: string,
  extraEnv?: Record<string, string>,
  /** POSIX only: hand `command` to /bin/sh as one script (several lines, builtins like trap). */
  asScript = false,
): string {
  const envMap: Record<string, string> = {
    CI: "1",
    TERM: "dumb",
    PAGER: "cat",
    GIT_PAGER: "cat",
    ...extraEnv,
  };
  if (osKind === "windows") {
    const winDir = remoteDir.replace(/\//gu, "\\").replace(/"/gu, "");
    const envPrefix = Object.entries(envMap)
      .map(([k, v]) => `set "${k}=${v.replace(/"/gu, "")}"`)
      .join(" && ");
    return `${envPrefix} && cd /d "${winDir}" && ${command}`;
  }
  const dirExpr = remoteDir.startsWith("~/")
    ? `"$HOME/${remoteDir.slice(2).replace(/(["$`\\])/gu, "\\$1")}"`
    : remoteDir === "~"
      ? '"$HOME"'
      : posixSingleQuote(remoteDir);
  const envAssigns = Object.entries(envMap)
    .map(([k, v]) => `${k}=${posixSingleQuote(v)}`)
    .join(" ");
  return asScript
    ? // One stream, so the error a build prints last stays last (ssh delivers stderr separately).
      `cd ${dirExpr} && exec env ${envAssigns} /bin/sh -c ${posixSingleQuote(command)} 2>&1`
    : `cd ${dirExpr} && env ${envAssigns} ${command}`;
}

async function listWorkspaceFiles(localRoot: string, extraIgnore?: string[]): Promise<string[]> {
  const ignoreSet = new Set(DEFAULT_IGNORES);
  for (const pat of extraIgnore ?? []) {
    if (pat.trim()) ignoreSet.add(pat.trim().replace(/^\/+|\/+$/gu, ""));
  }

  if (NodeFS.existsSync(NodePath.join(localRoot, ".git"))) {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", localRoot, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        { maxBuffer: 64 * 1024 * 1024 },
      );
      const raw = stdout.split("\0").filter(Boolean);
      return raw.filter((rel) => {
        const parts = rel.split("/");
        return !parts.some((seg) => ignoreSet.has(seg));
      });
    } catch {
      // Fall through to filesystem walk.
    }
  }

  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    let entries: NodeFS.Dirent[];
    try {
      entries = NodeFS.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (ignoreSet.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  walk(localRoot, "");
  return out;
}

const MANIFEST_CONCURRENCY = 32;

async function computeManifest(
  localRoot: string,
  prev?: WorkspaceManifest,
  extraIgnore?: string[],
): Promise<WorkspaceManifest> {
  const files = await listWorkspaceFiles(localRoot, extraIgnore);
  const next: WorkspaceManifest = new Map();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(MANIFEST_CONCURRENCY, files.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= files.length) return;
      const rel = files[i]!;
      const full = NodePath.join(localRoot, rel);
      let st: NodeFS.Stats;
      let link = false;
      try {
        st = await NodeFS.promises.lstat(full);
        link = st.isSymbolicLink();
        if (link) st = await NodeFS.promises.stat(full);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const old = prev?.get(rel);
      if (old && old.size === st.size && old.mtimeMs === st.mtimeMs) {
        next.set(rel, old);
        continue;
      }
      let buf: Buffer;
      try {
        buf = await NodeFS.promises.readFile(full);
      } catch {
        continue;
      }
      const sha256 = NodeCrypto.createHash("sha256").update(buf).digest("hex");
      next.set(rel, {
        size: st.size,
        mtimeMs: st.mtimeMs,
        sha256,
        mode: st.mode & 0o777,
        ...(link ? { link } : {}),
      });
    }
  });
  await Promise.all(workers);
  return next;
}

/**
 * Max raw (pre-gzip) bytes per sync_apply batch. The ws-rpc NDJSON scanner caps lines at
 * 64 MiB and the tar.gz travels base64 inside one line, so batches stay well under it.
 */
export const SYNC_BATCH_MAX_BYTES = 24 * 1024 * 1024;

/** Split changed paths into batches whose cumulative file size stays under maxBytes. */
export function planSyncBatches(
  changedPaths: readonly string[],
  manifest: WorkspaceManifest,
  maxBytes = SYNC_BATCH_MAX_BYTES,
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentBytes = 0;
  for (const rel of changedPaths) {
    const size = manifest.get(rel)?.size ?? 0;
    if (current.length > 0 && currentBytes + size > maxBytes) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(rel);
    currentBytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

async function packTarGz(localRoot: string, relPaths: string[]): Promise<Buffer> {
  if (relPaths.length === 0) return Buffer.alloc(0);
  return new Promise<Buffer>((resolve, reject) => {
    const proc = NodeChildProcess.spawn(
      "tar",
      ["-czf", "-", "-C", localRoot, "--null", "-T", "-"],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const chunks: Buffer[] = [];
    let stderr = "";
    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`tar pack failed (code=${code}): ${stderr.trim()}`));
    });
    proc.stdin.write(relPaths.join("\0") + "\0");
    proc.stdin.end();
  });
}

async function sshRunWithStdin(
  slug: string,
  remoteCmd: string,
  stdinBuf?: Buffer,
  timeout?: number,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const proc = NodeChildProcess.spawn(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "--", slug, remoteCmd],
      { stdio: ["pipe", "pipe", "pipe"], ...(timeout !== undefined ? { timeout } : {}) },
    );
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    proc.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    proc.on("error", reject);
    proc.on("close", (code) => resolve({ stdout, stderr, code: code ?? 1 }));
    if (stdinBuf && stdinBuf.length > 0) {
      proc.stdin.write(stdinBuf);
    }
    proc.stdin.end();
  });
}

/** Below this a full sync is as cheap as asking the device what it has. */
const SAVED_SNAPSHOT_MIN_BYTES = 256 * 1024;
/** The device gets this long to hash its files; a full sync follows when it is not done. */
const DEVICE_CHECK_MAX_MS = 30_000;

export class WorkspaceSyncEngine {
  private readonly snapshots = new Map<string, SyncSnapshot>();
  private readonly wsRpc: WsRpcClientPool;
  private readonly saved: SyncSnapshotStore | undefined;

  /** With a data directory the snapshots also survive an ACO restart. */
  constructor(wsRpc: WsRpcClientPool, dataDir?: string) {
    this.wsRpc = wsRpc;
    this.saved = dataDir ? new SyncSnapshotStore(dataDir) : undefined;
  }

  /**
   * Paths a first sync after a restart need not send: the saved snapshot has them as they are now,
   * and the device proved it still does too. Undefined means send everything.
   */
  private async provenOnDevice(
    key: SnapshotKey,
    target: PacProjectDeviceTarget,
    remoteRoot: string,
    remoteEpoch: string,
    manifest: WorkspaceManifest,
    useWsRpc: boolean,
  ): Promise<Set<string> | undefined> {
    // Our own epochs are 16 hex digits; this one goes into a shell command.
    if (!this.saved || target.os === "windows" || !/^[0-9a-f]{16}$/u.test(remoteEpoch)) {
      return undefined;
    }
    const snapshot = await this.saved.load(key);
    if (snapshot?.epochId !== remoteEpoch || snapshot.remoteRoot !== remoteRoot) return undefined;
    const same = new Map<string, SavedFile>();
    let bytes = 0;
    for (const [rel, entry] of manifest) {
      const old = snapshot.files.get(rel);
      if (!old || entry.link || old.sha256 !== entry.sha256 || old.mode !== entry.mode) continue;
      // Checksum tools print these names escaped; send the file instead.
      if (/[\\\n\r]/u.test(rel)) continue;
      same.set(rel, old);
      bytes += entry.size;
    }
    if (bytes < SAVED_SNAPSHOT_MIN_BYTES) return undefined;
    const deadline = performance.now() + DEVICE_CHECK_MAX_MS;
    try {
      for (const { command, expected } of planDeviceChecks(same, remoteEpoch, !useWsRpc)) {
        const left = Math.floor(deadline - performance.now());
        if (left < 1_000) return undefined;
        let output: string;
        if (useWsRpc) {
          const waitSec = Math.floor(left / 1000);
          const job = await this.wsRpc.call<{
            jobId?: string;
            status?: string;
            exitCode?: number;
            output?: string;
          }>(
            target.deviceSlug,
            "ws.exec_start",
            { root: remoteRoot, command, env: {}, waitSec },
            (waitSec + 15) * 1000,
          );
          if (job.status === "running") {
            await this.wsRpc.call(target.deviceSlug, "ws.exec_cancel", { jobId: job.jobId });
            return undefined;
          }
          if (job.status !== "exited" || job.exitCode !== 0) return undefined;
          output = job.output ?? "";
        } else {
          const script = buildRemoteExecCommand(target.os, remoteRoot, command, {}, true);
          const run = await sshRunWithStdin(target.deviceSlug, script, undefined, left);
          if (run.code !== 0) return undefined;
          output = run.stdout;
        }
        // The node runs a login shell, whose profile may print something first.
        if (!output.trimEnd().endsWith(expected)) return undefined;
      }
    } catch {
      // The full sync that follows reports a device that is really gone.
      return undefined;
    }
    return new Set(same.keys());
  }

  private key(projectId: string, checkoutKey: string, deviceSlug: string): string {
    return `${projectId}::${checkoutKey}::${deviceSlug}`;
  }

  async sync(opts: SyncWorkspaceOptions): Promise<SyncWorkspaceResult> {
    const tTotal = performance.now();
    const checkoutKey = opts.checkoutKey ?? "main";
    const remoteRoot =
      opts.target.remoteRoot?.trim() ||
      defaultManagedRemoteRoot(opts.target.os, opts.projectId, checkoutKey);
    const snapKey = this.key(opts.projectId, checkoutKey, opts.target.deviceSlug);
    const prevSnap = opts.forceFull ? undefined : this.snapshots.get(snapKey);

    const tScan = performance.now();
    const nextManifest = await computeManifest(
      opts.localRoot,
      prevSnap?.manifest,
      opts.target.syncIgnore,
    );
    const scanMs = Math.round(performance.now() - tScan);

    const nextEpoch = NodeCrypto.randomBytes(8).toString("hex");
    const tTransfer = performance.now();

    let useWsRpc = this.wsRpc.isLikelySupported(opts.target.deviceSlug);
    let remoteEpoch = "";
    let platformRoot = remoteRoot;
    const cloneFrom =
      opts.cloneFromCheckoutKey && opts.cloneFromCheckoutKey !== checkoutKey
        ? defaultManagedRemoteRoot(opts.target.os, opts.projectId, opts.cloneFromCheckoutKey)
        : undefined;

    if (useWsRpc) {
      try {
        const st = await this.wsRpc.call<{
          exists: boolean;
          epochId?: string;
          platformRoot?: string;
        }>(opts.target.deviceSlug, "ws.sync_state", { root: remoteRoot, cloneFrom });
        remoteEpoch = st.epochId ?? "";
        if (st.platformRoot) platformRoot = st.platformRoot;
      } catch (err) {
        if (err instanceof WsRpcUnsupportedError) {
          useWsRpc = false;
        } else {
          throw err;
        }
      }
    }

    if (!useWsRpc) {
      const checkCmd =
        opts.target.os === "windows"
          ? `if exist "${remoteRoot}\\.pac-sync-state" type "${remoteRoot}\\.pac-sync-state"`
          : `r=${remoteRoot.startsWith("~/") ? `"$HOME/${remoteRoot.slice(2)}"` : posixSingleQuote(remoteRoot)}; [ -f "$r/.pac-sync-state" ] && cat "$r/.pac-sync-state" || true`;
      const res = await sshRunWithStdin(opts.target.deviceSlug, checkCmd);
      try {
        const parsed = JSON.parse(res.stdout.trim()) as { epochId?: string };
        remoteEpoch = parsed.epochId ?? "";
      } catch {
        remoteEpoch = "";
      }
    }

    const canIncremental =
      Boolean(prevSnap) && Boolean(remoteEpoch) && prevSnap!.epochId === remoteEpoch;

    const proven =
      prevSnap || opts.forceFull
        ? undefined
        : await this.provenOnDevice(
            [opts.projectId, checkoutKey, opts.target.deviceSlug],
            opts.target,
            remoteRoot,
            remoteEpoch,
            nextManifest,
            useWsRpc,
          );

    const changedPaths: string[] = [];
    const deletedPaths: string[] = [];

    if (canIncremental) {
      for (const [rel, entry] of nextManifest.entries()) {
        const old = prevSnap!.manifest.get(rel);
        if (!old || old.sha256 !== entry.sha256) {
          changedPaths.push(rel);
        }
      }
      for (const rel of prevSnap!.manifest.keys()) {
        if (!nextManifest.has(rel)) {
          deletedPaths.push(rel);
        }
      }
    } else {
      // The first sync after a restart sends no deletions, with or without a saved snapshot.
      for (const rel of nextManifest.keys()) {
        if (!proven?.has(rel)) changedPaths.push(rel);
      }
    }

    if ((canIncremental || proven) && changedPaths.length === 0 && deletedPaths.length === 0) {
      if (proven) {
        this.snapshots.set(snapKey, {
          epochId: remoteEpoch,
          manifest: nextManifest,
          remoteRoot: platformRoot,
          updatedAt: Date.now(),
        });
      }
      return {
        deviceSlug: opts.target.deviceSlug,
        remoteRoot: platformRoot,
        mode: "noop",
        transport: useWsRpc ? "ws-rpc" : "ssh-tar",
        epochId: remoteEpoch,
        totalFiles: nextManifest.size,
        changedFiles: 0,
        deletedFiles: 0,
        bundleBytes: 0,
        scanMs,
        transferMs: Math.round(performance.now() - tTransfer),
        totalMs: Math.round(performance.now() - tTotal),
      };
    }

    // Send the changed files in size-bounded batches; only the last batch carries the
    // deletions and the epoch marker, so an interrupted sync never looks complete.
    const batches = planSyncBatches(changedPaths, nextManifest);
    if (batches.length === 0) batches.push([]);
    let bundleBytes = 0;

    if (useWsRpc) {
      for (const [index, batch] of batches.entries()) {
        const isLast = index === batches.length - 1;
        const tarBuf = await packTarGz(opts.localRoot, batch);
        bundleBytes += tarBuf.length;
        const applied = await this.wsRpc.call<{ platformRoot?: string }>(
          opts.target.deviceSlug,
          "ws.sync_apply",
          {
            root: remoteRoot,
            tarGzBase64: tarBuf.length > 0 ? tarBuf.toString("base64") : "",
            deletedPaths: isLast ? deletedPaths : [],
            epochId: isLast ? nextEpoch : "",
          },
          120_000,
        );
        if (applied.platformRoot) platformRoot = applied.platformRoot;
      }
    } else {
      const stateJson = JSON.stringify({ epochId: nextEpoch, updatedAt: new Date().toISOString() });
      for (const [index, batch] of batches.entries()) {
        const isLast = index === batches.length - 1;
        const tarBuf = await packTarGz(opts.localRoot, batch);
        bundleBytes += tarBuf.length;
        if (opts.target.os === "windows") {
          const winDir = remoteRoot.replace(/\//gu, "\\");
          const delPart = isLast
            ? deletedPaths
                .map((d) => `del /f /q "${winDir}\\${d.replace(/\//gu, "\\")}" 2>nul`)
                .join(" & ")
            : "";
          const statePart = isLast
            ? ` & echo ${stateJson.replace(/"/gu, '\\"')}>"${winDir}\\.pac-sync-state"`
            : "";
          const cmd = `mkdir "${winDir}" 2>nul & ${tarBuf.length > 0 ? `tar -xzf - -C "${winDir}"` : "rem"} ${delPart ? `& ${delPart}` : ""}${statePart}`;
          const r = await sshRunWithStdin(opts.target.deviceSlug, cmd, tarBuf);
          if (r.code !== 0) {
            throw new Error(`Windows ssh-tar sync failed: ${r.stderr || r.stdout}`);
          }
        } else {
          const dirExpr = remoteRoot.startsWith("~/")
            ? `"$HOME/${remoteRoot.slice(2).replace(/(["$`\\])/gu, "\\$1")}"`
            : posixSingleQuote(remoteRoot);
          const delPart =
            isLast && deletedPaths.length > 0
              ? `&& rm -f ${deletedPaths.map((d) => posixSingleQuote(d)).join(" ")}`
              : "";
          const tarPart = tarBuf.length > 0 ? "&& tar -xzf -" : "";
          const statePart = isLast
            ? `&& printf '%s' ${posixSingleQuote(stateJson)} > .pac-sync-state && pwd`
            : "";
          const cmd = `mkdir -p ${dirExpr} && cd ${dirExpr} ${tarPart} ${delPart} ${statePart}`;
          const r = await sshRunWithStdin(opts.target.deviceSlug, cmd, tarBuf);
          if (r.code !== 0) {
            throw new Error(
              `ssh-tar sync failed on ${opts.target.deviceSlug}: ${r.stderr || r.stdout}`,
            );
          }
          if (isLast) {
            const resolvedPwd = r.stdout.trim().split(/\r?\n/u).at(-1);
            if (resolvedPwd) platformRoot = resolvedPwd;
          }
        }
      }
    }

    this.snapshots.set(snapKey, {
      epochId: nextEpoch,
      manifest: nextManifest,
      remoteRoot: platformRoot,
      updatedAt: Date.now(),
    });
    if (this.saved && opts.target.os !== "windows") {
      const files = new Map<string, SavedFile>();
      for (const [rel, { sha256, mode, link }] of nextManifest) {
        if (mode !== undefined && !link) files.set(rel, { sha256, mode });
      }
      await this.saved.save([opts.projectId, checkoutKey, opts.target.deviceSlug], {
        epochId: nextEpoch,
        remoteRoot,
        files,
      });
    }

    return {
      deviceSlug: opts.target.deviceSlug,
      remoteRoot: platformRoot,
      mode: canIncremental || proven ? "incremental" : "full",
      transport: useWsRpc ? "ws-rpc" : "ssh-tar",
      epochId: nextEpoch,
      totalFiles: nextManifest.size,
      changedFiles: changedPaths.length,
      deletedFiles: deletedPaths.length,
      bundleBytes,
      scanMs,
      transferMs: Math.round(performance.now() - tTransfer),
      totalMs: Math.round(performance.now() - tTotal),
    };
  }
}
