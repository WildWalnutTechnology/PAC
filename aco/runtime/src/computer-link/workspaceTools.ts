// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Plain TypeScript over ssh/ws-rpc, outside the Effect runtime.
/**
 * Unified workspace/build service for cloud-primary and device-primary modes.
 * Uses ws-rpc where available, with pooled SFTP or SSH tar fallbacks.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";

import type {
  PacLinkedDevice,
  PacProjectDeviceConfig,
  PacProjectDeviceTarget,
} from "@t3tools/pac-contracts";

import { PacHttpError } from "../util.ts";
import {
  buildRemoteExecCommand,
  defaultManagedRemoteRoot,
  rewriteRemoteDiagnostics,
  WorkspaceSyncEngine,
  type SyncWorkspaceResult,
} from "./syncEngine.ts";
import type { LinkedDeviceFolder } from "./linkedDeviceGit.ts";
import { globToRegExp, WS_IGNORED_DIRS, WS_IGNORED_FILES } from "./glob.ts";
import { readDeviceFile, searchDeviceFiles, writeDeviceFile } from "./workspaceFiles.ts";
import {
  WsRpcClientPool,
  WsRpcRemoteError,
  WsRpcTransportError,
  WsRpcUnsupportedError,
  type WsRpcPingResult,
} from "./wsRpcClient.ts";

const SFTP_READ_MAX_BYTES = 16 * 1024 * 1024;

/** The workspace root as a linked folder for the pooled-SFTP helpers in workspaceFiles.ts. */
const folderFor = (slug: string, remoteRoot: string): LinkedDeviceFolder => ({
  slug,
  localRoot: "",
  remotePath: remoteRoot,
  subPath: "",
});

export interface WsReadResult {
  target: string;
  path: string;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  etag: string;
  eol: "lf" | "crlf";
  sizeBytes: number;
  transport: "ws-rpc" | "sftp";
}

export interface WsEditHunk {
  oldText: string;
  newText: string;
  /** Replace every occurrence instead of refusing a text that occurs more than once. */
  replaceAll?: boolean;
}

export interface WsEditResult {
  target: string;
  path: string;
  etag: string;
  eol: "lf" | "crlf";
  appliedEdits: number;
  sizeBytes: number;
  transport: "ws-rpc" | "sftp";
}

export interface WsWriteResult {
  target: string;
  path: string;
  etag: string;
  sizeBytes: number;
  transport: "ws-rpc" | "sftp";
}

export interface WsSearchMatch {
  file: string;
  line: number;
  column: number;
  preview: string;
}

export interface WsSearchResult {
  target: string;
  matches: WsSearchMatch[];
  truncated: boolean;
  engine: string;
  transport: "ws-rpc" | "ssh";
}

export interface WsGlobEntry {
  path: string;
  mtimeMs: number;
  sizeBytes: number;
}

export interface WsGlobResult {
  target: string;
  files: string[];
  entries?: WsGlobEntry[];
  isGitRepo?: boolean;
  truncated: boolean;
  transport: "ws-rpc" | "sftp";
}

export interface BuildRunTargetResult {
  targetId: string;
  deviceSlug: string;
  os: PacProjectDeviceTarget["os"];
  remoteRoot: string;
  sync?: SyncWorkspaceResult;
  jobId: string;
  status: "running" | "exited" | "cancelled" | "failed" | "outcome_unknown";
  exitCode: number | null;
  durationMs: number;
  output: string;
  byteOffset: number;
  totalBytes: number;
  eof: boolean;
  /** Bytes of a finished job's log skipped between the returned head and tail (0 = nothing). */
  omittedBytes: number;
  /** Where the command started, or where it ended once a tracked job has finished. */
  cwd?: string;
  transport: "ws-rpc" | "ssh";
  environment?: Pick<WsRpcPingResult, "arch" | "shell" | "tools" | "hasRipgrep">;
  recovered?: boolean;
}

interface RpcJob {
  jobId: string;
  status: "running" | "exited" | "cancelled" | "failed";
  exitCode?: number | null;
  durationMs: number;
  output: string;
  byteOffset: number;
  totalBytes: number;
  eof: boolean;
  cwd?: string;
}

function receiptStatus(job: RpcJob): BuildRunTargetResult["status"] {
  return (job.status === "failed" || job.status === "exited") && job.exitCode == null
    ? "outcome_unknown"
    : job.status;
}

/** One device shell, one job and one round trip. Keep cd/export between steps. */
export function batchScript(os: PacProjectDeviceTarget["os"], commands: readonly string[]): string {
  if (
    commands.length < 1 ||
    commands.length > 32 ||
    commands.some((step) => typeof step !== "string" || !step.trim() || step.includes("\0"))
  ) {
    throw new PacHttpError(400, "invalid_argument", "commands 需要 1 到 32 条非空命令。");
  }
  if (os === "windows") {
    if (commands.some((step) => /[\r\n]/u.test(step))) {
      throw new PacHttpError(400, "invalid_argument", "Windows 批量执行每步只接受一行命令。");
    }
    return commands
      .map((step, i) => `echo [PAC ${i + 1}/${commands.length}] && (${step})`)
      .join(" && ");
  }
  return commands
    .map(
      (step, i) => `printf '%s\\n' '[PAC ${i + 1}/${commands.length}]'\n{\n${step}\n} || exit $?`,
    )
    .join("\n");
}

/**
 * A device path that stands on its own (`/…`, `~`, `~/…`, `C:\…`) as a ws-rpc root and the path
 * under it; null for a path relative to the bound project.
 */
export function splitDevicePath(path: string): { root: string; rel: string } | null {
  const trimmed = path.trim();
  if (trimmed === "~") return { root: "~", rel: "." };
  if (trimmed.startsWith("~/")) return { root: "~", rel: trimmed.slice(2) || "." };
  if (trimmed.startsWith("/")) return { root: "/", rel: trimmed.replace(/^\/+/u, "") || "." };
  const drive = /^([A-Za-z]):[\\/](.*)$/u.exec(trimmed);
  if (drive) return { root: `${drive[1]}:/`, rel: drive[2]!.replace(/\\/gu, "/") || "." };
  return null;
}

/** `rel` (as a device answers it, relative to `dir`) spelled the way the caller spelled `dir`. */
export function joinDevicePath(dir: string, rel: string): string {
  if (rel === "" || rel === ".") return dir;
  return `${dir.replace(/[\\/]+$/u, "")}/${rel}`;
}

const MCP_MAX_SINGLE_LINE_CHARS = 4000;

function formatMcpNumberedBody(content: string): string {
  if (!content) return "(empty)";
  const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
  return trimmed
    .split("\n")
    .map((line) => {
      const chars = Array.from(line);
      return chars.length > MCP_MAX_SINGLE_LINE_CHARS
        ? `${chars.slice(0, MCP_MAX_SINGLE_LINE_CHARS).join("")} … [line truncated at ${MCP_MAX_SINGLE_LINE_CHARS}/${chars.length} chars]`
        : line;
    })
    .join("\n");
}

/** Multi-line, header-annotated MCP text view for `pac_ws_read` (preserves etag/line range without JSON-escaping newlines). */
export function formatWsReadMcpText(
  file: Omit<WsReadResult, "target" | "transport"> & { target?: string; transport?: string },
): string {
  const meta = [
    ...(file.target ? [`target: ${file.target}`] : []),
    `lines ${file.startLine}-${file.endLine} of ${file.totalLines}`,
    ...(file.truncated ? ["truncated: true"] : []),
    `${file.sizeBytes} bytes`,
    `eol: ${file.eol}`,
    `etag: ${file.etag}`,
  ].join(", ");
  return `=== ${file.path} (${meta}) ===\n${formatMcpNumberedBody(file.content)}`;
}

/** Multi-line MCP text view for `pac_ws_read_many`, readable directly inline or by line-oriented spilled output tools. */
export function formatWsReadManyMcpText(input: {
  target: string;
  transport?: string;
  files: ReadonlyArray<{
    path: string;
    file?: Omit<WsReadResult, "target" | "transport">;
    error?: string;
  }>;
}): string {
  const countLabel = `${input.files.length} ${input.files.length === 1 ? "file" : "files"}`;
  const header = `# pac_ws_read_many (target: ${input.target}${input.transport ? `, transport: ${input.transport}` : ""}, ${countLabel})`;
  const sections = input.files.map((entry) =>
    entry.file
      ? formatWsReadMcpText({ ...entry.file, path: entry.path })
      : `=== ${entry.path} [ERROR] ===\n${entry.error ?? "Unknown error"}`,
  );
  return [header, ...sections].join("\n\n");
}

const cwdMarker = (nonce: string): string => `__PAC_CWD_${nonce}__`;
const startMarker = (nonce: string): string => `__PAC_DIR_${nonce}__`;

/**
 * The command as a script that restores the session's directory first and reports, on its last
 * output lines, the directory it ends in and the one it was launched in, the way a shell tool
 * keeps `cd` between calls. An EXIT trap so `exit` inside the command still reports.
 */
export function trackedScript(command: string, nonce: string, startDir?: string): string {
  const lines = [
    "__pac_dir=$(pwd -P)",
    `trap 'printf "\\n${cwdMarker(nonce)}%s\\n${startMarker(nonce)}%s\\n" "$(pwd -P)" "$__pac_dir"' EXIT`,
  ];
  if (startDir) lines.push(`cd -- '${startDir.replace(/'/gu, "'\\''")}' || exit 1`);
  lines.push(command);
  return lines.join("\n");
}

/** Removes the lines `trackedScript` appended and returns the directories they reported. */
export function takeCwdReport(
  output: string,
  nonce: string,
): { output: string; cwd?: string; launchedIn?: string } {
  const marker = cwdMarker(nonce);
  const at = output.lastIndexOf(marker);
  if (at < 0) return { output };
  const lineAfter = (from: number) => {
    const end = output.indexOf("\n", from);
    return end < 0 ? output.length : end + 1;
  };
  const cwdEnd = lineAfter(at);
  const cwd = output.slice(at + marker.length, cwdEnd).trim();
  const second = startMarker(nonce);
  const hasSecond = output.startsWith(second, cwdEnd);
  const end = hasSecond ? lineAfter(cwdEnd) : cwdEnd;
  const launchedIn = hasSecond ? output.slice(cwdEnd + second.length, end).trim() : "";
  const start = output[at - 1] === "\n" ? at - 1 : at;
  return {
    output: output.slice(0, start) + output.slice(end),
    ...(cwd ? { cwd } : {}),
    ...(launchedIn ? { launchedIn } : {}),
  };
}

interface CwdTracking {
  nonce: string;
  /** Session the directory belongs to: thread + device. */
  key: string;
  /** Launch order within the service: a background job that ends late must not win. */
  seq: number;
  /** A run inside a bound project: its key, and the subdirectory it was launched in. */
  project?: { key: string; sub?: string };
}

const trimSlashes = (path: string): string => path.replace(/[\\/]+$/u, "");

export const BUILD_OUTPUT_HEAD_BYTES = 8 * 1024;
export const BUILD_OUTPUT_TAIL_BYTES = 40 * 1024;
export const BUILD_OUTPUT_MAX_INLINE_BYTES = 48 * 1024;
const FALLBACK_TAIL_CAP_BYTES = 8 * 1024 * 1024;

/**
 * Finished-job log shaping: when the not-yet-seen output exceeds the inline cap, show the
 * first `head` + last `tail` bytes with an explicit marker so the model pages the middle
 * via `pac_build_status` byteOffset instead of missing the errors at the end.
 */
export function shapeFinishedBuildOutput(
  head: Buffer,
  tail: Buffer,
  totalBytes: number,
): { output: string; omittedBytes: number } {
  const omittedBytes = Math.max(0, totalBytes - head.length - tail.length);
  return {
    output: `${head.toString("utf8")}\n… [${omittedBytes} bytes omitted; call pac_build_status with byteOffset to page] …\n${tail.toString("utf8")}`,
    omittedBytes,
  };
}

/** Whole-buffer convenience wrapper over {@link shapeFinishedBuildOutput}. */
export function buildOutputWindow(buf: Buffer): { output: string; omittedBytes: number } {
  if (buf.length <= BUILD_OUTPUT_MAX_INLINE_BYTES) {
    return { output: buf.toString("utf8"), omittedBytes: 0 };
  }
  return shapeFinishedBuildOutput(
    buf.subarray(0, BUILD_OUTPUT_HEAD_BYTES),
    buf.subarray(buf.length - BUILD_OUTPUT_TAIL_BYTES),
    buf.length,
  );
}

interface FallbackJob {
  jobId: string;
  targetId: string;
  deviceSlug: string;
  remoteRoot: string;
  startedAt: number;
  finishedAt?: number;
  status: BuildRunTargetResult["status"];
  exitCode: number | null;
  /** First BUILD_OUTPUT_HEAD_BYTES of output, always kept so finished logs can show a head. */
  headBuf: Buffer;
  /** Rolling tail of the output, capped at FALLBACK_TAIL_CAP_BYTES. */
  tailChunks: Buffer[];
  tailLen: number;
  /** Total output bytes seen (head + tail may not cover it once over the cap). */
  totalBytes: number;
  rewrite: boolean;
  roots: string[];
  startDir: string;
  projectKey?: string;
  tracking?: CwdTracking;
  proc: ReturnType<typeof NodeChildProcess.spawn>;
  done: Promise<void>;
}

const etagOf = (buf: Buffer): string =>
  NodeCrypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);

const detectEol = (buf: Buffer): "lf" | "crlf" => (buf.includes("\r\n") ? "crlf" : "lf");

/** 240 code points max, never a split surrogate pair. */
const truncatePreview = (text: string): string => {
  const chars = Array.from(text);
  return chars.length > 240 ? `${chars.slice(0, 240).join("")}…` : text;
};

const sshStdout = (slug: string, remoteCmd: string, capBytes = 16 * 1024 * 1024) =>
  new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
    const p = NodeChildProcess.spawn(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "--", slug, remoteCmd],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (c: Buffer) => {
      if (stdout.length < capBytes) stdout += c.toString("utf8");
    });
    p.stderr.on("data", (c: Buffer) => {
      if (stderr.length < 8 * 1024) stderr += c.toString("utf8");
    });
    p.on("error", () => resolve({ stdout, stderr, code: 1 }));
    p.on("close", (code) => resolve({ stdout, stderr, code: code ?? 1 }));
  });

function sliceNumberedLines(
  raw: Buffer,
  startLine?: number,
  endLine?: number,
): { content: string; startLine: number; endLine: number; totalLines: number; truncated: boolean } {
  const normalized = raw.toString("utf8").replace(/\r\n/gu, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "" && raw.length > 0) {
    lines.pop();
  }
  const total = lines.length;
  const start = Math.max(1, startLine ?? 1);
  const requestedEnd = endLine && endLine >= start ? endLine : start + 399;
  const clampedEnd = Math.min(total, start + 1999, requestedEnd);
  let out = "";
  if (total > 0 && start <= clampedEnd) {
    for (let i = start; i <= clampedEnd; i++) {
      out += `${i}: ${lines[i - 1]}\n`;
    }
  }
  return {
    content: out,
    startLine: start,
    endLine: clampedEnd,
    totalLines: total,
    truncated: clampedEnd < total,
  };
}

export class DeviceWorkspaceService {
  readonly wsRpc: WsRpcClientPool;
  readonly syncEngine: WorkspaceSyncEngine;
  private readonly fallbackJobs = new Map<string, FallbackJob>();
  private readonly rpcJobTargets = new Map<
    string,
    {
      slug: string;
      remoteRoot: string;
      rewrite: boolean;
      roots: string[];
      startDir: string;
      projectKey?: string;
      tracking?: CwdTracking;
    }
  >();
  /** Directory the newest tracked command of a session (thread + device) ended in. */
  private readonly sessionDirs = new Map<string, { dir: string; seq: number }>();
  /** A project root as configured (device + root) → the absolute path the device gave for it. */
  private readonly projectDirs = new Map<string, string>();
  private launches = 0;

  constructor(wsRpc?: WsRpcClientPool, dataDir?: string) {
    this.wsRpc = wsRpc ?? new WsRpcClientPool();
    this.syncEngine = new WorkspaceSyncEngine(this.wsRpc, dataDir);
  }

  close(): void {
    this.wsRpc.closeAll();
    for (const job of this.fallbackJobs.values()) {
      if (job.status === "running") {
        try {
          job.proc.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    this.fallbackJobs.clear();
    this.rpcJobTargets.clear();
    this.sessionDirs.clear();
    this.projectDirs.clear();
  }

  /**
   * Strips the directory report off a tracked job's output and remembers it. Whatever the job's
   * status: the trap prints just before the shell exits, so a poll can see the line while the
   * job still counts as running.
   */
  private settleCwd(
    output: string,
    tracking: CwdTracking | undefined,
  ): { output: string; cwd?: string } {
    if (!tracking) return { output };
    const taken = takeCwdReport(output, tracking.nonce);
    const current = this.sessionDirs.get(tracking.key);
    if (taken.cwd && (!current || tracking.seq >= current.seq)) {
      this.sessionDirs.set(tracking.key, { dir: taken.cwd, seq: tracking.seq });
    }
    if (tracking.project && taken.launchedIn) {
      this.learnProjectDir(tracking.project.key, taken.launchedIn, tracking.project.sub);
    }
    return taken;
  }

  /** Remembers a project root's absolute path from a directory a job was launched in. */
  private learnProjectDir(projectKey: string, launchedIn: string, sub: string | undefined): void {
    const dir = trimSlashes(launchedIn);
    const under = sub?.replace(/^(?:\.\/)+|\/+$/gu, "");
    if (!under || under === ".") this.projectDirs.set(projectKey, dir);
    else if (dir.endsWith(`/${under}`))
      this.projectDirs.set(projectKey, dir.slice(0, -under.length - 1));
  }

  /** `dir` relative to a bound project root (`.` for the root itself), or null when outside it. */
  private insideProject(projectKey: string, configuredRoot: string, dir: string): string | null {
    const target = trimSlashes(dir);
    for (const candidate of [this.projectDirs.get(projectKey), configuredRoot]) {
      if (!candidate) continue;
      const root = trimSlashes(candidate);
      if (target === root) return ".";
      if (target.startsWith(`${root}/`)) return target.slice(root.length + 1);
    }
    return null;
  }

  /** A directory the way the caller passes it back: relative inside a bound project. */
  private shownDir(projectKey: string | undefined, dir: string): string {
    if (!projectKey) return dir;
    const configuredRoot = projectKey.slice(projectKey.indexOf("\n") + 1);
    return this.insideProject(projectKey, configuredRoot, dir) ?? dir;
  }

  resolveTarget(
    config: PacProjectDeviceConfig | null,
    targetArg: string | undefined,
    knownDevices: readonly PacLinkedDevice[],
    fallbackRole: "workspace" | "build" = "workspace",
  ): PacProjectDeviceTarget {
    if (config && config.targets.length > 0) {
      if (targetArg) {
        const byIdOrSlug = config.targets.find(
          (t) => t.id === targetArg || t.deviceSlug === targetArg,
        );
        if (byIdOrSlug) return byIdOrSlug;
      } else {
        const preferredId =
          fallbackRole === "workspace"
            ? (config.primaryTargetId ?? config.defaultBuildTargetId)
            : (config.defaultBuildTargetId ?? config.primaryTargetId);
        if (preferredId) {
          const found = config.targets.find(
            (t) => t.id === preferredId || t.deviceSlug === preferredId,
          );
          if (found) return found;
        }
        const byRole = config.targets.find((t) => t.roles.includes(fallbackRole));
        if (byRole) return byRole;
        return config.targets[0]!;
      }
    }
    if (targetArg) {
      const dev = knownDevices.find((d) => d.slug === targetArg || d.id === targetArg);
      if (dev) {
        return {
          id: dev.slug,
          deviceSlug: dev.slug,
          os: dev.os,
          roles: ["workspace", "build"],
        };
      }
    }
    const names = knownDevices.map((d) => d.slug).join(", ") || "none linked";
    throw new PacHttpError(
      400,
      targetArg ? "device_not_found" : "device_required",
      targetArg
        ? `No device '${targetArg}'. Linked devices: ${names}.`
        : `This thread's project is not bound to a device: pass \`device\` (linked devices: ${names}).`,
    );
  }

  private requireRemoteRoot(
    target: PacProjectDeviceTarget,
    config: PacProjectDeviceConfig | null,
  ): string {
    if (target.remoteRoot?.trim()) return target.remoteRoot.trim();
    if (config) {
      return defaultManagedRemoteRoot(target.os, config.projectId);
    }
    throw new Error(`Target '${target.deviceSlug}' has no remoteRoot configured.`);
  }

  async readFile(
    target: PacProjectDeviceTarget,
    remoteRoot: string,
    relPath: string,
    startLine?: number,
    endLine?: number,
  ): Promise<WsReadResult> {
    if (this.wsRpc.isLikelySupported(target.deviceSlug)) {
      try {
        const res = await this.wsRpc.call<{
          path: string;
          content: string;
          startLine: number;
          endLine: number;
          totalLines: number;
          truncated: boolean;
          etag: string;
          eol: "lf" | "crlf";
          sizeBytes: number;
        }>(target.deviceSlug, "ws.read", {
          root: remoteRoot,
          path: relPath,
          startLine,
          endLine,
        });
        return { target: target.deviceSlug, ...res, transport: "ws-rpc" };
      } catch (err) {
        if (!(err instanceof WsRpcUnsupportedError)) throw err;
      }
    }

    const file = await readDeviceFile(
      folderFor(target.deviceSlug, remoteRoot),
      relPath,
      SFTP_READ_MAX_BYTES,
    );
    const raw = file.bytes;
    const sliced = sliceNumberedLines(raw, startLine, endLine);
    return {
      target: target.deviceSlug,
      path: relPath,
      ...sliced,
      etag: etagOf(raw),
      eol: detectEol(raw),
      sizeBytes: raw.length,
      transport: "sftp",
    };
  }

  async readMany(
    target: PacProjectDeviceTarget,
    remoteRoot: string,
    files: { path: string; startLine?: number; endLine?: number }[],
  ): Promise<{
    target: string;
    transport: "ws-rpc" | "sftp";
    files: { path: string; file?: Omit<WsReadResult, "target" | "transport">; error?: string }[];
  }> {
    if (this.wsRpc.isLikelySupported(target.deviceSlug)) {
      try {
        const res = await this.wsRpc.call<{
          files: {
            path: string;
            file?: Omit<WsReadResult, "target" | "transport">;
            error?: string;
          }[];
        }>(target.deviceSlug, "ws.read_many", { root: remoteRoot, files });
        return { target: target.deviceSlug, transport: "ws-rpc", files: res.files };
      } catch (err) {
        if (!(err instanceof WsRpcUnsupportedError)) throw err;
      }
    }

    const results = await Promise.all(
      files.map(async (f) => {
        try {
          const r = await this.readFile(target, remoteRoot, f.path, f.startLine, f.endLine);
          const { target: _t, transport: _tr, ...rest } = r;
          return { path: f.path, file: rest };
        } catch (err) {
          return {
            path: f.path,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
    return { target: target.deviceSlug, transport: "sftp", files: results };
  }

  async editFile(
    target: PacProjectDeviceTarget,
    remoteRoot: string,
    relPath: string,
    edits: WsEditHunk[],
    expectedEtag?: string,
  ): Promise<WsEditResult> {
    if (this.wsRpc.isLikelySupported(target.deviceSlug)) {
      try {
        const res = await this.wsRpc.call<{
          path: string;
          etag: string;
          eol: "lf" | "crlf";
          appliedEdits: number;
          sizeBytes: number;
        }>(target.deviceSlug, "ws.edit", {
          root: remoteRoot,
          path: relPath,
          edits,
          expectedEtag,
        });
        return { target: target.deviceSlug, ...res, transport: "ws-rpc" };
      } catch (err) {
        // A pac-node from before replaceAll ignores the flag and refuses: do that edit over sftp.
        const oldNode =
          err instanceof WsRpcRemoteError &&
          err.code === "edit_ambiguous" &&
          edits.some((hunk) => hunk.replaceAll);
        if (!oldNode && !(err instanceof WsRpcUnsupportedError)) throw err;
      }
    }

    const folder = folderFor(target.deviceSlug, remoteRoot);
    const existing = await readDeviceFile(folder, relPath, SFTP_READ_MAX_BYTES);
    const raw = existing.bytes;
    const currentEtag = etagOf(raw);
    if (expectedEtag && expectedEtag !== currentEtag) {
      throw new Error(
        `etag_mismatch: file ${relPath} changed on ${target.deviceSlug} (expected ${expectedEtag}, current ${currentEtag}); re-read before editing`,
      );
    }
    const eol = detectEol(raw);
    let content = existing.bytes.toString("utf8").replace(/\r\n/gu, "\n");
    for (let i = 0; i < edits.length; i++) {
      const hunk = edits[i]!;
      const oldNorm = hunk.oldText.replace(/\r\n/gu, "\n");
      const newNorm = hunk.newText.replace(/\r\n/gu, "\n");
      if (!oldNorm) throw new Error(`edit[${i}].oldText must not be empty`);
      const parts = content.split(oldNorm);
      if (parts.length === 1) throw new Error(`edit[${i}].oldText not found in ${relPath}`);
      if (parts.length > 2 && hunk.replaceAll) {
        content = parts.join(newNorm);
        continue;
      }
      if (parts.length > 2) {
        throw new Error(
          `edit[${i}].oldText matched ${parts.length - 1} times in ${relPath}; provide more context`,
        );
      }
      content = parts[0] + newNorm + parts[1];
    }
    const finalText = eol === "crlf" ? content.replace(/\n/gu, "\r\n") : content;
    await writeDeviceFile(folder, relPath, Buffer.from(finalText, "utf8"));
    const finalBuf = Buffer.from(finalText, "utf8");
    return {
      target: target.deviceSlug,
      path: relPath,
      etag: etagOf(finalBuf),
      eol,
      appliedEdits: edits.length,
      sizeBytes: finalBuf.length,
      transport: "sftp",
    };
  }

  async writeFile(
    target: PacProjectDeviceTarget,
    remoteRoot: string,
    relPath: string,
    content: string,
    overwrite = true,
  ): Promise<WsWriteResult> {
    if (this.wsRpc.isLikelySupported(target.deviceSlug)) {
      try {
        const res = await this.wsRpc.call<{ path: string; etag: string; sizeBytes: number }>(
          target.deviceSlug,
          "ws.write",
          { root: remoteRoot, path: relPath, content, overwrite },
        );
        return { target: target.deviceSlug, ...res, transport: "ws-rpc" };
      } catch (err) {
        if (!(err instanceof WsRpcUnsupportedError)) throw err;
      }
    }

    await writeDeviceFile(
      folderFor(target.deviceSlug, remoteRoot),
      relPath,
      Buffer.from(content, "utf8"),
    );
    const buf = Buffer.from(content, "utf8");
    return {
      target: target.deviceSlug,
      path: relPath,
      etag: etagOf(buf),
      sizeBytes: buf.length,
      transport: "sftp",
    };
  }

  async search(
    target: PacProjectDeviceTarget,
    remoteRoot: string,
    params: {
      pattern: string;
      subPath?: string;
      glob?: string;
      literal?: boolean;
      maxResults?: number;
    },
  ): Promise<WsSearchResult> {
    if (this.wsRpc.isLikelySupported(target.deviceSlug)) {
      try {
        const res = await this.wsRpc.call<{
          matches: WsSearchMatch[];
          truncated: boolean;
          engine: string;
        }>(target.deviceSlug, "ws.search", { root: remoteRoot, ...params });
        return { target: target.deviceSlug, ...res, transport: "ws-rpc" };
      } catch (err) {
        if (!(err instanceof WsRpcUnsupportedError)) throw err;
      }
    }

    const maxRes = params.maxResults ?? 100;
    const rgArgs = ["--json", "--line-number", "--column", "--color", "never"];
    if (params.literal) rgArgs.push("-F");
    if (params.glob) rgArgs.push("--glob", `'${params.glob.replace(/'/gu, "'\\''")}'`);
    rgArgs.push("--", `'${params.pattern.replace(/'/gu, "'\\''")}'`, params.subPath || ".");
    const cmd = buildRemoteExecCommand(target.os, remoteRoot, `rg ${rgArgs.join(" ")}`);
    const { stdout, stderr, code } = await sshStdout(target.deviceSlug, cmd, 4 * 1024 * 1024);
    const matches: WsSearchMatch[] = [];
    let truncated = false;
    for (const line of stdout.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try {
        const evt = JSON.parse(line) as {
          type?: string;
          data?: {
            path?: { text?: string };
            lines?: { text?: string };
            line_number?: number;
            submatches?: { start?: number }[];
          };
        };
        if (evt.type !== "match" || !evt.data) continue;
        if (matches.length >= maxRes) {
          truncated = true;
          break;
        }
        matches.push({
          file: (evt.data.path?.text ?? "").replace(/^\.\//u, ""),
          line: evt.data.line_number ?? 1,
          column: (evt.data.submatches?.[0]?.start ?? 0) + 1,
          preview: truncatePreview((evt.data.lines?.text ?? "").replace(/\r?\n$/u, "")),
        });
      } catch {
        // ignore non-json lines
      }
    }
    if (code === 2 && matches.length === 0) {
      const detail = stderr.trim().slice(0, 500);
      throw new Error(`invalid_pattern: ${detail || "ripgrep rejected the pattern"}`);
    }
    return { target: target.deviceSlug, matches, truncated, engine: "rg-ssh", transport: "ssh" };
  }

  async glob(
    target: PacProjectDeviceTarget,
    remoteRoot: string,
    params: {
      pattern?: string;
      subPath?: string;
      maxDepth?: number;
      limit?: number;
      sortBy?: "path" | "mtime";
    },
  ): Promise<WsGlobResult> {
    const byMtime = params.sortBy === "mtime";
    if (this.wsRpc.isLikelySupported(target.deviceSlug)) {
      try {
        const res = await this.wsRpc.call<{
          files: string[];
          entries?: WsGlobEntry[];
          isGitRepo?: boolean;
          truncated: boolean;
        }>(target.deviceSlug, "ws.glob", { root: remoteRoot, ...params });
        // Older pac-node binaries ignore sortBy and omit entries; fall back to SSH mtime scan when requested.
        if (!byMtime || Array.isArray(res.entries)) {
          return { target: target.deviceSlug, ...res, transport: "ws-rpc" };
        }
      } catch (err) {
        if (!(err instanceof WsRpcUnsupportedError)) throw err;
      }
    }

    if (target.os === "windows") {
      // No rg/find fallback on Windows targets: keep the sftp-side fuzzy search.
      const res = await searchDeviceFiles(folderFor(target.deviceSlug, remoteRoot), {
        query: params.pattern?.replace(/\*/gu, "") ?? "",
        limit: params.limit ?? 200,
      });
      return {
        target: target.deviceSlug,
        files: res.entries.map((e) => e.path),
        truncated: res.truncated,
        transport: "sftp",
      };
    }

    const subPath = params.subPath?.replace(/^\.?\/+|\/+$/gu, "");
    const patternRe = params.pattern ? globToRegExp(params.pattern) : null;
    const limit = params.limit ?? 200;

    if (byMtime) {
      const ignoredWords = Array.from(WS_IGNORED_DIRS).join(" ");
      const ignoredFilesWords = Array.from(WS_IGNORED_FILES).join(" ");
      const perlScript = [
        'print(-e ".git" ? "__PAC_GIT__:1\\n" : "__PAC_GIT__:0\\n");',
        `my %ign = map { $_ => 1 } qw(${ignoredWords});`,
        `my %ignf = map { $_ => 1 } qw(${ignoredFilesWords});`,
        "my $n = 0;",
        "find({ wanted => sub {",
        "  my $b = $_;",
        '  if (-d $b) { if ($b ne "." && $ign{$b}) { $File::Find::prune = 1; } return; }',
        "  return if $ignf{$b} || !-f _;",
        "  my @s = stat(_); return unless @s;",
        "  my $p = $File::Find::name; $p =~ s{^\\./}{};",
        '  print int($s[9] * 1000), "\\t", $s[7], "\\t", $p, "\\n";',
        "  exit 0 if ++$n >= 20000;",
        '}, no_chdir => 0 }, ".");',
      ].join(" ");
      const mtimeCmd = buildRemoteExecCommand(
        target.os,
        remoteRoot,
        `perl -MFile::Find -e '${perlScript}'`,
      );
      const { stdout } = await sshStdout(target.deviceSlug, mtimeCmd);
      let isGitRepo: boolean | undefined;
      const entries: WsGlobEntry[] = [];
      for (const raw of stdout.split(/\r?\n/u)) {
        if (raw === "__PAC_GIT__:1") {
          isGitRepo = true;
          continue;
        }
        if (raw === "__PAC_GIT__:0") {
          isGitRepo = false;
          continue;
        }
        const tab1 = raw.indexOf("\t");
        const tab2 = tab1 === -1 ? -1 : raw.indexOf("\t", tab1 + 1);
        if (tab1 === -1 || tab2 === -1) continue;
        const mtimeMs = Number(raw.slice(0, tab1));
        const sizeBytes = Number(raw.slice(tab1 + 1, tab2));
        const rel = raw
          .slice(tab2 + 1)
          .trim()
          .replace(/^\.\//u, "");
        if (!rel || !Number.isFinite(mtimeMs)) continue;
        if (subPath && rel !== subPath && !rel.startsWith(`${subPath}/`)) continue;
        const segments = rel.split("/");
        if (segments.some((seg) => WS_IGNORED_DIRS.has(seg))) continue;
        if (WS_IGNORED_FILES.has(segments.at(-1) ?? "")) continue;
        if (params.maxDepth && segments.length > params.maxDepth) continue;
        if (patternRe && !patternRe.test(rel)) continue;
        entries.push({ path: rel, mtimeMs, sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0 });
      }
      entries.sort((a, b) =>
        b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : a.path.localeCompare(b.path),
      );
      const truncated = entries.length > limit;
      const sliced = entries.slice(0, limit);
      return {
        target: target.deviceSlug,
        files: sliced.map((e) => e.path),
        entries: sliced,
        ...(isGitRepo !== undefined ? { isGitRepo } : {}),
        truncated,
        transport: "sftp",
      };
    }

    const listCmd = buildRemoteExecCommand(
      target.os,
      remoteRoot,
      "([ -e .git ] && echo '__PAC_GIT__:1' || echo '__PAC_GIT__:0'); (rg --files --hidden -g '!.git' 2>/dev/null || find . -type f -not -path '*/.git/*' -not -path '*/node_modules/*')",
    );
    const { stdout } = await sshStdout(target.deviceSlug, listCmd);
    let isGitRepo: boolean | undefined;
    const files: string[] = [];
    for (const raw of stdout.split(/\r?\n/u)) {
      const trimmed = raw.trim();
      if (trimmed === "__PAC_GIT__:1") {
        isGitRepo = true;
        continue;
      }
      if (trimmed === "__PAC_GIT__:0") {
        isGitRepo = false;
        continue;
      }
      const rel = trimmed.replace(/^\.\//u, "");
      if (!rel) continue;
      if (subPath && rel !== subPath && !rel.startsWith(`${subPath}/`)) continue;
      const segments = rel.split("/");
      if (segments.some((seg) => WS_IGNORED_DIRS.has(seg))) continue;
      if (WS_IGNORED_FILES.has(segments.at(-1) ?? "")) continue;
      if (params.maxDepth && segments.length > params.maxDepth) continue;
      if (patternRe && !patternRe.test(rel)) continue;
      files.push(rel);
    }
    files.sort();
    const truncated = files.length > limit;
    return {
      target: target.deviceSlug,
      files: files.slice(0, limit),
      ...(isGitRepo !== undefined ? { isGitRepo } : {}),
      truncated,
      transport: "sftp",
    };
  }

  async syncTargets(
    config: PacProjectDeviceConfig,
    localRoot: string,
    targetIds?: string[],
    checkoutKey?: string,
    forceFull?: boolean,
  ): Promise<SyncWorkspaceResult[]> {
    const selected = this.selectBuildTargets(config, targetIds);
    return Promise.all(
      selected.map((target) =>
        this.syncEngine.sync({
          projectId: config.projectId,
          ...(checkoutKey !== undefined ? { checkoutKey } : {}),
          localRoot,
          target,
          ...(forceFull !== undefined ? { forceFull } : {}),
        }),
      ),
    );
  }

  selectBuildTargets(
    config: PacProjectDeviceConfig,
    targetIds?: string[],
  ): PacProjectDeviceTarget[] {
    if (targetIds && targetIds.length > 0) {
      return targetIds.map((id) => {
        const found = config.targets.find((t) => t.id === id || t.deviceSlug === id);
        if (!found)
          throw new Error(`Target '${id}' is not configured on project ${config.projectId}.`);
        return found;
      });
    }
    if (config.defaultBuildTargetId) {
      const def = config.targets.find(
        (t) => t.id === config.defaultBuildTargetId || t.deviceSlug === config.defaultBuildTargetId,
      );
      if (def) return [def];
    }
    const buildTargets = config.targets.filter((t) => t.roles.includes("build"));
    if (buildTargets.length > 0) return [buildTargets[0]!];
    if (config.targets.length > 0) return [config.targets[0]!];
    throw new Error("No target devices configured for build.");
  }

  async runBuild(opts: {
    config: PacProjectDeviceConfig;
    localRoot?: string;
    command?: string;
    preset?: string;
    targets?: string[];
    cwd?: string;
    env?: Record<string, string>;
    waitSec?: number;
    checkoutKey?: string;
    skipSync?: boolean;
    /** Thread the call belongs to: commands of one thread on one device share a directory. */
    session?: string;
  }): Promise<BuildRunTargetResult[]> {
    const selected = this.selectBuildTargets(opts.config, opts.targets);

    return Promise.all(
      selected.map(async (target): Promise<BuildRunTargetResult> => {
        const matchedPreset = opts.preset
          ? target.presets?.find((p) => p.name === opts.preset)
          : undefined;
        const command = opts.command ?? matchedPreset?.command;
        if (!command) {
          throw new Error(
            opts.preset
              ? `Preset '${opts.preset}' not found on target '${target.id}'`
              : "Either 'command' or 'preset' is required for pac_build_run.",
          );
        }

        const env = { ...matchedPreset?.env, ...opts.env };
        // A preset always runs from the project root and leaves the session's directory alone.
        const session = opts.session && !matchedPreset ? { session: opts.session } : {};
        const waitSec = opts.waitSec !== undefined ? { waitSec: opts.waitSec } : {};
        const configuredRoot = this.requireRemoteRoot(target, opts.config);
        const projectKey = `${target.deviceSlug}\n${configuredRoot}`;
        let cwd = opts.cwd;
        if (cwd !== undefined && splitDevicePath(cwd) !== null) {
          // The tool reports absolute directories too: one inside the project is still a project
          // run (sync, rewriting), anything else is a plain command on the device.
          const inside = this.insideProject(projectKey, configuredRoot, cwd);
          if (inside === null) {
            if (matchedPreset) {
              throw new PacHttpError(
                400,
                "invalid_argument",
                `Preset '${matchedPreset.name}' runs in the bound project, not in ${cwd}.`,
              );
            }
            return this.launch({
              target,
              root: cwd,
              resume: false,
              command,
              env,
              ...waitSec,
              rewrite: false,
              ...session,
            });
          }
          cwd = inside;
        }

        let syncResult: SyncWorkspaceResult | undefined;
        let remoteRoot = configuredRoot;
        if (opts.config.workspaceMode === "cloud-primary" && !opts.skipSync) {
          if (!opts.localRoot) {
            throw new Error("localRoot is required to sync in cloud-primary mode.");
          }
          syncResult = await this.syncEngine.sync({
            projectId: opts.config.projectId,
            ...(opts.checkoutKey !== undefined ? { checkoutKey: opts.checkoutKey } : {}),
            localRoot: opts.localRoot,
            target,
          });
          remoteRoot = syncResult.remoteRoot;
        }

        return this.launch({
          target,
          root: remoteRoot,
          ...(cwd !== undefined ? { cwd } : {}),
          resume: cwd === undefined,
          command,
          env,
          ...waitSec,
          rewrite: opts.config.workspaceMode === "cloud-primary",
          ...(syncResult ? { syncResult } : {}),
          projectKey,
          ...session,
        });
      }),
    );
  }

  /**
   * One command on a device outside any project binding: `cwd` is a device path of its own or
   * relative to the home directory; without it the command starts in the session's directory.
   */
  async runOnDevice(opts: {
    target: PacProjectDeviceTarget;
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    waitSec?: number;
    session?: string;
  }): Promise<BuildRunTargetResult> {
    const ownDir = opts.cwd !== undefined && splitDevicePath(opts.cwd) !== null;
    return this.launch({
      target: opts.target,
      root: ownDir ? opts.cwd! : "~",
      ...(opts.cwd !== undefined && !ownDir ? { cwd: opts.cwd } : {}),
      resume: opts.cwd === undefined,
      command: opts.command,
      env: opts.env ?? {},
      ...(opts.waitSec !== undefined ? { waitSec: opts.waitSec } : {}),
      rewrite: false,
      ...(opts.session ? { session: opts.session } : {}),
    });
  }

  private async launch(opts: {
    target: PacProjectDeviceTarget;
    root: string;
    /** Relative to `root`. */
    cwd?: string;
    /** Start in the directory the session's last command ended in, when there is one. */
    resume: boolean;
    command: string;
    env: Record<string, string>;
    waitSec?: number;
    rewrite: boolean;
    syncResult?: SyncWorkspaceResult;
    /** Set for a run inside a bound project: its directories are reported relative to the root. */
    projectKey?: string;
    session?: string;
  }): Promise<BuildRunTargetResult> {
    const { target, root, command, syncResult } = opts;
    const waitSec = Math.max(0, Math.min(30, opts.waitSec ?? 25));
    const base = {
      targetId: target.id,
      deviceSlug: target.deviceSlug,
      os: target.os,
      remoteRoot: root,
      ...(syncResult ? { sync: syncResult } : {}),
    };

    // cmd.exe has no EXIT trap: a Windows device starts every command from `root`.
    const tracking: CwdTracking | undefined =
      opts.session && target.os !== "windows"
        ? {
            nonce: NodeCrypto.randomBytes(6).toString("hex"),
            key: `${opts.session}\n${target.deviceSlug}`,
            seq: ++this.launches,
            ...(opts.projectKey
              ? {
                  project: {
                    key: opts.projectKey,
                    ...(opts.cwd !== undefined ? { sub: opts.cwd } : {}),
                  },
                }
              : {}),
          }
        : undefined;
    const startDir = tracking && opts.resume ? this.sessionDirs.get(tracking.key)?.dir : undefined;
    const script = tracking ? trackedScript(command, tracking.nonce, startDir) : command;

    if (this.wsRpc.isLikelySupported(target.deviceSlug)) {
      const requestId = NodeCrypto.randomBytes(16).toString("hex");
      const receipt = `job_${requestId}`;
      let dispatched = false;
      let supportsReceipt = false;
      let recovered = false;
      let environment: BuildRunTargetResult["environment"];
      let job: RpcJob | undefined;
      const params = { root, cwd: opts.cwd, command: script, env: opts.env, waitSec };
      try {
        job = await this.wsRpc.call<RpcJob>(
          target.deviceSlug,
          "ws.exec_start",
          params,
          (waitSec + 15) * 1000,
          (ping) => {
            if (ping.os !== target.os) {
              throw new PacHttpError(
                409,
                "device_changed",
                `${target.deviceSlug} 系统已变更，刷新 pac_link_devices 后再操作。`,
              );
            }
            supportsReceipt = ping.capabilities.includes("exec_receipt");

            environment = {
              arch: ping.arch,
              hasRipgrep: ping.hasRipgrep,
              ...(ping.shell ? { shell: ping.shell } : {}),
              ...(ping.tools ? { tools: ping.tools } : {}),
            };
            dispatched = true;
            return supportsReceipt ? { ...params, requestId } : params;
          },
        );
      } catch (err) {
        if (dispatched && err instanceof WsRpcTransportError) {
          // A lost reply does not tell us whether the shell ran. Never issue
          // another start (including via the SSH fallback) after dispatch.
          if (!supportsReceipt) {
            throw new PacHttpError(
              502,
              "outcome_unknown",
              `${target.deviceSlug} 连接中断，旧版设备没有回执。请先核对执行结果，勿重复执行。`,
            );
          }
          this.rpcJobTargets.set(receipt, {
            slug: target.deviceSlug,
            remoteRoot: root,
            rewrite: opts.rewrite,
            roots: [root],
            startDir: startDir ?? root,
            ...(opts.projectKey ? { projectKey: opts.projectKey } : {}),
            ...(tracking ? { tracking } : {}),
          });
          try {
            job = await this.wsRpc.call<RpcJob>(
              target.deviceSlug,
              "ws.exec_status",
              { jobId: receipt, waitSec: 0, byteOffset: 0 },
              8_000,
            );
            recovered = true;
          } catch {
            return {
              ...base,
              jobId: receipt,
              status: "outcome_unknown",
              exitCode: null,
              durationMs: 0,
              output: "连接中断，执行结果待核对。用此 jobId 查 pac_build_status，勿重复执行。",
              byteOffset: 0,
              totalBytes: 0,
              eof: false,
              omittedBytes: 0,
              transport: "ws-rpc",
            };
          }
        } else if (dispatched || !(err instanceof WsRpcUnsupportedError)) {
          throw err;
        }
      }
      if (dispatched && (!job?.jobId || (supportsReceipt && job.jobId !== receipt))) {
        throw new PacHttpError(
          502,
          "outcome_unknown",
          "设备未返回匹配的执行回执，先核对结果，不要重复执行。",
        );
      }
      if (job) {
        const roots = [root, job.cwd, syncResult?.remoteRoot].filter((r): r is string =>
          Boolean(r),
        );
        if (opts.projectKey && job.cwd) this.learnProjectDir(opts.projectKey, job.cwd, opts.cwd);
        const started = startDir ?? job.cwd ?? root;
        this.rpcJobTargets.set(job.jobId, {
          slug: target.deviceSlug,
          remoteRoot: job.cwd ?? root,
          rewrite: opts.rewrite,
          roots,
          startDir: started,
          ...(opts.projectKey ? { projectKey: opts.projectKey } : {}),
          ...(tracking ? { tracking } : {}),
        });
        let output = job.output;
        let byteOffset = job.byteOffset;
        let omittedBytes = 0;
        if (job.status !== "running" && job.totalBytes > BUILD_OUTPUT_MAX_INLINE_BYTES) {
          const shaped = await this.rpcHeadTail(target.deviceSlug, job.jobId, job);
          output = shaped.output;
          omittedBytes = shaped.omittedBytes;
          byteOffset = job.totalBytes;
        } else if (Buffer.byteLength(output, "utf8") > BUILD_OUTPUT_MAX_INLINE_BYTES) {
          const capped = Buffer.from(output, "utf8").subarray(0, BUILD_OUTPUT_MAX_INLINE_BYTES);
          output = capped.toString("utf8");
          byteOffset = Math.min(byteOffset, capped.length);
        }
        const settled = this.settleCwd(output, tracking);
        return {
          ...base,
          jobId: job.jobId,
          status: receiptStatus(job),
          exitCode: job.exitCode ?? null,
          durationMs: job.durationMs,
          output: opts.rewrite ? this.rewriteAll(settled.output, roots) : settled.output,
          byteOffset,
          totalBytes: job.totalBytes,
          eof: job.eof,
          omittedBytes,
          cwd: this.shownDir(opts.projectKey, settled.cwd ?? started),
          transport: "ws-rpc",
          ...(environment ? { environment } : {}),
          ...(recovered ? { recovered: true } : {}),
        };
      }
    }

    // Plain ssh for a device without ws-rpc. cmd.exe does not know `~`.
    const sshRoot =
      target.os === "windows" && (root === "~" || root.startsWith("~/"))
        ? `%USERPROFILE%${root.slice(1)}`
        : root;
    const effectiveDir = opts.cwd ? `${sshRoot.replace(/\/+$/u, "")}/${opts.cwd}` : sshRoot;
    const wrappedCmd = buildRemoteExecCommand(target.os, effectiveDir, script, opts.env, true);
    const jobId = `sshjob_${NodeCrypto.randomBytes(6).toString("hex")}`;
    const startedAt = Date.now();
    const proc = NodeChildProcess.spawn(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "--", target.deviceSlug, wrappedCmd],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const record: FallbackJob = {
      jobId,
      targetId: target.id,
      deviceSlug: target.deviceSlug,
      remoteRoot: root,
      startedAt,
      status: "running",
      exitCode: null,
      headBuf: Buffer.alloc(0),
      tailChunks: [],
      tailLen: 0,
      totalBytes: 0,
      rewrite: opts.rewrite,
      roots: [root, effectiveDir, syncResult?.remoteRoot].filter((r): r is string => Boolean(r)),
      startDir: startDir ?? effectiveDir,
      ...(opts.projectKey ? { projectKey: opts.projectKey } : {}),
      ...(tracking ? { tracking } : {}),
      proc,
      done: Promise.resolve(),
    };
    const append = (c: Buffer) => {
      record.totalBytes += c.length;
      if (record.headBuf.length < BUILD_OUTPUT_HEAD_BYTES) {
        record.headBuf = Buffer.concat([
          record.headBuf,
          c.subarray(0, BUILD_OUTPUT_HEAD_BYTES - record.headBuf.length),
        ]);
      }
      record.tailChunks.push(c);
      record.tailLen += c.length;
      while (record.tailLen > FALLBACK_TAIL_CAP_BYTES && record.tailChunks.length > 1) {
        const dropped = record.tailChunks.shift()!;
        record.tailLen -= dropped.length;
      }
    };
    proc.stdout.on("data", append);
    proc.stderr.on("data", append);
    record.done = new Promise<void>((resolve) => {
      proc.on("close", (code) => {
        if (record.status === "running") {
          record.status = code === null || code === 255 ? "outcome_unknown" : "exited";
        }
        record.exitCode = record.status === "outcome_unknown" ? null : code;
        record.finishedAt = Date.now();
        resolve();
      });
      proc.on("error", () => {
        record.status = "failed";
        record.exitCode = 1;
        record.finishedAt = Date.now();
        resolve();
      });
    });
    this.fallbackJobs.set(jobId, record);

    if (waitSec > 0) {
      await Promise.race([record.done, new Promise<void>((r) => setTimeout(r, waitSec * 1000))]);
    }
    const shaped =
      record.status !== "running" && record.totalBytes > BUILD_OUTPUT_MAX_INLINE_BYTES
        ? shapeFinishedBuildOutput(
            record.headBuf,
            this.jobTail(record, BUILD_OUTPUT_TAIL_BYTES),
            record.totalBytes,
          )
        : undefined;
    const runningBuf = shaped
      ? null
      : Buffer.concat(record.tailChunks).subarray(0, BUILD_OUTPUT_MAX_INLINE_BYTES);
    const settled = this.settleCwd(shaped?.output ?? runningBuf!.toString("utf8"), tracking);
    const rawOut = settled.output;
    const byteOffset = shaped ? record.totalBytes : (runningBuf?.length ?? 0);
    return {
      ...base,
      jobId,
      status: record.status,
      exitCode: record.exitCode,
      durationMs: (record.finishedAt ?? Date.now()) - record.startedAt,
      output: record.rewrite ? this.rewriteAll(rawOut, record.roots) : rawOut,
      byteOffset,
      totalBytes: record.totalBytes,
      eof: record.status !== "running" && record.status !== "outcome_unknown",
      omittedBytes: shaped?.omittedBytes ?? 0,
      cwd: this.shownDir(opts.projectKey, settled.cwd ?? record.startDir),
      transport: "ssh",
    };
  }

  private rewriteAll(output: string, roots: readonly string[]): string {
    return roots.reduce((acc, root) => rewriteRemoteDiagnostics(acc, root), output);
  }

  /** Retained tail of a fallback job as one buffer (may be shorter than the job's full log). */
  private jobTail(job: FallbackJob, maxBytes = FALLBACK_TAIL_CAP_BYTES): Buffer {
    const all = Buffer.concat(job.tailChunks);
    return maxBytes >= all.length ? all : all.subarray(all.length - maxBytes);
  }

  /** Head (from the first chunk) + tail (second ws.exec_status call) for a finished big log. */
  private async rpcHeadTail(
    slug: string,
    jobId: string,
    job: { output: string; totalBytes: number },
  ): Promise<{ output: string; omittedBytes: number }> {
    const head = Buffer.from(job.output, "utf8").subarray(0, BUILD_OUTPUT_HEAD_BYTES);
    const tailOffset = Math.max(0, job.totalBytes - BUILD_OUTPUT_TAIL_BYTES);
    // The job is already finished. Losing the log tail cannot invalidate the receipt.
    try {
      const tailRes = await this.wsRpc.call<{ output: string }>(
        slug,
        "ws.exec_status",
        { jobId, waitSec: 0, byteOffset: tailOffset, maxBytes: BUILD_OUTPUT_TAIL_BYTES },
        20_000,
      );
      return shapeFinishedBuildOutput(head, Buffer.from(tailRes.output, "utf8"), job.totalBytes);
    } catch {
      return shapeFinishedBuildOutput(head, Buffer.alloc(0), job.totalBytes);
    }
  }

  async buildStatus(
    jobId: string,
    waitSec = 0,
    byteOffset = 0,
  ): Promise<Omit<BuildRunTargetResult, "targetId" | "os" | "sync">> {
    const rpcMeta = this.rpcJobTargets.get(jobId);
    if (rpcMeta) {
      const clampedWait = Math.max(0, Math.min(30, waitSec));
      const res = await this.wsRpc.call<RpcJob>(
        rpcMeta.slug,
        "ws.exec_status",
        {
          jobId,
          waitSec: clampedWait,
          byteOffset,
          maxBytes: BUILD_OUTPUT_MAX_INLINE_BYTES,
        },
        (clampedWait + 15) * 1000,
      );
      let output = res.output;
      let nextOffset = res.byteOffset;
      let omittedBytes = 0;
      if (res.status !== "running" && res.totalBytes - byteOffset > BUILD_OUTPUT_MAX_INLINE_BYTES) {
        const shaped = await this.rpcHeadTail(rpcMeta.slug, jobId, res);
        output = shaped.output;
        omittedBytes = shaped.omittedBytes;
        nextOffset = res.totalBytes;
      }
      const settled = this.settleCwd(output, rpcMeta.tracking);
      return {
        deviceSlug: rpcMeta.slug,
        remoteRoot: rpcMeta.remoteRoot,
        jobId: res.jobId,
        status: receiptStatus(res),
        exitCode: res.exitCode ?? null,
        durationMs: res.durationMs,
        output: rpcMeta.rewrite ? this.rewriteAll(settled.output, rpcMeta.roots) : settled.output,
        byteOffset: nextOffset,
        totalBytes: res.totalBytes,
        eof: res.eof,
        omittedBytes,
        cwd: this.shownDir(rpcMeta.projectKey, settled.cwd ?? rpcMeta.startDir),
        transport: "ws-rpc",
      };
    }

    const fb = this.fallbackJobs.get(jobId);
    if (!fb) throw new Error(`Build job not found: ${jobId}`);
    if (waitSec > 0 && fb.status === "running") {
      await Promise.race([
        fb.done,
        new Promise<void>((r) => setTimeout(r, Math.min(30, waitSec) * 1000)),
      ]);
    }
    const tailStart = fb.totalBytes - fb.tailLen;
    const off = Math.max(0, byteOffset);
    let output = "";
    let nextOffset = fb.totalBytes;
    let omittedBytes = 0;
    if (fb.status !== "running" && fb.totalBytes - off > BUILD_OUTPUT_MAX_INLINE_BYTES) {
      const head = off < fb.headBuf.length ? fb.headBuf.subarray(off) : Buffer.alloc(0);
      const shaped = shapeFinishedBuildOutput(
        head,
        this.jobTail(fb, BUILD_OUTPUT_TAIL_BYTES),
        fb.totalBytes - off,
      );
      output = shaped.output;
      omittedBytes = shaped.omittedBytes;
      nextOffset = fb.totalBytes;
    } else if (off < fb.headBuf.length && off < tailStart) {
      output = fb.headBuf.subarray(off).toString("utf8");
      nextOffset = fb.headBuf.length;
    } else if (off >= tailStart) {
      output = this.jobTail(fb)
        .subarray(off - tailStart, off - tailStart + BUILD_OUTPUT_MAX_INLINE_BYTES)
        .toString("utf8");
      nextOffset = Math.min(fb.totalBytes, off + Buffer.byteLength(output, "utf8"));
    }
    const settled = this.settleCwd(output, fb.tracking);
    return {
      deviceSlug: fb.deviceSlug,
      remoteRoot: fb.remoteRoot,
      jobId: fb.jobId,
      status: fb.status,
      exitCode: fb.exitCode,
      durationMs: (fb.finishedAt ?? Date.now()) - fb.startedAt,
      output: fb.rewrite ? this.rewriteAll(settled.output, fb.roots) : settled.output,
      byteOffset: nextOffset,
      totalBytes: fb.totalBytes,
      eof: fb.status !== "running" && fb.status !== "outcome_unknown",
      omittedBytes,
      cwd: this.shownDir(fb.projectKey, settled.cwd ?? fb.startDir),
      transport: "ssh",
    };
  }

  async buildCancel(jobId: string): Promise<{ jobId: string; status: string }> {
    const rpcMeta = this.rpcJobTargets.get(jobId);
    if (rpcMeta) {
      const res = await this.wsRpc.call<{ jobId: string; status: string }>(
        rpcMeta.slug,
        "ws.exec_cancel",
        { jobId },
      );
      return { jobId: res.jobId, status: res.status };
    }
    const fb = this.fallbackJobs.get(jobId);
    if (!fb) throw new Error(`Build job not found: ${jobId}`);
    fb.status = "cancelled";
    try {
      fb.proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    return { jobId: fb.jobId, status: "cancelled" };
  }
}
