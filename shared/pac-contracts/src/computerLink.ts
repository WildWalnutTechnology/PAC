/**
 * 01 连接 · 设备链接 (computer link): the cloud computer's Agent works on the account's devices
 * over ssh. The runtime keeps one folder per device under ~/computers/<slug>/ whose CLAUDE.md /
 * AGENTS.md tell the Agent that all work happens on that device via `ssh <slug>`.
 */
import type { FileEntry } from "./files.ts";
import type { PacProgress } from "./system.ts";

export const COMPUTER_LINK = {
  /** GET -> PacComputerLinkState. `?refresh=1` asks the control plane again first. */
  state: "/pac/computer-link",
  /** GET -> { windows: PacScreenSharedWindow[] }. Titles only, never changes focus. */
  screenWindows: "/pac/computer-link/devices/:slug/by-id/:deviceId/screen-windows",
  /** POST PacLinkProjectInput -> PacLinkedProject ; `:slug` is the device slug. */
  projects: "/pac/computer-link/devices/:slug/projects",
  /** DELETE -> { ok: true } — removes the link folder only, never anything on the device. */
  project: "/pac/computer-link/devices/:slug/projects/:name",
  projectFiles: "/pac/computer-link/devices/:slug/projects/:name/files",
  /** GET ?path= -> PacDeviceDirectory — one directory of the device, read over sftp. */
  browse: "/pac/computer-link/devices/:slug/browse",
  // These paths intentionally differ from the legacy routes. An older ACO must not
  // ignore a new query parameter and dispatch a transfer to a reassigned device slug.
  boundBrowse: "/pac/computer-link/devices/:slug/by-id/:deviceId/browse",
  boundDownloadsDir: "/pac/computer-link/devices/:slug/by-id/:deviceId/downloads-dir",
  /**
   * GET with a PacDeviceDownloadCheckpoint resumes only if the saved prefix still matches.
   * PUT and DELETE require the same 128-bit uploadId (32 lowercase hex digits) per transfer.
   */
  boundFiles: "/pac/computer-link/devices/:slug/by-id/:deviceId/files",
  /**
   * POST -> PacNodeUpdateResult. The cloud computer sends the current pac-node release to the
   * device over ssh; the device checks the release signature, swaps its program and restarts.
   */
  nodeUpdate: "/pac/computer-link/devices/:slug/node-update",
  /**
   * POST { mode, display?, quality?, codec? } -> { ticket }. Optional hostControllerKey is relayed
   * to the device for proof of possession.
   */
  screenTicket: "/pac/computer-link/devices/:slug/screen-ticket",
  /** POST a pinned screen request to check this device and issue a relay ticket in one trip. */
  screenOpen: "/pac/computer-link/devices/:slug/screen-open",
  /**
   * WebSocket ?wsTicket=. Text messages are the JSON control messages of screen-protocol-v2.md 4;
   * binary messages are `type u8 | payload` (0x02 video, 0x03 clipboard), also for a protocol 1
   * device, whose JPEGs the cloud computer wraps.
   */
  screenSocket: "/pac/computer-link/devices/:slug/screen",
  /** POST { deviceId } -> { ticket }. Requires device operation and terminal read/write. */
  terminalTicket: "/pac/computer-link/devices/:slug/terminal-ticket",
  /** Single-use ?wsTicket=. Binary PTY input and UTF-8 output. Text is resize or exit JSON. */
  terminalSocket: "/pac/computer-link/devices/:slug/terminal",
  /** POST PacScreenDirectTicketInput -> PacScreenDirectTicket (screen-protocol-v2.md 6). */
  screenDirectTicket: "/pac/computer-link/devices/:slug/screen-direct-ticket",
  /**
   * PUT ?path=&overwrite=0&offset=&total= (body = one piece, at most 32 MiB) ->
   * PacDeviceFileUploadResult; DELETE ?path= gives up an unfinished upload of this session;
   * GET ?path= -> the file. See screen-protocol-v2.md 8.
   */
  files: "/pac/computer-link/devices/:slug/files",
  /**
   * POST { path, targetDir?, onConflict? } -> PacDeviceFileImport. The cloud computer copies one
   * file of the device into `targetDir` (or its 上传 folder when omitted).
   */
  importFile: "/pac/computer-link/devices/:slug/import",
  /** GET -> { path } — the device's Downloads folder. */
  downloadsDir: "/pac/computer-link/devices/:slug/downloads-dir",
  /** POST -> PacAppUpdateResult. Asks the PAC App on that device to update itself. */
  appUpdate: "/pac/computer-link/devices/:slug/app-update",
  wake: "/pac/computer-link/devices/:slug/wake",
  /** GET -> PacDeviceUpdateProgressResponse (node/app updates in flight, by device slug). */
  updateProgress: "/pac/computer-link/update-progress",
  /** GET -> { configs: PacProjectDeviceConfig[] } */
  projectConfigs: "/pac/computer-link/project-configs",
  /** GET -> PacProjectDeviceConfig | null ; PUT PacProjectDeviceConfigInput -> PacProjectDeviceConfig ; DELETE -> { ok: true } */
  projectConfig: "/pac/computer-link/project-configs/:projectId",
  /**
   * 远控电脑 switch. GET -> PacComputerUseState ; PUT { enabled } -> PacComputerUseState. Turns the
   * screen, window and clipboard tools of linked devices and their skill on or off together.
   */
  computerUse: "/pac/computer-link/computer-use",
} as const;

/** Whether Agents may see and operate linked devices' screens (设置 · 硬件 · 远控电脑). */
export interface PacComputerUseState {
  /** Every tool in `tools` is on and the skill is not off. */
  enabled: boolean;
  /** The tools the switch covers. */
  tools: string[];
  /** Those of them that are on now. */
  toolsEnabled: string[];
  /** The skill the switch covers. */
  skill: string;
  /** null when the skill is not installed on this computer. */
  skillEnabled: boolean | null;
}

export interface PacDeviceFileImportInput {
  path: string;
  targetDir?: string;
  onConflict?: "keep-both" | "replace" | "skip" | "fail";
}

export interface PacDeviceFileImport {
  /** Where the copy is on the cloud computer, relative to its home. */
  path: string;
  name: string;
  size: number;
  skipped?: boolean;
  entry?: FileEntry;
}

/** The selected Mac verifies this signature over its own single-use nonce (P-256, IEEE P1363). */
export const screenHostProofMessage = (
  nonce: string,
  mode: "view" | "control",
  target: string,
  publicKey: string,
): string => `pac-screen-host-v1\n${nonce}\n${mode}\n${target}\n${publicKey}`;

export const isScreenTargetId = (value: unknown): value is string =>
  typeof value === "string" && /^tnd_[a-f0-9]{24}$/u.test(value);

export const isScreenHostNonce = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value);

export type PacLinkUnavailableReason =
  /** No control plane URL / server id / runtime token on this computer. */
  | "not-configured"
  /** In relay-only mode the computer can reach only devices that allow a reverse channel. */
  | "gateway"
  /** The cloud pac-node's SOCKS port does not answer. */
  | "no-node";

export interface PacLinkedProject {
  /** Folder name under the device's link folder. */
  name: string;
  /** Absolute path of the project directory on the device. */
  remotePath: string;
  /** Absolute path of the link folder, which is the project's workspace root on the cloud computer. */
  folder: string;
}

/**
 * 屏幕与键鼠 on a device as it answered `pac-node screen info` a moment ago: its own switch
 * 「允许云电脑查看屏幕并操作键鼠」 and the two macOS permissions of its pac-node.
 */
export interface PacLinkedDeviceScreen {
  /** False on a system the device's PAC cannot capture or post input on. */
  supported: boolean;
  /** The device's switch; only a person at the device can change it. */
  enabled: boolean;
  screenRecording: boolean;
  accessibility: boolean;
  canSnapshot: boolean;
  canInput: boolean;
  /** Explicitly false for devices offering Agent actions without interactive screen sharing. */
  canShare?: boolean;
  /** Only a device that explicitly reported its direct screen listener can supply this hint. */
  direct?: boolean;
  /** How many displays the device has. */
  displays: number;
}

/** Sent with Range: bytes=<offset>-. ACO compares the SHA-256 of the saved prefix before 206. */
export interface PacDeviceDownloadCheckpoint {
  readonly offset: number;
  readonly total: number;
  readonly prefix: string;
}

export const isMobilePeerOs = (os: string | null): boolean => /^(ios|android)$/iu.test(os ?? "");

export interface PacLinkedDevice {
  /** Network peer OS distinguishes iOS from macOS even when both registered as Darwin. */
  mobile?: boolean;
  /** Control-plane id of the device node (tnd_…). */
  id: string;
  /** ssh `Host` alias and folder name; equals the device's name in the account network. */
  slug: string;
  /** The name the device shows in the account. */
  name: string;
  os: "darwin" | "linux" | "windows";
  hostname: string;
  /** Login user on the device; null until the device published it. */
  user: string | null;
  online: boolean;
  /** The device's 「允许云电脑控制这台设备」 switch as it last published it. */
  controlEnabled: boolean;
  /** Host key and user are known and the switch is on: `ssh <slug>` is expected to work. */
  ready: boolean;
  /** ~/computers/<slug> on the cloud computer. */
  folder: string;
  projects: PacLinkedProject[];
  /**
   * Only in the answer of the `pac_link_devices` tool: null when the device could not be asked
   * (offline, switch off, or a pac-node from before the screen feature).
   */
  screen?: PacLinkedDeviceScreen | null;
  /**
   * Only with `?node=1` and in the `pac_link_devices` tool: the pac-node the device runs. null
   * when the device could not be asked (offline, switch off, or a very old pac-node).
   */
  node?: PacLinkedDeviceNode | null;
}

/** The pac-node a device runs, as it answered over ssh. */
export interface PacLinkedDeviceNode {
  version: string;
  /** "darwin/arm64", "linux/amd64", "windows/amd64", … */
  platform: string;
  /**
   * The account publishes a newer pac-node than this one. Always false for a device that runs
   * the Pac App: its pac-node is the App's and updates with the App.
   */
  updateAvailable: boolean;
}

export interface PacNodeUpdateResult {
  device: string;
  /** updated: the device now runs `to`. current: nothing to do. failed: it still runs `from`. */
  state: "updated" | "current" | "failed";
  from: string | null;
  to: string | null;
  /** One sentence for the person (and the Agent). */
  message: string;
}

export interface PacDeviceUpdateProgress {
  kind: "node" | "app";
  progress: PacProgress;
  version?: string | null;
}

export interface PacDeviceUpdateProgressResponse {
  progress: Record<string, PacDeviceUpdateProgress>;
}

/** Private, single-use reply. Never include a ticket in link state, caches or history. */
export interface PacScreenOpening {
  device: PacLinkedDevice | null;
  /** Only offer file actions if this ACO verifies the device ID on file requests. */
  canPinDeviceFiles?: boolean;
  /** Absent for a missing device, a failed probe or an unavailable mode. */
  ticket?: string;
}

/** Another cloud computer of the same account (同账号云电脑互联). Listed by name until the owner authorizes it. */
export interface PacAccountCloudComputer {
  /** `server-<uuid>`, as the account lists it. */
  id: string;
  name: string;
  online: boolean;
  /** The owner lets this computer connect to that one. */
  authorized: boolean;
  /** Why the two cannot be linked now: its ACO is too old, or one of the two is 仅中继. */
  unavailable: "unsupported" | "relay-only" | "self-relay-only" | null;
}

const CLOUD_LINK_HOST = /^(server-[a-z0-9-]{1,64})\.pac\.internal$/u;

/**
 * The address one cloud computer of an account knows another by. It resolves nowhere: the ACO
 * dials it over ssh inside the account network (aco/runtime computer-link/cloudLinks.ts).
 */
export const pacCloudLinkUrl = (computerId: string): string =>
  `http://${computerId.toLowerCase()}.pac.internal`;

/** The computer a `pacCloudLinkUrl` names, or undefined for any other address. */
export function pacCloudLinkTarget(url: string): string | undefined {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== "http:" || parsed.port !== "" || parsed.username !== "")
    return undefined;
  return CLOUD_LINK_HOST.exec(parsed.hostname)?.[1];
}

export interface PacComputerLinkState {
  available: boolean;
  /** The device list supports pairing one screen probe with a new desktop window. */
  canPrepareScreen?: boolean;
  /** Supports a fresh access check and single-use relay ticket in one authenticated POST. */
  canOpenScreen?: boolean;
  /** Accepts device references pinned to a particular account registration. */
  canPinDeviceMention?: boolean;
  /** File actions accept and verify a particular device registration on every request. */
  canPinDeviceFiles?: boolean;
  /** A direct ACO can ask an authorized online device to wake a locally enrolled target. */
  canRelayWake?: boolean;
  reason: PacLinkUnavailableReason | null;
  /** This cloud computer's name in the account network (e.g. "pac-cc1"). */
  cloudName: string | null;
  devices: PacLinkedDevice[];
  /** The pac-node version the account publishes now; null when the control plane did not say. */
  latestNodeVersion?: string | null;
  /** The account's other cloud computers; absent when the control plane or ACO predates them. */
  cloudComputers?: PacAccountCloudComputer[];
}

export interface PacLinkProjectInput {
  /** Absolute path on the device (`~` and `~/…` are accepted and kept as typed). */
  remotePath: string;
  /** Folder name; defaults to the last segment of remotePath. */
  name?: string;
}

export interface PacDeviceDirectoryEntry {
  name: string;
  path: string;
  kind: "directory" | "file";
}

export interface PacDeviceDirectory {
  /** The absolute path that was listed (`~` resolved by the device). */
  path: string;
  parent: string | null;
  entries: PacDeviceDirectoryEntry[];
}

/** Where the primary source code of a project lives. */
export type PacProjectWorkspaceMode =
  /** Code lives on the cloud computer; builds/tests sync incrementally to bound target devices. */
  | "cloud-primary"
  /** Code and local toolchain live on a primary device; cloud AI operates via structured MCP tools. */
  | "device-primary";

export type PacDeviceTargetRole = "workspace" | "build" | "test" | "runtime";

export interface PacDeviceBuildPreset {
  name: string;
  command: string;
  env?: Record<string, string>;
  /** Output globs relative to workspace root to pull back on success (e.g. ["dist/*.dmg"]). */
  artifacts?: string[];
}

export interface PacProjectDeviceTarget {
  /** Stable identifier within the project (e.g. "macos-arm64", "win-x64", or device slug). */
  id: string;
  /** computer-link device slug (matches ssh Host alias). */
  deviceSlug: string;
  os: "darwin" | "linux" | "windows";
  roles: PacDeviceTargetRole[];
  /** Required in device-primary mode; optional in cloud-primary (defaults to PAC cache dir). */
  remoteRoot?: string;
  /** Extra ignore globs in addition to .gitignore during incremental sync. */
  syncIgnore?: string[];
  presets?: PacDeviceBuildPreset[];
}

/** A reference only. It never grants access, uploads content or creates a build target. */
export interface PacWorkspaceSource {
  environmentId: string;
  deviceId?: string;
  deviceSlug?: string;
  computer: string;
  path: string;
  kind: "file" | "directory";
}

export interface PacProjectDeviceConfig {
  sources?: PacWorkspaceSource[];
  projectId: string;
  /** Cloud-side workspace root path, if known (used to resolve config from thread cwd). */
  workspaceRoot?: string;
  workspaceMode: PacProjectWorkspaceMode;
  /** Target id holding the primary source tree when workspaceMode === "device-primary". */
  primaryTargetId?: string;
  /** Default target id for builds when the caller does not specify one. */
  defaultBuildTargetId?: string;
  targets: PacProjectDeviceTarget[];
  updatedAt?: string;
}

export type PacProjectDeviceConfigInput = Omit<PacProjectDeviceConfig, "projectId" | "updatedAt">;

/** Clients visiting this cloud computer. These are not remote-control targets. */
export const MOBILE_ACCESS = {
  check: "/pac/mobile-access/check",
  list: "/pac/mobile-access",
  register: "/pac/mobile-access/register",
  manage: "/pac/mobile-access/manage",
} as const;

export interface PacMobileRegistration {
  /** Random, local to one installation and environment. Presentation only, never a credential. */
  installationId: string;
  deviceId?: string;
  kind: "phone" | "tablet";
  os: string;
  name: string;
}

export interface PacMobileDevice {
  key: string;
  /** Explicit confirmation must match the authority the server can actually revoke. */
  revokeMode?: "login" | "device" | "sessions";
  /** A trusted Connect key may be able to pair with no live session. */
  trusted?: boolean;
  deviceId: string | null;
  kind: "phone" | "tablet";
  os: string | null;
  name: string | null;
  firstAuthorizedAt: string;
  firstConnectedAt: string | null;
  lastConnectedAt: string | null;
  current: boolean;
  connected: boolean;
  /** Empty without a live session. Check trusted before treating it as history. */
  sessionIds: string[];
}

export interface PacMobileAccess {
  devices: PacMobileDevice[];
  forgottenDeviceIds?: string[];
  canManage: boolean;
}

export type PacMobileAction = "disconnect" | "revoke" | "forget";
