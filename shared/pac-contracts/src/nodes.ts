/** 02 设备协同: device channel, devices and their capabilities. */

export const NODES = {
  list: "/pac/nodes", // GET -> { devices: DeviceInfo[] }
  register: "/pac/nodes/register", // POST DeviceRegister -> DeviceRegistered
  remove: (id: string) => `/pac/nodes/${encodeURIComponent(id)}`, // DELETE
  invoke: (id: string) => `/pac/nodes/${encodeURIComponent(id)}/invoke`, // POST { cap, args, operationId? } -> DeviceCallResult
  enqueue: (id: string) => `/pac/nodes/${encodeURIComponent(id)}/jobs`, // POST DeviceJobRequest
  jobs: "/pac/nodes/jobs", // GET ?deviceId= -> {jobs:DeviceJob[]}
  job: (callId: string) => `/pac/nodes/jobs/${encodeURIComponent(callId)}`,
  usage: "/pac/nodes/usage", // GET -> { records: DeviceUsageRecord[] }
} as const;
export const NODE_CHANNEL_PORT = 3774;
export interface DeviceRegister {
  name: string;
  os: string; // "darwin" | "linux" | "windows"
  sshPublicKey: string; // restricted key: forward to 127.0.0.1:3774 only
  signingPublicKey: string; // ed25519, base64 (raw 32 bytes)
}
export interface DeviceRegistered {
  deviceId: string;
  channel: { host: "127.0.0.1"; port: number };
}
export interface DeviceInfo {
  deviceId: string;
  name: string;
  os: string;
  online: boolean;
  lastSeen?: string;
  caps: string[]; // offered capabilities (after device grants)
  grantsVersion?: number;
  grants?: unknown; // the device's grants mirror (read-only on cloud side)
  roleNote?: string;
  load?: { cpu?: number; userActive?: boolean };
  path?: "direct" | "relay" | "gateway" | "unknown";
}
export interface DeviceCallResult {
  /** Receipt only. Replays do not return cached command output or file paths. */
  replayed?: boolean;
  callId: string;
  status: "ok" | "denied" | "error" | "cancelled" | "timeout" | "offline";
  result?: unknown;
  artifactPath?: string; // when the call produced a file stored in the cloud computer
  errorCode?: string;
  errorMessage?: string;
}
/** Explicit durable user request, never inferred from an ordinary invoke timeout. */
export type DeviceJobRequest = {
  operationId: string;
  timeoutSec: number;
} & (
  | { cap: "exec"; args: { cmd: string; cwd?: string } }
  | { cap: "notify"; args: { title: string; message: string } }
  | { cap: "gpu.status"; args: Record<string, never> }
);
export interface DeviceJob {
  callId: string;
  deviceId: string;
  cap: DeviceJobRequest["cap"];
  createdAt: string;
  expiresAt: string;
  state: "queued" | "sent" | "uncertain" | "finished";
  status?: DeviceCallResult["status"];
  /** Only present on explicit single-job reads. */
  result?: unknown;
  resultUnavailable?: boolean;
}

export interface DeviceUsageRecord {
  at: string;
  deviceId: string;
  cap: string;
  callId: string;
  status: DeviceCallResult["status"];
  threadId?: string;
  botId?: string;
}

/**
 * 02 设备协同：protocol 2 additions (device status, who is using, grants
 * requests, selection, pac run). Re-exported from index.ts.
 */

/** Oldest pac-node protocol the runtime still talks to (older devices only get the caps they know). */
export const PAC_MIN_DEVICE_PROTOCOL = 1;

export const NODES_V2 = {
  grants: (id: string) => `/pac/nodes/${encodeURIComponent(id)}/grants`, // POST DeviceGrantsRequest -> DeviceGrantsOutcome
  pause: (id: string) => `/pac/nodes/${encodeURIComponent(id)}/pause`, // POST { paused } -> DeviceGrantsOutcome
  cancelCall: (callId: string) => `/pac/nodes/calls/${encodeURIComponent(callId)}/cancel`, // POST -> { ok }
  forwards: "/pac/nodes/forwards", // GET -> { forwards: DeviceForward[] } ; POST { deviceId, port, localPort? } -> DeviceForward (legacy: device by ID or name)
  forward: (callId: string) => `/pac/nodes/forwards/${encodeURIComponent(callId)}`, // DELETE
  select: "/pac/nodes/select", // POST DeviceSelectRequest -> DeviceSelection
  run: "/pac/nodes/run", // POST DeviceRunRequest -> NDJSON stream of DeviceRunEvent
} as const;

/** Local CLI (`pac`) routes: authenticated with the token in ~/.config/pac/cli.json, not a T3 session. */
export const PAC_CLI = {
  run: "/pac/cli/run", // POST DeviceRunRequest -> NDJSON DeviceRunEvent
  devices: "/pac/cli/devices", // GET -> { devices: DeviceDetail[] }
} as const;

/** Device state shown on the card and the menu bar: green / yellow (busy) / grey. */
export type DeviceStatus = "available" | "busy" | "paused" | "offline";

export interface DeviceActiveCall {
  durable?: boolean;
  callId: string;
  cap: string;
  since: string;
  threadId?: string;
  botId?: string;
  /** Waiting for an exclusive resource: why. */
  queuedReason?: string;
  lease?: { resource: string; gen: number };
}

export interface DeviceForward {
  callId: string;
  deviceId: string;
  deviceName: string;
  port: number; // on the device
  localPort: number; // 127.0.0.1 on the cloud computer
  since: string;
  threadId?: string;
  botId?: string;
  connections: number;
}

/** A widening waiting for confirmation on the device itself (2.8 rule 2). */
export interface DevicePendingConfirm {
  id: string;
  summary: string;
  requestedBy?: string;
  at: string;
}

export interface DeviceRouting {
  accepts?: string[];
  preference?: "prefer" | "normal" | "rarely" | "manual";
  onlyWhenIdle?: boolean;
}

export interface DeviceDetail extends DeviceInfo {
  status: DeviceStatus;
  paused: boolean;
  protocol?: number;
  /** pac-node speaks an older protocol: only the caps it knows are offered; update it. */
  outdated?: boolean;
  active: DeviceActiveCall[];
  forwards: DeviceForward[];
  pendingConfirm: DevicePendingConfirm[];
  routing?: DeviceRouting;
  /** Per-capability-key toggle state from the grants mirror (for the settings card). */
  toggles: Record<string, boolean>;
}

/** Same vocabulary as pac-node's grants ops. Narrowing applies at once; widening waits for the device. */
export type DeviceGrantsOp =
  | { op: "allow"; cap: string }
  | { op: "deny"; cap: string }
  | { op: "pause"; value?: boolean }
  | { op: "note"; text: string }
  | {
      op: "routing";
      preference?: DeviceRouting["preference"];
      only_when_idle?: boolean;
      accepts?: string[];
    }
  | { op: "add-port"; port: number }
  | { op: "remove-port"; port: number };

export interface DeviceGrantsRequest {
  ops: DeviceGrantsOp[];
  reason?: string;
}

export interface DeviceGrantsOutcome {
  requestId: string;
  /** applied | pending (on the device) | partial | rejected | queued (device offline) | declined | confirmed */
  status: "applied" | "pending" | "partial" | "rejected" | "queued" | "declined" | "confirmed";
  applied?: string[];
  waiting?: string[];
  error?: string;
}

export interface DeviceSelectRequest {
  /** Need words (gpu, camera, mic, screen, exec, files, forward, terminal) or raw cap names. */
  need: string[];
  /** Named device: used if it qualifies; never silently replaced. */
  device?: string;
  /** The device the data lives on (ranked first after a named one). */
  dataDevice?: string;
}

export interface DeviceSelection {
  candidates: { deviceId: string; name: string; score: number; reasons: string[] }[];
  excluded: { deviceId: string; name: string; reason: string }[];
}

export interface DeviceRunRequest {
  device?: string;
  need?: string[];
  /** Project directory on the cloud computer (relative to home, or absolute inside it). */
  projectDir: string;
  command: string | string[];
  threadId?: string;
  /** Sync the project to the device first (default true). */
  sync?: boolean;
  /** Bring new / changed files back into the project (default true). */
  pull?: boolean;
  timeoutSec?: number;
}

export type DeviceRunEvent =
  | { type: "device"; deviceId: string; name: string; reasons?: string[] }
  | { type: "sync"; files: number; bytes: number }
  | { type: "output"; fd: 1 | 2; data: string }
  | { type: "exit"; code: number }
  | { type: "artifacts"; files: string[] }
  | { type: "error"; code: string; message: string };
