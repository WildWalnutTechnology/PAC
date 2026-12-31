/**
 * 远程屏幕会话协议 2 between pac-node, the ACO server and the PAC App
 * (pac-node/docs/screen-protocol-v2.md). Change it on all three sides at once.
 */

import type { PacWakeHelperAction, PacWakeHelperState, PacWakeResult } from "./wakeDevice.ts";

export type PacScreenMode = "view" | "control";
export interface PacScreenTab {
  readonly deviceId: string;
  readonly slug: string;
  readonly mode: PacScreenMode;
}
export type PacRemoteWindowAction = PacScreenMode | "files" | "terminal";
export const isPacRemoteWindowAction = (value: unknown): value is PacRemoteWindowAction =>
  value === "control" || value === "view" || value === "files" || value === "terminal";
export const remoteActionUsesScreen = (action: PacRemoteWindowAction = "control") =>
  action === "control" || action === "view";
export type PacScreenQuality = "auto" | "smooth" | "balanced" | "high" | "original";
export type PacScreenCodec = "jpeg" | "h264";
/** The user's preference, independent of the path negotiated for a session. */
export const PAC_SCREEN_ROUTES = ["normal", "weak", "global"] as const;
export type PacScreenRoute = (typeof PAC_SCREEN_ROUTES)[number];
/** Local MessagePort metadata only. Device control frames always arrive as JSON strings. */
export interface PacScreenPathReport {
  readonly screenPath: "p2p" | "turn";
}

export const PAC_SCREEN_QUALITIES: readonly PacScreenQuality[] = [
  "auto",
  "smooth",
  "balanced",
  "high",
  "original",
];

/** Frame types, the first byte of every binary WebSocket message and stdio frame. */
export const PAC_SCREEN_FRAME = {
  control: 0x01,
  video: 0x02,
  clipboard: 0x03,
  audio: 0x04,
  microphone: 0x05,
  /** One piece of a PNG on the clipboard: `id u8 | flags u8 | data`. */
  image: 0x06,
} as const;
/** `flags` of an image piece. */
export const PAC_SCREEN_IMAGE_FLAG = { first: 1, last: 2 } as const;
/**
 * Images travel in pieces, so keys and video pass between them. The receiver answers each piece
 * with `image_ack {id}`; the answer to the last one adds `done` and `ok`.
 */
export const PAC_SCREEN_IMAGE = {
  header: 2,
  piece: 32 * 1024,
  total: 8 * 1024 * 1024,
  /** The most pieces on their way without an acknowledgement. */
  window: 4,
} as const;
/** Files in one `clipboard_files` message, in either direction. */
/** One foreground screen and at most eight additional tabs in the same window. */
export const PAC_SCREEN_MAX_TABS = 9;
export const PAC_SCREEN_MAX_CLIPBOARD_FILES = 100;
/** Virtual displays one session may add, and displays a device may have with them. */
export const PAC_SCREEN_MAX_VIRTUAL_DISPLAYS = 3;
export const PAC_SCREEN_MAX_DISPLAYS = 5;
/** One mono channel of signed 16-bit little-endian PCM, only after per-session consent. */
export const PAC_SCREEN_AUDIO_RATE = 24_000;
export const PAC_SCREEN_VIDEO_CODEC = { jpeg: 0, h264: 1 } as const;
/** codec u8 | flags u8 | width u16 | height u16 | captureMs u64, then the data. */
export const PAC_SCREEN_VIDEO_HEADER_BYTES = 14;
/** Device pixels, per edge. 0 × 0 removes the display cap. */
export const PAC_SCREEN_MAX_VIEWPORT = 16_384;
/** CSS pixels per axis in one `precise` scroll. Without `precise`, `dx` and `dy` count 40 px lines. */
export const PAC_SCREEN_MAX_PRECISE_SCROLL = 1_200;
export interface PacScreenViewport {
  width: number;
  height: number;
}

/** Optional ceilings on a quality preset. Zero keeps that setting automatic. */
export interface PacScreenLimits {
  readonly maxEdge: number;
  /** 90, 120 and 144 need a manual, negotiated original-quality H.264 session. */
  readonly fps: number;
  /** H.264 encoder target, not network throughput. JPEG has no rate control. */
  readonly bitrateKbps: number;
}

export const PAC_SCREEN_DEFAULT_LIMITS: PacScreenLimits = { maxEdge: 0, fps: 0, bitrateKbps: 0 };

const isLimit = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && (n === 0 || (n >= min && n <= max));

export function isPacScreenLimits(value: unknown): value is PacScreenLimits {
  if (typeof value !== "object" || value === null) return false;
  const { maxEdge, fps, bitrateKbps } = value as Record<string, unknown>;
  return (
    isLimit(maxEdge, 640, 3840) &&
    (isLimit(fps, 5, 60) || fps === 90 || fps === 120 || fps === 144) &&
    isLimit(bitrateKbps, 500, 24_000)
  );
}

export function parsePacScreenLimits(value: unknown): PacScreenLimits | null {
  if (!isPacScreenLimits(value)) return null;
  const { maxEdge, fps, bitrateKbps } = value;
  return { maxEdge, fps, bitrateKbps };
}

export const PAC_SCREEN_LIMITS = {
  control: 64 * 1024,
  video: 8 * 1024 * 1024,
  clipboard: 1024 * 1024,
  audio: 4096,
  /** Exactly 20 ms of mono PCM at 24 kHz, controller to device, direct protocol only. */
  microphone: 960,
  image: 2 + 32 * 1024,
} as const;
/** The TCP port a device's pac-node listens on in the account network for direct sessions. */
export const PAC_SCREEN_DIRECT_PORT = 3780;

export interface PacScreenDisplay {
  index: number;
  width: number;
  height: number;
  main: boolean;
  /** Added by this session with `virtual_display`; it goes away with the session. */
  virtual?: true;
}

/** `share` in the answer of `pac-node screen info`; absent on a protocol 1 node. */
export interface PacScreenShareInfo {
  protocol: number;
  codecs: PacScreenCodec[];
  clipboard: boolean;
  direct: boolean;
  /** Supports --viewport before the first frame. Absent on older protocol 2 nodes. */
  initialViewport?: boolean;
  /** Supports --window: shares one window (a simulator, an app) instead of a display. */
  window?: boolean;
  displays: PacScreenDisplay[];
}

/** Longest `window` an open request may carry. */
export const PAC_SCREEN_MAX_WINDOW_QUERY = 200;

/**
 * `window` of an open request: a window id from `pac_link_windows`, an app name or text from a
 * window title, or one of these aliases for the simulators that ship with Xcode and Android Studio.
 */
export const PAC_SCREEN_WINDOW_ALIASES = ["ios-simulator", "android-emulator"] as const;

/** The window a window share shows, as the device announced it in `ready`. */
export interface PacScreenSharedWindow {
  id: number;
  app: string;
  title: string;
}

export interface PacScreenOpenOptions {
  mode: PacScreenMode;
  display?: number;
  quality?: PacScreenQuality;
  codec?: PacScreenCodec;
  viewport?: PacScreenViewport;
  /** Share only this window. Needs `share.window` from `screen info`. */
  window?: string;
  /** Preempt an existing screen sharing request or session when this controller is authorized. */
  takeover?: boolean;
}

export interface PacScreenReady {
  type: "ready";
  mode: PacScreenMode;
  /** 1 when the device runs a pac-node from before protocol 2: no settings, clipboard or displays. */
  protocol: number;
  displays: PacScreenDisplay[];
  display: number;
  quality: PacScreenQuality;
  codec: PacScreenCodec;
  clipboard: boolean;
  /** The device can limit outstanding JPEGs until the viewer acknowledges drawing them. */
  jpegAck?: true;
  /** The native receiver gets H.264 over RTC. PAC still carries controls, heartbeats and stats. */
  externalH264?: true;
  /** The device accepts paint acknowledgements for every codec (`frameAck`, preferred). */
  frameAck?: true;
  /** The device accepts per-session encoding ceilings in settings.limits. */
  limits?: true;
  /** One additional view from this verified controller while this session is active. */
  sideView?: true;
  /** Only a direct macOS host can offer higher H.264 capture targets. */
  highFps?: true;
  /** Optional full chroma JPEG, gated by the host's encoder probe and paint feedback. */
  jpeg444?: true;
  /** The local user allowed system audio for this connection. Still off until requested. */
  audio?: true;
  /** The device owner picked a playback device for this controller's microphone. */
  microphone?: true;
  /** The device syncs cursor shapes over `cursor` messages and leaves the cursor out of video. */
  cursor?: true;
  /** `settings.muteHost` silences the device's own output until the session ends. */
  muteHost?: true;
  /** `settings.lockOnEnd` locks the device when the controller leaves or the connection drops. */
  lockOnEnd?: true;
  /** The device accepts and, after `settings.clipboardImage`, sends image frames. */
  clipboardImage?: true;
  /** The device accepts `virtual_display` and reports changes with `displays`. */
  virtualDisplay?: true;
  /** `settings.hevc` encodes the H.264 channel as HEVC; frames and `codec` stay "h264". */
  hevc?: true;
  /** AV1 Main (8-bit) or HEVC Main10 with BT.2020 PQ. Both require explicit opt-in. */
  av1?: true;
  hdr?: true;
  /**
   * `settings.hevc444` switches the H.264 channel to HEVC 4:4:4. Direct connections only; the
   * device returns to 4:2:0 by itself, with a new `stream`, when it cannot keep up.
   */
  hevc444?: true;
  /** The device accepts scroll input with `precise: true`, in CSS pixels instead of lines. */
  preciseScroll?: true;
  /** Its owner allowed this controller to open a privacy screen with `settings.privacy`. */
  privacy?: true;
  /**
   * A folder on the device for files pasted by the controller. The nth `clipboard_files` message
   * names files uploaded to its subfolder n; the device then puts them on its clipboard.
   */
  clipboardFiles?: string;
  /** Folder bundles and positive acknowledgement of each paste batch. */
  clipboardFolders?: true;
  /** Controlled desktop can mount one signed, user-selected read-only folder. */
  drive?: true;
  /** Only this window is shared; `displays` then holds the window alone. */
  window?: PacScreenSharedWindow;
}

export interface PacScreenStream {
  type: "stream";
  codec: PacScreenCodec;
  /** `avc1.640028` for H.264, `jpeg` for JPEG. */
  codecString: string;
  width: number;
  height: number;
  fps: number;
  display: number;
  quality: PacScreenQuality;
  /** Only present once the host has verified the JPEG sampling factors. */
  jpeg444?: true;
  /** The H.264 channel carries HEVC; `codecString` starts with `hev1`. */
  hevc?: true;
  /** The video channel carries in-band low-overhead AV1 OBUs. */
  av1?: true;
  /** The HEVC channel carries 10-bit BT.2020 PQ. */
  hdr?: true;
  /** That HEVC keeps full chroma; `codecString` starts with `hev1.4`. */
  hevc444?: true;
}

export interface PacScreenDirectTicketInput {
  mode: PacScreenMode;
  /** The controller's own address in the account network. */
  controllerIp: string;
  hostControllerKey?: string;
}

export interface PacScreenDirectTicket {
  ticket: string;
  /** The screen host, which may be older than the direct listener, understands --viewport. */
  initialViewport?: boolean;
  /**
   * The device's address in the account network. Null when this cloud computer is not in that
   * network (relay-only mode). The App finds the device there by `hostname`.
   */
  host: string | null;
  /** The device's host name in the account network. */
  hostname: string;
  port: number;
}

export interface PacDeviceFileUploadResult {
  /** The path on the device the upload goes to; later pieces send this one back. */
  path: string;
  /** The whole file: `total` of a chunked upload, else the bytes of this request. */
  size: number;
  /** Bytes on the device so far; the upload is complete when it equals `size`. */
  received: number;
}

/**
 * The members of a DOM `MessagePort` the remote screen uses, declared here so the contracts
 * type-check without the DOM library. A real `MessagePort` is one.
 */
export interface PacMessagePortLike {
  // Method-shaped so a DOM handler type (taking a full MessageEvent) is accepted too.
  onmessage: { bivarianceHack(event: { readonly data: unknown }): void }["bivarianceHack"] | null;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
}

export interface PacAppUpdateStatus {
  id: string | null;
  state: "idle" | "checking" | "downloading" | "ready" | "installing" | "current" | "failed";
  version: string | null;
  error: string | null;
  at: string | null;
  /** Download progress while state === "downloading", when the App reports it. */
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  percent?: number;
}

export interface PacAppUpdateResult {
  device: string;
  state: "updated" | "current" | "pending" | "failed" | "unsupported";
  version: string | null;
  message: string;
}

/** Fixed milestones only. Never include a destination, a frame or an input event in a trace. */
export const PAC_SCREEN_STARTUP_STAGES = [
  "preload",
  "renderer",
  "checking",
  "connecting",
  "direct-ticket",
  "direct-open",
  "ice-p2p",
  "ice-turn",
  "direct-unavailable",
  "fallback",
  "recent-failure",
  "relay-ticket",
  "challenge",
  "proof-sent",
  "waiting",
  "ready",
  "first-video",
  "first-frame",
  "input-ready",
  "failed",
] as const;
export type PacScreenStartupStage = (typeof PAC_SCREEN_STARTUP_STAGES)[number];

/** A correlation id for the two GETs of one open. Never a credential or a screen ticket. */
export function isPacScreenOpenId(value: unknown): value is string {
  return typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(value);
}

/**
 * `window.desktopBridge.pac.remoteScreen` in the desktop App. Absent in a browser: direct
 * sessions need the App's own node in the account network.
 */
export interface PacRemoteScreenBridge {
  /** A client lock ends the current screen and requires an explicit reconnect. */
  onClientLocked?(listener: () => void): () => void;
  /** Local Wake-on-LAN from the main PAC App window, never through a cloud computer. */
  wakeDevice?(deviceId: string, mac: string): Promise<PacWakeResult>;
  /** Only for configuring this main window's own device as a Wake-on-LAN helper. */
  wakeHelper?(
    deviceId: string,
    action: PacWakeHelperAction,
    mac?: string,
  ): Promise<PacWakeHelperState>;
  /** Older desktop decoders reject audio over a direct connection. */
  readonly supportsAudioFrames?: boolean;
  /** Older desktop decoders reject clipboard images over a direct connection. */
  readonly supportsImageFrames?: boolean;
  /** Desktop broker can read folder selections and unpack clipboard downloads. */
  readonly supportsFolderPaste?: boolean;
  readonly supportsDrive?: boolean;
  /** Older viewers open the ordinary device path regardless of the requested strategy. */
  readonly supportsScreenRoutes?: boolean;
  /** The local native video subscriber is installed. The device must also accept it. */
  readonly supportsGlobalAcceleration?: boolean;
  /** Subscribe before requesting capture. Locking, suspending or signing out stops all viewers. */
  onMicrophoneStop?(listener: () => void): () => void;
  /** Recheck the current window, login and OS session on each explicit microphone start. */
  canStartMicrophone?(): Promise<boolean>;
  /** Only the dedicated desktop viewer can skip other workspaces during startup. */
  readonly standaloneWindow?: boolean;
  /** Elapsed time is measured in the desktop process, starting before window creation. */
  startupStage?(stage: PacScreenStartupStage): Promise<void>;
  /** Starts peer negotiation only. No screen port, ticket or device access. */
  prepareDirect?(computerId: string, deviceId: string, route?: PacScreenRoute): Promise<void>;
  /** This App's address in the account network of that cloud computer, or null when it has none. */
  localAddress(computerId: string): Promise<string | null>;
  /**
   * The address of the account's device with that host name, as this App's own node sees it;
   * null when the device is offline or not in the account network. Absent in older Apps.
   */
  deviceAddress?(hostname: string): Promise<string | null>;
  /**
   * Dials host:port through the App's node and sends `hello` as the first control frame.
   * The returned port carries binary frames (`type u8 | payload`, as on the relay WebSocket)
   * and JSON control messages as strings, in both directions; closing it ends the connection.
   */
  openDirect(input: {
    computerId: string;
    host: string;
    port: number;
    route?: PacScreenRoute;
    /** May only shorten the local deadline for this dial. */
    dialTimeoutMs?: number;
    /** A discarded port must not consume a ticket. Older Apps send hello immediately. */
    waitForPing?: boolean;
    /** Also receive a PacScreenPathReport if the local node knows the selected path. */
    reportPath?: boolean;
    hello: Record<string, unknown>;
  }): Promise<PacMessagePortLike>;
  /** Older hosts ignore the action and always request control. */
  readonly supportsWindowActions?: boolean;
  /** Only a newly created window can request a probe. Older apps return nothing. */
  openWindow(input: {
    environmentId: string;
    slug: string;
    name: string;
    deviceId?: string;
    action?: PacRemoteWindowAction;
    prepareScreen?: boolean;
    /** Epoch milliseconds for this click on the same machine. Used only for timing. */
    clickedAt?: number;
  }): Promise<string | null | void>;
  /**
   * Tells the desktop App whether the active remote screen owns keyboard shortcuts instead of the
   * application menu. Absent in older Apps.
   */
  setKeyboardCapture?(captured: boolean): Promise<void>;
  /**
   * A system-wide Electron accelerator that hides and shows every PAC window. It holds while this
   * window is open; null releases it. False when another app already owns the shortcut.
   */
  setBossKey?(accelerator: string | null): Promise<boolean>;
  /**
   * When this computer's clipboard holds files, delivers them to this page as a `paste` event and
   * resolves true. A page cannot read copied files any other way.
   */
  pasteFiles?(): Promise<boolean>;
  /** Brings the next remote screen window to the front. */
  focusNextWindow?(): Promise<void>;
  /** Track the user's screen tabs. Only open control tabs pin a native file target. */
  setSessionTab?(environmentId: string, tab: PacScreenTab, open: boolean): Promise<boolean>;
  /** Reopening a connected device selects that exact tab in its original window. */
  onSelectTab?(listener: (tab: PacScreenTab) => void): () => void;
  /** Restore with null. Only a dedicated macOS or Windows viewer can float. */
  setCompactWindow?(opacity: number | null): Promise<boolean>;
}

/** A read-only mapping addresses the native picker's root (0) and its issued nodes.
 * Remote requests cannot name a local path or ask to change the selection. */
export interface PacScreenDriveQuery {
  op: "list" | "read";
  node: number;
  offset: number;
  length: number;
}

export type PacScreenDriveEvent =
  | { type: "drive_request"; share: number; request: number; query: PacScreenDriveQuery }
  | { type: "drive_state"; share: number; state: "mounted"; label: string }
  | { type: "drive_state"; share: number; state: "failed" | "closed" };

export const isPacScreenDriveId = (id: unknown): id is number =>
  typeof id === "number" && Number.isInteger(id) && id > 0 && id <= 0xffff_ffff;

export function parsePacScreenDriveQuery(value: unknown): PacScreenDriveQuery | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { op, node, offset, length } = value as Record<string, unknown>;
  if (
    typeof node !== "number" ||
    !Number.isInteger(node) ||
    node < 0 ||
    node > 50_000 ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof length !== "number" ||
    !Number.isInteger(length)
  )
    return null;
  if (op === "list" && offset % 32 === 0 && offset <= 8192 && length === 0)
    return { op, node, offset, length };
  if (
    op === "read" &&
    node > 0 &&
    length > 0 &&
    length <= 32768 &&
    offset + length <= 8 * 1024 ** 4
  )
    return { op, node, offset, length };
  return null;
}

/** The empty string is an explicit denial. Successful replies carry up to 32 KiB. */
export function isPacScreenDrivePayload(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 43692 &&
    value.length % 4 === 0 &&
    (value.length < 43692 || value.endsWith("=")) &&
    /^[a-zA-Z0-9+/]*={0,2}$/u.test(value)
  );
}

export function parsePacScreenDriveEvent(
  message: Record<string, unknown>,
): PacScreenDriveEvent | null {
  const { type, share, request, state, label } = message;
  if (!isPacScreenDriveId(share)) return null;
  if (type === "drive_request" && isPacScreenDriveId(request)) {
    const query = parsePacScreenDriveQuery(message.query);
    return query && { type, share, request, query };
  }
  if (type !== "drive_state") return null;
  if (state === "closed" || state === "failed") return { type, share, state };
  if (state === "mounted" && typeof label === "string" && /^(?:PAC|[D-Z]:)$/u.test(label))
    return { type, share, state, label };
  return null;
}

/** Match the optional format to the in-band header before constructing a decoder. */
export function validPacScreenVideoFormat(message: Record<string, unknown>): boolean {
  const { av1, hdr, hevc, hevc444, codec, codecString } = message;
  if (
    (av1 !== undefined && typeof av1 !== "boolean") ||
    (hdr !== undefined && typeof hdr !== "boolean")
  )
    return false;
  if (typeof codecString === "string" && /^av01\./iu.test(codecString) && av1 !== true)
    return false;
  if (av1 !== true && hdr !== true) return true;
  if (codec !== "h264" || typeof codecString !== "string" || hevc444 === true) return false;
  if (av1 === true)
    return (
      hdr !== true && hevc !== true && /^av01\.0\.(?:[01]\d|2[0-3]|31)[MH]\.08$/u.test(codecString)
    );
  return (
    hevc === true &&
    /^hev1\.2\.[0-9A-F]{1,8}\.[LH]\d{1,3}(?:\.[0-9A-F]{1,2}){0,6}$/iu.test(codecString)
  );
}
