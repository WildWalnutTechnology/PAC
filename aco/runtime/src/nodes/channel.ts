// oxlint-disable effecttsgo/extends-native-error, effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- plain TypeScript PAC module outside the Effect runtime.
/**
 * Device channel server (ARCHITECTURE 02 · 2.4–2.6, 2.9, 2.14):
 * gRPC NodeChannel on 127.0.0.1:3774, handshake, heartbeats, capability
 * directory, invoke with callId / deadline / leases / result-lost recovery,
 * and file data streams.
 */
import { DeviceJobs } from "./jobs.ts";
import { errorText, type ErrorTemplate } from "../locale/routeErrors.ts";
import { DeviceOperations } from "./operations.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as grpc from "@grpc/grpc-js";
import {
  PAC_MIN_DEVICE_PROTOCOL,
  PAC_PROTOCOL_VERSION,
  type DeviceActiveCall,
  type DeviceCallResult,
  type DeviceDetail,
  type DeviceForward,
  type DeviceGrantsOp,
  type DeviceGrantsOutcome,
  type DeviceInfo,
  type DeviceJob,
  type DevicePendingConfirm,
  type DeviceRegister,
  type DeviceRegistered,
  type DeviceSelection,
  type DeviceStatus,
  type FileSource,
} from "@t3tools/pac-contracts";

import { dispatchPaused, trackDispatch } from "../maintenance/dispatch.ts";
import type { PacLogger } from "../module.ts";
import { addDeviceKey, normalizeSshPublicKey, removeDeviceKey } from "./authorizedKeys.ts";
import {
  applyOpsToMirror,
  isNarrowingOp,
  leaseResource as catalogLeaseResource,
  mirrorAllowsPort,
  mirrorRouting,
  mirrorToggles,
  offeredCaps as catalogOfferedCaps,
  parseGrants,
  selectDevices,
  type CatalogDevice,
  type GrantsMirror,
} from "./catalog.ts";
import {
  loadNodeChannelProto,
  type Chunk,
  type CloudMsgOut,
  type Hello,
  type NodeMsg,
  type Result,
  type Source,
} from "./proto.ts";
import { DeviceStore, type DeviceRecord } from "./registry.ts";

export const DEFAULT_HEARTBEAT_SEC = 15;
/** How long a lease survives a disconnect (2.6 租约); the device stops the call after the same time. */
export const DEFAULT_LEASE_TTL_SEC = 30;
const MISSED_HEARTBEATS = 3;
const GRANTS_REPLY_TIMEOUT_MS = 5000;
const HANDSHAKE_TIMEOUT_MS = 15_000;
const CHUNK_SIZE = 64 * 1024;

/** Caps whose result is a file the device uploads on a data stream. */
export const UPLOAD_CAPS = new Set([
  "file.read",
  "camera.capture",
  "screen.snapshot",
  "mic.record",
  "sync.pull",
]);
/** Caps that need a file sent down to the device. */
export const DOWNLOAD_CAPS = new Set(["file.write", "sync.push"]);
/** Caps whose output streams live on a terminal stream. */
export const TERMINAL_CAPS = new Set(["exec.stream", "terminal.open"]);

/** Exclusive resource a cap needs a lease for, if any. */
export function leaseResource(cap: string, needs: readonly string[] = []): string | undefined {
  return catalogLeaseResource(cap, needs);
}

export class NodeError extends Error {
  readonly code: "not_found" | "invalid" | "conflict";
  static readonly text = errorText;
  readonly #template?: ErrorTemplate;
  get text() {
    return this.#template ?? this.message;
  }
  constructor(code: "not_found" | "invalid" | "conflict", message: string | ErrorTemplate) {
    super(typeof message === "string" ? message : message.original);
    if (typeof message !== "string") this.#template = message;
    this.code = code;
  }
}

/** Filters the caps from Hello by the device's grants mirror (see catalog.ts). */
export function offeredCaps(
  helloCaps: string[],
  grantsJson: string | undefined,
  protocol = PAC_PROTOCOL_VERSION,
): { caps: string[]; roleNote?: string } {
  return catalogOfferedCaps(helloCaps, grantsJson, protocol);
}

type ControlCall = grpc.ServerDuplexStream<NodeMsg, CloudMsgOut>;
type DataCall = grpc.ServerDuplexStream<Chunk, Partial<Chunk>>;

interface Session {
  sessionId: string;
  deviceId: string;
  call: ControlCall;
  hello: Hello;
  protocol: number;
  /** Caps the device itself offers (supported + allowed locally); updated by grants-changed events. */
  deviceCaps: string[];
  /** deviceCaps filtered by the grants mirror and any narrowing not yet confirmed by the device. */
  caps: string[];
  lastHeartbeatAt: number;
  cpu?: number;
  userActive?: boolean;
  path: NonNullable<DeviceInfo["path"]>;
  closed: boolean;
}

/** A terminal or forward stream once the device opened its Data call. */
export interface DuplexWriter {
  write(data: Buffer, meta?: string, eof?: boolean): void;
  end(): void;
}

interface StreamState {
  streamId: string;
  callId: string;
  kind: "file" | "terminal" | "forward";
  direction: "upload" | "download" | "duplex";
  status: "open" | "complete" | "failed";
  tmpPath?: string;
  error?: string;
  /** terminal / forward: called with the device's frames. */
  onOpen?: (writer: DuplexWriter) => void;
  onFrame?: (chunk: Chunk) => void;
  onClose?: (error?: string) => void;
}

interface Lease {
  resource: string;
  leaseId: string;
  gen: number;
  callId: string;
  cap: string;
}

/** Live output of exec.stream / terminal.open (2.5 终端流). */
export interface TerminalHandle {
  write(data: Buffer | string): void;
  resize(cols: number, rows: number): void;
  signal(name: "INT" | "TERM" | "KILL" | "HUP"): void;
  closeInput(): void;
}

export interface InvokeOptions {
  operationId?: string;
  timeoutMs?: number;
  threadId?: string;
  botId?: string;
  initiator?: "user" | "agent" | "bot";
  /** Absolute dir to store produced files in (the caller's project). Default ~/Documents/PAC/设备/<device>/ */
  saveDir?: string;
  /** For file.write / sync.push: absolute path of the cloud-side file to send to the device. */
  sendFile?: string;
  /** Need words of the job (pac run --need gpu): `gpu` makes exec take the device's gpu lease. */
  needs?: string[];
  /** Keep the produced file where it lands (artifactPath is a temp file the caller owns). */
  rawArtifact?: boolean;
  /** exec.stream / terminal.open: live output and an input handle. Without it output is collected into result.output. */
  terminal?: {
    onOutput(fd: 1 | 2, data: Buffer): void;
    onReady?(handle: TerminalHandle): void;
    /** Keep stdin open (interactive). Default: closed right away. */
    interactive?: boolean;
  };
}

interface PendingCall {
  callId: string;
  deviceId: string;
  deviceName: string;
  cap: string;
  args: Record<string, unknown>;
  source: Source;
  deadline: number;
  options: InvokeOptions;
  jobKey?: string;
  taskActive?: () => boolean;
  sent?: boolean;
  lease?: Lease;
  queuedReason?: string;
  streams: Map<string, StreamState>;
  deviceResult?: Result;
  sendFile?: { path: string; size: number; sha256: string };
  releaseDispatch?: () => void;
  resumeTimer?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  leaseTimer?: ReturnType<typeof setTimeout>;
  since: number;
  /** Output collected when no terminal handler was given (exec.stream through a tool). */
  collected?: { fd: 1 | 2; data: Buffer }[];
  exitCode?: number;
  done: boolean;
  resolve: (result: DeviceCallResult) => void;
}

interface ForwardState {
  callId: string;
  deviceId: string;
  deviceName: string;
  port: number;
  server: NodeNet.Server;
  localPort: number;
  sockets: Set<NodeNet.Socket>;
  since: string;
  threadId?: string;
  botId?: string;
}

export interface NodeServiceOptions {
  /** ACO-owned identity. Never take a task ID from tool arguments or the wire. */
  taskForThread?: (id: string) => { taskId: string; active: () => boolean } | undefined;
  onOnline?: (deviceId: string, sessionId: string) => void;
  dataDir: string;
  homeDir: string;
  log: PacLogger;
  /** gRPC port; 0 picks a free one (tests). */
  port: number;
  host?: string;
  heartbeatSec?: number;
  /** Files module hook: record where a stored file came from. */
  recordSource?: (path: string, source: FileSource) => unknown;
  /** Session title for a thread, so artifact sources read "设备名 · 会话标题". */
  threadTitle?: (threadId: string) => Promise<string | undefined>;
  /** Lease time-to-live across a disconnect, seconds (default 30). */
  leaseTtlSec?: number;
}

export class NodeService {
  private readonly operations: DeviceOperations;
  readonly store: DeviceStore;
  readonly jobs: DeviceJobs;
  private nextPrune = 0;
  private server: grpc.Server | undefined;
  private boundPort = 0;
  private readonly sessions = new Map<string, Session>();
  private readonly calls = new Map<string, PendingCall>();
  private readonly streams = new Map<string, StreamState>();
  private readonly leases = new Map<string, Lease[]>();
  private readonly leaseQueues = new Map<string, Array<{ call: PendingCall; grant: () => void }>>();
  private readonly leaseGen = new Map<string, number>();
  private readonly forwards = new Map<string, ForwardState>();
  private readonly grantsWaiters = new Map<string, (outcome: DeviceGrantsOutcome) => void>();
  /** Requests the device applied as grants version N, kept until that Grants message is here. */
  private readonly ackedRequests = new Map<string, { deviceId: string; version: number }>();
  private monitor: ReturnType<typeof setInterval> | undefined;
  private readonly heartbeatSec: number;
  private readonly leaseTtlSec: number;
  private readonly tmpDir: string;

  private readonly options: NodeServiceOptions;

  constructor(options: NodeServiceOptions) {
    this.options = options;
    this.store = new DeviceStore(NodePath.join(options.dataDir, "devices.sqlite"));
    this.operations = new DeviceOperations(this.store.db);
    this.jobs = new DeviceJobs(this.store.db, this.operations, options.dataDir);
    this.heartbeatSec = options.heartbeatSec ?? DEFAULT_HEARTBEAT_SEC;
    this.leaseTtlSec = options.leaseTtlSec ?? DEFAULT_LEASE_TTL_SEC;
    this.tmpDir = NodePath.join(options.dataDir, "tmp", "device-streams");
  }

  get port(): number {
    return this.boundPort || this.options.port;
  }

  async start(): Promise<number> {
    const { service } = loadNodeChannelProto();
    const server = new grpc.Server();
    server.addService(service, {
      Control: (call: ControlCall) => this.handleControl(call),
      Data: (call: DataCall) => this.handleData(call),
    });
    const host = this.options.host ?? "127.0.0.1";
    this.boundPort = await new Promise<number>((resolve, reject) =>
      server.bindAsync(
        `${host}:${this.options.port}`,
        grpc.ServerCredentials.createInsecure(),
        (error, port) => (error ? reject(error) : resolve(port)),
      ),
    );
    this.server = server;
    for (const job of this.jobs.recover()) this.resumeJob(job);
    const interval = Math.max(250, (this.heartbeatSec * 1000) / 2);
    this.monitor = setInterval(() => this.checkHeartbeats(), interval);
    this.monitor.unref?.();
    this.options.log.info("pac.nodes: device channel listening", { host, port: this.boundPort });
    return this.boundPort;
  }

  async stop(): Promise<void> {
    if (this.monitor) clearInterval(this.monitor);
    this.leaseQueues.clear();
    for (const fw of this.forwards.values()) this.closeForward(fw.callId, "shutdown");
    for (const call of this.calls.values()) {
      this.finish(call, { status: "error", errorCode: "shutdown", errorMessage: "运行时正在关闭" });
    }
    for (const session of this.sessions.values())
      this.closeCall(session, grpc.status.UNAVAILABLE, "shutdown");
    this.sessions.clear();
    if (this.server) {
      const server = this.server;
      this.server = undefined;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          server.forceShutdown();
          resolve();
        }, 2000);
        server.tryShutdown(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    this.store.close();
  }

  register(input: DeviceRegister & { deviceId?: string }): DeviceRegistered {
    if (!input || typeof input.name !== "string" || !input.name.trim())
      throw new NodeError("invalid", "name is required");
    if (typeof input.os !== "string" || !input.os) throw new NodeError("invalid", "os is required");
    let sshKey: string;
    try {
      sshKey = normalizeSshPublicKey(String(input.sshPublicKey ?? ""));
    } catch (error) {
      throw new NodeError("invalid", (error as Error).message);
    }
    const signing = Buffer.from(String(input.signingPublicKey ?? ""), "base64");
    if (signing.length !== 32)
      throw new NodeError("invalid", "signingPublicKey must be a base64 raw 32-byte Ed25519 key");
    const signingB64 = signing.toString("base64");
    const existing = this.store.findBySigningKey(signingB64);
    if (existing && input.deviceId && existing.deviceId !== input.deviceId) {
      throw new NodeError("conflict", "this signing key is registered to another device");
    }
    const deviceId =
      existing?.deviceId ??
      (input.deviceId && /^[A-Za-z0-9._:-]{1,128}$/.test(input.deviceId)
        ? input.deviceId
        : `dev_${NodeCrypto.randomUUID()}`);
    if (!existing && this.store.get(deviceId))
      throw new NodeError("conflict", "Remove the device before changing its signing key.");
    // Key first: if this throws nothing was recorded.
    addDeviceKey(this.options.homeDir, deviceId, sshKey, this.port);
    this.store.upsert({
      deviceId,
      name: input.name.trim(),
      os: input.os,
      sshPublicKey: sshKey,
      signingPublicKey: signingB64,
    });
    this.options.log.info("pac.nodes: device registered", { deviceId, name: input.name });
    return { deviceId, channel: { host: "127.0.0.1", port: this.port } };
  }

  remove(deviceId: string): boolean {
    const record = this.store.get(deviceId);
    removeDeviceKey(this.options.homeDir, deviceId);
    const session = this.sessions.get(deviceId);
    if (session) {
      this.sessions.delete(deviceId);
      this.closeCall(session, grpc.status.PERMISSION_DENIED, "device removed");
    }
    for (const call of this.calls.values()) {
      if (call.deviceId === deviceId) {
        this.finish(call, {
          status: "cancelled",
          errorCode: "device_removed",
          errorMessage: "设备已移除",
        });
      }
    }
    for (const key of this.leaseQueues.keys())
      if (key.startsWith(`${deviceId}|`)) this.leaseQueues.delete(key);
    for (const fw of this.forwards.values())
      if (fw.deviceId === deviceId) this.closeForward(fw.callId, "device removed");
    return this.store.delete(deviceId) || record !== undefined;
  }

  list(): DeviceDetail[] {
    return this.store.list().map((record) => this.info(record));
  }

  /** The grants mirror with narrowing requests the device has not confirmed yet applied on top. */
  private effectiveMirror(record: DeviceRecord): GrantsMirror | undefined {
    const mirror = parseGrants(record.grantsJson);
    const queued = this.store.queuedGrantsRequests(record.deviceId);
    if (queued.length === 0) return mirror;
    const narrowing = queued.flatMap((q) => q.ops.filter((op) => isNarrowingOp(op)));
    return applyOpsToMirror(mirror ?? {}, narrowing);
  }

  private deviceStatus(record: DeviceRecord, mirror: GrantsMirror | undefined): DeviceStatus {
    const session = this.sessions.get(record.deviceId);
    if (!session) return "offline";
    if (mirror?.paused) return "paused";
    const routing = mirrorRouting(mirror);
    const leased = [...this.calls.values()].some(
      (call) => call.deviceId === record.deviceId && (call.lease || call.queuedReason),
    );
    if (leased || (routing?.onlyWhenIdle && session.userActive)) return "busy";
    return "available";
  }

  operationReceipt(callId: string): Pick<DeviceJob, "state" | "status"> | undefined {
    const row = this.store.db
      .prepare("SELECT state,status FROM device_operation WHERE call_id=?")
      .get(callId);
    if (!row) return undefined;
    const state = (["queued", "sent", "uncertain", "finished"] as const).find(
      (s) => s === row.state,
    );
    if (!state) return undefined;
    const status = (["ok", "denied", "error", "cancelled", "timeout", "offline"] as const).find(
      (s) => s === row.status,
    );
    return { state, ...(status ? { status } : {}) };
  }

  activeCalls(deviceId?: string): DeviceActiveCall[] {
    return [...this.calls.values()]
      .filter((call) => !deviceId || call.deviceId === deviceId)
      .map((call) => ({
        callId: call.callId,
        cap: call.cap,
        since: new Date(call.since).toISOString(),
        ...(call.jobKey ? { durable: true } : {}),
        ...(call.options.threadId ? { threadId: call.options.threadId } : {}),
        ...(call.options.botId ? { botId: call.options.botId } : {}),
        ...(call.queuedReason ? { queuedReason: call.queuedReason } : {}),
        ...(call.lease ? { lease: { resource: call.lease.resource, gen: call.lease.gen } } : {}),
      }));
  }

  listForwards(deviceId?: string): DeviceForward[] {
    return Array.from(this.forwards.values())
      .filter((fw) => !deviceId || fw.deviceId === deviceId)
      .map((fw) => ({
        callId: fw.callId,
        deviceId: fw.deviceId,
        deviceName: fw.deviceName,
        port: fw.port,
        localPort: fw.localPort,
        since: fw.since,
        ...(fw.threadId ? { threadId: fw.threadId } : {}),
        ...(fw.botId ? { botId: fw.botId } : {}),
        connections: fw.sockets.size,
      }));
  }

  info(record: DeviceRecord): DeviceDetail {
    const session = this.sessions.get(record.deviceId);
    let grants: unknown;
    try {
      grants = record.grantsJson ? JSON.parse(record.grantsJson) : undefined;
    } catch {
      grants = record.grantsJson;
    }
    const mirror = this.effectiveMirror(record);
    const routing = mirrorRouting(mirror);
    const protocol = session?.protocol ?? record.protocol;
    return {
      status: this.deviceStatus(record, mirror),
      paused: mirror?.paused === true,
      ...(protocol
        ? { protocol, ...(protocol < PAC_PROTOCOL_VERSION ? { outdated: true } : {}) }
        : {}),
      active: this.activeCalls(record.deviceId),
      forwards: this.listForwards(record.deviceId),
      pendingConfirm: record.pendingConfirm,
      ...(routing ? { routing } : {}),
      toggles: mirrorToggles(mirror),
      deviceId: record.deviceId,
      name: record.name,
      os: record.os,
      online: session !== undefined,
      ...(record.lastSeen
        ? { lastSeen: session ? new Date().toISOString() : record.lastSeen }
        : {}),
      caps: session ? session.caps : record.lastCaps,
      ...(record.grantsVersion !== undefined ? { grantsVersion: record.grantsVersion } : {}),
      ...(grants !== undefined ? { grants } : {}),
      ...(record.roleNote ? { roleNote: record.roleNote } : {}),
      ...(session
        ? {
            load: {
              ...(session.cpu !== undefined ? { cpu: session.cpu } : {}),
              ...(session.userActive !== undefined ? { userActive: session.userActive } : {}),
            },
          }
        : {}),
      path: session ? session.path : "unknown",
    };
  }

  resolveDevice(idOrName: string): DeviceRecord | undefined {
    return this.store.resolve(idOrName);
  }

  isOnline(deviceId: string): boolean {
    return this.sessions.has(deviceId);
  }

  /** 2.11: pick devices for a job (hard filters, then ranking). */
  select(need: string[], options: { named?: string; dataDevice?: string } = {}): DeviceSelection {
    const devices: CatalogDevice[] = this.store.list().map((record) => {
      const session = this.sessions.get(record.deviceId);
      const mirror = this.effectiveMirror(record);
      const calls = [...this.calls.values()].filter((c) => c.deviceId === record.deviceId);
      const routing = mirrorRouting(mirror);
      return {
        deviceId: record.deviceId,
        name: record.name,
        online: session !== undefined,
        caps: session ? session.caps : [],
        status: this.deviceStatus(record, mirror),
        ...(routing ? { routing } : {}),
        ...(session?.userActive !== undefined ? { userActive: session.userActive } : {}),
        ...(session?.cpu !== undefined ? { cpu: session.cpu } : {}),
        path: session?.path ?? "unknown",
        activeCalls: calls.filter((c) => !c.queuedReason).length,
        queued: calls.filter((c) => c.queuedReason).length,
      };
    });
    return selectDevices(devices, need, options);
  }

  enqueueJob(deviceId: string, input: unknown) {
    const record = this.store.get(deviceId);
    if (!record) throw new NodeError("not_found", "Unknown device ID");
    const caps = this.cloudCaps(record, record.lastCaps);
    const result = this.jobs.submit(deviceId, record.signingPublicKey, input, (cap) =>
      caps.includes(cap),
    );
    if (result.created) this.resumeJob(result.job);
    return { created: result.created, job: this.jobs.metadata(result.job.callId) };
  }

  private resumeJob(job: DeviceJob) {
    const record = this.store.get(job.deviceId);
    const deadline = Date.parse(job.expiresAt);
    if (deadline <= Date.now()) {
      this.jobs.finish(job.callId, { status: "timeout" }, false);
      return;
    }
    if (!record || !this.cloudCaps(record, record.lastCaps).includes(job.cap)) {
      this.jobs.finish(job.callId, { status: "denied" }, false);
      return;
    }
    let args: Record<string, unknown>;
    try {
      args = this.jobs.readRequest(job, record.signingPublicKey);
    } catch {
      this.options.log.warn("pac.nodes: queued request unavailable", { callId: job.callId });
      this.jobs.finish(job.callId, { status: "error" }, false);
      return;
    }
    this.scheduleCall({
      callId: job.callId,
      deviceId: job.deviceId,
      deviceName: record.name,
      jobKey: record.signingPublicKey,
      cap: job.cap,
      args,
      deadline,
      source: { initiator: "user", threadId: "", botId: "" },
      options: {},
      streams: new Map(),
      since: Date.parse(job.createdAt),
      done: false,
      resolve: () => {},
    });
  }

  async invoke(
    target: string,
    cap: string,
    args: Record<string, unknown>,
    options: InvokeOptions = {},
  ): Promise<DeviceCallResult> {
    const record = this.store.resolve(target);
    if (!record) throw new NodeError("not_found", NodeError.text`没有叫「${target}」的协同设备`);
    let callId: string = NodeCrypto.randomUUID();
    if (
      options.operationId !== undefined &&
      (typeof options.operationId !== "string" ||
        !/^[A-Za-z0-9_.:-]{1,128}$/.test(options.operationId))
    )
      throw new NodeError("invalid", "invalid operationId");
    const source: Source = {
      threadId: options.threadId ?? "",
      botId: options.botId ?? "",
      initiator: options.initiator ?? (options.botId ? "bot" : options.threadId ? "agent" : "user"),
    };
    const session = this.sessions.get(record.deviceId);
    const knownCaps = session ? session.caps : this.cloudCaps(record, record.lastCaps);
    if ((session || record.lastCaps.length > 0) && !knownCaps.includes(cap)) {
      const denied: DeviceCallResult = {
        callId,
        status: "denied",
        errorCode: "not_offered",
        errorMessage: parseGrants(record.grantsJson)?.paused
          ? `设备「${record.name}」暂停借出`
          : `设备「${record.name}」没有借出 ${cap}`,
      };
      this.store.recordUsage({
        deviceId: record.deviceId,
        cap,
        callId,
        status: "denied",
        threadId: options.threadId,
        botId: options.botId,
      });
      return denied;
    }
    let sendFile: PendingCall["sendFile"];
    if (DOWNLOAD_CAPS.has(cap)) {
      if (!options.sendFile)
        throw new NodeError("invalid", NodeError.text`${cap} needs a source file`);
      const data = NodeFS.readFileSync(options.sendFile);
      sendFile = {
        path: options.sendFile,
        size: data.length,
        sha256: NodeCrypto.createHash("sha256").update(data).digest("hex"),
      };
    }
    const task = options.threadId ? this.options.taskForThread?.(options.threadId) : undefined;
    if (options.operationId) {
      const operation = this.operations.begin(
        task ? { initiator: source.initiator, botId: source.botId, taskId: task.taskId } : source,
        options.operationId,
        {
          deviceId: record.deviceId,
          cap,
          args,
          sha256: sendFile?.sha256,
          saveDir: options.saveDir,
          needs: options.needs,
        },
        callId,
        (id) => this.calls.has(id),
      );
      if ("conflict" in operation)
        throw new NodeError("conflict", "operationId already used for different inputs");
      if ("receipt" in operation) return operation.receipt;
      callId = operation.callId;
    }
    const timeoutMs = Math.max(1, options.timeoutMs ?? 60_000);
    return new Promise<DeviceCallResult>((resolve) => {
      const call: PendingCall = {
        callId,
        deviceId: record.deviceId,
        deviceName: record.name,
        cap,
        args,
        source,
        deadline: Date.now() + timeoutMs,
        ...(task ? { taskActive: task.active } : {}),
        options,
        streams: new Map(),
        since: Date.now(),
        done: false,
        resolve,
        ...(sendFile ? { sendFile } : {}),
      };
      this.scheduleCall(call);
    });
  }

  private scheduleCall(call: PendingCall) {
    this.calls.set(call.callId, call);
    call.timer = setTimeout(() => this.onDeadline(call), Math.max(1, call.deadline - Date.now()));
    const resource = leaseResource(call.cap, call.options.needs);
    if (resource) this.acquireLease(call, resource, () => this.dispatchIfOnline(call));
    else this.dispatchIfOnline(call);
  }

  cancel(callId: string, reason = "cancelled", errorCode?: string): boolean {
    const call = this.calls.get(callId);
    if (!call) return this.closeForward(callId, reason);
    const session = this.sessions.get(call.deviceId);
    if (session) this.send(session, { cancel: { callId, reason } });
    this.finish(call, {
      status: "cancelled",
      errorMessage: reason,
      ...(errorCode ? { errorCode } : {}),
    });
    return true;
  }

  /** Caps as seen from the cloud: the device's last list filtered by the effective mirror. */
  private cloudCaps(record: DeviceRecord, deviceCaps: string[], protocol?: number): string[] {
    const mirror = this.effectiveMirror(record);
    return offeredCaps(
      deviceCaps,
      mirror ? JSON.stringify(mirror) : record.grantsJson,
      protocol ?? record.protocol ?? PAC_PROTOCOL_VERSION,
    ).caps;
  }

  /**
   * Recomputes a device's offered caps and ends everything that is no longer
   * allowed (2.14「你撤销授权」: running calls cancelled, leases void, forwards closed).
   */
  private applyCaps(deviceId: string, why: string) {
    const record = this.store.get(deviceId);
    if (!record) return;
    const session = this.sessions.get(deviceId);
    const caps = session
      ? this.cloudCaps(record, session.deviceCaps, session.protocol)
      : this.cloudCaps(record, record.lastCaps);
    if (session) session.caps = caps;
    for (const call of this.calls.values()) {
      if (call.deviceId !== deviceId || caps.includes(call.cap)) continue;
      this.cancel(call.callId, `${why}：${call.cap} 已不再借出`, "revoked");
    }
    const grants = this.effectiveMirror(record);
    for (const fw of this.forwards.values()) {
      if (
        fw.deviceId === deviceId &&
        (!caps.includes("forward.open") || !mirrorAllowsPort(grants, fw.port))
      )
        this.closeForward(fw.callId, why);
    }
  }

  /** Calls still waiting (for tests and diagnostics). */
  pendingCalls(): { callId: string; deviceId: string; cap: string; queuedReason?: string }[] {
    return [...this.calls.values()].map((call) => ({
      callId: call.callId,
      deviceId: call.deviceId,
      cap: call.cap,
      ...(call.queuedReason ? { queuedReason: call.queuedReason } : {}),
    }));
  }

  private onDeadline(call: PendingCall) {
    if (call.done) return;
    const session = this.sessions.get(call.deviceId);
    if (call.queuedReason && !call.lease) {
      this.finish(call, {
        status: "timeout",
        errorCode: "lease_busy",
        errorMessage: call.queuedReason,
      });
      return;
    }
    if (!session) {
      this.finish(call, {
        status: "offline",
        errorCode: "device_offline",
        errorMessage: `设备「${call.deviceName}」不在线，等到截止时间仍未连上`,
      });
      return;
    }
    this.send(session, { cancel: { callId: call.callId, reason: "deadline exceeded" } });
    this.finish(call, {
      status: "timeout",
      errorCode: "deadline_exceeded",
      errorMessage: "设备没有在截止时间内返回结果",
    });
  }

  /** How many leases of a resource a device hands out at once (grants.gpu.exclusive, default 1). */
  private leaseCapacity(deviceId: string, resource: string): number {
    if (resource !== "gpu") return 1;
    const mirror = parseGrants(this.store.get(deviceId)?.grantsJson);
    const n = (mirror?.grants?.gpu as { exclusive?: unknown } | undefined)?.exclusive;
    return typeof n === "number" && n >= 1 ? Math.floor(n) : 1;
  }

  /** Why a lease can't be granted right now, or undefined. */
  private leaseBlocked(deviceId: string, resource: string, key: string): string | undefined {
    const holders = this.leases.get(key) ?? [];
    if (holders.length >= this.leaseCapacity(deviceId, resource)) {
      const holder = holders[0]!;
      return `设备的 ${resource} 正被另一个调用（${holder.cap}，${holder.callId}）占用`;
    }
    const session = this.sessions.get(deviceId);
    const routing = mirrorRouting(parseGrants(this.store.get(deviceId)?.grantsJson));
    if (routing?.onlyWhenIdle && session?.userActive)
      return "这台设备设了「只在我不用这台电脑时」，现在有人在用";
    return undefined;
  }

  private acquireLease(call: PendingCall, resource: string, onGranted: () => void) {
    const key = `${call.deviceId}|${resource}`;
    const grant = () => {
      const gen = (this.leaseGen.get(key) ?? 0) + 1;
      this.leaseGen.set(key, gen);
      const lease: Lease = {
        resource,
        leaseId: NodeCrypto.randomUUID(),
        gen,
        callId: call.callId,
        cap: call.cap,
      };
      this.leases.set(key, [...(this.leases.get(key) ?? []), lease]);
      call.lease = lease;
      delete call.queuedReason;
      onGranted();
    };
    const blocked = this.leaseBlocked(call.deviceId, resource, key);
    if (!blocked) {
      grant();
      return;
    }
    const queue = this.leaseQueues.get(key) ?? [];
    queue.push({ call, grant });
    this.leaseQueues.set(key, queue);
    call.queuedReason = `设备「${call.deviceName}」：${blocked}，排在第 ${queue.length} 位`;
    this.options.log.info("pac.nodes: call queued for lease", {
      callId: call.callId,
      reason: call.queuedReason,
    });
  }

  /** Grants queued leases that can go now (after a release, or when the user stops using the device). */
  private pumpLeases(deviceId: string) {
    for (const [key, queue] of this.leaseQueues) {
      if (!key.startsWith(`${deviceId}|`)) continue;
      const resource = key.slice(deviceId.length + 1);
      while (queue.length > 0 && !this.leaseBlocked(deviceId, resource, key)) {
        const next = queue.shift()!;
        if (!next.call.done) next.grant();
      }
      if (queue.length === 0) this.leaseQueues.delete(key);
    }
  }

  private releaseLease(call: PendingCall) {
    const resource = leaseResource(call.cap, call.options.needs);
    const key = `${call.deviceId}|${resource ?? ""}`;
    const queue = this.leaseQueues.get(key);
    if (queue) {
      const index = queue.findIndex((entry) => entry.call === call);
      if (index >= 0) queue.splice(index, 1);
      if (queue.length === 0) this.leaseQueues.delete(key);
    }
    if (call.leaseTimer) clearTimeout(call.leaseTimer);
    if (!call.lease) return;
    const holders = (this.leases.get(key) ?? []).filter((l) => l.leaseId !== call.lease!.leaseId);
    if (holders.length > 0) this.leases.set(key, holders);
    else this.leases.delete(key);
    this.pumpLeases(call.deviceId);
  }

  private dispatchIfOnline(call: PendingCall) {
    const session = this.sessions.get(call.deviceId);
    if (session) this.dispatch(call, session);
  }

  /** Sends (or re-sends, with the same callId) the Invoke and any data stream it needs. */
  private dispatch(call: PendingCall, session: Session) {
    if (call.done) return;
    // A reconnected device may have lost the result cache even for the same call ID.
    if (call.sent && (call.jobKey || call.options.operationId)) {
      this.finish(call, { status: "error", errorCode: "result_lost" });
      return;
    }
    if (dispatchPaused(this.options.dataDir)) {
      call.resumeTimer ??= setTimeout(() => {
        delete call.resumeTimer;
        this.dispatchIfOnline(call);
      }, 1000).unref();
      return;
    }
    clearTimeout(call.resumeTimer);
    delete call.resumeTimer;
    if (call.jobKey) {
      if (call.deadline <= Date.now()) {
        this.finish(call, { status: "timeout", errorCode: "deadline_exceeded" });
        return;
      }
      if (this.store.get(call.deviceId)?.signingPublicKey !== call.jobKey) {
        this.finish(call, { status: "denied", errorCode: "identity_changed" });
        return;
      }
    }
    if (call.taskActive) {
      let active = false;
      try {
        active = call.taskActive();
      } catch {
        /* A lost owner cannot authorize deferred work. */
      }
      if (!active) {
        this.finish(
          call,
          call.sent
            ? { status: "error", errorCode: "result_lost" }
            : { status: "denied", errorCode: "task_inactive" },
        );
        return;
      }
    }
    const resource = leaseResource(call.cap, call.options.needs);
    if (resource && !call.lease) return; // still queued
    if (call.leaseTimer) clearTimeout(call.leaseTimer);
    delete call.leaseTimer;
    const args: Record<string, unknown> = { ...call.args };
    if (call.sendFile)
      Object.assign(args, { size: call.sendFile.size, sha256: call.sendFile.sha256 });
    if (!session.caps.includes(call.cap)) {
      this.finish(call, {
        status: "denied",
        errorCode: "not_offered",
        errorMessage: "设备未借出此能力",
      });
      return;
    }
    if (call.options.operationId || call.jobKey) {
      try {
        const claimed = this.operations.dispatch(call.callId);
        if (!claimed) {
          this.finish(call, { status: "error", errorCode: "operation_unavailable" }, false);
          return;
        }
      } catch {
        this.finish(call, { status: "error", errorCode: "operation_unavailable" });
        return;
      }
    }
    call.releaseDispatch ??= trackDispatch(this.options.dataDir, "device");
    call.sent = true;
    this.send(session, {
      invoke: {
        callId: call.callId,
        cap: call.cap,
        argsJson: JSON.stringify(args),
        leaseId: call.lease?.leaseId ?? "",
        leaseGen: call.lease?.gen ?? 0,
        deadlineUnixMs: call.deadline,
        source: call.source,
        leaseTtlSec: call.lease ? this.leaseTtlSec : 0,
      },
    });
    if (TERMINAL_CAPS.has(call.cap)) {
      this.openTerminalStream(call, session);
      return;
    }
    const direction = UPLOAD_CAPS.has(call.cap) ? "upload" : call.sendFile ? "download" : undefined;
    if (!direction) return;
    const complete = [...call.streams.values()].some(
      (stream) => stream.status === "complete" && stream.direction === direction,
    );
    if (complete) return;
    // A stream opened on an earlier connection is superseded.
    for (const stream of call.streams.values()) {
      if (stream.status === "open") this.dropStream(stream, "superseded");
    }
    const streamId = NodeCrypto.randomUUID();
    const stream: StreamState = {
      streamId,
      callId: call.callId,
      kind: "file",
      direction,
      status: "open",
    };
    call.streams.set(streamId, stream);
    this.streams.set(streamId, stream);
    const params =
      direction === "upload"
        ? { direction }
        : { direction, size: call.sendFile?.size ?? 0, sha256: call.sendFile?.sha256 ?? "" };
    this.send(session, {
      openStream: {
        callId: call.callId,
        streamId,
        kind: "file",
        paramsJson: JSON.stringify(params),
      },
    });
  }

  private dropStream(stream: StreamState, reason: string) {
    stream.status = "failed";
    stream.error = reason;
    if (stream.tmpPath) NodeFS.rmSync(stream.tmpPath, { force: true });
    this.streams.delete(stream.streamId);
  }

  private handleResult(session: Session, result: Result) {
    const call = this.calls.get(result.callId);
    if (!call || call.done || call.deviceId !== session.deviceId) return;
    const status =
      (["ok", "denied", "error", "cancelled"] as const).find((s) => s === result.status) ?? "error";
    if (status !== "ok") {
      this.finish(call, {
        status,
        ...(result.resultJson ? { result: parseJson(result.resultJson) } : {}),
        ...(result.errorCode ? { errorCode: result.errorCode } : {}),
        ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
      });
      return;
    }
    call.deviceResult = result;
    this.tryComplete(call);
  }

  /** An ok Result completes once every upload stream it names (or the one we opened) is verified. */
  private tryComplete(call: PendingCall) {
    const result = call.deviceResult;
    if (!result || call.done) return;
    const named = result.streamIds
      .map((id) => call.streams.get(id))
      .filter((s): s is StreamState => s !== undefined);
    const uploads = (named.length > 0 ? named : [...call.streams.values()]).filter(
      (s) => s.direction === "upload",
    );
    const failed = uploads.find((s) => s.status === "failed" && s.error !== "superseded");
    if (failed && !uploads.some((s) => s.status === "complete")) {
      this.finish(call, {
        status: "error",
        errorCode: "stream_failed",
        errorMessage: failed.error ?? "data stream failed",
      });
      return;
    }
    const completeUpload = uploads.find((s) => s.status === "complete");
    // The device names the stream(s) it uploaded in this attempt; none => an inline-only result.
    const needsUpload = result.streamIds.length > 0;
    if (needsUpload && !completeUpload) return; // wait for the data stream
    const parsed = result.resultJson ? parseJson(result.resultJson) : undefined;
    let artifactPath: string | undefined;
    if (completeUpload?.tmpPath) {
      try {
        artifactPath = this.storeArtifact(call, completeUpload.tmpPath, parsed);
      } catch (error) {
        this.finish(call, {
          status: "error",
          errorCode: "store_failed",
          errorMessage: (error as Error).message,
        });
        return;
      }
    }
    let finalResult = parsed;
    if (call.collected && finalResult && typeof finalResult === "object") {
      const text = (fd: 1 | 2) =>
        Buffer.concat(call.collected!.filter((c) => c.fd === fd).map((c) => c.data))
          .toString("utf8")
          .slice(-64 * 1024);
      finalResult = { ...(finalResult as object), stdout: text(1), stderr: text(2) };
    }
    this.finish(call, {
      status: "ok",
      ...(finalResult !== undefined ? { result: finalResult } : {}),
      ...(artifactPath ? { artifactPath } : {}),
    });
  }

  private storeArtifact(call: PendingCall, tmpPath: string, parsed: unknown): string {
    if (call.options.rawArtifact) {
      const rawDir = NodePath.join(this.tmpDir, "..", "device-raw");
      NodeFS.mkdirSync(rawDir, { recursive: true });
      const target = NodePath.join(rawDir, `${call.callId}.bin`);
      NodeFS.renameSync(tmpPath, target);
      return target;
    }
    const dir =
      call.options.saveDir ??
      NodePath.join(this.options.homeDir, "Documents", "PAC", "设备", safeName(call.deviceName));
    NodeFS.mkdirSync(dir, { recursive: true });
    const fromResult =
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { name?: unknown }).name === "string"
        ? (parsed as { name: string }).name
        : undefined;
    const fromArgs =
      typeof call.args.path === "string"
        ? NodePath.basename(call.args.path.replaceAll("\\", "/"))
        : undefined;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const base = safeName(fromResult || fromArgs || `${call.cap.replace(/\W+/g, "-")}-${stamp}`);
    const target = uniquePath(NodePath.join(dir, base));
    try {
      NodeFS.renameSync(tmpPath, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      NodeFS.copyFileSync(tmpPath, target);
      NodeFS.rmSync(tmpPath, { force: true });
    }
    this.recordDeviceSource(target, call.deviceId, call.deviceName, call.options);
    return target;
  }

  /** Source of a file a device produced: "设备名 · 会话标题" (2.9 归档, 验收「相机单拍」). */
  recordDeviceSource(
    target: string,
    deviceId: string,
    deviceName: string,
    options: { threadId?: string; botId?: string },
  ) {
    const label = async () => {
      if (!options.threadId) return deviceName;
      const title = await this.options.threadTitle?.(options.threadId).catch(() => undefined);
      return `${deviceName} · ${title || `会话 ${options.threadId.slice(0, 8)}`}`;
    };
    void label()
      .then((text) =>
        this.options.recordSource?.(target, {
          kind: "device",
          label: text,
          deviceId,
          ...(options.threadId ? { threadId: options.threadId } : {}),
          ...(options.botId ? { botId: options.botId } : {}),
          at: new Date().toISOString(),
        }),
      )
      .catch((error: unknown) =>
        this.options.log.warn("pac.nodes: recordSource failed", { error: String(error) }),
      );
  }

  private finish(
    call: PendingCall,
    outcome: Omit<DeviceCallResult, "callId">,
    persistReceipt = true,
  ) {
    if (call.done) return;
    call.done = true;
    clearTimeout(call.resumeTimer);
    call.releaseDispatch?.();
    if (call.timer) clearTimeout(call.timer);
    this.calls.delete(call.callId);
    for (const stream of call.streams.values()) {
      // A stored artifact was already moved away; anything left is a partial or unused upload.
      if (stream.tmpPath) NodeFS.rmSync(stream.tmpPath, { force: true });
      stream.onClose?.("call finished");
      this.streams.delete(stream.streamId);
    }
    this.releaseLease(call);
    if (call.jobKey && !call.sent && outcome.errorCode === "shutdown") return;
    try {
      this.store.recordUsage({
        deviceId: call.deviceId,
        cap: call.cap,
        callId: call.callId,
        status: outcome.status,
        threadId: call.options.threadId,
        botId: call.options.botId,
      });
    } catch {
      // the device may have been deleted meanwhile; usage is best effort
    }
    if (persistReceipt && (call.options.operationId || call.jobKey)) {
      try {
        if (call.jobKey) this.jobs.finish(call.callId, outcome, !!call.sent);
        else this.operations.finish(call.callId, outcome);
      } catch {
        this.options.log.warn("pac.nodes: acknowledgement could not be saved", {
          callId: call.callId,
        });
      }
    }
    call.resolve({ callId: call.callId, ...outcome });
  }

  private send(session: Session, message: CloudMsgOut) {
    if (session.closed) return;
    try {
      session.call.write(message);
    } catch (error) {
      this.options.log.warn("pac.nodes: write failed", {
        deviceId: session.deviceId,
        error: String(error),
      });
    }
  }

  private closeCall(
    session: { call: { emit(event: "error", error: Error): boolean }; closed: boolean },
    code: grpc.status,
    details: string,
  ) {
    if (session.closed) return;
    session.closed = true;
    try {
      session.call.emit("error", Object.assign(new Error(details), { code, details }));
    } catch {
      // already ended
    }
  }

  private handleControl(call: ControlCall) {
    let state: "hello" | "proof" | "grants" | "ready" | "closed" = "hello";
    let hello: Hello | undefined;
    let record: DeviceRecord | undefined;
    let nonce: Buffer | undefined;
    let session: Session | undefined;
    const handle = { call, closed: false };
    const fail = (code: grpc.status, details: string) => {
      if (state === "closed") return;
      state = "closed";
      clearTimeout(handshakeTimer);
      this.options.log.warn("pac.nodes: control stream rejected", {
        details,
        deviceId: hello?.deviceId,
      });
      this.closeCall(handle, code, details);
    };
    const handshakeTimer = setTimeout(() => {
      if (state !== "ready") fail(grpc.status.DEADLINE_EXCEEDED, "handshake timeout");
    }, HANDSHAKE_TIMEOUT_MS);

    call.on("data", (message: NodeMsg) => {
      try {
        if (state === "closed") return;
        if (state === "hello") {
          if (message.msg !== "hello") return fail(grpc.status.INVALID_ARGUMENT, "expected Hello");
          hello = message.hello;
          // 2.14「版本不一致」：older pac-node is accepted and only gets the caps it knows.
          if (hello.protocol < PAC_MIN_DEVICE_PROTOCOL || hello.protocol > PAC_PROTOCOL_VERSION) {
            return fail(
              grpc.status.FAILED_PRECONDITION,
              `protocol_mismatch: runtime speaks ${PAC_MIN_DEVICE_PROTOCOL}-${PAC_PROTOCOL_VERSION}, device sent ${hello.protocol}`,
            );
          }
          record = this.store.get(hello.deviceId);
          if (!record) return fail(grpc.status.UNAUTHENTICATED, "unknown_device");
          nonce = NodeCrypto.randomBytes(32);
          state = "proof";
          call.write({ challenge: { nonce } });
          return;
        }
        if (state === "proof") {
          if (message.msg !== "proof" || !record || !hello || !nonce)
            return fail(grpc.status.INVALID_ARGUMENT, "expected Proof");
          if (
            !verifyProof(record.signingPublicKey, nonce, hello.deviceId, message.proof.signature)
          ) {
            return fail(grpc.status.UNAUTHENTICATED, "bad_proof");
          }
          state = "grants";
          return;
        }
        if (state === "grants") {
          if (message.msg !== "grants" || !record || !hello)
            return fail(grpc.status.INVALID_ARGUMENT, "expected Grants");
          if (this.store.get(record.deviceId)?.signingPublicKey !== record.signingPublicKey)
            return fail(grpc.status.UNAUTHENTICATED, "identity_changed");
          const offered = offeredCaps(hello.caps, message.grants.json, hello.protocol);
          this.store.setGrants(
            record.deviceId,
            message.grants.version,
            message.grants.json,
            offered.roleNote,
          );
          // The registered name is the user's choice; Hello.name is informational only.
          this.store.touch(record.deviceId, {
            os: hello.os,
            caps: hello.caps,
            protocol: hello.protocol,
          });
          const fresh = this.store.get(record.deviceId)!;
          session = {
            sessionId: NodeCrypto.randomUUID(),
            deviceId: record.deviceId,
            call,
            hello,
            protocol: hello.protocol,
            deviceCaps: [...hello.caps],
            caps: this.cloudCaps(fresh, hello.caps, hello.protocol),
            lastHeartbeatAt: Date.now(),
            path: "unknown",
            closed: false,
          };
          handle.closed = true; // from now on the session object owns closing
          const previous = this.sessions.get(record.deviceId);
          this.sessions.set(record.deviceId, session);
          if (previous)
            this.closeCall(previous, grpc.status.ABORTED, "replaced by a newer connection");
          state = "ready";
          clearTimeout(handshakeTimer);
          call.write({
            ready: {
              sessionId: session.sessionId,
              heartbeatSec: this.heartbeatSec,
              protocol: PAC_PROTOCOL_VERSION,
            },
          });
          this.options.log.info("pac.nodes: device online", {
            deviceId: record.deviceId,
            caps: session.caps,
            protocol: hello.protocol,
          });
          if (!previous) {
            try {
              this.options.onOnline?.(record.deviceId, session.sessionId);
            } catch {
              this.options.log.warn("pac.nodes: could not record device online event");
            }
          }
          // Grants requests made while the device was offline (narrowing already applied here).
          if (session.protocol >= 2) {
            for (const queued of this.store.queuedGrantsRequests(record.deviceId))
              this.sendGrantsRequest(
                session,
                queued.requestId,
                queued.ops,
                queued.requestedBy,
                queued.reason,
              );
          }
          // Re-send every call still waiting for this device, with the same callId.
          for (const pending of this.calls.values()) {
            if (pending.deviceId === record.deviceId && !pending.done)
              this.dispatch(pending, session);
          }
          this.reopenForwards(record.deviceId);
          return;
        }
        if (!session || session.closed) return;
        switch (message.msg) {
          case "heartbeat": {
            const hb = message.heartbeat;
            session.lastHeartbeatAt = Date.now();
            session.cpu = hb.cpu;
            const wasActive = session.userActive;
            session.userActive = hb.userActive;
            if (wasActive && !hb.userActive) this.pumpLeases(session.deviceId);
            session.path =
              hb.path === "direct" || hb.path === "relay" || hb.path === "gateway"
                ? hb.path
                : "unknown";
            this.send(session, { heartbeat: { seq: hb.seq } });
            return;
          }
          case "result":
            session.lastHeartbeatAt = Date.now();
            this.handleResult(session, message.result);
            return;
          case "grants": {
            const offered = offeredCaps(session.deviceCaps, message.grants.json, session.protocol);
            this.store.setGrants(
              session.deviceId,
              message.grants.version,
              message.grants.json,
              offered.roleNote,
            );
            for (const [requestId, acked] of this.ackedRequests) {
              if (acked.deviceId === session.deviceId && acked.version <= message.grants.version) {
                this.ackedRequests.delete(requestId);
                this.store.dropGrantsRequest(requestId);
              }
            }
            this.applyCaps(session.deviceId, "设备上的授权变了");
            return;
          }
          case "event":
            this.handleEvent(session, message.event.kind, message.event.json);
            return;
          default:
            return;
        }
      } catch (error) {
        this.options.log.error("pac.nodes: control message failed", { error: String(error) });
        fail(grpc.status.INTERNAL, "internal error");
      }
    });
    const onGone = () => {
      clearTimeout(handshakeTimer);
      if (session) this.onSessionGone(session);
      state = "closed";
    };
    call.on("end", () => {
      onGone();
      try {
        call.end();
      } catch {
        // ignore
      }
    });
    call.on("cancelled", onGone);
    call.on("error", onGone);
    call.on("close", onGone);
  }

  private onSessionGone(session: Session) {
    session.closed = true;
    if (this.sessions.get(session.deviceId) !== session) return;
    this.sessions.delete(session.deviceId);
    // 2.6 租约 / 2.14「设备中途离线」: a leased call survives a short drop; past the TTL it is
    // marked interrupted (the device stops it too) and never silently re-run elsewhere.
    for (const call of this.calls.values()) {
      if (call.deviceId !== session.deviceId || !call.lease || call.leaseTimer) continue;
      call.leaseTimer = setTimeout(() => {
        delete call.leaseTimer;
        if (this.sessions.has(call.deviceId) || call.done) return;
        this.finish(call, {
          status: "error",
          errorCode: "interrupted",
          errorMessage: `设备「${call.deviceName}」断线超过 ${this.leaseTtlSec} 秒，租约失效，调用已中断；可能已有副作用，不会自动换一台重跑`,
        });
      }, this.leaseTtlSec * 1000);
      call.leaseTimer.unref?.();
    }
    try {
      this.store.touch(session.deviceId);
    } catch {
      // removed
    }
    this.options.log.info("pac.nodes: device offline", { deviceId: session.deviceId });
  }

  private checkHeartbeats() {
    const limit = MISSED_HEARTBEATS * this.heartbeatSec * 1000;
    const now = Date.now();
    if (now >= this.nextPrune) {
      this.nextPrune = now + 60 * 60_000;
      try {
        this.jobs.prune();
      } catch {
        this.options.log.warn("pac.nodes: job retention cleanup failed");
      }
    }
    for (const session of this.sessions.values()) {
      if (now - session.lastHeartbeatAt > limit) {
        this.onSessionGone(session);
        session.closed = false; // allow the close below
        this.closeCall(session, grpc.status.UNAVAILABLE, "heartbeat_timeout");
      }
    }
  }

  private handleData(call: DataCall) {
    let stream: StreamState | undefined;
    let hash: NodeCrypto.Hash | undefined;
    let fd: number | undefined;
    let nextSeq = 0;
    let finished = false;
    const handle = { call, closed: false };
    const fail = (code: grpc.status, details: string) => {
      if (finished) return;
      finished = true;
      if (fd !== undefined) NodeFS.closeSync(fd);
      fd = undefined;
      if (stream && stream.status === "open" && stream.direction === "upload") {
        // Let the device retry the same stream id from the start.
        if (stream.tmpPath) NodeFS.rmSync(stream.tmpPath, { force: true });
        delete stream.tmpPath;
      }
      this.closeCall(handle, code, details);
    };

    call.on("data", (chunk: Chunk) => {
      if (finished) return;
      try {
        if (!stream) {
          const found = this.streams.get(chunk.streamId);
          if (!found || found.status !== "open")
            return fail(grpc.status.NOT_FOUND, "unknown stream");
          stream = found;
          if (stream.direction === "duplex") {
            const current = stream;
            let seq = 0;
            let ended = false;
            const writer: DuplexWriter = {
              write: (data, meta = "", eof = false) => {
                if (ended) return;
                try {
                  call.write({ streamId: current.streamId, seq: seq++, data, meta, eof });
                } catch {
                  // the device went away
                }
              },
              end: () => {
                if (ended) return;
                ended = true;
                finished = true;
                current.status = "complete";
                try {
                  call.end();
                } catch {
                  // already closed
                }
              },
            };
            call.on("error", () => {
              ended = true;
              current.onClose?.("stream error");
            });
            call.on("cancelled", () => {
              ended = true;
              current.onClose?.("stream cancelled");
            });
            call.on("end", () => {
              current.onClose?.();
              writer.end();
            });
            current.onOpen?.(writer);
            current.onFrame?.(chunk);
            return;
          }
          if (stream.direction === "download") {
            void this.sendDownload(stream, call).then(
              () => {
                finished = true;
              },
              (error: unknown) => fail(grpc.status.INTERNAL, String(error)),
            );
            return;
          }
          NodeFS.mkdirSync(this.tmpDir, { recursive: true });
          stream.tmpPath = NodePath.join(this.tmpDir, `${stream.streamId}.part`);
          fd = NodeFS.openSync(stream.tmpPath, "w", 0o600);
          hash = NodeCrypto.createHash("sha256");
        }
        if (stream.direction === "duplex") {
          stream.onFrame?.(chunk);
          return;
        }
        if (stream.direction === "download") return; // device only sends the opening chunk
        if (chunk.seq !== nextSeq)
          return fail(
            grpc.status.INVALID_ARGUMENT,
            `out of order chunk ${chunk.seq}, want ${nextSeq}`,
          );
        nextSeq++;
        if (chunk.data && chunk.data.length > 0 && fd !== undefined) {
          NodeFS.writeSync(fd, chunk.data);
          hash!.update(chunk.data);
        }
        if (chunk.eof) {
          if (fd !== undefined) NodeFS.closeSync(fd);
          fd = undefined;
          const digest = hash!.digest("hex");
          if (digest !== chunk.sha256.toLowerCase()) {
            stream.status = "failed";
            stream.error = "sha256 mismatch";
            if (stream.tmpPath) NodeFS.rmSync(stream.tmpPath, { force: true });
            finished = true;
            this.closeCall(handle, grpc.status.DATA_LOSS, "sha256 mismatch");
            const owner = this.calls.get(stream.callId);
            if (owner) this.tryComplete(owner);
            return;
          }
          stream.status = "complete";
          finished = true;
          call.write({ streamId: stream.streamId, seq: chunk.seq, eof: true, sha256: digest });
          call.end();
          const owner = this.calls.get(stream.callId);
          if (owner) this.tryComplete(owner);
        }
      } catch (error) {
        fail(grpc.status.INTERNAL, String(error));
      }
    });
    call.on("end", () => {
      if (!finished && stream?.direction !== "download" && stream?.direction !== "duplex")
        fail(grpc.status.CANCELLED, "stream ended before eof");
    });
    call.on("error", () => {
      if (fd !== undefined) NodeFS.closeSync(fd);
      fd = undefined;
    });
  }

  /** exec.stream / terminal.open: OpenStream{kind:"terminal"}; output goes to options.terminal (or is collected). */
  private openTerminalStream(call: PendingCall, session: Session) {
    for (const stream of call.streams.values()) {
      if (stream.status === "complete") return; // already ran to the end on an earlier connection
      if (stream.status === "open") this.dropStream(stream, "superseded");
    }
    const streamId = NodeCrypto.randomUUID();
    const term = call.options.terminal;
    if (!term) call.collected = [];
    let writer: DuplexWriter | undefined;
    const stream: StreamState = {
      streamId,
      callId: call.callId,
      kind: "terminal",
      direction: "duplex",
      status: "open",
      onOpen: (w) => {
        writer = w;
        const handle: TerminalHandle = {
          write: (data) => w.write(Buffer.from(data)),
          resize: (cols, rows) =>
            w.write(Buffer.alloc(0), JSON.stringify({ resize: [cols, rows] })),
          signal: (name) => w.write(Buffer.alloc(0), JSON.stringify({ signal: name })),
          closeInput: () => w.write(Buffer.alloc(0), "", true),
        };
        if (!term?.interactive) handle.closeInput();
        term?.onReady?.(handle);
      },
      onFrame: (chunk) => {
        let meta: { fd?: number; exit?: number; kind?: string } = {};
        try {
          meta = chunk.meta ? (JSON.parse(chunk.meta) as typeof meta) : {};
        } catch {
          meta = {};
        }
        if (meta.kind) return; // the device's opening chunk
        if (chunk.data && chunk.data.length > 0) {
          const fd: 1 | 2 = meta.fd === 2 ? 2 : 1;
          if (term) term.onOutput(fd, Buffer.from(chunk.data));
          else call.collected?.push({ fd, data: Buffer.from(chunk.data) });
        }
        if (typeof meta.exit === "number") call.exitCode = meta.exit;
        if (chunk.eof) writer?.end();
      },
    };
    call.streams.set(streamId, stream);
    this.streams.set(streamId, stream);
    this.send(session, {
      openStream: { callId: call.callId, streamId, kind: "terminal", paramsJson: "{}" },
    });
  }

  /**
   * Borrows a port of the device (2.10「本机服务」): forward.open on the device, then a
   * listener on 127.0.0.1 here. Every TCP connection becomes an OpenStream{kind:"forward"}
   * and the device dials its own loopback port.
   */
  async openForward(
    target: string | { readonly deviceId: string },
    port: number,
    options: InvokeOptions & { localPort?: number } = {},
  ): Promise<DeviceCallResult & { forward?: DeviceForward }> {
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new NodeError("invalid", "Invalid device port");
    if (
      options.localPort !== undefined &&
      (!Number.isInteger(options.localPort) || options.localPort < 0 || options.localPort > 65535)
    )
      throw new NodeError("invalid", "Invalid local port");
    // A device selected by ID must never fall through to a matching display name.
    const record =
      typeof target === "string" ? this.store.resolve(target) : this.store.get(target.deviceId);
    if (!record) throw new NodeError("not_found", "Device not found");
    if (!mirrorAllowsPort(this.effectiveMirror(record), port))
      throw new NodeError("conflict", "Device port is not approved");
    const result = await this.invoke(record.deviceId, "forward.open", { port }, options);
    if (result.status !== "ok") return result;
    const server = NodeNet.createServer();
    const fw: ForwardState = {
      callId: result.callId,
      deviceId: record.deviceId,
      deviceName: record.name,
      port,
      server,
      localPort: 0,
      sockets: new Set(),
      since: new Date().toISOString(),
      ...(options.threadId ? { threadId: options.threadId } : {}),
      ...(options.botId ? { botId: options.botId } : {}),
    };
    server.on("connection", (socket) => this.forwardConnection(fw, socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.localPort ?? 0, "127.0.0.1", () => resolve());
    });
    // Authentication, a grant change and the local listen callback can interleave.
    const current = this.store.get(record.deviceId);
    if (
      current?.signingPublicKey !== record.signingPublicKey ||
      !mirrorAllowsPort(this.effectiveMirror(current), port) ||
      !this.sessions.get(record.deviceId)?.caps.includes("forward.open")
    ) {
      server.close();
      throw new NodeError("conflict", "Device or approved port changed");
    }
    fw.localPort = (server.address() as NodeNet.AddressInfo).port;
    this.forwards.set(fw.callId, fw);
    this.options.log.info("pac.nodes: forward open", {
      deviceId: fw.deviceId,
      port,
      localPort: fw.localPort,
    });
    return { ...result, forward: this.listForwards().find((f) => f.callId === fw.callId)! };
  }

  private forwardConnection(fw: ForwardState, socket: NodeNet.Socket) {
    const session = this.sessions.get(fw.deviceId);
    if (!session || !session.caps.includes("forward.open")) {
      socket.destroy();
      return;
    }
    fw.sockets.add(socket);
    const streamId = NodeCrypto.randomUUID();
    let writer: DuplexWriter | undefined;
    const pendingData: Buffer[] = [];
    let localEnded = false;
    const stream: StreamState = {
      streamId,
      callId: fw.callId,
      kind: "forward",
      direction: "duplex",
      status: "open",
      onOpen: (w) => {
        writer = w;
        for (const data of pendingData.splice(0)) w.write(data);
        if (localEnded) w.write(Buffer.alloc(0), "", true);
      },
      onFrame: (chunk) => {
        if (chunk.meta && chunk.meta.includes('"error"')) {
          socket.destroy();
          return;
        }
        if (chunk.data && chunk.data.length > 0) socket.write(chunk.data);
        if (chunk.eof && chunk.seq > 0) socket.end();
      },
      onClose: () => {
        socket.destroy();
        this.streams.delete(streamId);
      },
    };
    this.streams.set(streamId, stream);
    socket.on("data", (data: Buffer) => {
      if (writer) writer.write(data);
      else pendingData.push(data);
    });
    socket.on("end", () => {
      localEnded = true;
      writer?.write(Buffer.alloc(0), "", true);
    });
    socket.on("close", () => {
      fw.sockets.delete(socket);
      writer?.end();
      this.streams.delete(streamId);
    });
    socket.on("error", () => socket.destroy());
    this.send(session, {
      openStream: {
        callId: fw.callId,
        streamId,
        kind: "forward",
        paramsJson: JSON.stringify({ port: fw.port }),
      },
    });
  }

  /** Stops borrowing a port: listener closed, connections dropped, the device told (Cancel). */
  closeForward(callId: string, reason = "closed"): boolean {
    const fw = this.forwards.get(callId);
    if (!fw) return false;
    this.forwards.delete(callId);
    fw.server.close();
    for (const socket of fw.sockets) socket.destroy();
    const session = this.sessions.get(fw.deviceId);
    if (session) this.send(session, { cancel: { callId, reason } });
    this.options.log.info("pac.nodes: forward closed", { callId, reason });
    return true;
  }

  /** After a reconnect the device may have restarted: ask it again (new callId, same local port). */
  private reopenForwards(deviceId: string) {
    for (const fw of this.forwards.values()) {
      if (fw.deviceId !== deviceId) continue;
      void this.invoke(
        deviceId,
        "forward.open",
        { port: fw.port },
        {
          timeoutMs: 15_000,
          ...(fw.threadId ? { threadId: fw.threadId } : {}),
          ...(fw.botId ? { botId: fw.botId } : {}),
        },
      ).then((result) => {
        if (!this.forwards.has(fw.callId)) return;
        if (result.status !== "ok") {
          this.closeForward(fw.callId, `reopen failed: ${result.errorCode ?? result.status}`);
          return;
        }
        this.forwards.delete(fw.callId);
        fw.callId = result.callId;
        this.forwards.set(fw.callId, fw);
      });
    }
  }

  private sendGrantsRequest(
    session: Session,
    requestId: string,
    ops: DeviceGrantsOp[],
    requestedBy: string,
    reason: string,
  ) {
    this.send(session, {
      grantsRequest: { requestId, opsJson: JSON.stringify(ops), requestedBy, reason },
    });
  }

  /**
   * Asks the device to change its grants. Narrowing (untick, pause, remove a port)
   * takes effect here at once and the device applies it immediately; widening waits
   * for a confirmation on the device. Offline devices get the request when they come back.
   */
  async requestGrants(
    target: string,
    ops: DeviceGrantsOp[],
    meta: { requestedBy?: string; reason?: string } = {},
  ): Promise<DeviceGrantsOutcome> {
    const record = this.store.resolve(target);
    if (!record) throw new NodeError("not_found", NodeError.text`没有叫「${target}」的协同设备`);
    if (!Array.isArray(ops) || ops.length === 0) throw new NodeError("invalid", "ops is required");
    for (const op of ops) validateOp(op);
    const requestId = NodeCrypto.randomUUID();
    const requestedBy = meta.requestedBy ?? "云电脑";
    const reason = meta.reason ?? "";
    const session = this.sessions.get(record.deviceId);
    if (session && session.protocol < 2)
      throw new NodeError(
        "conflict",
        "这台设备上的 pac-node 太旧，不能在别处改授权；请更新 pac-node 或在设备上修改",
      );
    this.store.queueGrantsRequest({
      requestId,
      deviceId: record.deviceId,
      ops,
      requestedBy,
      reason,
    });
    this.applyCaps(record.deviceId, "授权已收回");
    if (!session) return { requestId, status: "queued" };
    const reply = new Promise<DeviceGrantsOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.grantsWaiters.delete(requestId);
        resolve({ requestId, status: "queued" });
      }, GRANTS_REPLY_TIMEOUT_MS);
      this.grantsWaiters.set(requestId, (outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
    });
    this.sendGrantsRequest(session, requestId, ops, requestedBy, reason);
    return reply;
  }

  private handleEvent(session: Session, kind: string, json: string) {
    let data: Record<string, unknown> = {};
    try {
      const value: unknown = JSON.parse(json || "{}");
      if (value && typeof value === "object") data = value as Record<string, unknown>;
    } catch {
      data = {};
    }
    this.options.log.info("pac.nodes: device event", { deviceId: session.deviceId, kind });
    switch (kind) {
      case "grants-changed": {
        if (Array.isArray(data.caps)) {
          session.deviceCaps = data.caps.filter((c): c is string => typeof c === "string");
          this.store.touch(session.deviceId, { caps: session.deviceCaps });
          this.applyCaps(session.deviceId, "设备上的授权变了");
        }
        return;
      }
      case "grants-request": {
        const requestId = typeof data.request_id === "string" ? data.request_id : "";
        const status = typeof data.status === "string" ? data.status : "rejected";
        // Once the device's own Grants carry the change, its mirror is the truth again.
        if (requestId && status !== "confirmed" && status !== "declined") {
          const version = typeof data.version === "number" ? data.version : undefined;
          const current = this.store.get(session.deviceId)?.grantsVersion ?? 0;
          if (
            (status === "applied" || status === "partial") &&
            version !== undefined &&
            current < version
          ) {
            this.ackedRequests.set(requestId, { deviceId: session.deviceId, version });
          } else {
            this.store.dropGrantsRequest(requestId);
            this.applyCaps(session.deviceId, "授权已收回");
          }
        }
        const outcome: DeviceGrantsOutcome = {
          requestId,
          status:
            (["applied", "pending", "partial", "rejected", "confirmed", "declined"] as const).find(
              (s) => s === status,
            ) ?? "rejected",
          ...(Array.isArray(data.applied) ? { applied: data.applied as string[] } : {}),
          ...(Array.isArray(data.waiting) ? { waiting: data.waiting as string[] } : {}),
          ...(typeof data.error === "string" ? { error: data.error } : {}),
        };
        this.grantsWaiters.get(requestId)?.(outcome);
        this.grantsWaiters.delete(requestId);
        return;
      }
      case "grants-pending": {
        const list = Array.isArray(data.pending) ? (data.pending as Record<string, unknown>[]) : [];
        const pending: DevicePendingConfirm[] = list.map((p) => ({
          id: String(p.id ?? ""),
          summary: String(p.summary ?? ""),
          ...(typeof p.requested_by === "string" && p.requested_by
            ? { requestedBy: p.requested_by }
            : {}),
          at: String(p.at ?? ""),
        }));
        this.store.setPendingConfirm(session.deviceId, pending);
        return;
      }
      case "stream-error": {
        const streamId = typeof data.stream_id === "string" ? data.stream_id : "";
        const stream = this.streams.get(streamId);
        if (stream?.direction === "duplex") stream.onClose?.(String(data.error ?? "stream error"));
        return;
      }
      default:
        return;
    }
  }

  private async sendDownload(stream: StreamState, call: DataCall) {
    const owner = this.calls.get(stream.callId);
    if (!owner?.sendFile) throw new Error("no file for stream");
    const data = NodeFS.readFileSync(owner.sendFile.path);
    let seq = 0;
    for (let offset = 0; offset < data.length || seq === 0; offset += CHUNK_SIZE) {
      const piece = data.subarray(offset, Math.min(offset + CHUNK_SIZE, data.length));
      const eof = offset + CHUNK_SIZE >= data.length;
      const message: Partial<Chunk> = {
        streamId: stream.streamId,
        seq,
        data: piece,
        eof,
        sha256: eof ? owner.sendFile.sha256 : "",
      };
      seq++;
      if (!call.write(message))
        await new Promise<void>((resolve) => call.once("drain", () => resolve()));
      if (eof) break;
    }
    stream.status = "complete";
    call.end();
  }
}

/** 设备分工 text limit (settings card shows n / 500). */
export const ROLE_NOTE_MAX = 500;

const OP_NAMES = new Set(["allow", "deny", "pause", "note", "routing", "add-port", "remove-port"]);

function validateOp(op: DeviceGrantsOp) {
  if (!op || typeof op !== "object" || !OP_NAMES.has(op.op))
    throw new NodeError(
      "invalid",
      NodeError.text`unknown op ${JSON.stringify((op as { op?: unknown })?.op)}`,
    );
  if ((op.op === "allow" || op.op === "deny") && (typeof op.cap !== "string" || !op.cap))
    throw new NodeError("invalid", NodeError.text`${op.op} needs cap`);
  if (
    (op.op === "add-port" || op.op === "remove-port") &&
    !(Number.isInteger(op.port) && op.port > 0 && op.port < 65536)
  )
    throw new NodeError("invalid", NodeError.text`${op.op} needs a port 1-65535`);
  if (op.op === "note" && (typeof op.text !== "string" || [...op.text].length > ROLE_NOTE_MAX))
    throw new NodeError(
      "invalid",
      NodeError.text`note must be text of at most ${ROLE_NOTE_MAX} characters`,
    );
}

function verifyProof(
  signingPublicKeyB64: string,
  nonce: Buffer,
  deviceId: string,
  signature: Buffer,
): boolean {
  try {
    const raw = Buffer.from(signingPublicKeyB64, "base64");
    const key = NodeCrypto.createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
      format: "jwk",
    });
    return NodeCrypto.verify(
      null,
      Buffer.concat([nonce, Buffer.from(deviceId, "utf8")]),
      key,
      signature,
    );
  } catch {
    return false;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function safeName(name: string): string {
  const cleaned = name
    .replace(/[/\\\0]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return cleaned.slice(0, 120) || "file";
}

function uniquePath(target: string): string {
  if (!NodeFS.existsSync(target)) return target;
  const ext = NodePath.extname(target);
  const stem = target.slice(0, target.length - ext.length);
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!NodeFS.existsSync(candidate)) return candidate;
  }
}
