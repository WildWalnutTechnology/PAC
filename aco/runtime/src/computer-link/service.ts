// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- The computer link runs outside the Effect runtime and manages SSH processes and the control plane directly.
/**
 * computer-link, the working side: keeps this computer's device-access key registered with the
 * control plane, the ssh client files and link folders in step with the account's devices, and
 * runs ssh / sftp against a device for the routes and tools.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  isMobilePeerOs,
  isScreenTargetId,
  PAC_LOCAL_SCREEN_DEVICE,
  PAC_SCREEN_DIRECT_PORT,
  PAC_SCREEN_LIMITS,
  type PacAccountCloudComputer,
  type PacAppUpdateResult,
  type PacComputerLinkState,
  type PacDeviceDirectory,
  type PacDeviceDownloadCheckpoint,
  type PacDeviceFileUploadResult,
  type PacDeviceUpdateProgress,
  type PacLinkedDevice,
  type PacLinkedDeviceNode,
  type PacLinkedDeviceScreen,
  type PacLinkedProject,
  type PacLinkProjectInput,
  type PacNodeUpdateResult,
  type PacProgress,
  type PacScreenDirectTicket,
  type PacWakeResult,
} from "@t3tools/pac-contracts";

import { createTransferMeter } from "../apps/transferMeter.ts";
import type { IngressConfig } from "../ingress/client.ts";
import type { PacLogger } from "../module.ts";
import { hostPlatform, isRecord, PacHttpError, randomId } from "../util.ts";
import { runAppUpdate } from "./appUpdate.ts";
import {
  CloudLinkError,
  CloudLinkGate,
  CloudLinkTunnels,
  parseCloudLinks,
  writeInboundKeys,
  type CloudComputer,
  type CloudLinkSnapshot,
} from "./cloudLinks.ts";
import { RemoteHash, remoteHashWorthwhile, spawnRemoteHash } from "./remoteHash.ts";
import { startDeviceTerminal, type DeviceTerminal, type TerminalTarget } from "./deviceTerminal.ts";
import {
  directTicketPayload,
  ed25519PrivateKey,
  isAccountNetworkIp,
  openSshEd25519Seed,
  signDirectTicket,
} from "./directTicket.ts";
import {
  DEVICE_MARKER,
  deviceControlName,
  deviceProxyCommand,
  directoryEntries,
  INSTRUCTION_FILES,
  isRemotePath,
  type LinkDevice,
  type LinkSnapshot,
  parseSftpListing,
  parseSnapshot,
  PROJECT_MARKER,
  projectFolderName,
  publicKeyOf,
  numberedPath,
  remoteDirWord,
  remoteFileName,
  remoteParent,
  renderInstructions,
  renderKnownHosts,
  renderSshConfig,
  renderUnlinkedInstructions,
  sftpPath,
  sftpWord,
  SSH_FILES,
  withInclude,
  withManagedBlock,
  withoutManagedBlock,
} from "./render.ts";
import {
  compareNodeVersions,
  legacyUpdateCommandLine,
  nodeAssetName,
  nodeCommandLine,
  type NodeManifest,
  nodeSummary,
  nodeUpdateCommandLine,
  nodeUpdateRefusal,
  parseNodeUpdateReply,
  parseNodeVersionLine,
  verifyNodeManifest,
} from "./nodeUpdate.ts";
import {
  parseScreenReply,
  screenAdvice,
  screenCommandLine,
  screenSummary,
  type ScreenCommand,
} from "./screen.ts";
import { ScreenActions } from "./screenActions.ts";
import { runLocalScreenHost } from "./localScreenHost.ts";
import { openScreenChannel, type ScreenChannel } from "./screenChannel.ts";
import { checkScreenDispatch } from "./computerUse.ts";
import { isScreenControllerKey } from "./screenController.ts";
import {
  infoDisplays,
  listedWindows,
  matchListedWindow,
  negotiatedShareOptions,
  shareArguments,
  shareInfo,
} from "./screenProtocol.ts";
import {
  ScreenShareRelays,
  type ShareAdmission,
  type ScreenShareSession,
  type ScreenShareProcess,
} from "./screenShare.ts";
import {
  isDirectory,
  SFTP_OPEN,
  SFTP_STATUS,
  SftpClient,
  SftpError,
  SftpLimitError,
  spawnSftpProcess,
  type SftpTransport,
} from "./sftp.ts";

export interface LinkCommandResult {
  /** null when the command could not be started or was killed. */
  code: number | null;
  stdout: string;
  /** Opt-in binary output. Never decoded as text or included in diagnostics. */
  stdoutBytes?: Buffer;
  stderr: string;
  timedOut: boolean;
  /** Output went past the cap; the end of each stream is what is kept. */
  truncated: boolean;
}

export type LinkCommandRunner = (
  command: string,
  args: readonly string[],
  options?: {
    input?: string;
    env?: NodeJS.ProcessEnv;
    /** A local file sent as the command's standard input instead of `input`. */
    inputFile?: string;
    timeoutMs?: number;
    maxOutput?: number;
    binaryStdout?: boolean;
  },
) => Promise<LinkCommandResult>;

export interface ComputerLinkOptions {
  homeDir: string;
  dataDir: string;
  log: PacLogger;
  /** undefined: this computer has no control plane URL / server id / runtime token. */
  config: IngressConfig | undefined;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  run?: LinkCommandRunner;
  /** Whether the cloud pac-node's SOCKS port accepts a connection. */
  probeSocks?: (address: string) => Promise<boolean>;
  /** Invalidate device lookups when a new reverse channel prompted an account refresh. */
  onGatewayRefresh?: () => void;
  /** Seam for tests: the public halves of the pac-node release keys. */
  nodeReleaseKeys?: readonly string[];
  /** Seam for tests: how long and how often a device is asked for its version after an update. */
  nodeRestartWaitMs?: number;
  nodeRestartPollMs?: number;
  /** Seam for tests: the clock that paces and bounds waiting for a device (App updates). */
  clock?: { now(): number; sleep(ms: number): Promise<void> };
  /** Seam for tests: `ssh -s <device> sftp`. */
  spawnSftp?: (host: string, options?: readonly string[]) => SftpTransport;
  /** Seam for tests: `ssh <device>` running the hash script of a resumed download. */
  spawnRemoteHash?: typeof spawnRemoteHash;
  /** The ACO's own port. Without it other cloud computers of the account cannot be let in. */
  serverPort?: number;
  /** Seam for tests: the cloud link gate's port, which both computers must agree on. */
  cloudGatePort?: number;
  /** Per-operation SFTP idle timeout; tests pass a small value. */
  sftpTimeoutMs?: number;
}

const DEFAULT_OUTPUT = 200_000;
export const FILE_LIMIT = 1_000_000;
const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"] as const;
/** A pac-node program is 30 to 50 MB; more than this is not one. */
const NODE_PROGRAM_LIMIT = 300 * 1024 * 1024;
const NODE_PUSH_TIMEOUT_MS = 20 * 60_000;
/** How long a `screen info` answer decides the protocol of the next session. */
const SCREEN_INFO_TTL_MS = 60_000;
/** Only the window opened by this click may take its own probe once, during bootstrap. */
const SCREEN_OPEN_TTL_MS = 8_000;
const OPEN_FILE_WRITE = SFTP_OPEN.write | SFTP_OPEN.create;

interface NetworkPeer {
  online: boolean;
  ip: string | null;
  mobile?: boolean;
}

interface NodeRelease {
  manifest: NodeManifest;
  manifestRaw: Buffer;
  signature: string;
  /** The program for one platform, checked against the manifest. */
  program: string;
  sha256: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const runCommand: LinkCommandRunner = (command, args, options = {}) =>
  new Promise((resolve) => {
    const cap = options.maxOutput ?? DEFAULT_OUTPUT;
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    const binary = options.binaryStdout ? ([] as Buffer[]) : undefined;
    let size = 0;
    const keep = (current: string, chunk: Buffer, limit = cap): string => {
      const next = current + chunk.toString("utf8");
      if (next.length <= limit) return next;
      truncated = true;
      return next.slice(-limit);
    };
    const child = NodeChildProcess.spawn(command, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(options.env ? { env: options.env } : {}),
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs ?? 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (!binary) {
        stdout = keep(stdout, chunk);
      } else if (!truncated && size + chunk.length <= cap) {
        binary.push(chunk);
        size += chunk.length;
      } else {
        truncated = true;
        binary.length = 0;
      }
    });
    child.stderr.on(
      "data",
      (chunk: Buffer) => (stderr = keep(stderr, chunk, binary ? 65_536 : cap)),
    );
    child.stdin.on("error", () => undefined);
    if (options.inputFile) {
      const file = NodeFS.createReadStream(options.inputFile);
      file.on("error", () => child.stdin.end());
      file.pipe(child.stdin);
    } else {
      child.stdin.end(options.input ?? "");
    }
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: error.message, timedOut, truncated });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout,
        stderr,
        timedOut,
        truncated,
        ...(binary
          ? { stdoutBytes: truncated ? Buffer.alloc(0) : Buffer.concat(binary, size) }
          : {}),
      });
    });
  });

/** A screen helper needs the user session, never the Agent's API keys or shell overrides. */
function localHelperEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    "HOME",
    "USER",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SystemRoot",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "LANG",
    "PATH",
  ]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

const probeSocksPort = (address: string): Promise<boolean> =>
  new Promise((resolve) => {
    const cut = address.lastIndexOf(":");
    const socket = NodeNet.connect({
      host: address.slice(0, cut),
      port: Number(address.slice(cut + 1)),
    });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

// The Linux runtime sees the reverse tunnel as a listening Unix stream socket.
export function listeningUnixSockets(table: string): Set<string> {
  const paths = new Set<string>();
  for (const line of table.split("\n")) {
    // Num, RefCount, Protocol, Flags (SO_ACCEPTCON), Type (STREAM), St, Inode, Path.
    const match = /^\S+\s+\S+\s+\S+\s+00010000\s+0001\s+01\s+\d+\s+(.+)$/u.exec(line);
    if (match) paths.add(match[1]!);
  }
  return paths;
}

const readText = (file: string): string | null => {
  try {
    return NodeFS.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const readJsonFile = (file: string): Record<string, unknown> | null => {
  const text = readText(file);
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

/** Writes through a temporary file and a rename, and only when the content differs. */
function writeIfChanged(file: string, content: string, mode = 0o644): void {
  if (readText(file) === content) return;
  const temporary = `${file}.${randomId(6)}.tmp`;
  NodeFS.writeFileSync(temporary, content, { mode });
  NodeFS.renameSync(temporary, file);
}

const subdirectories = (dir: string): string[] => {
  try {
    return NodeFS.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted();
  } catch {
    return [];
  }
};

const lastLine = (text: string): string => text.trim().split(/\r?\n/u).at(-1)?.slice(0, 300) ?? "";

function sameScreenDevice(device: LinkDevice | undefined, expected: LinkDevice) {
  return (
    device?.controlEnabled &&
    device.os === expected.os &&
    device.id === expected.id &&
    device.hostname === expected.hostname &&
    device.hostKey === expected.hostKey &&
    device.user === expected.user &&
    device.gateway === expected.gateway
  );
}

/** A failed transfer as the routes answer it. */
function transferError(slug: string, error: unknown): unknown {
  if (!(error instanceof SftpError)) return error;
  switch (error.code) {
    case SFTP_STATUS.noSuchFile:
      return new PacHttpError(
        404,
        "not_found",
        PacHttpError.text`设备 ${slug} 上没有这个路径：${error.message}`,
      );
    case SFTP_STATUS.permissionDenied:
      return new PacHttpError(
        403,
        "permission_denied",
        PacHttpError.text`设备 ${slug} 不允许：${error.message}`,
      );
    case -1:
      return new PacHttpError(
        502,
        "device_unreachable",
        PacHttpError.text`连不上设备 ${slug}：${error.message}`,
      );
    default:
      return new PacHttpError(400, "device_path_failed", error.message);
  }
}

/** Normalizes dot segments and repeated slashes in an SFTP path. */
function normalizeSftpPath(target: string): string {
  const normalized = NodePath.posix.normalize(target);
  return normalized.length > 1 && !/^[A-Za-z]:\/$/u.test(normalized)
    ? normalized.replace(/\/+$/u, "")
    : normalized;
}

/** Splits an SFTP file path into the parent directory to realpath and its file name. */
function splitSftpTarget(target: string): { dir: string; name: string } {
  const clean = normalizeSftpPath(target);
  const slash = clean.lastIndexOf("/");
  if (slash < 0) return { dir: ".", name: clean };
  const rawDir = slash === 0 ? "/" : clean.slice(0, slash);
  const dir = /^[A-Za-z]:$/u.test(rawDir) ? `${rawDir}/` : rawDir;
  return { dir, name: clean.slice(slash + 1) };
}

/** Combines a device-resolved directory with a child file name into a canonical path. */
function joinRealSftpPath(realDir: string, name: string): string {
  const cleanDir = normalizeSftpPath(realDir);
  return cleanDir === "/" || cleanDir.endsWith("/") ? `${cleanDir}${name}` : `${cleanDir}/${name}`;
}

/** Case-folds paths for lock comparison on case-insensitive device filesystems (macOS/Windows). */
function uploadTargetKey(deviceId: string, os: string | undefined, resolved: string): string {
  const folded = os && os !== "linux" ? resolved.toLowerCase() : resolved;
  return uploadKey(deviceId, folded);
}

function sameFileName(os: string, a: string, b: string): boolean {
  return os !== "linux" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Proves whether two SFTP directory paths refer to the same physical directory on the device
 * (handles symlinks, junctions, bind mounts, case-insensitivity and Unicode normalization even
 * when the SFTP server's REALPATH does not expand symlinks, as in pkg/sftp v1.13.6).
 */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function sameSftpDirectory(
  client: SftpClient,
  dirA: string,
  dirB: string,
  cache: Map<string, boolean>,
  onCleanupError?: (probe: string, error: unknown) => void,
): Promise<boolean> {
  if (dirA === dirB) return true;
  const cached = cache.get(dirA);
  if (cached !== undefined) return cached;
  const probeName = `.pac-dir-probe-${NodeCrypto.randomBytes(8).toString("hex")}`;
  const probeB = joinRealSftpPath(dirB, probeName);
  const handle = await client.open(probeB, OPEN_FILE_WRITE | SFTP_OPEN.exclusive);
  let same = false;
  let primaryError: unknown;
  let failed = false;
  try {
    await client.closeHandle(handle);
    same = Boolean(await client.exists(joinRealSftpPath(dirA, probeName)));
  } catch (error) {
    failed = true;
    primaryError = error;
  }
  let cleanupError: unknown;
  try {
    await client.remove(probeB).catch((error: unknown) => {
      if (!(error instanceof SftpError && error.code === SFTP_STATUS.noSuchFile)) throw error;
    });
  } catch (removeError) {
    cleanupError = removeError;
    onCleanupError?.(probeB, removeError);
  }
  if (failed) {
    if (cleanupError !== undefined) {
      const cleanupDetail = `probe cleanup ${probeB} failed: ${errorText(cleanupError)}`;
      if (primaryError instanceof SftpError) {
        throw new SftpError(primaryError.code, `${primaryError.message} (${cleanupDetail})`);
      }
      if (primaryError instanceof PacHttpError) {
        throw new PacHttpError(
          primaryError.status,
          primaryError.code,
          `${primaryError.message} (${cleanupDetail})`,
        );
      }
      throw new Error(`${errorText(primaryError)} (${cleanupDetail})`, { cause: primaryError });
    }
    throw primaryError;
  }
  if (cleanupError !== undefined) throw cleanupError;
  cache.set(dirA, same);
  return same;
}

/** Creates `target`, or the first free `name (n).ext` next to it; never replaces a file. */
async function openFreeName(
  client: SftpClient,
  target: string,
  path: string,
  claim: (chosen: string) => Promise<{ resolved: string; release: () => void } | null>,
) {
  for (let copy = 1; copy < 1000; copy += 1) {
    const chosen = numberedPath(target, copy);
    const claimed = await claim(chosen);
    if (!claimed) continue;
    try {
      if (await client.exists(chosen)) {
        claimed.release();
        continue;
      }
      return {
        chosen,
        resolved: claimed.resolved,
        handle: await client.open(chosen, OPEN_FILE_WRITE | SFTP_OPEN.exclusive),
      };
    } catch (error) {
      claimed.release();
      // Someone else took the name between the check and the open.
      if (await client.exists(chosen).catch(() => null)) continue;
      throw error;
    }
  }
  throw new PacHttpError(409, "file_exists", PacHttpError.text`${path} 和它的编号副本都已存在。`);
}

export const UPLOAD_CHUNK_LIMIT = 32 * 1024 * 1024;
const UPLOAD_TTL_MS = 60 * 60_000;

interface StartingUploadClaim {
  deviceId: string;
  owner: string;
  dir: string | null;
  name: string;
}

interface UploadEntry {
  device: TerminalTarget;
  /** The auth session plus transfer ID (legacy clients only send the session). */
  owner: string;
  /** The path the first piece asked for, before any numbering. */
  requested: string;
  /** Device parent directory reported by SFTP realpath (may still contain symlinks). */
  dir: string;
  /** Final file name inside `dir`. */
  name: string;
  /** Canonical SFTP path key of the final destination on the device. */
  target: string;
  /** The file this upload writes on the device (sftp form). */
  file: string;
  /** With overwrite: the file it replaces once complete. */
  final: string | null;
  total: number;
  received: number;
  expires: number;
  busy: boolean;
}

const uploadKey = (deviceId: string, path: string) => `${deviceId}\n${path}`;

const chunkTooLarge = () =>
  new PacHttpError(
    413,
    "chunk_too_large",
    PacHttpError.text`一块最多 ${UPLOAD_CHUNK_LIMIT / 1024 / 1024} MiB，分块上传（offset、total）。`,
  );

/** `.<name>.pac-upload-<random>` next to `target`. */
function hiddenSibling(target: string): string {
  const cut = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\")) + 1;
  return `${target.slice(0, cut)}.${target.slice(cut)}.pac-upload-${randomId(8)}`;
}

/** Writes one piece and closes the handle; too many bytes is a 413 or 400, never a partial write. */
async function writeChunk(
  client: SftpClient,
  handle: Buffer,
  body: AsyncIterable<Uint8Array>,
  start: number,
  limit: number,
  total: number | undefined,
): Promise<number> {
  try {
    const written = await client.writeAll(handle, body, { start, limit });
    await client.closeHandle(handle);
    return written;
  } catch (error) {
    await client.closeHandle(handle).catch(() => undefined);
    if (!(error instanceof SftpLimitError)) throw error;
    throw total !== undefined && total - start <= UPLOAD_CHUNK_LIMIT
      ? new PacHttpError(400, "too_much_data", "收到的字节比 total 说的多。")
      : chunkTooLarge();
  }
}

/** `requested` with the file name of `chosen` (`~/a.txt` and `a (2).txt` → `~/a (2).txt`). */
function replaceFileName(requested: string, chosen: string): string {
  const name = remoteFileName(chosen) ?? "";
  const cut = Math.max(requested.lastIndexOf("/"), requested.lastIndexOf("\\"));
  return requested.slice(0, cut + 1) + name;
}

export class ComputerLinkService {
  private readonly options: ComputerLinkOptions;
  private readonly fetch: typeof fetch;
  private readonly run: LinkCommandRunner;
  private readonly probeSocks: (address: string) => Promise<boolean>;
  private readonly sshDir: string;
  private readonly computersDir: string;
  private readonly node: { bin: string; socks: string; status: string };
  private snapshot: LinkSnapshot | undefined;
  /** The account's other cloud computers; undefined until a control plane that knows them answered. */
  private cloudLinks: CloudLinkSnapshot | undefined;
  private readonly cloudTunnels: CloudLinkTunnels;
  private readonly cloudGate: CloudLinkGate | undefined;
  private tail: Promise<void> = Promise.resolve();
  private socketWatch: NodeFS.FSWatcher | undefined;
  private socketTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly terminals = new Map<DeviceTerminal, TerminalTarget>();
  private readonly fileSessions = new Map<SftpClient, TerminalTarget>();
  private readonly shares = new ScreenShareRelays();
  private readonly localScreen?: { node: string; directory: string; host?: string };
  private readonly screenChannels = new Map<
    string,
    { device: LinkDevice; channel: ScreenChannel }
  >();
  private stopped = false;
  readonly agentScreen = new ScreenActions((...args) => this.screenRequest(...args));
  /** One update per device at a time. */
  private readonly nodeUpdates = new Map<string, Promise<PacNodeUpdateResult>>();
  private nextWakeAt = 0;
  private waking = false;
  private readonly appUpdates = new Map<string, Promise<PacAppUpdateResult>>();
  /** In-flight device node or remote PAC App update progress, by device slug. */
  private readonly deviceUpdateProgress = new Map<string, PacDeviceUpdateProgress>();
  /** Uploads that started and are not finished yet, by device and the path the client uses. */
  private readonly uploads = new Map<string, UploadEntry>();
  /** Targets currently inside startUpload (before first-chunk completion or registration). */
  private readonly startingUploads = new Map<string, StartingUploadClaim>();
  /** Serializes first-chunk conflict check, symlink probing, and claim registration per device. */
  private readonly uploadPlanLocks = new Map<string, Promise<void>>();
  /** The last `screen info` answer per device. */
  private readonly screenInfos = new Map<
    string,
    {
      at: number;
      id: string;
      probing: boolean;
      openId: string | undefined;
      info: Promise<Record<string, unknown>>;
    }
  >();

  constructor(options: ComputerLinkOptions) {
    const env = options.env ?? process.env;
    this.options = options;
    this.fetch = options.fetch ?? fetch;
    this.run = options.run ?? runCommand;
    this.probeSocks = options.probeSocks ?? probeSocksPort;
    // Only the native Local Agent backend receives these paths from the PAC App.
    if (
      !options.config &&
      env.ELECTRON_RUN_AS_NODE === "1" &&
      env.PAC_DESKTOP_SCREEN_NODE &&
      NodePath.isAbsolute(env.PAC_DESKTOP_SCREEN_NODE) &&
      env.PAC_DESKTOP_DEVICE_DIR &&
      NodePath.isAbsolute(env.PAC_DESKTOP_DEVICE_DIR)
    ) {
      const host = NodePath.join(env.PAC_DESKTOP_DEVICE_DIR, "screen-host.sock");
      this.localScreen = {
        node: env.PAC_DESKTOP_SCREEN_NODE,
        directory: env.PAC_DESKTOP_DEVICE_DIR,
        ...(hostPlatform() === "darwin" && env.PAC_DESKTOP_SCREEN_HOST === host ? { host } : {}),
      };
    }
    this.sshDir = NodePath.join(options.homeDir, ".ssh");
    this.computersDir = NodePath.join(options.homeDir, "computers");
    this.node = {
      bin: env.PAC_NODE_BIN?.trim() || "/opt/pac/bin/pac-node",
      socks: env.PAC_NODE_SOCKS?.trim() || "127.0.0.1:1055",
      status: env.PAC_NODE_STATUS?.trim() || "127.0.0.1:1056",
    };
    this.cloudTunnels = new CloudLinkTunnels({
      sshDir: this.sshDir,
      identityFile: NodePath.join(this.sshDir, SSH_FILES.key),
      proxyCommand: `${this.node.bin} proxy --socks ${this.node.socks} %h %p`,
      log: options.log,
    });
    this.cloudGate =
      options.config && options.serverPort
        ? new CloudLinkGate({
            computerId: `server-${options.config.serverId.replace(/^server-/u, "")}`,
            upstreamPort: options.serverPort,
            ...(options.cloudGatePort ? { port: options.cloudGatePort } : {}),
            log: options.log,
          })
        : undefined;
  }

  /** Asks the control plane and brings the files in step. One at a time; a failure keeps the last answer. */
  sync(): Promise<void> {
    const next = this.tail.then(() => this.syncNow());
    this.tail = next;
    return next;
  }

  private stopSocketWatch() {
    this.socketWatch?.close();
    this.socketWatch = undefined;
    if (this.socketTimer) clearTimeout(this.socketTimer);
    this.socketTimer = undefined;
  }

  // SSH can recreate a reverse socket just after a poll removed its alias. The socket
  // is only a wakeup: sync() still obtains all permissions and host keys from the account.
  private watchGatewaySockets() {
    const refreshed = this.options.onGatewayRefresh;
    if (this.snapshot?.mode !== "gateway") {
      this.stopSocketWatch();
      return;
    }
    if (!refreshed || this.socketWatch || this.stopped || hostPlatform() === "win32") return;
    try {
      const watcher = NodeFS.watch(this.sshDir, { persistent: false }, (_event, name) => {
        if (this.socketTimer || !name || !/^tnd_[a-f0-9]{24}\.sock$/u.test(name)) return;
        try {
          if (!NodeFS.lstatSync(NodePath.join(this.sshDir, name)).isSocket()) return;
        } catch {
          return;
        }
        // Coalesce simultaneous reconnects and keep at most one refresh behind an ongoing sync.
        this.socketTimer = setTimeout(() => {
          void this.tail.then(async () => {
            if (this.socketWatch !== watcher) return;
            this.socketTimer = undefined;
            await this.sync();
            if (this.socketWatch === watcher) refreshed();
          });
        }, 500);
        this.socketTimer.unref?.();
      });
      this.socketWatch = watcher;
      watcher.on("error", () => this.stopSocketWatch());
    } catch {
      // Periodic sync still works and will retry setting up the watcher.
    }
  }

  /** Omitting publicKey is a read-only query. Only the normal sync should register keys. */
  private async deviceAccess(config: IngressConfig, publicKey?: string): Promise<unknown> {
    const response = await this.fetch(
      new URL("/api/runtime/device-access", config.controlPlaneUrl),
      {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          serverId: config.serverId,
          publicKey,
          ...(publicKey && this.cloudGate ? { cloudLinks: 1 } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) throw new Error(`control plane answered ${response.status}`);
    return response.json();
  }

  private async syncNow(): Promise<void> {
    const { config, log } = this.options;
    if (!config) return;
    try {
      const publicKey = await this.ensureKey();
      await this.sendGivenUp(config).catch((error: unknown) =>
        log.warn("pac.computer-link: giving up a cloud link failed, will retry", {
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      const body = await this.deviceAccess(config, publicKey);
      if (this.stopped) return;
      // A key file that cannot be read or written must not hold back the user's own devices.
      await this.syncCloudLinks(parseCloudLinks(body)).catch((error: unknown) =>
        log.warn("pac.computer-link: applying the cloud links failed, will retry", {
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      const next = parseSnapshot(body);
      if (this.stopped) return;
      if (this.snapshot?.mode !== next.mode || this.snapshot.cloudName !== next.cloudName) {
        this.screenInfos.clear();
        this.agentScreen.forget();
        for (const { channel } of this.screenChannels.values()) channel.close();
      } else {
        const devices = new Map(next.devices.map((device) => [device.slug, device]));
        for (const previous of this.snapshot.devices) {
          if (!sameScreenDevice(devices.get(previous.slug), previous)) {
            this.screenInfos.delete(previous.slug);
            this.agentScreen.forget(previous.slug);
          }
        }
      }
      this.snapshot = next;
      this.watchGatewaySockets();
      this.reconcileScreenShares(this.snapshot.devices);
      this.reconcile(this.snapshot);
    } catch (error) {
      log.warn("pac.computer-link: sync failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Lets in exactly the cloud computers the owner authorized, and drops connections that ended. */
  private async syncCloudLinks(links: CloudLinkSnapshot | undefined): Promise<void> {
    if (this.stopped) return;
    this.cloudLinks = links;
    this.cloudTunnels.update(links?.computers ?? []);
    const inbound = this.cloudGate ? (links?.inbound ?? []) : [];
    if (inbound.length > 0) await this.cloudGate?.start();
    writeInboundKeys(this.options.homeDir, inbound, this.options.cloudGatePort);
    if (inbound.length === 0) this.cloudGate?.stop();
  }

  private cloudComputer(id: string): CloudComputer | undefined {
    return this.cloudLinks?.computers.find((entry) => entry.id.toLowerCase() === id);
  }

  /** The account's other cloud computers, as last heard; undefined when that is not known. */
  cloudComputers(): PacAccountCloudComputer[] | undefined {
    return this.cloudLinks?.computers.map(({ id, name, online, authorized, unavailable }) => ({
      id,
      name,
      online,
      authorized,
      unavailable,
    }));
  }

  /** A loopback origin that reaches the ACO of another cloud computer the owner authorized. */
  async openCloudLink(id: string): Promise<string> {
    // The owner may have authorized it a moment ago.
    if (!this.cloudComputer(id)?.target) await this.sync();
    const computer = this.cloudComputer(id);
    if (!this.cloudLinks)
      throw new CloudLinkError("账户服务暂时连不上，或还不支持云电脑互联，请稍后再试。");
    if (!computer) throw new CloudLinkError("账户里没有这台云电脑，或它不属于这个账户。");
    if (computer.unavailable === "unsupported")
      throw new CloudLinkError(`「${computer.name}」的 ACO 还不支持云电脑互联，请先更新它的 ACO。`);
    if (computer.unavailable === "relay-only")
      throw new CloudLinkError(`「${computer.name}」开着「PAC 通道」，不能和其他云电脑互联。`);
    if (computer.unavailable === "self-relay-only")
      throw new CloudLinkError("这台云电脑开着「PAC 通道」，不能和其他云电脑互联。");
    if (!computer.authorized)
      throw new CloudLinkError(`还没有授权连接「${computer.name}」，请在 PAC 里授权。`);
    return this.cloudTunnels.open(id);
  }

  private get givenUpFile(): string {
    return NodePath.join(this.options.dataDir, "computer-link", "given-up.json");
  }

  /** Ends this computer's access to another one. Kept and sent again when the control plane is away. */
  async closeCloudLink(id: string): Promise<void> {
    const computer = this.cloudComputer(id);
    this.cloudTunnels.close(id);
    const { config } = this.options;
    if (!config || !computer?.grant) return;
    NodeFS.mkdirSync(NodePath.dirname(this.givenUpFile), { recursive: true });
    writeIfChanged(
      this.givenUpFile,
      JSON.stringify({ ...readJsonFile(this.givenUpFile), [computer.id]: computer.grant }),
      0o600,
    );
    await this.sync();
  }

  private async sendGivenUp(config: IngressConfig): Promise<void> {
    const waiting = readJsonFile(this.givenUpFile);
    if (!waiting) return;
    let failure: unknown;
    for (const [target, grant] of Object.entries(waiting)) {
      try {
        await this.revokeCloudLink(config, target, grant);
      } catch (error) {
        failure = error;
        continue;
      }
      // Another link may have been given up meanwhile: take out only what was sent.
      const left = readJsonFile(this.givenUpFile) ?? {};
      if (left[target] === grant) delete left[target];
      if (Object.keys(left).length === 0) NodeFS.rmSync(this.givenUpFile, { force: true });
      else writeIfChanged(this.givenUpFile, JSON.stringify(left), 0o600);
    }
    if (failure !== undefined) throw failure;
  }

  private async revokeCloudLink(
    config: IngressConfig,
    target: string,
    grant: unknown,
  ): Promise<void> {
    const response = await this.fetch(
      new URL("/api/runtime/cloud-link/revoke", config.controlPlaneUrl),
      {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
        body: JSON.stringify({ serverId: config.serverId, target, grant }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) throw new Error(`control plane answered ${response.status} to a revocation`);
    await response.body?.cancel();
  }

  private async ensureKey(): Promise<string> {
    const key = NodePath.join(this.sshDir, SSH_FILES.key);
    NodeFS.mkdirSync(this.sshDir, { recursive: true, mode: 0o700 });
    if (!NodeFS.existsSync(key)) {
      const made = await this.run("ssh-keygen", [
        "-q",
        "-t",
        "ed25519",
        "-N",
        "",
        "-C",
        "pac-device-access",
        "-f",
        key,
      ]);
      if (made.code !== 0) throw new Error(`ssh-keygen failed: ${lastLine(made.stderr)}`);
    }
    NodeFS.chmodSync(key, 0o600);
    let publicKey = publicKeyOf(readText(`${key}.pub`) ?? "");
    if (!publicKey) {
      const derived = await this.run("ssh-keygen", ["-y", "-f", key]);
      publicKey = publicKeyOf(derived.stdout);
      if (!publicKey) throw new Error("the device-access key is not an ed25519 key");
      writeIfChanged(`${key}.pub`, `${publicKey} pac-device-access\n`);
    }
    return publicKey;
  }

  private reconcile(snapshot: LinkSnapshot): void {
    writeIfChanged(
      NodePath.join(this.sshDir, SSH_FILES.devices),
      renderSshConfig(snapshot.devices, this.node),
      0o600,
    );
    writeIfChanged(
      NodePath.join(this.sshDir, SSH_FILES.knownHosts),
      renderKnownHosts(snapshot.devices),
      0o600,
    );
    const config = NodePath.join(this.sshDir, "config");
    writeIfChanged(config, withInclude(readText(config)), 0o600);

    NodeFS.mkdirSync(this.computersDir, { recursive: true });
    for (const device of snapshot.devices) this.writeDeviceFolder(device, snapshot.cloudName);
    const linked = new Set(snapshot.devices.map((device) => device.slug));
    for (const slug of subdirectories(this.computersDir)) {
      if (linked.has(slug)) continue;
      const folder = NodePath.join(this.computersDir, slug);
      const marker = readJsonFile(NodePath.join(folder, DEVICE_MARKER));
      if (!marker) continue;
      const name = typeof marker.name === "string" ? marker.name : slug;
      this.writeInstructions(folder, renderUnlinkedInstructions({ slug, name }));
      for (const project of this.projectsIn(folder)) {
        this.writeInstructions(
          project.folder,
          renderUnlinkedInstructions({ slug, name, remotePath: project.remotePath }),
        );
      }
    }
  }

  /** Rewrites Pac's block of each instruction file; what else is in the file stays. */
  private writeInstructions(folder: string, content: string): void {
    for (const file of INSTRUCTION_FILES) {
      const path = NodePath.join(folder, file);
      writeIfChanged(path, withManagedBlock(readText(path), content));
    }
  }

  private writeDeviceFolder(device: LinkDevice, cloudName: string | null): void {
    const folder = NodePath.join(this.computersDir, device.slug);
    NodeFS.mkdirSync(folder, { recursive: true });
    writeIfChanged(
      NodePath.join(folder, DEVICE_MARKER),
      `${JSON.stringify({ id: device.id, slug: device.slug, name: device.name })}\n`,
    );
    this.writeInstructions(folder, renderInstructions({ device, cloudName }));
    for (const project of this.projectsIn(folder)) {
      this.writeInstructions(
        project.folder,
        renderInstructions({ device, cloudName, remotePath: project.remotePath }),
      );
    }
  }

  private projectsIn(deviceFolder: string, includeLegacy = false): PacLinkedProject[] {
    return subdirectories(deviceFolder).flatMap((name): PacLinkedProject[] => {
      const folder = NodePath.join(deviceFolder, name);
      const marker =
        readJsonFile(NodePath.join(folder, PROJECT_MARKER)) ??
        (includeLegacy ? readJsonFile(NodePath.join(folder, ".kelaodeyun-project.json")) : null);
      return marker && isRemotePath(marker.remotePath)
        ? [{ name, remotePath: marker.remotePath, folder }]
        : [];
    });
  }

  /** The cloud pac-node's peers in the account network by host name; empty when it does not answer. */
  private async peers(): Promise<Map<string, NetworkPeer>> {
    try {
      const response = await this.fetch(`http://${this.node.status}/status`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) return new Map();
      const body: unknown = await response.json();
      const peers = isRecord(body) && Array.isArray(body.peers) ? body.peers : [];
      const known = new Map<string, NetworkPeer>();
      const seen = new Set<string>();
      for (const peer of peers) {
        if (!isRecord(peer) || typeof peer.host !== "string") continue;
        const host = peer.host.toLowerCase();
        if (seen.has(host) || typeof peer.online !== "boolean") known.delete(host);
        else
          known.set(host, {
            online: peer.online,
            ...(typeof peer.os === "string" && peer.os ? { mobile: isMobilePeerOs(peer.os) } : {}),
            ip: isAccountNetworkIp(peer.ip) ? peer.ip : null,
          });
        seen.add(host);
      }
      return known;
    } catch {
      return new Map();
    }
  }

  private async devicePresence(snapshot: LinkSnapshot) {
    if (snapshot.mode === "gateway") {
      const sockets = listeningUnixSockets(
        await NodeFS.promises.readFile("/proc/net/unix", "utf8").catch(() => ""),
      );
      return {
        node: true,
        isOnline: (device: LinkDevice) =>
          sockets.has(NodePath.join(this.sshDir, device.id + ".sock")),
      };
    }
    const [node, peers] = await Promise.all([this.probeSocks(this.node.socks), this.peers()]);
    return {
      node,
      peers,
      isOnline: (device: LinkDevice) => node && peers.get(device.hostname)?.online === true,
    };
  }

  private publicDevice(
    device: LinkDevice,
    online: boolean,
    includeProjects: boolean,
  ): PacLinkedDevice {
    const folder = NodePath.join(this.computersDir, device.slug);
    return {
      id: device.id,
      slug: device.slug,
      name: device.name,
      os: device.os,
      hostname: device.hostname,
      user: device.user,
      online,
      controlEnabled: device.controlEnabled,
      ready: device.user !== null && device.hostKey !== null && device.controlEnabled,
      folder,
      projects: includeProjects ? this.projectsIn(folder, true) : [],
    };
  }

  async state(): Promise<PacComputerLinkState> {
    const state = await this.deviceState();
    const cloudComputers = this.cloudComputers();
    return cloudComputers ? { ...state, cloudComputers } : state;
  }

  private async deviceState(): Promise<PacComputerLinkState> {
    if (!this.options.config) {
      return { available: false, reason: "not-configured", cloudName: null, devices: [] };
    }
    await this.tail;
    const snapshot = this.snapshot;
    if (!snapshot) return { available: true, reason: null, cloudName: null, devices: [] };
    if (snapshot.mode === "gateway" && snapshot.devices.length === 0) {
      return { available: false, reason: "gateway", cloudName: snapshot.cloudName, devices: [] };
    }
    const { node, peers, isOnline } = await this.devicePresence(snapshot);
    const devices = snapshot.devices.map((device) => {
      const result = this.publicDevice(device, isOnline(device), true);
      const mobile = peers?.get(device.hostname)?.mobile;
      if (mobile !== undefined) result.mobile = mobile;
      return result;
    });
    return {
      available: node,
      canRelayWake: node && snapshot.mode === "direct",
      reason: node ? null : "no-node",
      cloudName: snapshot.cloudName,
      devices,
      latestNodeVersion: snapshot.latestNodeVersion,
    };
  }

  private async verifiedDeviceSnapshot() {
    const { config } = this.options;
    if (this.stopped || !config || !/^server-[a-zA-Z0-9-]{1,100}$/u.test(config.serverId))
      return undefined;
    const raw = await this.deviceAccess(config).catch(() => undefined);
    if (
      this.stopped ||
      !isRecord(raw) ||
      (raw.connectionMode !== "direct" && raw.connectionMode !== "gateway") ||
      !Array.isArray(raw.devices)
    )
      return undefined;
    // parseSnapshot keeps the first matching hostname. Remote actions require unique targets.
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const entry of raw.devices) {
      if (!isRecord(entry)) continue;
      for (const value of [entry.id, entry.hostname]) {
        if (typeof value !== "string") continue;
        const key = value.toLowerCase();
        if (seen.has(key)) duplicates.add(key);
        seen.add(key);
      }
    }
    const snapshot = parseSnapshot(raw);
    snapshot.devices = snapshot.devices.filter(
      (device) => !duplicates.has(device.id) && !duplicates.has(device.hostname),
    );
    return { snapshot, computerId: config.serverId };
  }

  /** The cloud CLI gets only current targets. Never expose SSH, project or account details. */
  async remoteDevicesForCli() {
    const current = await this.verifiedDeviceSnapshot();
    if (!current) return undefined;
    const { snapshot, computerId } = current;
    const { isOnline } = await this.devicePresence(snapshot);
    if (this.stopped) return undefined;
    const devices = snapshot.devices
      .filter((d) => d.controlEnabled && d.user && d.hostKey && isScreenTargetId(d.id))
      .map((d) => ({ id: d.id, name: d.name, os: d.os, online: isOnline(d) }));
    return { computerId, devices };
  }

  async wakeDevice(slug: string, body: unknown, signal: AbortSignal): Promise<PacWakeResult> {
    if (
      !isRecord(body) ||
      Object.keys(body).length !== 2 ||
      !isScreenTargetId(body.deviceId) ||
      !isScreenTargetId(body.targetId) ||
      body.deviceId === body.targetId
    )
      throw new PacHttpError(400, "invalid_targets", "请指定不同的代发设备和目标设备。");
    if (this.waking || this.now() < this.nextWakeAt) return "rate-limited";
    this.waking = true;
    try {
      const { deviceId, targetId } = body;
      await this.tail;
      const expected = this.currentDeviceTarget(slug, deviceId);
      const initial = this.snapshot?.devices.find((d) => d.id === targetId);
      if (!initial || expected.gateway || signal.aborted) return "unavailable";
      const [current, peers] = await Promise.all([this.verifiedDeviceSnapshot(), this.peers()]);
      if (signal.aborted || !current || current.snapshot.mode !== "direct") return "unavailable";
      const helper = current.snapshot.devices.find((d) => d.id === deviceId);
      const target = current.snapshot.devices.find((d) => d.id === targetId);
      if (
        !sameScreenDevice(helper, expected) ||
        !target ||
        target.hostname !== initial.hostname ||
        !peers.get(expected.hostname)?.online ||
        !this.snapshot?.devices.some((d) => d.id === targetId && d.hostname === target.hostname)
      )
        return "unavailable";
      const remote = peers.get(target.hostname);
      if (!remote) return "unavailable";
      if (remote.online) return "online";
      // No MAC reaches the ACO. Only the helper knows it. Never replay a timeout
      // or ask a shell if the named subsystem is unsupported on an older node.
      const reply = await this.run(
        "ssh",
        [
          ...this.pinnedSshOptions(expected),
          "-T",
          "-s",
          "--",
          expected.hostname,
          `pac-wake-v1/${deviceId}/${targetId}`,
        ],
        { timeoutMs: 15_000, maxOutput: 256 },
      );
      if (reply.timedOut || reply.truncated) return "failed";
      if (reply.code !== 0) return "unavailable";
      const answer = reply.stdout.trim();
      return answer === "sent" || answer === "unavailable" || answer === "rate-limited"
        ? answer
        : "failed";
    } finally {
      this.nextWakeAt = this.now() + 5_000;
      this.waking = false;
    }
  }

  /** Waits for a sync in flight, so a call right after start sees the devices. */
  private async device(slug: string): Promise<LinkDevice> {
    await this.tail;
    const device = this.snapshot?.devices.find((candidate) => candidate.slug === slug);
    if (!device)
      throw new PacHttpError(404, "device_not_found", PacHttpError.text`没有叫 ${slug} 的设备。`);
    return device;
  }

  async addProject(slug: string, input: PacLinkProjectInput): Promise<PacLinkedProject> {
    const device = await this.device(slug);
    const remotePath = typeof input.remotePath === "string" ? input.remotePath.trim() : "";
    if (!isRemotePath(remotePath)) {
      throw new PacHttpError(400, "invalid_argument", "remotePath 要是设备上的绝对路径。");
    }
    const name = projectFolderName(remotePath, typeof input.name === "string" ? input.name : "");
    if (!name) throw new PacHttpError(400, "invalid_argument", "项目名称无效。");
    const folder = NodePath.join(this.computersDir, slug, name);
    const marker = NodePath.join(folder, PROJECT_MARKER);
    if (NodeFS.existsSync(folder)) {
      const existing = readJsonFile(marker);
      if (existing?.remotePath !== remotePath) {
        throw new PacHttpError(
          409,
          "project_exists",
          PacHttpError.text`这台设备下已经有叫 ${name} 的目录。`,
        );
      }
    } else {
      NodeFS.mkdirSync(folder, { recursive: true });
      writeIfChanged(marker, `${JSON.stringify({ remotePath })}\n`);
    }
    this.writeInstructions(
      folder,
      renderInstructions({ device, cloudName: this.snapshot?.cloudName ?? null, remotePath }),
    );
    return { name, remotePath, folder };
  }

  /** Removes what this module wrote, and the folder when nothing else is in it. */
  removeProject(slug: string, name: string): void {
    const deviceFolder = NodePath.join(this.computersDir, slug);
    const project = /^[a-z0-9-]+$/u.test(slug)
      ? this.projectsIn(deviceFolder).find((candidate) => candidate.name === name)
      : undefined;
    if (!project)
      throw new PacHttpError(404, "project_not_found", PacHttpError.text`没有叫 ${name} 的项目。`);
    for (const file of INSTRUCTION_FILES) {
      const path = NodePath.join(project.folder, file);
      const rest = withoutManagedBlock(readText(path));
      if (rest === null) NodeFS.rmSync(path, { force: true });
      else writeIfChanged(path, rest);
    }
    NodeFS.rmSync(NodePath.join(project.folder, PROJECT_MARKER), { force: true });
    if (NodeFS.readdirSync(project.folder).length === 0) NodeFS.rmdirSync(project.folder);
  }

  private async sftp(
    slug: string,
    lines: readonly string[],
    timeoutMs = 30_000,
    device?: TerminalTarget,
  ) {
    const args = device
      ? [...this.pinnedSshOptions(device), "--", device.hostname]
      : [...SSH_OPTIONS, slug];
    const result = await this.run("sftp", ["-q", "-b", "-", ...args], {
      input: `${lines.join("\n")}\n`,
      timeoutMs,
    });
    if (device) this.checkFileTarget(device);
    if (result.code === 0) return result;
    const message = lastLine(result.stderr) || "sftp 失败";
    if (result.timedOut || result.code === null || result.code === 255) {
      throw new PacHttpError(
        502,
        "device_unreachable",
        PacHttpError.text`连不上设备 ${slug}：${message}`,
      );
    }
    throw new PacHttpError(400, "device_path_failed", message);
  }

  private remotePath(path: unknown): string {
    if (!isRemotePath(path)) {
      throw new PacHttpError(400, "invalid_argument", "path 要是设备上的绝对路径（或 ~ 开头）。");
    }
    return path;
  }

  async browse(
    slug: string,
    path: string | undefined,
    deviceId?: string,
  ): Promise<PacDeviceDirectory> {
    const device = await this.fileTarget(slug, deviceId);
    const target = sftpPath(this.remotePath(path?.trim() || "~"));
    const result = await this.sftp(
      slug,
      [...(target === "." ? [] : [`cd ${sftpWord(target)}`]), "pwd", "ls -lan"],
      30_000,
      device,
    );
    const listing = parseSftpListing(result.stdout);
    if (!listing.path) throw new PacHttpError(502, "device_path_failed", "设备没有返回目录。");
    return {
      path: listing.path,
      parent: remoteParent(listing.path),
      entries: directoryEntries(listing.path, listing.entries),
    };
  }

  async exec(slug: string, command: string, options: { cwd?: string; timeoutSec?: number } = {}) {
    const device = await this.device(slug);
    const remote = options.cwd
      ? device.os === "windows"
        ? `cd /d "${this.remotePath(options.cwd).replace(/\//gu, "\\").replace(/"/gu, "")}" && ${command}`
        : `cd ${remoteDirWord(this.remotePath(options.cwd))} && ${command}`
      : command;
    const seconds = Math.min(Math.max(options.timeoutSec ?? 120, 1), 3600);
    const result = await this.run("ssh", [...SSH_OPTIONS, slug, remote], {
      timeoutMs: seconds * 1000,
    });
    return {
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
      truncated: result.truncated,
    };
  }

  get localScreenDevice(): string | undefined {
    return this.localScreen && PAC_LOCAL_SCREEN_DEVICE;
  }

  private screenBinding(slug: string, command: ScreenCommand) {
    if (slug === PAC_LOCAL_SCREEN_DEVICE) {
      const local = this.localScreen;
      const record = local && readJsonFile(NodePath.join(local.directory, "node.json"));
      if (
        !local ||
        !record ||
        typeof record.deviceId !== "string" ||
        !record.deviceId ||
        typeof record.installId !== "string" ||
        !/^[a-f0-9]{32}$/u.test(record.installId)
      ) {
        throw new PacHttpError(
          403,
          "device_unavailable",
          "本机会话不可用。请在这台电脑的 PAC 登录并启用本地 Agent。",
        );
      }
      // Fail closed during logout and while a revocation is being written. The helper
      // independently enforces screen.json and the platform permissions on every call.
      if (command !== "info" && record.screenControl !== true) {
        throw new PacHttpError(
          403,
          "screen_control_off",
          "本机未允许屏幕与键鼠操作。请用户在 PAC 的「这台设备」里开启。",
        );
      }
      return { local, target: JSON.stringify([record.deviceId, record.installId]) };
    }
    const device = this.snapshot?.devices.find((entry) => entry.slug === slug);
    if (!device)
      throw new PacHttpError(404, "device_not_found", PacHttpError.text`没有叫 ${slug} 的设备。`);
    if (!device.controlEnabled || !device.hostKey || !device.user) {
      throw new PacHttpError(
        403,
        "device_unavailable",
        PacHttpError.text`设备 ${slug} 尚未允许云电脑连接。`,
      );
    }
    return {
      device,
      target: JSON.stringify([
        device.id,
        device.hostKey,
        device.user,
        device.os,
        device.hostname,
        device.gateway,
      ]),
    };
  }

  private async screenRequest(
    slug: string,
    command: ScreenCommand,
    args: readonly (string | number)[],
    {
      expected,
      ...options
    }: {
      input?: string;
      timeoutMs: number;
      maxOutput?: number;
      expected?: string;
      binaryStdout?: boolean;
    },
  ) {
    await this.tail;
    const { local, device, target } = this.screenBinding(slug, command);
    checkScreenDispatch(slug, device?.id);
    if (expected !== undefined && expected !== target) {
      throw new PacHttpError(409, "snapshot_required", "设备身份已变更。请重新确认目标并截图。");
    }
    // A transport or a screenshot policy check can both yield to a new selection.
    const checkTarget = () => {
      checkScreenDispatch(slug, device?.id);
      if (
        device &&
        sameScreenDevice(
          this.snapshot?.devices.find((entry) => entry.slug === slug),
          device,
        )
      )
        return;
      if (this.screenBinding(slug, command).target !== target) {
        throw new PacHttpError(409, "device_changed", "操作期间设备发生变更。请重新确认目标。");
      }
    };
    let result: LinkCommandResult;
    if (local) {
      const argv = [
        command,
        ...args.map(String),
        "--config",
        NodePath.join(local.directory, "screen.json"),
        "--log",
        NodePath.join(local.directory, "ssh.log"),
      ];
      if (local.host && (command === "snapshot" || command === "input")) {
        result = await runLocalScreenHost(local.host, argv, options, checkTarget);
      } else {
        result = await this.run(local.node, ["screen", ...argv], {
          ...options,
          env: {
            ...localHelperEnv(),
            PAC_NODE_PEER: "Local Agent",
            PAC_NODE_SESSION: "local",
          },
        });
      }
    } else {
      const channel = this.screenChannels.get(slug)?.channel;
      if (channel && channel.target !== target) channel.close();
      result = await (channel?.request(command, args, options) ??
        this.run(
          "ssh",
          [...SSH_OPTIONS, slug, screenCommandLine(device.os, command, args)],
          options,
        ));
    }
    const reply = parseScreenReply(slug, result);
    try {
      checkTarget();
    } catch (error) {
      // A successful input receipt must never look like a pre-dispatch rejection.
      if (command !== "input") throw error;
      throw new PacHttpError(
        409,
        "outcome_unknown",
        `设备 ${slug} 已确认执行输入，但操作期间目标发生变化，无法核对结果。停止操作，不要在任何电脑上重复输入。`,
        { device: slug, inputApplied: true },
      );
    }
    // The first validated, binary full-screen response explicitly advertises
    // support. Start the handshake while the agent inspects that image.
    if (
      device &&
      command === "snapshot" &&
      options.binaryStdout &&
      reply.inputChannel === 1 &&
      reply.inputBinary === true &&
      !this.options.run &&
      !this.stopped &&
      !this.screenChannels.has(slug) &&
      this.screenChannels.size < 8
    ) {
      try {
        const channel = openScreenChannel(slug, target, SSH_OPTIONS, () => {
          this.screenChannels.delete(slug);
        });
        this.screenChannels.set(slug, { device, channel });
      } catch {
        // Optional transport. No action has been submitted.
      }
    }
    return { target, reply, checkTarget };
  }

  private async screen(
    slug: string,
    command: ScreenCommand,
    args: readonly (string | number)[],
    options: { input?: string; timeoutMs: number; maxOutput?: number },
  ) {
    return (await this.screenRequest(slug, command, args, options)).reply;
  }

  /** `screen info`, asked again when the last answer is older than a minute or of another device. */
  private cachedScreenInfo(device: LinkDevice): Promise<Record<string, unknown>> {
    const known = this.screenInfos.get(device.slug);
    if (known && known.id === device.id && this.now() - known.at < SCREEN_INFO_TTL_MS) {
      return known.info;
    }
    const info = this.screen(device.slug, "info", [], { timeoutMs: 20_000 });
    this.rememberScreenInfo(device, info);
    return info;
  }

  private rememberScreenInfo(
    device: Pick<LinkDevice, "slug" | "id">,
    info: Promise<Record<string, unknown>>,
    probing = false,
    openId?: string,
  ) {
    const entry = { at: this.now(), id: device.id, info, probing, openId };
    this.screenInfos.set(device.slug, entry);
    info.then(
      () => {
        entry.probing = false;
      },
      () => {
        if (this.screenInfos.get(device.slug) === entry) this.screenInfos.delete(device.slug);
      },
    );
  }

  /**
   * A device whose screen can be shared now. A Mac always could (a pac-node from before protocol 2
   * shares with protocol 1); Windows and Linux only when their pac-node says so in `screen info`.
   */
  async screenTarget(slug: string) {
    const device = await this.device(slug);
    if (!device.controlEnabled || !device.hostKey || !device.user) {
      throw new PacHttpError(403, "device_unavailable", "这台设备需要先允许云电脑连接。");
    }
    if (device.os === "darwin") {
      // Asked now so the session finds the protocol already known when its socket opens.
      this.cachedScreenInfo(device).catch(() => undefined);
    } else {
      const info = await this.cachedScreenInfo(device);
      if (info.supported !== true) {
        throw new PacHttpError(
          400,
          "unsupported",
          PacHttpError.text`设备 ${slug} 的系统上还不能共享屏幕${typeof info.reason === "string" ? `：${info.reason.slice(0, 200)}` : "。"}`,
        );
      }
      if (isRecord(info.share) && info.share.supported === false) {
        if (device.os === "windows") {
          const screen = screenSummary(info);
          if (!screen.enabled || !screen.screenRecording || !screen.accessibility) {
            throw new PacHttpError(
              screen.enabled ? 409 : 403,
              screen.enabled ? "desktop_unavailable" : "screen_control_off",
              screenAdvice(slug, screen, device.os),
            );
          }
        }
        throw new PacHttpError(
          400,
          "unsupported",
          PacHttpError.text`设备 ${slug} 支持 Agent 操作，但暂不支持实时共享屏幕。`,
        );
      }
      if (!shareInfo(info)) {
        throw new PacHttpError(
          400,
          "unsupported",
          PacHttpError.text`设备 ${slug} 上的 PAC 版本太旧，还不能共享屏幕：请用户更新那台设备上的 PAC。`,
        );
      }
    }
    return { ...device, hostKey: device.hostKey, user: device.user };
  }

  /** The phone can get its fresh device report and relay admission together.
   * Never probe a replacement by slug, or turn a missing permission into a ticket.
   * Only the public device is returned over HTTP. The pinned target stays here. */
  async screenOpening(slug: string, id: string, mode: "view" | "control") {
    const missing = { device: null, target: null };
    if (!isScreenTargetId(id) || !this.options.config) return missing;
    await this.tail;
    const snapshot = this.snapshot;
    if (!snapshot) return missing;
    const matches = snapshot.devices.filter((entry) => entry.slug === slug);
    const before = matches[0];
    if (matches.length !== 1 || !before || before.id !== id) return missing;
    const { isOnline } = await this.devicePresence(snapshot);
    // Opening a screen need not enumerate projects on this or any other device.
    const device = this.publicDevice(before, isOnline(before), false);
    if (!device.online || !device.controlEnabled || !device.ready) return { device, target: null };
    const current = () =>
      sameScreenDevice(
        this.snapshot?.devices.find((entry) => entry.slug === slug),
        before,
      );
    if (!current()) return missing;
    const screen = (await this.screenStates([device])).get(slug) ?? null;
    if (!current()) return missing;
    const checked = { ...device, screen };
    if (
      !screen?.canSnapshot ||
      screen.canShare === false ||
      (mode === "control" && !screen.canInput)
    )
      return { device: checked, target: null };
    const target = await this.screenTarget(slug);
    if (!sameScreenDevice(target, before)) return missing;
    return { device: checked, target };
  }

  /** Read just the picker metadata after checking this exact device's current permissions. */
  async screenWindows(slug: string, id: string) {
    const { target } = await this.screenOpening(slug, id, "control");
    if (!target) throw new PacHttpError(403, "screen_unavailable", "当前设备不可控制。");
    const binding = this.screenBinding(slug, "windows");
    if (!sameScreenDevice(binding.device, target)) {
      throw new PacHttpError(409, "device_changed", "设备已变更，请重新选择。");
    }
    const info = await this.cachedScreenInfo(target);
    if (!shareInfo(info)?.window) {
      throw new PacHttpError(409, "window_share_unsupported", "当前设备不支持共享单个窗口。");
    }
    const { reply } = await this.screenRequest(slug, "windows", [], {
      expected: binding.target,
      timeoutMs: 20_000,
      maxOutput: 2_000_000,
    });
    return listedWindows(reply);
  }

  async openScreenShare(admission: ShareAdmission): Promise<{
    child: ScreenShareProcess;
    session: ScreenShareSession;
  }> {
    const { target: expected, mode, controllerKey, options = {} } = admission;
    const { slug } = expected;
    const current = await this.screenTarget(slug);
    // A Mac whose pac-node cannot be asked still gets a protocol 1 session, as before.
    const info = await this.cachedScreenInfo(current).catch((error: unknown) => {
      if (current.os !== "darwin") throw error;
      return null;
    });
    if (
      this.stopped ||
      !sameScreenDevice(current, expected) ||
      !sameScreenDevice(
        this.snapshot?.devices.find((device) => device.slug === slug),
        expected,
      )
    ) {
      throw new PacHttpError(409, "device_changed", "设备连接已更改，请重新打开。");
    }
    const share = info ? shareInfo(info) : null;
    const protocol = share && share.protocol >= 2 ? 2 : 1;
    if (options.window !== undefined && (protocol !== 2 || share?.window !== true)) {
      throw new PacHttpError(
        409,
        "window_share_unsupported",
        "这台设备的 PAC 还不能只共享一个窗口，请先更新它的 PAC。",
      );
    }
    const chosen = negotiatedShareOptions(current.os, share, options);
    const keyFile = NodePath.join(this.sshDir, SSH_FILES.key);
    // Pin this device and connection route even if a subsequent sync replaces the slug's SSH config.
    const session = {
      protocol,
      displays: info ? infoDisplays(info) : [],
      options: chosen,
    } satisfies ScreenShareSession;
    return this.shares.open(admission, session, () =>
      NodeChildProcess.spawn(
        "ssh",
        [
          "-F",
          "none",
          "-T",
          ...SSH_OPTIONS,
          // Rides the connection `screen info` just opened to this device (the ssh config uses the
          // same path), instead of a new handshake over the account network's relay (2–4 s).
          "-o",
          "ControlMaster=auto",
          "-o",
          `ControlPath=${NodePath.join(this.sshDir, deviceControlName(current))}`,
          "-o",
          "ControlPersist=10m",
          "-o",
          "StrictHostKeyChecking=yes",
          "-o",
          "GlobalKnownHostsFile=/dev/null",
          "-o",
          `UserKnownHostsFile=${NodePath.join(this.sshDir, SSH_FILES.knownHosts)}`,
          "-o",
          `HostKeyAlias=pac-device-${expected.id}`,
          "-o",
          "IdentitiesOnly=yes",
          "-o",
          "ServerAliveInterval=10",
          "-o",
          "ServerAliveCountMax=3",
          "-o",
          `ProxyCommand=${deviceProxyCommand(current, this.node)}`,
          "-i",
          keyFile,
          "-l",
          expected.user,
          "--",
          current.hostname,
          screenCommandLine(
            current.os,
            "share",
            shareArguments(protocol, mode, chosen, share?.initialViewport === true),
            controllerKey,
          ),
        ],
        { stdio: "pipe" },
      ),
    );
  }

  async terminalTarget(slug: string, deviceId: string): Promise<TerminalTarget> {
    await this.tail;
    return this.currentDeviceTarget(slug, deviceId);
  }

  private currentDeviceTarget(slug: string, deviceId: string): TerminalTarget {
    const device = this.snapshot?.devices.find((entry) => entry.slug === slug);
    if (this.stopped || !device?.controlEnabled || !device.hostKey || !device.user) {
      throw new PacHttpError(403, "device_unavailable", "这台设备需要先允许云电脑连接。");
    }
    if (device.id !== deviceId)
      throw new PacHttpError(409, "device_changed", "设备连接已更改，请重新打开。");
    return { ...device, hostKey: device.hostKey, user: device.user };
  }

  // No suspension between the final identity check, spawn and tracking the process.
  openTerminal(expected: TerminalTarget) {
    const current = this.currentDeviceTarget(expected.slug, expected.id);
    if (!sameScreenDevice(current, expected)) {
      throw new PacHttpError(409, "device_changed", "设备连接已更改，请重新打开。");
    }
    if (this.terminals.size >= 16)
      throw new PacHttpError(429, "busy", "请先关闭不再使用的远程终端。");
    const terminal = startDeviceTerminal(current, this.options.homeDir, this.node, (closed) =>
      this.terminals.delete(closed),
    );
    this.terminals.set(terminal, current);
    return terminal;
  }

  stopScreenSessions() {
    this.stopped = true;
    this.stopSocketWatch();
    this.cloudTunnels.stop();
    this.cloudGate?.stop();
    this.reconcileScreenShares([]);
  }

  reconcileScreenShares(devices: readonly LinkDevice[]) {
    for (const [client, target] of this.fileSessions) {
      if (
        !sameScreenDevice(
          devices.find((device) => device.slug === target.slug),
          target,
        )
      )
        client.close();
    }
    // Never clean up a partial file through a different device or login.
    for (const [key, entry] of this.uploads) {
      if (
        !sameScreenDevice(
          devices.find((device) => device.slug === entry.device.slug),
          entry.device,
        )
      )
        this.uploads.delete(key);
    }
    for (const [terminal, target] of this.terminals) {
      if (
        !sameScreenDevice(
          devices.find((device) => device.slug === target.slug),
          target,
        )
      )
        terminal.close();
    }
    for (const [slug, { device, channel }] of this.screenChannels) {
      if (
        !sameScreenDevice(
          devices.find((entry) => entry.slug === slug),
          device,
        )
      )
        channel.close();
    }
    this.shares.reconcile((target) =>
      sameScreenDevice(
        devices.find((device) => device.slug === target.slug),
        target,
      ),
    );
  }

  /**
   * A ticket the controller shows the device to connect straight over the account network
   * (screen-protocol-v2.md 6). The device checks it with this computer's device-access key.
   */
  async screenDirectTicket(slug: string, input: unknown): Promise<PacScreenDirectTicket> {
    const body = isRecord(input) ? input : {};
    if (body.mode !== "view" && body.mode !== "control") {
      throw new PacHttpError(400, "invalid_mode", "请选择查看或接管。");
    }
    if (!isAccountNetworkIp(body.controllerIp)) {
      throw new PacHttpError(
        400,
        "invalid_controller_ip",
        "controllerIp 要是控制端在账户私网里的 IPv4 地址（100.64.0.0/10）。",
      );
    }
    const controllerKey = body.hostControllerKey;
    if (controllerKey !== undefined && !isScreenControllerKey(controllerKey)) {
      throw new PacHttpError(400, "invalid_controller_key", "控制端公钥无效，请重新打开。");
    }
    const device = await this.device(slug);
    if (body.deviceId !== undefined && body.deviceId !== device.id)
      throw new PacHttpError(409, "device_changed", "设备连接已更改，请重新打开。");
    // Behind the privacy gateway this cloud computer is not in the account network and cannot see
    // the device there. The controller and the device still are: the App looks the address up.
    const access = this.snapshot;
    const viaGateway = access?.mode === "gateway" || device.gateway === true;
    if (!device.controlEnabled || !device.hostKey || !device.user) {
      throw new PacHttpError(
        403,
        "device_unavailable",
        PacHttpError.text`设备 ${slug} 没有打开「允许云电脑控制这台设备」，不能直连。`,
      );
    }
    const cloud = access?.cloudName;
    if (!cloud) {
      throw new PacHttpError(
        503,
        "not_configured",
        "这台云电脑还不知道自己在私网里的名字，稍后再试。",
      );
    }
    if (!isScreenTargetId(device.id)) {
      throw new PacHttpError(
        409,
        "direct_unsupported",
        PacHttpError.text`设备 ${slug} 不支持直连：用经云电脑中转。`,
      );
    }
    let host: string | null = null;
    if (!viaGateway) {
      const peer = (await this.peers()).get(device.hostname);
      if (!peer?.online) {
        throw new PacHttpError(409, "device_offline", PacHttpError.text`设备 ${slug} 现在不在线。`);
      }
      if (!peer.ip) {
        throw new PacHttpError(
          502,
          "device_address_unknown",
          PacHttpError.text`问不到设备 ${slug} 在私网里的地址（云电脑上的私网节点没有报告），不能直连：用经云电脑中转。`,
        );
      }
      host = peer.ip;
    }
    const info = await this.cachedScreenInfo(device);
    // A sync can replace the registration while the address or shared probe is in flight.
    if (
      this.snapshot?.cloudName !== cloud ||
      this.snapshot.mode !== access.mode ||
      !sameScreenDevice(
        this.snapshot.devices.find((candidate) => candidate.slug === slug),
        device,
      )
    ) {
      throw new PacHttpError(409, "device_changed", "设备连接已更改，请重新打开。");
    }
    const share = shareInfo(info);
    if (share?.direct !== true) {
      throw new PacHttpError(
        409,
        "direct_unsupported",
        PacHttpError.text`设备 ${slug} 上的 PAC 还不支持直连（要更新那台设备上的 PAC）：用经云电脑中转。`,
      );
    }
    if (info.enabled !== true) {
      throw new PacHttpError(
        403,
        "screen_control_off",
        PacHttpError.text`设备 ${slug} 没有打开「允许云电脑查看屏幕并操作键鼠」，这个开关只能在那台设备上打开。`,
      );
    }
    let key: NodeCrypto.KeyObject;
    try {
      key = ed25519PrivateKey(
        openSshEd25519Seed(NodeFS.readFileSync(NodePath.join(this.sshDir, SSH_FILES.key), "utf8")),
      );
    } catch (error) {
      throw new PacHttpError(
        500,
        "key_unavailable",
        PacHttpError.text`读不了这台云电脑的设备访问密钥：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const payload = directTicketPayload({
      cloud,
      target: device.id,
      controllerIp: body.controllerIp,
      mode: body.mode,
      ...(controllerKey === undefined ? {} : { controllerKey }),
      nowMs: Date.now(),
    });
    this.options.log.info("pac.computer-link: direct screen ticket", {
      device: slug,
      mode: body.mode,
      controllerIp: body.controllerIp,
    });
    return {
      ticket: signDirectTicket(payload, key),
      ...(share.protocol >= 2 && share.initialViewport ? { initialViewport: true } : {}),
      host,
      hostname: device.hostname,
      port: PAC_SCREEN_DIRECT_PORT,
    };
  }

  /** Displays, the device's screen switch and the macOS permissions of its pac-node. */
  async screenInfo(slug: string, waitForUnlock = false) {
    const device = slug === PAC_LOCAL_SCREEN_DEVICE ? undefined : await this.device(slug);
    const pending = this.screenRequest(slug, "info", [], { timeoutMs: 20_000 });
    if (device && !waitForUnlock)
      this.rememberScreenInfo(
        device,
        pending.then(({ reply }) => reply),
      );
    const probe = await pending;
    let info = probe.reply;
    let summary = screenSummary(info);
    const platform = info.platform ?? device?.os;
    const blocked =
      platform === "darwin" && (info.desktopState === "locked" || info.desktopState === "asleep");
    if (blocked || info.desktopState === "unavailable" || waitForUnlock) {
      this.agentScreen.invalidate(slug);
    }
    // Only a fresh report from a capable linked Mac enables the bounded wait.
    // Never let a replaced alias pick up a pending request.
    if (
      waitForUnlock &&
      device?.os === "darwin" &&
      blocked &&
      summary.canInput &&
      summary.canSnapshot
    ) {
      const result = await this.screenRequest(slug, "info", ["--wait-unlock"], {
        expected: probe.target,
        timeoutMs: 55_000,
      });
      info = result.reply;
      summary = screenSummary(info);
    }
    if (device && waitForUnlock) this.rememberScreenInfo(device, Promise.resolve(info));
    const unavailable =
      platform === "darwin" && info.desktopState !== undefined && info.desktopState !== "unlocked";
    return {
      ...info,
      device: slug,
      ...summary,
      // The live control panel can still connect while Agent input is paused.
      ...(unavailable ? { canSnapshot: false, canInput: false } : {}),
      advice:
        waitForUnlock &&
        platform === "darwin" &&
        summary.canInput &&
        summary.canSnapshot &&
        info.desktopState !== "unlocked"
          ? "未能确认这台 Mac 已解锁。请停止操作并告知用户，不要自动重试。"
          : screenAdvice(slug, summary, platform, info.desktopState),
    };
  }

  /** The screen summary of every device that can be asked now, for the device list tool. */
  async screenStates(
    devices: readonly PacLinkedDevice[],
    launch?: { readonly prepare: boolean; readonly id: string },
  ): Promise<Map<string, PacLinkedDeviceScreen | null>> {
    const asked = devices.filter((device) => device.online && device.ready);
    const answers = await Promise.all(
      asked.map((device) => {
        // Overlapping windows can share a live probe. Only the paired popout may also
        // take a completed probe. The next click always checks the device again.
        const known = this.screenInfos.get(device.slug);
        if (known && known.id === device.id) {
          const age = this.now() - known.at;
          const paired =
            launch &&
            !launch.prepare &&
            known.openId === launch.id &&
            age >= 0 &&
            age < SCREEN_OPEN_TTL_MS;
          if (paired) known.openId = undefined;
          if (known.probing || paired) {
            if (launch?.prepare) known.openId = launch.id;
            return known.info.then(screenSummary, () => null);
          }
        }
        const info = this.screen(device.slug, "info", [], { timeoutMs: 8_000 });
        this.rememberScreenInfo(device, info, true, launch?.prepare ? launch.id : undefined);
        return info.then(screenSummary, () => null);
      }),
    );
    return new Map(asked.map((device, index) => [device.slug, answers[index] ?? null]));
  }

  /** The text on the device's clipboard. */
  async clipboardRead(slug: string) {
    const reply = await this.screen(slug, "clipboard", ["get"], {
      timeoutMs: 20_000,
      maxOutput: 8 * PAC_SCREEN_LIMITS.clipboard,
    });
    return { device: slug, ...reply };
  }

  /** Puts text on the device's clipboard; the text goes on stdin, never in the command line. */
  async clipboardWrite(slug: string, text: string) {
    if (Buffer.byteLength(text) > PAC_SCREEN_LIMITS.clipboard) {
      throw new PacHttpError(400, "invalid_argument", "剪贴板一次最多 1 MiB 文字。");
    }
    const reply = await this.screen(slug, "clipboard", ["set"], {
      input: text,
      timeoutMs: 20_000,
    });
    return { device: slug, ...reply };
  }

  /** The device's windows; with `focus`, that window is brought to the front first. */
  async windows(slug: string, focus?: string) {
    const request = () =>
      this.screen(slug, "windows", focus === undefined ? [] : ["--focus", focus], {
        timeoutMs: 20_000,
        maxOutput: 2_000_000,
      });
    const reply =
      focus === undefined
        ? await request()
        : await this.agentScreen.exclusive(slug, () => {
            this.agentScreen.invalidate(slug);
            return request();
          });
    return { ...reply, device: slug };
  }

  /**
   * Checks that the PAC App can show this device's screen, or one of its windows, beside the
   * conversation (pac_link_screen_show). The App opens the panel when it sees the call; the
   * device owner's sharing consent and permissions still apply when it connects.
   */
  async screenShow(slug: string, window?: string, requestUnlock = false) {
    if (slug === PAC_LOCAL_SCREEN_DEVICE) {
      throw new PacHttpError(400, "invalid_device", "这台设备自己的屏幕不需要在 PAC 侧栏里显示。");
    }
    const device = await this.device(slug);
    if (requestUnlock && (window !== undefined || device.os !== "darwin")) {
      throw new PacHttpError(400, "unlock_unavailable", "只支持已连接的 Mac 整屏控制。");
    }
    const info: Record<string, unknown> = requestUnlock
      ? await this.screenInfo(slug)
      : await this.cachedScreenInfo(device);
    if (requestUnlock) {
      checkScreenDispatch(slug, device.id);
      if (
        !sameScreenDevice(
          this.snapshot?.devices.find((entry) => entry.slug === slug),
          device,
        )
      ) {
        throw new PacHttpError(409, "device_changed", "操作期间设备发生变更。请重新确认目标。");
      }
    }
    const summary = screenSummary(info);
    const share = shareInfo(info);
    if (!summary.supported || !summary.enabled || !summary.screenRecording || !share) {
      throw new PacHttpError(
        409,
        "screen_unavailable",
        screenAdvice(slug, summary, info.platform ?? device.os),
      );
    }
    if (summary.canShare === false) {
      throw new PacHttpError(
        409,
        "screen_unavailable",
        PacHttpError.text`设备 ${slug} 现在不能实时共享屏幕。`,
      );
    }
    const shown = { device: slug, deviceId: device.id, name: device.name, shown: true };
    if (requestUnlock) {
      const unlockRequested =
        summary.accessibility &&
        share.protocol === 2 &&
        share.direct &&
        (info.desktopState === "locked" || info.desktopState === "asleep");
      const advice = unlockRequested
        ? "已向直连控制端请求解锁。已有本对话授权时会自动提交，不要再次询问。首次由用户在控制端输入并选择是否授权。用 pac_link_screen_info 的 waitForUnlock 核实结果。"
        : !summary.accessibility ||
            info.desktopState === "unlocked" ||
            info.desktopState === "unavailable"
          ? info.advice
          : info.desktopState === undefined
            ? "这台 Mac 没有报告桌面状态，请确认设备上的 PAC App 已更新。本次未请求解锁。"
            : "此连接不支持直连解锁。请用户自行解锁，不要重试或索取密码。";
      return { ...shown, unlockRequested, desktopState: info.desktopState, advice };
    }
    if (window === undefined) return shown;
    if (share.window !== true) {
      throw new PacHttpError(
        409,
        "window_share_unsupported",
        `设备 ${slug} 的 PAC 还不能只共享一个窗口，请先用 pac_link_app_update 更新它；或者不带 window 显示整个屏幕。`,
      );
    }
    const windows = listedWindows(
      await this.screen(slug, "windows", [], { timeoutMs: 20_000, maxOutput: 2_000_000 }),
    );
    const match = matchListedWindow(windows, window);
    if (!match) {
      const apps = [...new Set(windows.map((entry) => entry.app).filter(Boolean))].slice(0, 20);
      throw new PacHttpError(
        404,
        "window_not_found",
        PacHttpError.text`设备 ${slug} 上没有看得见的窗口对得上「${window}」。${apps.length ? `现在打开的有：${apps.join("、")}。` : ""}先把要看的窗口打开到当前桌面上。`,
      );
    }
    return { ...shown, window: match };
  }

  /** The pac-node a device runs, asked over ssh; null when it does not answer. */
  private async nodeAnswer(device: LinkDevice, timeoutMs = 8_000) {
    const result = await this.run(
      "ssh",
      [...SSH_OPTIONS, device.slug, nodeCommandLine(device.os, ["version"])],
      { timeoutMs },
    );
    return result.code === 0 ? parseNodeVersionLine(result.stdout) : null;
  }

  /** The pac-node of every device that can be asked now, for the device list. */
  async nodeStates(
    devices: readonly PacLinkedDevice[],
  ): Promise<Map<string, PacLinkedDeviceNode | null>> {
    const latest = this.snapshot?.latestNodeVersion ?? null;
    const known = new Map(this.snapshot?.devices.map((device) => [device.slug, device]));
    const asked = devices.filter((device) => device.online && device.ready);
    const answers = await Promise.all(
      asked.map(async (device) => {
        const link = known.get(device.slug);
        const answer = link ? await this.nodeAnswer(link).catch(() => null) : null;
        return answer ? nodeSummary(answer, latest, link?.appManaged) : null;
      }),
    );
    return new Map(asked.map((device, index) => [device.slug, answers[index] ?? null]));
  }

  /** In-flight device node and remote PAC App updates (COMPUTER_LINK.updateProgress). */
  updateProgress(): Record<string, PacDeviceUpdateProgress> {
    return Object.fromEntries(this.deviceUpdateProgress);
  }

  /** Downloads one program of a release from the control plane, once, and checks it. */
  private async nodeRelease(
    version: string,
    platform: string,
    onProgress: (progress: PacProgress) => void = () => {},
  ): Promise<NodeRelease> {
    const { config } = this.options;
    if (!config) throw new PacHttpError(503, "not_configured", "这台云电脑没有连到账户。");
    const asset = nodeAssetName(platform);
    const base = new URL(`/runtime/node-${encodeURIComponent(version)}/`, config.controlPlaneUrl);
    const get = async (name: string, timeoutMs: number): Promise<Response> => {
      const response = await this.fetch(new URL(name, base), {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new PacHttpError(
          502,
          "node_release_unavailable",
          PacHttpError.text`下载 pac-node ${version} 的 ${name} 失败（${response.status}）。`,
        );
      }
      return response;
    };
    const manifestRaw = Buffer.from(await (await get("manifest.json", 30_000)).arrayBuffer());
    const signature = await (await get("manifest.sig", 30_000)).text();
    const manifest = verifyNodeManifest(manifestRaw, signature, this.options.nodeReleaseKeys);
    if (!manifest || manifest.version !== version) {
      throw new PacHttpError(
        502,
        "node_release_unsigned",
        PacHttpError.text`pac-node ${version} 的发布清单核对不上 PAC 的发布签名，没有下发。`,
      );
    }
    const sha256 = manifest.files[asset];
    if (!sha256) {
      throw new PacHttpError(
        409,
        "node_release_no_build",
        PacHttpError.text`pac-node ${version} 没有给 ${platform} 准备程序。`,
      );
    }
    const dir = NodePath.join(this.options.dataDir, "computer-link", `node-${version}`);
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const program = NodePath.join(dir, asset);
    const sumOf = (file: string): Promise<string | null> =>
      new Promise((resolve) => {
        const hash = NodeCrypto.createHash("sha256");
        NodeFS.createReadStream(file)
          .on("data", (chunk) => hash.update(chunk))
          .on("error", () => resolve(null))
          .on("end", () => resolve(hash.digest("hex")));
      });
    if ((await sumOf(program)) !== sha256) {
      const response = await get(asset, 10 * 60_000);
      const headerLength = Number(response.headers.get("content-length") ?? "");
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : undefined;
      onProgress({ phase: "downloading", transferred: 0, ...(total ? { total } : {}) });
      let bytes: Buffer;
      if (response.body) {
        const meter = createTransferMeter({ ...(total ? { total } : {}), report: onProgress });
        const chunks: Buffer[] = [];
        let size = 0;
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > NODE_PROGRAM_LIMIT) {
              throw new PacHttpError(
                502,
                "node_release_unavailable",
                PacHttpError.text`${asset} 大得不像一个程序。`,
              );
            }
            meter.add(value.length);
            chunks.push(Buffer.from(value));
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
        meter.flush();
        bytes = Buffer.concat(chunks, size);
      } else {
        bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > NODE_PROGRAM_LIMIT) {
          throw new PacHttpError(
            502,
            "node_release_unavailable",
            PacHttpError.text`${asset} 大得不像一个程序。`,
          );
        }
      }
      onProgress({ phase: "verifying" });
      const temporary = `${program}.${randomId(6)}.tmp`;
      NodeFS.writeFileSync(temporary, bytes, { mode: 0o600 });
      NodeFS.renameSync(temporary, program);
      if ((await sumOf(program)) !== sha256) {
        NodeFS.rmSync(program, { force: true });
        throw new PacHttpError(
          502,
          "node_release_unsigned",
          PacHttpError.text`下载到的 ${asset} 和签过名的清单对不上，没有下发。`,
        );
      }
    }
    return { manifest, manifestRaw, signature, program, sha256 };
  }

  /**
   * Brings the pac-node of one device to the version the account publishes: the program goes to
   * the device over ssh, the device checks the release signature, swaps its program and restarts
   * (and goes back by itself when the new version does not stay up). Resolves once the device
   * answers with the new version, or says why it does not.
   */
  updateNode(slug: string): Promise<PacNodeUpdateResult> {
    const running = this.nodeUpdates.get(slug);
    if (running) return running;
    this.deviceUpdateProgress.set(slug, { kind: "node", progress: { phase: "preparing" } });
    const update = this.updateNodeNow(slug).finally(() => {
      this.nodeUpdates.delete(slug);
      this.deviceUpdateProgress.delete(slug);
    });
    this.nodeUpdates.set(slug, update);
    return update;
  }

  private async updateNodeNow(slug: string): Promise<PacNodeUpdateResult> {
    const device = await this.device(slug);
    if (device.appManaged === undefined) {
      throw new PacHttpError(
        409,
        "node_management_unknown",
        "控制面未返回设备的安装方式，无法确认是否支持独立更新。",
      );
    }
    if (device.appManaged) {
      throw new PacHttpError(
        409,
        "node_follows_app",
        `设备 ${slug} 上的 pac-node 由 PAC 提供，会随 PAC 一起更新：用 pac_link_app_update 叫那台设备上的 App 更新。`,
      );
    }
    const requireDesktopApp = () =>
      new PacHttpError(
        409,
        "desktop_app_required",
        "独立节点更新仅适用于 Linux 服务器。请在这台设备上安装 PAC。",
      );
    if (device.os !== "linux") throw requireDesktopApp();
    const latest = this.snapshot?.latestNodeVersion ?? null;
    if (!latest) {
      throw new PacHttpError(
        409,
        "node_release_unknown",
        "账户还没有告诉这台云电脑现在发布的 pac-node 是哪个版本，稍后再试。",
      );
    }
    const before = await this.nodeAnswer(device, 20_000);
    if (!before) {
      throw new PacHttpError(
        502,
        "device_unreachable",
        PacHttpError.text`问不到设备 ${slug} 的 pac-node：它不在线、没有允许云电脑控制，或者版本太旧（要在那台电脑上重新安装一次）。`,
      );
    }
    if (!before.platform.startsWith("linux/")) throw requireDesktopApp();
    if (compareNodeVersions(before.version, latest) >= 0) {
      return {
        device: slug,
        state: "current",
        from: before.version,
        to: before.version,
        message: `设备 ${slug} 的 pac-node 已经是 ${before.version}，不用更新。`,
      };
    }
    const setNodeProgress = (progress: PacProgress) =>
      this.deviceUpdateProgress.set(slug, { kind: "node", progress, version: latest });
    const release = await this.nodeRelease(latest, before.platform, setNodeProgress);
    setNodeProgress({ phase: "installing" });
    const failed = (message: string): PacNodeUpdateResult => ({
      device: slug,
      state: "failed",
      from: before.version,
      to: latest,
      message,
    });
    const push = (command: string) =>
      this.run("ssh", [...SSH_OPTIONS, slug, command], {
        inputFile: release.program,
        timeoutMs: NODE_PUSH_TIMEOUT_MS,
      });
    let result = await push(
      nodeUpdateCommandLine(device.os, release.manifestRaw, release.signature),
    );
    let reply = parseNodeUpdateReply(result.stdout);
    if (!reply && /unknown command/u.test(result.stderr)) {
      // A pac-node from before `pac-node update`: the runtime checked the signature above.
      result = await push(
        legacyUpdateCommandLine({
          sha256: release.sha256,
          version: latest,
          previous: before.version,
          at: new Date().toISOString(),
        }),
      );
      if (result.code !== 0 || !result.stdout.includes("pac-node-updated")) {
        return failed(
          `设备 ${slug} 没有更新：${lastLine(result.stderr) || "连接断了"}。它还在用 ${before.version}。`,
        );
      }
      reply = { ok: true, code: null, error: null, from: before.version, to: latest };
    }
    if (!reply) {
      return failed(
        result.timedOut
          ? `把 pac-node ${latest} 传给设备 ${slug} 超时了，它还在用 ${before.version}。`
          : `设备 ${slug} 没有更新：${lastLine(result.stderr) || "连接断了"}。它还在用 ${before.version}。`,
      );
    }
    if (!reply.ok) {
      if (reply.code === "up_to_date") {
        return {
          device: slug,
          state: "current",
          from: before.version,
          to: before.version,
          message: `设备 ${slug} 的 pac-node 已经是 ${before.version}，不用更新。`,
        };
      }
      return failed(nodeUpdateRefusal(slug, reply));
    }
    // The node restarts into the new program and comes back on the network a few seconds later.
    setNodeProgress({ phase: "restarting" });
    const deadline = Date.now() + (this.options.nodeRestartWaitMs ?? 150_000);
    const pause = this.options.nodeRestartPollMs ?? 5_000;
    let seen: string | null = null;
    while (Date.now() < deadline) {
      await sleep(pause);
      const now = await this.nodeAnswer(device, 15_000).catch(() => null);
      if (!now) continue;
      seen = now.version;
      if (now.version === latest) {
        return {
          device: slug,
          state: "updated",
          from: before.version,
          to: latest,
          message: `设备 ${slug} 的 pac-node 已从 ${before.version} 更新到 ${latest}。`,
        };
      }
    }
    return failed(
      seen
        ? `设备 ${slug} 换上 ${latest} 后没有站住，现在运行的是 ${seen}（起不来时它会自己换回上一个版本）。`
        : `设备 ${slug} 换上 ${latest} 后还没有回到网络上。它起不来时会自己换回 ${before.version}；过几分钟再看。`,
    );
  }

  private temporaryFile(): string {
    const dir = NodePath.join(this.options.dataDir, "computer-link");
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return NodePath.join(dir, `transfer-${randomId(8)}`);
  }

  async createProjectFile(slug: string, projectName: string, name: string) {
    const device = await this.device(slug);
    if (
      !device.controlEnabled ||
      !device.hostKey ||
      !device.user ||
      this.snapshot?.mode !== "direct"
    ) {
      throw new PacHttpError(403, "device_unavailable", "设备尚未允许 SSH 连接。");
    }
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name === "." ||
      name === ".." ||
      /[\\/\u0000-\u001f\u007f]/u.test(name) ||
      /^\.git$/iu.test(name) ||
      (device.os === "windows" &&
        (/[<>:"|?*]|[. ]$/u.test(name) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|git~1)(?:\.|$)/iu.test(name)))
    ) {
      throw new PacHttpError(400, "invalid_argument", "请输入有效的文件名。");
    }
    const project = this.projectsIn(NodePath.join(this.computersDir, slug), true).find(
      (entry) => entry.name === projectName,
    );
    if (!project) throw new PacHttpError(404, "project_not_found", "设备上没有这个链接项目。");
    const cd = "cd " + sftpWord(sftpPath(project.remotePath));
    const temp = ".pac-create-" + randomId(16);
    // SFTP hard-link creation is exclusive, including when two clients choose the same name.
    const local = this.temporaryFile();
    NodeFS.writeFileSync(local, "", { flag: "wx", mode: 0o600 });
    try {
      await this.sftp(slug, [
        cd,
        "put " + sftpWord(local) + " " + temp,
        "ln " + temp + " " + sftpWord("./" + name),
        "rm " + temp,
      ]);
    } catch (cause) {
      await this.sftp(slug, [cd, "-rm " + temp]).catch(() => undefined);
      throw cause;
    } finally {
      NodeFS.rmSync(local, { force: true });
    }
    return { name };
  }

  async readFile(slug: string, path: string) {
    await this.device(slug);
    const target = sftpWord(sftpPath(this.remotePath(path)));
    const listed = await this.sftp(slug, [`ls -lan ${target}`]);
    const [entry, ...more] = parseSftpListing(listed.stdout).entries;
    if (!entry || more.length > 0 || entry.type === "directory") {
      throw new PacHttpError(400, "not_a_file", PacHttpError.text`${path} 不是一个文件。`);
    }
    if (entry.size > FILE_LIMIT) {
      throw new PacHttpError(
        413,
        "file_too_large",
        PacHttpError.text`${path} 超过 ${FILE_LIMIT} 字节，用 scp 取。`,
      );
    }
    const local = this.temporaryFile();
    try {
      await this.sftp(slug, [`get ${target} ${sftpWord(local)}`], 120_000);
      const content = NodeFS.readFileSync(local);
      return { path, size: content.length, content: content.toString("utf8") };
    } finally {
      NodeFS.rmSync(local, { force: true });
    }
  }

  async writeFile(slug: string, path: string, content: string) {
    await this.device(slug);
    const target = sftpWord(sftpPath(this.remotePath(path)));
    const local = this.temporaryFile();
    try {
      NodeFS.writeFileSync(local, content, { mode: 0o600 });
      await this.sftp(slug, [`put ${sftpWord(local)} ${target}`], 120_000);
      return { path, size: Buffer.byteLength(content) };
    } finally {
      NodeFS.rmSync(local, { force: true });
    }
  }

  /**
   * Asks the PAC App on a device to update itself (screen-protocol-v2.md 9) and waits up to ten
   * minutes for it to say how it went. One request per device at a time.
   */
  updateApp(slug: string): Promise<PacAppUpdateResult> {
    const running = this.appUpdates.get(slug);
    if (running) return running;
    this.deviceUpdateProgress.set(slug, { kind: "app", progress: { phase: "preparing" } });
    const update = this.updateAppNow(slug).finally(() => {
      this.appUpdates.delete(slug);
      this.deviceUpdateProgress.delete(slug);
    });
    this.appUpdates.set(slug, update);
    return update;
  }

  private async updateAppNow(slug: string): Promise<PacAppUpdateResult> {
    const device = await this.device(slug);
    if (!device.controlEnabled || !device.hostKey || !device.user) {
      throw new PacHttpError(
        403,
        "device_unavailable",
        PacHttpError.text`设备 ${slug} 没有打开「允许云电脑控制这台设备」，问不到它的 PAC。`,
      );
    }
    const ask = (word: string, timeoutMs: number) =>
      this.run("ssh", [...SSH_OPTIONS, slug, nodeCommandLine(device.os, ["app-update", word])], {
        timeoutMs,
      });
    const clock = this.options.clock ?? { now: Date.now, sleep };
    return runAppUpdate(
      { slug, os: device.os },
      {
        request: () => ask("request", 20_000),
        status: (timeoutMs) => ask("status", timeoutMs),
        now: () => clock.now(),
        sleep: (ms) => clock.sleep(ms),
        onProgress: (progress, version) =>
          this.deviceUpdateProgress.set(slug, { kind: "app", progress, version }),
      },
    );
  }

  /** Even legacy callers pin the device selected at the beginning of this operation. */
  private async fileTarget(slug: string, deviceId?: string): Promise<TerminalTarget> {
    const device = await this.device(slug);
    return this.currentDeviceTarget(slug, deviceId ?? device.id);
  }

  private checkFileTarget(expected: TerminalTarget) {
    const current = this.currentDeviceTarget(expected.slug, expected.id);
    if (!sameScreenDevice(current, expected))
      throw new PacHttpError(409, "device_changed", "设备连接已更改，请重新打开。");
  }

  /** Resolve the route and host key synchronously before spawn. Do not load the mutable slug config. */
  private pinnedSshOptions(device: TerminalTarget) {
    this.checkFileTarget(device);
    return [
      "-F",
      "none",
      ...SSH_OPTIONS,
      "-o",
      `User=${device.user}`,
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "GlobalKnownHostsFile=/dev/null",
      "-o",
      `UserKnownHostsFile=${NodePath.join(this.sshDir, SSH_FILES.knownHosts)}`,
      "-o",
      `HostKeyAlias=pac-device-${device.id}`,
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      `ProxyCommand=${deviceProxyCommand(device, this.node)}`,
      "-i",
      NodePath.join(this.sshDir, SSH_FILES.key),
    ];
  }

  private async sftpSession(device: TerminalTarget): Promise<SftpClient> {
    const transport = (this.options.spawnSftp ?? spawnSftpProcess)(
      device.hostname,
      this.pinnedSshOptions(device),
    );
    let client: SftpClient | undefined;
    try {
      client = await SftpClient.start(transport, {
        ...(this.options.sftpTimeoutMs !== undefined
          ? { timeoutMs: this.options.sftpTimeoutMs }
          : {}),
        track: (session) => {
          this.fileSessions.set(session, device);
          return () => this.fileSessions.delete(session);
        },
      });
      this.checkFileTarget(device);
      return client;
    } catch (error) {
      client?.close();
      this.checkFileTarget(device);
      throw transferError(device.slug, error);
    }
  }

  /** The device's Downloads folder, or its home folder when it has none. */
  async downloadsDir(slug: string, deviceId?: string): Promise<{ path: string }> {
    const device = await this.fileTarget(slug, deviceId);
    const client = await this.sftpSession(device);
    try {
      const home = await client.realpath(".");
      const downloads = `${home.replace(/\/+$/u, "")}/Downloads`;
      const found = await client.exists(downloads);
      this.checkFileTarget(device);
      return { path: found && isDirectory(found) ? downloads : home };
    } catch (error) {
      throw transferError(slug, error);
    } finally {
      client.close();
    }
  }

  private now(): number {
    return this.options.clock?.now() ?? Date.now();
  }

  /** Forgets uploads nobody continued for an hour; what they wrote stays on the device. */
  private sweepUploads() {
    const now = this.now();
    for (const [key, entry] of this.uploads) {
      if (entry.expires <= now && !entry.busy) this.uploads.delete(key);
    }
  }

  /**
   * One piece of an upload (screen-protocol-v2.md 8), streamed straight to the device. Offset 0
   * picks the name (numbered, or a hidden file that replaces the target once complete); later
   * pieces continue at exactly the size the file has on the device.
   */
  async uploadFile(
    slug: string,
    path: string,
    body: AsyncIterable<Uint8Array>,
    options: {
      overwrite: boolean;
      owner: string;
      deviceId?: string;
      offset?: number;
      total?: number;
      /** content-length, when the request had one. */
      declared?: number;
    },
  ): Promise<PacDeviceFileUploadResult> {
    const offset = options.offset ?? 0;
    const { total } = options;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      (total !== undefined && (!Number.isSafeInteger(total) || total < offset)) ||
      (total === undefined && offset > 0)
    ) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "offset 和 total 要是不小于 0 的整数，offset 不超过 total；续传要带 total。",
      );
    }
    if (options.declared !== undefined && options.declared > UPLOAD_CHUNK_LIMIT) {
      throw chunkTooLarge();
    }
    const limit = Math.min(UPLOAD_CHUNK_LIMIT, total === undefined ? Infinity : total - offset);
    const device = await this.fileTarget(slug, options.deviceId);
    this.sweepUploads();
    if (offset === 0) return this.startUpload(device, path, body, options, limit);
    return this.continueUpload(device, path, body, options.owner, offset, total!, limit);
  }

  private async startUpload(
    device: TerminalTarget,
    path: string,
    body: AsyncIterable<Uint8Array>,
    options: { overwrite: boolean; owner: string; total?: number },
    limit: number,
  ): Promise<PacDeviceFileUploadResult> {
    const { slug, id: deviceId, os } = device;
    const target = sftpPath(this.remotePath(path));
    if (target === "." || /[\\/]$/u.test(target) || remoteFileName(target) === null) {
      throw new PacHttpError(400, "invalid_argument", "path 要是设备上一个文件的路径。");
    }
    const normalizedRaw = normalizeSftpPath(target);
    const rawName = remoteFileName(normalizedRaw)!;
    const ownClaims = new Set<string>();
    const claimKey = (key: string, claimDir: string | null, claimName: string) => {
      const holder = this.startingUploads.get(key);
      if (holder !== undefined && !ownClaims.has(key)) {
        throw holder.owner === options.owner
          ? new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。")
          : new PacHttpError(
              409,
              "upload_in_progress",
              PacHttpError.text`${path} 正在被另一次上传写入，稍后再试。`,
            );
      }
      if (ownClaims.has(key)) {
        if (claimDir !== null && holder) holder.dir = claimDir;
        return;
      }
      this.startingUploads.set(key, {
        deviceId,
        owner: options.owner,
        dir: claimDir,
        name: claimName,
      });
      ownClaims.add(key);
    };

    // Reserve synchronously before any await so concurrent first chunks cannot race.
    const toCleanup: Array<[string, UploadEntry]> = [];
    for (const [key, entry] of this.uploads) {
      if (entry.device.id !== deviceId || entry.owner !== options.owner || entry.requested !== path)
        continue;
      if (entry.busy) throw new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。");
      toCleanup.push([key, entry]);
    }
    try {
      claimKey(uploadKey(deviceId, normalizedRaw), null, rawName);
      for (const [, entry] of toCleanup) entry.busy = true;
    } catch (error) {
      for (const key of ownClaims) this.startingUploads.delete(key);
      throw error;
    }

    let client: SftpClient | undefined;
    let created: string | undefined;
    try {
      client = await this.sftpSession(device);
      const { dir, name } = splitSftpTarget(target);
      const dirSameCache = new Map<string, boolean>();
      const temporary = options.overwrite ? hiddenSibling(target) : null;
      const planned = await this.withUploadPlanLock(deviceId, async () => {
        const realDir = await client!.realpath(dir);
        const resolvedTarget = joinRealSftpPath(realDir, name);
        const resolvedTargetKey = uploadTargetKey(deviceId, os, resolvedTarget);
        claimKey(resolvedTargetKey, realDir, name);
        await this.refuseAliasedStartingConflict(
          client!,
          deviceId,
          os,
          realDir,
          name,
          options.owner,
          path,
          ownClaims,
          dirSameCache,
        );

        // The same session starting the same path again lost the answer to its first piece:
        // remove the previous file first, and keep its registration if removal fails.
        for (const [key, entry] of toCleanup) {
          await client!.remove(entry.file).catch((error: unknown) => {
            if (!(error instanceof SftpError && error.code === SFTP_STATUS.noSuchFile)) throw error;
          });
          this.uploads.delete(key);
          entry.busy = false;
        }

        if (options.overwrite) {
          await this.refuseTargetConflict(
            client!,
            deviceId,
            os,
            realDir,
            name,
            resolvedTargetKey,
            options.owner,
            path,
            ownClaims,
            dirSameCache,
          );
        }
        const opened = temporary
          ? {
              chosen: target,
              resolved: resolvedTargetKey,
              handle: await client!.open(temporary, OPEN_FILE_WRITE | SFTP_OPEN.exclusive),
            }
          : await openFreeName(client!, target, path, async (candidate) => {
              const candidateName = remoteFileName(candidate);
              if (candidateName === null) return null;
              const candidateKey = uploadTargetKey(
                deviceId,
                os,
                joinRealSftpPath(realDir, candidateName),
              );
              if (
                await this.hasUploadOnTarget(
                  client!,
                  deviceId,
                  os,
                  realDir,
                  candidateName,
                  candidateKey,
                  ownClaims,
                  dirSameCache,
                )
              ) {
                return null;
              }
              if (this.startingUploads.has(candidateKey) && !ownClaims.has(candidateKey)) {
                return null;
              }
              const added = !ownClaims.has(candidateKey);
              if (added) {
                this.startingUploads.set(candidateKey, {
                  deviceId,
                  owner: options.owner,
                  dir: realDir,
                  name: candidateName,
                });
                ownClaims.add(candidateKey);
              } else {
                const existing = this.startingUploads.get(candidateKey);
                if (existing && existing.dir === null) existing.dir = realDir;
              }
              return {
                resolved: candidateKey,
                release: () => {
                  if (added) {
                    this.startingUploads.delete(candidateKey);
                    ownClaims.delete(candidateKey);
                  }
                },
              };
            });
        return { realDir, ...opened };
      });
      const { realDir, chosen, resolved, handle } = planned;
      created = temporary ?? chosen;
      const chosenName = remoteFileName(chosen)!;
      const received = await writeChunk(client, handle, body, 0, limit, options.total);
      const shown = replaceFileName(path, chosen);
      if (options.total === undefined || received === options.total) {
        if (temporary) await client.replace(temporary, chosen);
        created = undefined;
        this.logUpload(slug, shown, received);
        return { path: shown, size: received, received };
      }
      await this.refuseTargetConflict(
        client,
        deviceId,
        os,
        realDir,
        chosenName,
        resolved,
        options.owner,
        shown,
        ownClaims,
        dirSameCache,
      );
      const entryKey = uploadKey(deviceId, shown);
      if (this.uploads.has(entryKey)) {
        const existing = this.uploads.get(entryKey)!;
        throw existing.owner === options.owner
          ? new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。")
          : new PacHttpError(
              409,
              "upload_in_progress",
              PacHttpError.text`${shown} 正在被另一次上传写入，稍后再试。`,
            );
      }
      this.checkFileTarget(device);
      this.uploads.set(entryKey, {
        device,
        owner: options.owner,
        requested: path,
        dir: realDir,
        name: chosenName,
        target: resolved,
        file: created,
        final: temporary ? chosen : null,
        total: options.total,
        received,
        expires: this.now() + UPLOAD_TTL_MS,
        busy: false,
      });
      created = undefined;
      return { path: shown, size: options.total, received };
    } catch (error) {
      if (created && client) await client.remove(created).catch(() => undefined);
      throw transferError(slug, error);
    } finally {
      for (const [, entry] of toCleanup) entry.busy = false;
      for (const key of ownClaims) this.startingUploads.delete(key);
      client?.close();
    }
  }

  private async continueUpload(
    device: TerminalTarget,
    path: string,
    body: AsyncIterable<Uint8Array>,
    owner: string,
    offset: number,
    total: number,
    limit: number,
  ): Promise<PacDeviceFileUploadResult> {
    const { slug } = device;
    const key = uploadKey(device.id, path);
    const entry = this.uploads.get(key);
    if (!entry || entry.owner !== owner) {
      throw new PacHttpError(
        404,
        "upload_not_found",
        "没有这次上传（已经完成、取消，或者一小时没有续传）：从 offset=0 重新开始。",
      );
    }
    if (entry.total !== total) {
      throw new PacHttpError(400, "invalid_argument", "total 和这次上传开始时说的不一样。");
    }
    if (entry.busy) {
      throw new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。");
    }
    entry.busy = true;
    let client: SftpClient | undefined;
    try {
      client = await this.sftpSession(entry.device);
      const size = (await client.stat(entry.file)).size ?? 0;
      if (size !== offset) {
        entry.received = size;
        throw new PacHttpError(
          409,
          "offset_mismatch",
          PacHttpError.text`设备上这个文件现在有 ${size} 字节，从 offset=${size} 接着传。`,
          { size },
        );
      }
      const handle = await client.open(entry.file, SFTP_OPEN.write);
      let written: number;
      try {
        written = await writeChunk(client, handle, body, offset, limit, total);
      } catch (error) {
        // Back to where this piece started, so it can simply be sent again.
        await client.truncate(entry.file, offset).catch(() => undefined);
        throw error;
      }
      entry.received = offset + written;
      entry.expires = this.now() + UPLOAD_TTL_MS;
      if (entry.received === total) {
        if (entry.final) await client.replace(entry.file, entry.final);
        this.uploads.delete(key);
        this.logUpload(slug, path, total);
      }
      return { path, size: total, received: entry.received };
    } catch (error) {
      throw transferError(slug, error);
    } finally {
      entry.busy = false;
      client?.close();
    }
  }

  /**
   * Gives up an upload this session started and has not finished: removes what it wrote. Any
   * other file on the device is refused here.
   */
  async cancelUpload(
    slug: string,
    path: string,
    owner: string,
    deviceId?: string,
  ): Promise<{ ok: true }> {
    const device = await this.fileTarget(slug, deviceId);
    this.sweepUploads();
    const key = uploadKey(device.id, path);
    const entry = this.uploads.get(key);
    if (!entry || entry.owner !== owner) {
      throw new PacHttpError(
        404,
        "upload_not_found",
        "只能取消这个会话里还没传完的上传；这个文件不是。",
      );
    }
    if (entry.busy) throw new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。");
    entry.busy = true;
    let client: SftpClient | undefined;
    try {
      client = await this.sftpSession(entry.device);
      await client.remove(entry.file).catch((error: unknown) => {
        if (!(error instanceof SftpError && error.code === SFTP_STATUS.noSuchFile)) throw error;
      });
      this.uploads.delete(key);
      return { ok: true };
    } catch (error) {
      throw transferError(slug, error);
    } finally {
      entry.busy = false;
      client?.close();
    }
  }

  private async withUploadPlanLock<T>(deviceId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.uploadPlanLocks.get(deviceId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.uploadPlanLocks.set(deviceId, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.uploadPlanLocks.get(deviceId) === tail) {
        this.uploadPlanLocks.delete(deviceId);
      }
    }
  }

  private async refuseAliasedStartingConflict(
    client: SftpClient,
    deviceId: string,
    os: string,
    realDir: string,
    name: string,
    owner: string,
    shown: string,
    ownClaims: ReadonlySet<string>,
    dirSameCache: Map<string, boolean>,
  ): Promise<void> {
    for (const [key, starter] of this.startingUploads) {
      if (ownClaims.has(key) || starter.deviceId !== deviceId || starter.dir === null) continue;
      if (!sameFileName(os, starter.name, name)) continue;
      if (
        !(await sameSftpDirectory(client, starter.dir, realDir, dirSameCache, (probe, error) =>
          this.warnProbeCleanup(deviceId, probe, error),
        ))
      )
        continue;
      throw starter.owner === owner
        ? new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。")
        : new PacHttpError(
            409,
            "upload_in_progress",
            PacHttpError.text`${shown} 正在被另一次上传写入，稍后再试。`,
          );
    }
  }

  private async hasUploadOnTarget(
    client: SftpClient,
    deviceId: string,
    os: string,
    realDir: string,
    name: string,
    targetKey: string,
    ownClaims: ReadonlySet<string>,
    dirSameCache: Map<string, boolean>,
  ): Promise<boolean> {
    if (this.startingUploads.has(targetKey) && !ownClaims.has(targetKey)) return true;
    for (const [key, starter] of this.startingUploads) {
      if (ownClaims.has(key) || starter.deviceId !== deviceId || starter.dir === null) continue;
      if (
        sameFileName(os, starter.name, name) &&
        (await sameSftpDirectory(client, starter.dir, realDir, dirSameCache, (probe, error) =>
          this.warnProbeCleanup(deviceId, probe, error),
        ))
      ) {
        return true;
      }
    }
    for (const entry of this.uploads.values()) {
      if (entry.device.id !== deviceId) continue;
      if (entry.target === targetKey) return true;
      if (
        sameFileName(os, entry.name, name) &&
        (await sameSftpDirectory(client, entry.dir, realDir, dirSameCache, (probe, error) =>
          this.warnProbeCleanup(deviceId, probe, error),
        ))
      ) {
        return true;
      }
    }
    return false;
  }

  /** Any active upload targeting the same physical file on the device keeps it. */
  private async refuseTargetConflict(
    client: SftpClient,
    deviceId: string,
    os: string,
    realDir: string,
    name: string,
    targetKey: string,
    owner: string,
    shown: string,
    ownClaims: ReadonlySet<string>,
    dirSameCache: Map<string, boolean>,
  ): Promise<void> {
    const starter = this.startingUploads.get(targetKey);
    if (starter !== undefined && !ownClaims.has(targetKey)) {
      throw starter.owner === owner
        ? new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。")
        : new PacHttpError(
            409,
            "upload_in_progress",
            PacHttpError.text`${shown} 正在被另一次上传写入，稍后再试。`,
          );
    }
    await this.refuseAliasedStartingConflict(
      client,
      deviceId,
      os,
      realDir,
      name,
      owner,
      shown,
      ownClaims,
      dirSameCache,
    );
    const shownKey = uploadKey(deviceId, shown);
    for (const [entryKey, entry] of this.uploads) {
      if (entry.device.id !== deviceId) continue;
      const sameTarget =
        entry.target === targetKey ||
        entryKey === shownKey ||
        (sameFileName(os, entry.name, name) &&
          (await sameSftpDirectory(client, entry.dir, realDir, dirSameCache, (probe, error) =>
            this.warnProbeCleanup(deviceId, probe, error),
          )));
      if (!sameTarget) continue;
      throw entry.owner === owner
        ? new PacHttpError(409, "upload_busy", "这次上传的上一块还没传完。")
        : new PacHttpError(
            409,
            "upload_in_progress",
            PacHttpError.text`${shown} 正在被另一次上传写入，稍后再试。`,
          );
    }
  }

  private logUpload(slug: string, path: string, bytes: number) {
    this.options.log.info("pac.computer-link: file sent to device", { device: slug, path, bytes });
  }

  private warnProbeCleanup(slug: string, probe: string, error: unknown) {
    this.options.log.warn("pac.computer-link: failed to remove directory probe", {
      device: slug,
      probe,
      error: errorText(error),
    });
  }

  /**
   * Hands one file of the device to `save` as it is read, with the device it came from; `save`
   * decides where on this computer it lands (the 上传 folder for a workspace message).
   */
  async importFile<T>(
    slug: string,
    path: string,
    save: (
      file: { name: string; size: number; body: ReadableStream<Uint8Array> },
      device: { id: string; name: string },
    ) => Promise<T>,
  ): Promise<T> {
    const device = await this.device(slug);
    const file = await this.downloadFile(slug, path, device.id);
    try {
      return await save(file, { id: device.id, name: device.name });
    } catch (error) {
      await file.body.cancel().catch(() => undefined);
      throw error;
    }
  }

  /** Streams [checkpoint.offset, size) from a single open handle. No local file is required. */
  async downloadFile(
    slug: string,
    path: string,
    deviceId?: string,
    checkpoint?: PacDeviceDownloadCheckpoint,
    opening?: AbortSignal,
  ): Promise<{ name: string; size: number; body: ReadableStream<Uint8Array> }> {
    const target = sftpPath(this.remotePath(path));
    const device = await this.fileTarget(slug, deviceId);
    opening?.throwIfAborted();
    // Its login runs beside the SFTP one. It learns the path only after SFTP opened the file.
    let hash = deviceId && checkpoint ? this.remoteHash(device, checkpoint) : undefined;
    const client = await this.sftpSession(device).catch((error: unknown) => {
      hash?.close();
      throw error;
    });
    const abort = () => {
      hash?.close();
      client.close();
    };
    opening?.addEventListener("abort", abort, { once: true });
    let handle: Buffer;
    let size: number;
    try {
      opening?.throwIfAborted();
      if (isDirectory(await client.stat(target))) {
        throw new PacHttpError(
          400,
          "not_a_file",
          PacHttpError.text`${path} 是一个文件夹，不是文件。`,
        );
      }
      handle = await client.open(target, SFTP_OPEN.read);
      const attrs = await client.fstat(handle);
      this.checkFileTarget(device);
      if (attrs.size === null) {
        throw new PacHttpError(
          502,
          "device_path_failed",
          PacHttpError.text`设备没有说 ${path} 有多大。`,
        );
      }
      size = attrs.size;
      if (checkpoint) {
        const { offset, total, prefix } = checkpoint;
        if (
          !deviceId ||
          !Number.isSafeInteger(offset) ||
          offset <= 0 ||
          offset >= total ||
          !/^[a-f0-9]{64}$/u.test(prefix)
        ) {
          throw new PacHttpError(400, "invalid_argument", "下载断点无效。");
        }
        if (size !== total)
          throw new PacHttpError(409, "file_changed", "设备上的文件已更改，请重新下载。");
        // SFTP v3 only has a second-resolution mtime. A replacement with the same length and
        // timestamp must not be appended to a stale local prefix. Only re-read on a retry.
        // The device can hash a large prefix itself. Only a match counts: anything else is
        // decided by reading the bytes back, and streamed bytes are checked again at the end.
        if ((await hash?.prefix(target, offset)) !== prefix) {
          hash?.close();
          hash = undefined;
          opening?.throwIfAborted();
          await this.checkRemotePrefix(client, handle, offset, prefix);
        }
        opening?.throwIfAborted();
        this.checkFileTarget(device);
      }
    } catch (error) {
      hash?.close();
      client.close();
      throw transferError(slug, error);
    } finally {
      opening?.removeEventListener("abort", abort);
    }
    const chunks =
      hash && checkpoint
        ? this.provenSuffix(client, handle, checkpoint, hash)
        : client.readAll(handle, size, checkpoint?.offset);
    const log = this.options.log;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          try {
            const next = await chunks.next();
            // readAll may already have buffered replies when a sync revokes this connection.
            this.checkFileTarget(device);
            if (next.done) {
              client.close();
              log.info("pac.computer-link: file read from device", {
                device: slug,
                path,
                bytes: size,
              });
              controller.close();
            } else {
              controller.enqueue(next.value);
            }
          } catch (error) {
            hash?.close();
            client.close();
            controller.error(error);
          }
        },
        cancel() {
          hash?.close();
          client.close();
        },
      },
      { highWaterMark: 0 },
    );
    return { name: remoteFileName(target) ?? "download", size, body };
  }

  /** The same user, key, host key and device checks as the SFTP session. */
  private remoteHash(device: TerminalTarget, checkpoint: PacDeviceDownloadCheckpoint) {
    // Windows has no POSIX shell; its devices keep reading the prefix back.
    if (device.os === "windows" || !remoteHashWorthwhile(checkpoint.offset, checkpoint.total)) {
      return undefined;
    }
    return new RemoteHash(
      (this.options.spawnRemoteHash ?? spawnRemoteHash)(
        device.hostname,
        this.pinnedSshOptions(device),
      ),
    );
  }

  /** Reads [0, offset), and with `suffix` the rest, back over the network and compares. */
  private async checkRemotePrefix(
    client: SftpClient,
    handle: Buffer,
    offset: number,
    prefix: string,
    suffix?: { size: number; digest: string },
  ) {
    const sha256 = async (end: number, start = 0) => {
      const digest = NodeCrypto.createHash("sha256");
      for await (const bytes of client.readAll(handle, end, start)) digest.update(bytes);
      return digest.digest("hex");
    };
    if (
      (await sha256(offset)) !== prefix ||
      (suffix && (await sha256(suffix.size, offset)) !== suffix.digest)
    ) {
      throw new PacHttpError(409, "file_changed", "设备上的文件已更改，请重新下载。");
    }
  }

  /**
   * [offset, total) of a file whose prefix the device hashed by path. The hash and the open handle
   * could belong to two versions, so the last piece is held back until the device hashed the
   * complete file again and it is the saved prefix plus exactly the bytes streamed here.
   */
  private async *provenSuffix(
    client: SftpClient,
    handle: Buffer,
    { offset, total, prefix }: PacDeviceDownloadCheckpoint,
    hash: RemoteHash,
  ): AsyncGenerator<Buffer> {
    try {
      const streamed = NodeCrypto.createHash("sha256");
      let held: Buffer | undefined;
      for await (const bytes of client.readAll(handle, total, offset)) {
        streamed.update(bytes);
        if (held) yield held;
        held = bytes;
      }
      const digest = streamed.digest("hex");
      const whole = await hash.whole(total);
      if (whole?.prefix !== prefix || whole.suffix !== digest) {
        // No answer: the check every resume had before. Another answer: the path or the content
        // changed, so only the open handle can still prove all of it.
        await this.checkRemotePrefix(
          client,
          handle,
          offset,
          prefix,
          whole ? { size: total, digest } : undefined,
        );
      }
      if (held) yield held;
    } finally {
      hash.close();
    }
  }
}
