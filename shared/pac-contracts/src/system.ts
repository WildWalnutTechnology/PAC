/** The computer itself: name, OS and live CPU / memory / disk use (desktop widget, page headers). */

export interface PacModuleFailure {
  name: string;
  critical: boolean;
  phase: "start" | "register" | "dependency";
  dependency?: string;
}

export const SYSTEM = {
  /** GET -> PacSystemInfo */
  info: "/pac/system",
  /** POST PacDoctorRequest -> PacDoctorReport. Only an explicit desktop check starts a private screen. */
  doctor: "/pac/system/doctor",
  /** Read-only, allowlisted local history. Sending diagnostics requires a separate user session. */
  events: "/pac/system/events",
  feedbackPreview: "/pac/system/feedback/preview",
  feedbackSend: "/pac/system/feedback/send",
  /** GET -> capability labels of this computer (OS, GPU, toolchains), 04 · 4.10. */
  capabilities: "/pac/environment/capabilities",
  /** GET -> PacMemoryReport (桌面 · 清理与优化: who uses the memory, and the automatic guards) */
  memory: "/pac/system/memory",
  /** GET -> PacSystemDetails. Pass controls=1 when presenting a process picker. */
  details: "/pac/system/details",
  /** GET -> PacStorageReport (桌面 · 工作电脑: disk usage breakdown) */
  storage: "/pac/system/storage",
  /** GET PacOptimizationReport, POST PacOptimizationRequest -> 202 PacOptimization. */
  optimize: "/pac/system/optimize",
  /** GET PacSoftwareReport, POST PacSoftwareRequest -> 202 PacSoftwareOperation. */
  software: "/pac/system/software",
  /** POST PacStopProcessesRequest -> PacStopProcessesResult (桌面 · 清理与优化: end the processes of one memory row) */
  stopProcesses: "/pac/system/processes/stop",
  /**
   * GET -> PacActivityReport (正在运行, 活动管理器). It never starts anything. windows=1 adds the
   * windows of each Agent 电脑, programs=1 the processes of every item.
   */
  activity: "/pac/system/activity",
  /** POST { mode: PacEnergyMode } -> { mode: PacEnergyMode }, shared across this ACO. */
  setEnergyMode: "/pac/system/energy-mode",
  /** POST { name } -> { ok: true }: stops a container that belongs to no installed app. */
  stopContainer: "/pac/system/containers/stop",
  /** POST -> PacStopBrowserResult: closes the pages of the dev browser, then its Chrome. */
  stopBrowser: "/pac/system/browser/stop",
} as const;

export interface PacStopBrowserResult {
  /** A conversation still has a page there, so its Chrome goes on. */
  inUse: boolean;
}

export interface PacDoctorRequest {
  desktop?: boolean;
}

export interface PacDoctorCheck {
  id: "runtime" | "storage" | "docker" | "components" | "desktop" | "isolation";
  status: "pass" | "warn" | "fail" | "skipped";
  reason?:
    | "missing"
    | "unreachable"
    | "unsupported"
    | "not_requested"
    | "busy"
    | "unavailable"
    | "failed";
  durationMs: number;
  /** Present only after verifying the kernel limits on the live test desktop. */
  memoryMiB?: number;
  tasks?: number;
}

export interface PacDoctorReport {
  status: "pass" | "warn" | "fail";
  checkedAt: string;
  durationMs: number;
  checks: PacDoctorCheck[];
}

export interface PacOptimizationRequest {
  requestId: string;
  mode: "performance" | "junk";
}

export interface PacOptimization extends PacOptimizationRequest {
  status: "running" | "done" | "failed";
  phase: "checking" | "sessions" | "apps" | "desktops" | "cleaning" | "measuring";
  /** Tasks or cleanup groups confirmed released, not individual PIDs or file counts. */
  released: number;
  skipped: number;
  failed: number;
  /** A shared resource was retained because Agent or computer activity could not be ruled out. */
  sharedInUse?: true;
  /** Changes in measured available bytes. Concurrent activity may make either delta negative. */
  memoryDeltaBytes?: number;
  diskDeltaBytes?: number;
}

export interface PacOptimizationReport {
  operation?: PacOptimization;
}

/** Native software shared by all Agent desktops on this computer. */
export interface PacSoftwareApp {
  id: string;
  name: string;
  installed: boolean;
  required: boolean;
  /** Estimate including shared dependencies. */
  bytes: number;
}

export interface PacSoftwareRequest {
  id: string;
  action: "install" | "remove";
}

export interface PacSoftwareOperation extends PacSoftwareRequest {
  operationId: string;
  status: "running" | "done" | "failed";
  phase?: "downloading" | "installing" | "removing" | "verifying" | "syncing";
  /** sync_failed means the software change succeeded but desktop shortcuts may be stale. */
  error?: "change_failed" | "verification_failed" | "sync_failed";
}

export interface PacSoftwareReport {
  available: boolean;
  apps: PacSoftwareApp[];
  /** Current or most recent operation in this ACO service process. */
  operation?: PacSoftwareOperation;
}

export interface GpuInfo {
  vendor: "nvidia" | "apple" | "amd" | "intel" | "other";
  name: string;
  memoryMb?: number;
}

export interface EnvironmentCapabilities {
  os: { platform: string; release: string; arch: string };
  cpus: number;
  memoryMb: number;
  gpus: GpuInfo[];
  toolchains: Record<string, string>;
  /** Flat labels, e.g. ["os:linux", "arch:x64", "gpu", "gpu:nvidia", "tool:docker"]. */
  labels: string[];
  probedAt: string;
}

export interface PacNetworkInterface {
  name: string;
  family: "IPv4" | "IPv6";
  address: string;
  cidr: string | null;
  mac: string;
  internal: boolean;
}

export interface PacMountInfo {
  filesystem: string;
  mount: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  percent: number;
}

export type PacStorageCategory =
  | "files"
  | "aco"
  | "development"
  | "containers"
  | "apps"
  | "paths"
  | "deleted"
  | "cache"
  | "system";

export interface PacStorageReport {
  /** Present for ACO’s volume-wide inventory. Older runtimes report accessible directories. */
  inventory?: { sampledAt: number; skipped: number; wholeVolume: boolean };
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  groups: Array<{
    category: PacStorageCategory;
    bytes: number;
    folders: Array<{ path: string; bytes: number }>;
  }>;
}

export interface PacCpuCore {
  model: string;
  speedMHz: number;
  /** Busy share since previous sample (or boot on first sample), 0–100. */
  percent: number;
}

export interface PacProcessUsage {
  pid: number;
  name: string;
  /** Present for controls=1. The runtime rechecks ownership and identity when asked to stop. */
  canStop?: boolean;
  /** Opaque process start identity. Only a stoppable process has one. */
  startId?: string;
  cpuPercent: number;
  memoryPercent: number;
  rssBytes: number;
}

export interface PacSystemDetails {
  user: {
    username: string;
    homeDir: string;
    shell: string | null;
    uid: number;
    gid: number;
  };
  timezone: string;
  bootTime: string;
  nodeVersion: string;
  hardware: {
    model: string | null;
    virtualization: string | null;
    cpuSpeedMHz: number | null;
    perCore: PacCpuCore[];
  };
  mounts: PacMountInfo[];
  networkInterfaces: PacNetworkInterface[];
  topProcesses: PacProcessUsage[];
  processCount: number | null;
  checkedAt: string;
}

/** One process (or app container) and the memory it holds. */
export interface PacMemoryUser {
  /** "process": a process outside containers; "container": a Docker container (an app). */
  kind: "process" | "container";
  /** Process name ("chrome", "node") or container name ("pac-app-sheets"). */
  name: string;
  /** Resident memory in bytes. */
  bytes: number;
  /** Container CPU usage across cores, if measured. May exceed 100%. */
  cpuPercent?: number;
  /** Processes merged under this name (processes only). */
  count?: number;
  /**
   * The processes of this row that may be ended from the widget (processes only). Left out for the
   * runtime itself and what it runs under, for system services and for other users' processes.
   */
  pids?: number[];
  /** Start identities keyed by the decimal PIDs above, absent on older ACO versions. */
  startIds?: Record<string, string>;
}

export interface PacStopProcessesRequest {
  /** The row's process name; a pid that now belongs to another program is left alone. */
  name: string;
  pids: number[];
  /** Required by current ACO. Echo the start identity of each selected PID from the scan. */
  startIds?: Record<string, string>;
  /** Ask (SIGTERM) by default; true ends the processes at once (SIGKILL). */
  force?: boolean;
}

export interface PacStopProcessesResult {
  /** Gone within the wait (or already gone). */
  stopped: number[];
  /** Still running after the wait: asked to quit but did not. `force` ends these. */
  remaining: number[];
  /** Not ended: protected, renamed, or the system refused. */
  failed: { pid: number; error: string }[];
}

/**
 * The guards pac-agent keeps on a cloud computer (platform/image/bootstrap.sh, ensure_resource_care):
 * earlyoom ends the biggest process before memory runs out, zram compresses part of the memory
 * into swap, the system journal has a size cap, and a nearly full disk is cleaned up on its own.
 */
export interface PacResourceGuards {
  /** earlyoom: "active", "inactive" (installed, not running) or "missing". */
  earlyoom: "active" | "inactive" | "missing";
  /** A zram swap device is in use. */
  zram: boolean;
  /** The journal's size cap in bytes, when pac-agent set one. */
  journalCapBytes: number | null;
  /** The last time pac-agent cleaned a nearly full disk on its own. */
  lastAutoClean: { at: string; freedBytes: number } | null;
}

export interface PacMemoryReport {
  totalBytes: number;
  /** Memory programs hold (total minus available). */
  usedBytes: number;
  /** What new programs can still get, page cache included (MemAvailable). */
  availableBytes: number;
  /** Page cache and buffers: the system lends free memory to files and gives it back on demand. */
  cacheBytes: number;
  swap: { totalBytes: number; usedBytes: number } | null;
  /** Biggest users first: app containers and processes outside containers. */
  top: PacMemoryUser[];
  /** All sampled containers, including high-CPU containers outside the top memory users. */
  containers?: PacMemoryUser[];
  /** Null where pac-agent does not run (a Mac, a device). */
  guards: PacResourceGuards | null;
  checkedAt: string;
}

export interface PacSystemInfo {
  hostname: string;
  os: {
    /** node's `process.platform`: "linux", "darwin", "win32". */
    platform: string;
    /** "Ubuntu 24.04.1 LTS", "macOS 15.2"; falls back to `type release`. */
    name: string;
    release: string;
    arch: string;
  };
  cpu: {
    model: string;
    cores: number;
    /** Container usage excludes other tenants. Legacy loadAverage is host-only. */
    scope?: "container";
    /** Busy share of all cores since the previous sample, 0–100. */
    percent: number;
    loadAverage: [number, number, number];
  };
  memory: { totalBytes: number; usedBytes: number; percent: number };
  /** The volume holding the home directory; null where statfs is unavailable. */
  disk: {
    path: string;
    totalBytes: number;
    usedBytes: number;
    availableBytes?: number;
    percent: number;
  } | null;
  uptimeSeconds: number;
  runtime: {
    protocolVersion: number;
    /** PAC modules that started on this runtime. */
    modules: string[];
    failures?: PacModuleFailure[];
  };
}

/** 设置 · 我的PAC and 关于 PAC: restart, storage cleanup, archive export, versions. */
export const MAINTENANCE = {
  /** POST -> PacRestartResult (the service manager restarts the runtime; the connection drops briefly) */
  restart: "/pac/system/restart",
  /** GET -> PacCleanupPreview ; POST PacCleanupRequest -> PacCleanupResult (only what the preview listed) */
  cleanup: "/pac/system/cleanup",
  /** GET -> { exports: PacExportInfo[] } ; POST -> PacExportInfo (starts a home folder archive) */
  exports: "/pac/system/exports",
  /** GET -> PacExportInfo ; DELETE -> { ok: true } */
  export: (id: string) => `/pac/system/exports/${encodeURIComponent(id)}`,
  /** GET -> the .tar.gz (use a media ticket for a download link) */
  exportDownload: (id: string) => `/pac/system/exports/${encodeURIComponent(id)}/download`,
  /** GET -> PacVersions */
  versions: "/pac/system/versions",
  /**
   * POST PacRuntimeUpdateRequest -> PacRuntimeUpdateResult: asks the ACO Update Service to
   * start now. Confirm the target release or a reported failure after reconnecting.
   */
  update: "/pac/system/update",
} as const;

export interface PacRuntimeUpdateRequest {
  /** The release the App expects. Only the control plane may select a release to install. */
  target?: string | null;
}

export interface PacRuntimeUpdateResult {
  /**
   * "started": pac-agent runs now (download, install, restart; usually 1–3 minutes).
   * "scheduled": it could not be started from here; the agent's timer picks the update up within
   * about 5 minutes.
   */
  status: "started" | "scheduled";
  /** The PAC runtime release running now, when known. */
  current: string | null;
  /**
   * When the computer took the request (its own clock, ISO). A `PacVersions.update` failure at or
   * after it belongs to this update. Absent on older runtimes.
   */
  requestedAt?: string;
}

/** Shared update phase across ACO, App Center apps, linked devices, and Pac App. */
export const PAC_PROGRESS_PHASES = [
  "preparing",
  "downloading",
  "verifying",
  "installing",
  "backingUp",
  "starting",
  "restarting",
  "ready",
  "rollingBack",
] as const;
export type PacProgressPhase = (typeof PAC_PROGRESS_PHASES)[number];

export interface PacProgress {
  phase: PacProgressPhase;
  /** Bytes received so far (downloading). */
  transferred?: number;
  /** Bytes to receive in all, when known; without it the bar runs indeterminate. */
  total?: number;
  /** Current download speed, bytes per second. */
  bytesPerSecond?: number;
  /** 0–100 when only a percentage is known (e.g. remote PAC App download). */
  percent?: number;
}

/** pac-agent's progress installing a runtime release (platform/image/bootstrap.sh). */
export interface PacRuntimeUpdateProgress extends PacProgress {
  /** The release being installed. */
  target: string;
  /** When pac-agent last wrote it (the computer's clock, ISO). */
  at: string;
}

/** Why the ACO Update Service could not apply a release. */
export const PAC_RUNTIME_UPDATE_ERRORS = [
  "not_published",
  "install_failed",
  "start_failed",
  "rollout_paused",
  "retry_later",
  "rollback_failed",
  "disk_full",
  "download_failed",
  "verification_failed",
  "preparation_failed",
  "control_unavailable",
] as const;
export type PacRuntimeUpdateError = (typeof PAC_RUNTIME_UPDATE_ERRORS)[number];

export const PAC_SYSTEM_EVENT_KINDS = [
  "runtimeStarted",
  "runtimeStopped",
  "runtimeInterrupted",
  "connected",
  "disconnected",
  "diskLow",
  "diskRecovered",
  "memoryLow",
  "memoryRecovered",
  "appRestarted",
  "appOutOfMemory",
  "browserExited",
  "displayExited",
] as const;
export const PAC_UPDATE_EVENT_PHASES = [
  ...PAC_PROGRESS_PHASES,
  "backupSaved",
  "healthPassed",
  "configPreserved",
  "done",
  "failed",
  "rolledBack",
  "interrupted",
] as const;
export type PacSystemEventKind = (typeof PAC_SYSTEM_EVENT_KINDS)[number];
export type PacSystemEvent =
  | { at: string; kind: PacSystemEventKind }
  | {
      at: string;
      kind: "update";
      target: string;
      previous?: string;
      phase: (typeof PAC_UPDATE_EVENT_PHASES)[number];
      error?: PacRuntimeUpdateError;
    };
export interface PacEventHistory {
  events: PacSystemEvent[];
  /** History may be incomplete if one of the local stores is unreadable. */
  incomplete: boolean;
}
export interface PacFeedbackPreview {
  message: string;
  ticket: string;
}

export interface PacRuntimeUpdateFailure {
  /** The release pac-agent tried to install. */
  target: string;
  error: PacRuntimeUpdateError;
  /** When it gave up (the computer's clock, ISO). */
  at: string;
}

export interface PacRestartResult {
  /** "restarting": queued with the service manager; reconnect in a few seconds. */
  status: "restarting";
  manager: "systemd-user" | "launchd";
}

export type PacCleanupCategory = "cache" | "build" | "logs";

export interface PacCleanupItem {
  id: string;
  category: PacCleanupCategory;
  /** e.g. "npm cache", "node_modules/.cache · pac-site", "ACO server logs older than 3 days". */
  label: string;
  /** Home-relative path (or "~/.t3/..."). */
  path: string;
  bytes: number;
  files: number;
}

export interface PacCleanupPreview {
  /** Pass back to POST to remove exactly these items; valid for 10 minutes. */
  previewId: string;
  items: PacCleanupItem[];
  /** Older ACO versions scan directories by path only and can remove files added after the scan. */
  snapshotBound?: true;
  /** With includeFiles=1 only. Presence indicates the server can pin file targets to this scan. */
  fileItems?: import("./files.ts").FileUsage["cleanable"];
  totalBytes: number;
}

export interface PacCleanupRequest {
  previewId: string;
  /** Maintenance ids and files:<target>. Explicit ids are required for a combined scan. */
  ids?: string[];
}

export interface PacCleanupResult {
  freedBytes: number;
  removed: string[];
  /** Already gone, in use or changed between the scan and confirmation. */
  skipped?: string[];
  failed: { id: string; error: string }[];
}

export interface PacExportInfo {
  id: string;
  status: "running" | "done" | "failed";
  createdAt: string;
  finishedAt?: string;
  /** Archive size so far (grows while running). */
  bytes: number;
  /** File name for the download. */
  fileName: string;
  error?: string;
}

export interface PacVersions {
  /** The host server version, e.g. "0.1.10". */
  t3: string;
  /** PAC runtime release (the /opt/pac/runtime/<version> folder), when installed by pac-agent. */
  runtime?: string;
  /** False while a critical ACO module is unavailable, even if the release already answers. */
  runtimeHealthy?: boolean;
  protocolVersion: number;
  /** pac-node on this computer (`pac-node version`), when present. */
  pacNode?: string;
  /** Device channel protocol this runtime speaks with pac-node. */
  deviceProtocol: number;
  /** The last release pac-agent could not install, until one installs. */
  update?: PacRuntimeUpdateFailure;
  /** What pac-agent is doing while it installs a release. */
  updateProgress?: PacRuntimeUpdateProgress;
}
