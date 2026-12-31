import {
  COMPUTER_LINK,
  isScreenTargetId,
  type PacScreenDriveEvent,
  isPacScreenDriveId,
  isPacScreenDrivePayload,
  parsePacScreenDriveEvent,
  parsePacScreenLimits,
  PAC_SCREEN_FRAME,
  PAC_SCREEN_IMAGE,
  PAC_SCREEN_MAX_CLIPBOARD_FILES,
  PAC_SCREEN_LIMITS,
  PAC_SCREEN_MAX_VIEWPORT,
  type PacRemoteScreenBridge,
  type PacScreenCodec,
  type PacScreenDirectTicket,
  type PacScreenDisplay,
  type PacScreenSharedWindow,
  type PacScreenLimits,
  type PacScreenMode,
  type PacScreenPathReport,
  type PacScreenQuality,
  type PacScreenRoute,
  type PacScreenStartupStage,
  type PacScreenStream,
  type PacScreenViewport,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";

import { isPacApiError, type PacApi } from "../api";
import { pacLinkPath } from "../workspace/computerLink.logic";
import { mobileController, mobileScreenTransport, type MobileScreen } from "./mobileScreen";
import { canDecodeHevc, canDecodeManualVideo, type ManualVideo } from "./remoteScreenDecoder";
import type { HevcChoice } from "./remoteScreenPrefs";
import {
  encodeClipboardFrame,
  encodeImagePiece,
  parseControlMessage,
  parseScreenFrame,
  readCursor,
  readDeviceStats,
  readClipboardFiles,
  readDisplays,
  readReady,
  readStream,
  type DeviceStats,
  type ScreenCursor,
  type CopiedDeviceFiles,
  type ScreenImagePiece,
  type ScreenVideoFrame,
} from "./remoteScreenProtocol";
import { createStatsMeter, type ScreenStats } from "./remoteScreenStats";
import {
  portTransport,
  relayTransport,
  type ScreenMessagePort,
  type ScreenTransport,
  type ScreenTransportHandlers,
} from "./remoteScreenTransport";
import { remoteUnlockGrant, type RemoteUnlockGrant } from "./remoteUnlockGrant";
import { createScreenTicketIssuer } from "./screenController";

export type ScreenMode = PacScreenMode;
/** The path a session actually took. */
export type ScreenPath = "direct" | "relay";

interface Point {
  x: number;
  y: number;
}

export type ScreenInput =
  | ({ kind: "move" } & Point)
  | ({ kind: "down" | "up"; button: number; clicks: number } & Point)
  /** Whole lines, or CSS pixels with `precise` for a device that supports it. */
  | ({ kind: "scroll"; dx: number; dy: number; precise?: true } & Point)
  | { kind: "keydown" | "keyup"; code: string }
  | { kind: "reset" };

export interface ScreenSettings {
  readonly quality?: PacScreenQuality;
  readonly limits?: PacScreenLimits;
  readonly audio?: boolean;
  readonly microphone?: boolean;
  readonly jpeg444?: boolean;
  readonly display?: number;
  readonly codec?: PacScreenCodec;
  readonly clipboard?: boolean;
  readonly muteHost?: boolean;
  readonly lockOnEnd?: boolean;
  readonly hevc?: HevcChoice;
  readonly hevc444?: boolean;
  readonly manualVideo?: ManualVideo | null;
  readonly privacy?: boolean;
  /** Only down: a session never goes from viewing to control. */
  readonly mode?: "view";
}

/** What this session may do to the device besides input. All false while only viewing. */
export interface HostControls {
  readonly supportsMute: boolean;
  readonly muted: boolean;
  readonly supportsLock: boolean;
  /** Local UI only. A submission acknowledgment is not proof of an unlocked desktop. */
  readonly unlock: "locked" | "checking" | "ready" | "sent" | "unavailable" | "unconfirmed" | null;
  readonly autoUnlock: "off" | "on" | null;
  readonly lockOnEnd: boolean;
  readonly supportsDrive: boolean;
  readonly supportsVirtualDisplays: boolean;
  /** A virtual display is being added or removed. */
  readonly changingDisplays: boolean;
  /** Why the last change failed: `limit`, `failed`, `mute_failed`. */
  readonly problem: string | null;
  /** The owner of the device allowed this controller to cover its screen. */
  readonly supportsPrivacy: boolean;
  /** `pending` until the device confirms that its screen is covered. */
  readonly privacy: "off" | "pending" | "on";
  readonly privacyFailed: boolean;
}

const NO_HOST_CONTROLS: HostControls = {
  supportsMute: false,
  muted: false,
  supportsLock: false,
  unlock: null,
  autoUnlock: null,
  lockOnEnd: false,
  supportsDrive: false,
  supportsVirtualDisplays: false,
  changingDisplays: false,
  problem: null,
  supportsPrivacy: false,
  privacy: "off",
  privacyFailed: false,
};

export type HevcFallback = "failed" | "slow" | "color";

export interface ScreenSessionState {
  readonly phase: "connecting" | "waiting" | "ready" | "ended" | "failed";
  /** The connection is still open, but it is unsafe to act on the last picture. */
  readonly stalled: boolean;
  readonly message: string | null;
  /** Machine error code from the ticket route or session error frame, when available. */
  readonly errorCode: string | null;
  readonly controllerFingerprint: string | null;
  /** What the device granted; null until `ready`. */
  readonly mode: ScreenMode | null;
  /** 1 for a device from before protocol 2: no settings, displays or clipboard. */
  readonly protocol: number | null;
  readonly path: ScreenPath | null;
  /** Only true after the approved host moves H.264 off the PAC control link. */
  readonly rtcVideo: boolean;
  readonly rtcInput: boolean;
  /** Selected ICE pair on the device channel. null for ACO or an older desktop App. */
  readonly devicePath: PacScreenPathReport["screenPath"] | null;
  readonly displays: readonly PacScreenDisplay[];
  readonly display: number | null;
  /** The only window shown, when this session shares one window instead of a display. */
  readonly sharedWindow: PacScreenSharedWindow | null;
  /** The requested monitor has not presented a decoded frame yet. */
  readonly switchingDisplay: number | null;
  readonly quality: PacScreenQuality | null;
  readonly supportsSideView: boolean;
  readonly supportsLimits: boolean;
  readonly supportsHighFps: boolean;
  /** Per connection. The saved limit stays at or below 60 even during a manual boost. */
  readonly highFpsRequest: { readonly fps: number; readonly reduced: boolean } | null;
  /** Both ends can use HEVC in place of H.264. */
  readonly supportsHevc: boolean;
  readonly supportsAv1: boolean;
  readonly supportsHdr: boolean;
  readonly manualVideo: ManualVideo | null;
  readonly videoFallback: ManualVideo | "hevc" | null;
  /** Both ends can use HEVC 4:4:4 on this connection. Off until asked for, once per connection. */
  readonly supportsHevc444: boolean;
  readonly hevc444Requested: boolean;
  /** Why this session left HEVC, or only its 4:4:4 color. */
  readonly hevcFallback: HevcFallback | null;
  readonly supportsPreciseScroll: boolean;
  readonly supportsJpeg444: boolean;
  readonly jpeg444Requested: boolean;
  readonly supportsAudio: boolean;
  readonly audio: boolean;
  readonly supportsMicrophone: boolean;
  readonly microphone: boolean;
  readonly codec: PacScreenCodec | null;
  /** The device syncs its clipboard in this session. */
  readonly clipboard: boolean;
  readonly clipboardReason: string | null;
  /** The device leaves the cursor out of the video and syncs its shape (`cursor` messages). */
  readonly cursorSync: boolean;
  /** The CSS `cursor` value for the remote cursor while controlling; null until the first shape. */
  readonly cursor: string | null;
  readonly stream: PacScreenStream | null;
  readonly stats: ScreenStats | null;
  readonly device: DeviceStats | null;
  readonly host: HostControls;
}

export const INITIAL_SCREEN_STATE: ScreenSessionState = {
  phase: "connecting",
  stalled: false,
  message: null,
  errorCode: null,
  controllerFingerprint: null,
  mode: null,
  protocol: null,
  path: null,
  rtcVideo: false,
  rtcInput: false,
  devicePath: null,
  displays: [],
  display: null,
  sharedWindow: null,
  switchingDisplay: null,
  quality: null,
  supportsSideView: false,
  supportsLimits: false,
  supportsHighFps: false,
  highFpsRequest: null,
  supportsHevc: false,
  supportsAv1: false,
  supportsHdr: false,
  manualVideo: null,
  videoFallback: null,
  supportsHevc444: false,
  hevc444Requested: false,
  hevcFallback: null,
  supportsPreciseScroll: false,
  supportsJpeg444: false,
  jpeg444Requested: false,
  supportsAudio: false,
  audio: false,
  supportsMicrophone: false,
  microphone: false,
  codec: null,
  clipboard: false,
  clipboardReason: null,
  cursorSync: false,
  cursor: null,
  stream: null,
  stats: null,
  device: null,
  host: NO_HOST_CONTROLS,
};

export interface RemoteScreenRequest {
  readonly api: PacApi;
  readonly slug: string;
  /** The device's id (tnd_…), which the device checks the controller's proof against. */
  readonly target: string;
  /** The controller's foreground chat. Never included in tickets or sent to the device. */
  readonly unlockThread?: string | undefined;
  readonly mode: ScreenMode;
  /** Relay is internal to the cloud desktop, single-window shares and assistance. */
  readonly route: PacScreenRoute | "relay";
  /** Only for the first relay attempt after the combined access check. */
  readonly opening?: ScreenOpening | undefined;
  /** Explicit false means the device has no direct listener. */
  readonly directAvailable?: boolean | undefined;
  readonly quality: PacScreenQuality;
  readonly limits?: PacScreenLimits | undefined;
  readonly clipboard: boolean;
  /** Applied as soon as the device grants control. */
  readonly muteHost?: boolean;
  readonly lockOnEnd?: boolean;
  /** When to use HEVC; undefined never offers it. */
  readonly hevc?: HevcChoice | undefined;
  /** Virtual displays of the previous connection to add again: they went away with it. */
  readonly virtualDisplays?: number;
  /** "jpeg" when this computer cannot decode H.264; otherwise the device picks. */
  readonly codec?: PacScreenCodec | undefined;
  /**
   * Share only this window (`--window`). It always goes through the cloud computer, which checks
   * that the device's PAC App supports it; an older direct listener would show the whole screen.
   */
  readonly window?: string | undefined;
  /** Preempt an existing screen sharing request or session when authorized. */
  readonly takeover?: boolean | undefined;
  /** The desktop App's id of the cloud computer, for the direct connection. */
  readonly computerId: string | null;
  readonly bridge: PacRemoteScreenBridge | null;
  readonly mobile?: MobileScreen | null | undefined;
  /** Guard touch input on both device and cloud desktop streams. */
  readonly touch?: boolean;
  readonly phoneViewer?: boolean;
  /**
   * The Agent 电脑: open this WebSocket on the cloud computer itself. There is no device, so no
   * ticket, controller proof or direct path; everything after the socket opens is the same.
   */
  readonly socketUrl?: (() => Promise<string>) | undefined;
}

/** The Agent 电脑 never challenges the controller; a challenge on that path is refused. */
const refuseProof: ProveHost = () => Promise.reject(new Error("unexpected controller challenge"));

export interface RemoteScreenEvents {
  readonly startup?: (stage: PacScreenStartupStage) => void;
  readonly state: (state: ScreenSessionState) => void;
  readonly stream: (stream: PacScreenStream) => void;
  readonly video: (frame: ScreenVideoFrame) => void;
  readonly audio?: (samples: Int16Array) => void;
  readonly clipboard: (text: string) => void;
  /** A PNG copied on the device. Images stay off without this listener. */
  readonly clipboardImage?: (png: Uint8Array<ArrayBuffer>) => void;
  /** Files copied on the device. The device is not asked for them without this listener. */
  readonly drive?: (event: PacScreenDriveEvent) => void;
  readonly clipboardFiles?: (copied: CopiedDeviceFiles) => void;
}

export interface RemoteScreenDeps {
  readonly now?: () => number;
  readonly relay?: (url: string, handlers: ScreenTransportHandlers) => ScreenTransport;
  readonly port?: (port: ScreenMessagePort, handlers: ScreenTransportHandlers) => ScreenTransport;
  readonly directTimeoutMs?: number;
  readonly canDecodeManualVideo?: (format: ManualVideo) => Promise<boolean>;
  readonly canDecodeHevc?: (full444?: boolean) => Promise<boolean>;
}

export interface ScreenSession {
  stop(): void;
  send(input: ScreenInput): void;
  /** A live chat request carries its original deadline. Manual clicks never queue. */
  prepareUnlock(requestUntil?: number): void;
  cancelUnlock(): void;
  revokeAutoUnlock(): void;
  submitUnlock(password: string, remember?: boolean): boolean;
  settings(change: ScreenSettings): void;
  /**
   * The area the picture is shown in, in device pixels; 0 × 0 for no limit (original size). The
   * device encodes no larger than this, so a small window costs less time and bandwidth.
   */
  viewport(width: number, height: number): void;
  keyframe(): void;
  /** This computer cannot decode the HEVC stream: leaves 4:4:4 first, then HEVC. */
  hevcFailed(): void;
  videoFailed(format: ManualVideo): void;
  /** Sends text to the device's clipboard; false when the session cannot now. */
  sendClipboard(text: string): boolean;
  /** Sends a PNG to the device's clipboard; true once the device has written it there. */
  sendClipboardImage(png: Uint8Array): Promise<boolean>;
  /** Where the next pasted files belong on the device; null when it does not take files. */
  clipboardFolder(): string | null;
  /** Puts files uploaded to `clipboardFolder()` on the device's clipboard. */
  sendClipboardFiles(paths: readonly string[], archive?: boolean): Promise<boolean>;
  supportsClipboardFolders(): boolean;
  mapDrive(share: number, enabled: boolean): boolean;
  replyDrive(share: number, request: number, payload: string): boolean;
  packClipboardFiles(offer: number): Promise<string | null>;
  /** Adds a virtual display and shows it. */
  addVirtualDisplay(): void;
  removeVirtualDisplay(display: number): void;
  sendMicrophone(samples: Uint8Array<ArrayBuffer>): void;
  painted(decodeMs: number, display?: number): void;
  dropped(): void;
}

const PING_MS = 2_000;
/** A piece of an image nobody acknowledges for this long ends the image, not the session. */
const IMAGE_ACK_MS = 10_000;
const STATS_MS = 1_000;
const STALL_MS = 2 * PING_MS;
const RECOVERY_PING_MS = 300;
/** Idle links still exchange pings every two seconds. */
const SILENCE_MS = 15_000;
const DIRECT_TIMEOUT_MS = 5_000;
// Mobile negotiates ICE before requesting a ticket. Desktop dials after issuance.
const MOBILE_ICE_TIMEOUT_MS = 15_000;
const DESKTOP_DIAL_TIMEOUT_MS = 30_000;
const FIRST_DIAL_MS = 20_000;
const MIN_RETRY_MS = 5_000;
const DEVICE_REPLY_MS = 2_000;
/** "auto" HEVC: a direct path with a round trip above this leaves the local network. */
const HEVC_FAR_RTT_MS = 20;
/** "auto" HEVC: pictures with a longer edge than this need the saved bitrate on any path. */
const HEVC_LARGE_EDGE = 2_560;
/** Seconds in a row before a far path starts, or slow decoding ends, HEVC. */
const HEVC_SETTLE_TICKS = 3;
/** Decoding may overlap the next frame a little before it counts as too slow. */
const HEVC_SLOW_FRAMES = 1.5;
const HEVC_444_START_MS = 5_000;
const RELAY_OPEN_MS = 15_000;
/** Dropping a key-up while the link is slow would leave the remote key pressed. */
const MAX_INPUT_BACKLOG = 64 * 1024;
/** One negotiated clipboard frame (0x03 type byte + 1 MiB UTF-8 payload). */
const MAX_CLIPBOARD_FRAME = PAC_SCREEN_LIMITS.clipboard + 1;
const MAX_TOTAL_BACKLOG = MAX_INPUT_BACKLOG + MAX_CLIPBOARD_FRAME;

type IssueTicket = ReturnType<typeof createScreenTicketIssuer>;
type ProveHost = Awaited<ReturnType<IssueTicket>>["proveHost"];
export interface ScreenOpening {
  take(
    request: Pick<RemoteScreenRequest, "api" | "slug" | "target" | "mode">,
    signal: AbortSignal,
  ): { ticket: string; proveHost: ProveHost } | null;
}

/** One outstanding operation in each direction. A reply belongs to the link that sent it. */
function clipboardReply<T>() {
  let pending: { id: number; finish: (result: T | null) => void } | null = null;
  return {
    get busy() {
      return pending !== null;
    },
    wait(id: number, timeout: number) {
      return new Promise<T | null>((resolve) => {
        const finish = (value: T | null) => {
          clearTimeout(timer);
          pending = null;
          resolve(value);
        };
        const timer = setTimeout(() => finish(null), timeout);
        pending = { id, finish };
      });
    },
    receive(id: unknown, result: T | null) {
      if (pending?.id === id) pending?.finish(result);
    },
    stop() {
      pending?.finish(null);
    },
  };
}
interface Link {
  readonly fileAck: ReturnType<typeof clipboardReply<boolean>>;
  readonly packed: ReturnType<typeof clipboardReply<string>>;
  readonly granted: ScreenMode | null;
  readonly protocol: number;
  readonly open: boolean;
  readonly canUnlock: boolean;
  sendJson(value: Record<string, unknown>): void;
  /** Sends an input frame; returns false when non-clipboard backlog exceeds MAX_INPUT_BACKLOG. */
  sendInput(input: ScreenInput): boolean;
  /** Sends a clipboard frame with per-type backpressure; returns false if the link is busy. */
  sendClipboard(bytes: Uint8Array<ArrayBuffer>): boolean;
  sendClipboardImage(png: Uint8Array): Promise<boolean>;
  sendMicrophone(samples: Uint8Array<ArrayBuffer>): void;
  viewOnly(): void;
  dispose(): void;
}

interface LinkHooks {
  readonly opened?: () => void;
  /** The device answered (a challenge or `ready`): this path works. */
  readonly signed: () => void;
  readonly lost: (message: string | null, ended: boolean, errorCode?: string | null) => void;
}

interface DirectFailure {
  readonly message: string | null;
  readonly code: string | null;
  readonly refused?: boolean;
  readonly retry?: { readonly deadline: number; readonly spentTicket: string };
}

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : null;

/** The pixel width of a PNG from its IHDR (bytes 16..19), or null when it is not a PNG. */
function pngPixelWidth(base64: string): number | null {
  try {
    // 28 base64 chars decode to 21 bytes: signature (8) + IHDR length/type (8) + width (4) + 1.
    const bytes = Uint8Array.from(atob(base64.slice(0, 28)), (c) => c.charCodeAt(0));
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (bytes.length < 20 || signature.some((b, i) => bytes[i] !== b)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    return width > 0 ? width : null;
  } catch {
    return null;
  }
}

/**
 * The CSS `cursor` value for a `cursor` message. The PNG arrives only the first time an id
 * appears; repeats and unknown ids fall back to the cached value or `default`.
 */
function cursorCss(cursor: ScreenCursor, cache: Map<string, string>): string {
  if (cursor.png !== null) {
    const pixels = pngPixelWidth(cursor.png);
    if (pixels !== null) {
      const scale = Math.round((pixels / cursor.width) * 100) / 100;
      const value = `image-set(url("data:image/png;base64,${cursor.png}") ${scale}x) ${Math.max(0, Math.round(cursor.hotX))} ${Math.max(0, Math.round(cursor.hotY))}, default`;
      cache.set(cursor.id, value);
      return value;
    }
  }
  return cache.get(cursor.id) ?? "default";
}

/** An ACO from before this route answers 404 for it. */
export const isMissingScreenRoute = (error: unknown, path: string) =>
  isPacApiError(error) &&
  error.status === 404 &&
  error.code === "not_found" &&
  error.originalMessage === `No PAC route ${path}.`;

/**
 * One remote screen session (screen-protocol-v2.md 4–7): reaches the device straight over the
 * account network or through the cloud computer, proves this controller, and then carries
 * control messages, video and clipboard frames whatever the path.
 */
export function startRemoteScreen(
  request: RemoteScreenRequest,
  events: RemoteScreenEvents,
  deps: RemoteScreenDeps = {},
): ScreenSession {
  const now = deps.now ?? (() => performance.now());
  const openRelay = deps.relay ?? relayTransport;
  const openPort = deps.port ?? portTransport;
  const { api, slug, target, mode: requested } = request;
  const globalVideo = request.route === "global";
  // A prior JPEG fallback or a cached decoder probe only applies to ordinary video.
  const initialCodec = globalVideo ? "h264" : request.codec;
  const mobile = request.bridge === null && isScreenTargetId(target) ? request.mobile : null;
  const native = request.bridge ?? mobile;
  const abort = new AbortController();
  const meter = createStatsMeter(
    request.touch &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
      ? window
      : undefined,
  );
  const wanted = {
    quality: globalVideo ? "high" : request.quality,
    clipboard: request.clipboard,
    audio: false,
    microphone: false,
  };
  let fastLimits: PacScreenLimits | null = null;
  let fastDeadline: number | null = null;
  let restoreCodec: PacScreenCodec | null = null;
  let colorDeadline: number | null = null;
  let wantedHevc: HevcChoice = request.hevc ?? "off";
  let hevcOn = false;
  let farTicks = 0;
  let slowTicks = 0;
  let hevc444Deadline: number | null = null;
  let videoDeadline: number | null = null;
  // Through the cloud computer the picture crosses a relay, where the original level's bitrate
  // arrives late (docs/cloudflare-network.md has the measurements): ask for the level below it.
  // The direct path between two devices keeps what was chosen.
  const sendable = (quality: PacScreenQuality): PacScreenQuality =>
    state.path === "relay" && quality === "original" ? "high" : quality;
  let wantedViewport: PacScreenViewport | null = null;
  // The manual HD tier keeps detail for a later pinch even on a phone in
  // portrait. FitViewport preserves aspect and never enlarges the source.
  // Only raise the viewport ceiling, never a device or user stream limit.
  const hdViewport = { width: 2560, height: 2560 };
  const encoderViewport = (codec: PacScreenCodec | null | undefined) =>
    request.touch && wanted.quality === "high" && codec === "h264" ? hdViewport : wantedViewport;
  // Still send the latest size at ready for older peers and resizes during consent.
  const initialViewport = () => {
    const viewport = encoderViewport(initialCodec ?? "h264");
    return viewport && viewport.width > 0 && viewport.height > 0 ? { viewport } : {};
  };
  let state = INITIAL_SCREEN_STATE;
  let displayDeadline: number | null = null;
  let inputDisplay: number | undefined;
  let restoreDisplays = request.virtualDisplays ?? 0;
  let showAdded = false;
  let clipboardFolder: string | null = null;
  let clipboardBatch = 1;
  let folders = false;
  let driveShare: number | null = null;
  let active: Link | null = null;
  let unlockUsed = false;
  let waitingUntil: number | undefined;
  let grant: RemoteUnlockGrant | null = null;
  let approvedRequest = false;
  let submitted = false;
  let unlockGeneration = 0;
  let unlockTimer: ReturnType<typeof setTimeout> | undefined;
  let relayDeadline: ReturnType<typeof setTimeout> | undefined;
  let startup: { rttMs: number; arrivedAt?: number; paintedAt?: number } | null = null;

  // An open socket is not a usable screen. Allow time for consent, then
  // start a separate deadline for the first decoded picture. Stats and
  // repeated ready messages must not extend either deadline.
  let openingDeadline: ReturnType<typeof setTimeout> | undefined;
  const emit = (patch: Partial<ScreenSessionState>) => {
    const before = state;
    state = { ...state, ...patch };
    if (
      request.phoneViewer &&
      !abort.signal.aborted &&
      (state.phase !== before.phase || state.controllerFingerprint !== before.controllerFingerprint)
    ) {
      clearTimeout(openingDeadline);
      if (state.phase === "waiting") {
        openingDeadline = setTimeout(
          () => fail(null, state.controllerFingerprint ? "approval_timeout" : "handshake_timeout"),
          60_000,
        );
      } else if (state.phase === "ready") {
        openingDeadline = setTimeout(() => fail(null, "first_frame_timeout"), 20_000);
      }
    }
    events.state(state);
  };
  const restoreColor = () => {
    if (!restoreCodec) return;
    active?.sendJson({
      type: "settings",
      jpeg444: false,
      quality: wanted.quality,
      codec: restoreCodec,
    });
    restoreCodec = null;
    colorDeadline = null;
    emit({ jpeg444Requested: false });
  };
  /** Once "auto" has chosen HEVC it stays: each change of codec costs a new key frame. */
  const updateHevc = (keep = true) => {
    if (!state.supportsHevc || state.hevc444Requested || state.manualVideo !== null) return;
    const { stream } = state;
    const useful =
      (stream?.codec ?? state.codec) === "h264" &&
      (stream?.fps ?? 0) <= 60 &&
      (state.path === "relay" ||
        state.devicePath === "turn" ||
        farTicks >= HEVC_SETTLE_TICKS ||
        Math.max(stream?.width ?? 0, stream?.height ?? 0) > HEVC_LARGE_EDGE);
    const on = wantedHevc === "on" || (wantedHevc === "auto" && ((keep && hevcOn) || useful));
    if (on === hevcOn) return;
    hevcOn = on;
    slowTicks = 0;
    active?.sendJson({ type: "settings", hevc: on });
  };
  const stopHevc444 = (fallback: HevcFallback | null) => {
    if (!state.hevc444Requested) return;
    hevc444Deadline = null;
    slowTicks = 0;
    active?.sendJson({ type: "settings", hevc444: false });
    emit({ hevc444Requested: false, ...(fallback ? { hevcFallback: fallback } : {}) });
    updateHevc();
  };
  const leaveHevc = (reason: "failed" | "slow") => {
    if (state.stream?.hevc444) return stopHevc444("color");
    if (!hevcOn) return;
    wantedHevc = "off";
    updateHevc();
    emit({ hevcFallback: reason });
  };
  // Manual choices are scoped to a single connection. An encoder or decoder
  // failure must not trigger another automatic upgrade on the next stats tick.
  const leaveManualVideo = (failed = false) => {
    const format = state.manualVideo;
    if (!format) return;
    videoDeadline = null;
    slowTicks = 0;
    active?.sendJson({ type: "settings", [format]: false });
    if (failed) wantedHevc = "off";
    emit({ manualVideo: null, videoFallback: failed ? format : null });
    if (!failed) updateHevc(false);
  };
  const chooseVideo = (format: ManualVideo | null) => {
    if (format === state.manualVideo) return;
    if (format === null) return leaveManualVideo();
    if (
      (format === "av1" ? !state.supportsAv1 : !state.supportsHdr) ||
      (state.stream?.codec ?? state.codec) !== "h264" ||
      restoreCodec ||
      fastLimits ||
      state.stalled
    )
      return;
    const previous = state.manualVideo;
    videoDeadline = now() + 5000;
    hevc444Deadline = null;
    slowTicks = 0;
    const change = {
      ...(previous ? { [previous]: false } : {}),
      ...(hevcOn ? { hevc: false } : {}),
      ...(state.hevc444Requested ? { hevc444: false } : {}),
      [format]: true,
    };
    hevcOn = false;
    emit({ manualVideo: format, hevc444Requested: false, videoFallback: null, hevcFallback: null });
    active?.sendJson({ type: "settings", ...change });
  };
  const checkHevc = (stats: ScreenStats) => {
    if (hevc444Deadline !== null && now() >= hevc444Deadline) stopHevc444("color");
    farTicks = (stats.rttMs ?? 0) > HEVC_FAR_RTT_MS ? farTicks + 1 : 0;
    const { stream } = state;
    // A second with only a few frames says little about sustained decoding.
    if (stream && (stream.hevc || stream.av1) && stats.fps + stats.dropped >= 5) {
      const interval = 1_000 / Math.min(stream.fps || 60, 60);
      const slow = stats.decodeMs > HEVC_SLOW_FRAMES * interval || stats.dropped > stats.fps;
      slowTicks = slow ? slowTicks + 1 : 0;
      if (slowTicks >= HEVC_SETTLE_TICKS) {
        if (state.manualVideo && stream[state.manualVideo]) return leaveManualVideo(true);
        if (!stream.av1 && !stream.hdr) return leaveHevc("slow");
      }
    }
    updateHevc();
  };
  const finish = (patch: Partial<ScreenSessionState>) => {
    if (abort.signal.aborted) return;
    clearTimeout(relayDeadline);
    clearTimeout(openingDeadline);
    clearTimeout(unlockTimer);
    ++unlockGeneration;
    grant?.discard();
    abort.abort();
    meter.dispose();
    active?.dispose();
    emit({
      ...patch,
      rtcVideo: false,
      stalled: false,
      switchingDisplay: null,
      supportsAudio: false,
      audio: false,
      supportsMicrophone: false,
      microphone: false,
      supportsHighFps: false,
      highFpsRequest: null,
      supportsJpeg444: false,
      jpeg444Requested: false,
      supportsHevc444: false,
      supportsAv1: false,
      supportsHdr: false,
      manualVideo: null,
      hevc444Requested: false,
      host: NO_HOST_CONTROLS,
    });
  };
  const setHost = (patch: Partial<HostControls>) => emit({ host: { ...state.host, ...patch } });
  const unlockLink = () =>
    !abort.signal.aborted &&
    !state.stalled &&
    state.switchingDisplay === null &&
    state.phase === "ready" &&
    active?.canUnlock &&
    !unlockUsed
      ? active
      : null;
  const approvalState = (): HostControls["autoUnlock"] =>
    grant === null ? null : grant.approved() ? "on" : "off";
  const clearAttempt = () => {
    waitingUntil = undefined;
    ++unlockGeneration;
    clearTimeout(unlockTimer);
    submitted = false;
    approvedRequest = false;
    grant?.discard();
  };
  const cancelUnlock = () => {
    waitingUntil = undefined;
    if (state.host.unlock !== "checking" && state.host.unlock !== "ready") return;
    clearAttempt();
    if (active?.open && active.granted === "control") active.sendJson({ type: "unlock_cancel" });
    setHost({ unlock: "locked", autoUnlock: approvalState() });
  };
  const unlockFailed = (result: "unavailable" | "unconfirmed") => {
    // A rejected preflight never used the grant. Only a submission can spend it.
    if (result === "unconfirmed" && approvedRequest) grant?.revoke();
    clearAttempt();
    setHost({ unlock: result, autoUnlock: approvalState() });
  };
  const sendEntry = (bytes: Uint8Array, remember = false) => {
    const link = unlockLink();
    if (!link || !bytes.length || bytes.length > 1024) return false;
    if (remember) grant?.stage(bytes);
    // Exactly one submission per lock. Never queue a credential as ordinary input.
    unlockUsed = true;
    clearTimeout(unlockTimer);
    unlockTimer = setTimeout(() => {
      if (state.host.unlock === "sent") unlockFailed("unconfirmed");
    }, 8_000);
    setHost({ unlock: "sent" });
    try {
      link.sendJson({ type: "unlock_submit", password: btoa(String.fromCharCode(...bytes)) });
      return true;
    } catch {
      unlockFailed("unconfirmed");
      return false;
    }
  };
  const fieldReady = () => {
    clearTimeout(unlockTimer);
    if (!approvedRequest || !grant) {
      unlockTimer = setTimeout(cancelUnlock, 60_000);
      setHost({ unlock: "ready" });
      return;
    }
    // Only an accepted, fresh request from the enrolled chat reaches this path.
    // Recheck the same live connection after local decryption, including cancellation.
    const generation = unlockGeneration;
    const viewer = active;
    unlockTimer = setTimeout(cancelUnlock, 10_000);
    void grant
      .use(
        (bytes) =>
          generation === unlockGeneration &&
          active === viewer &&
          state.host.unlock === "checking" &&
          approvedRequest &&
          sendEntry(bytes),
      )
      .then((sent) => {
        if (!sent && generation === unlockGeneration) unlockFailed("unavailable");
      });
  };
  const prepareUnlock = (requestUntil?: number) => {
    waitingUntil = undefined;
    if (requestUntil !== undefined && !(Date.now() < requestUntil)) return;
    const link = unlockLink();
    if (!link) return;
    // A controller can still show the previous frame while the Mac is waking.
    // Only wait for a fresh locked state, never carry the request past an unlock.
    if (state.host.unlock === null) {
      waitingUntil = requestUntil;
      return;
    }
    if (state.host.unlock !== "locked" && state.host.unlock !== "unavailable") return;
    ++unlockGeneration;
    submitted = false;
    approvedRequest = grant?.approved() === true;
    setHost({ unlock: "checking" });
    unlockTimer = setTimeout(cancelUnlock, 10_000);
    link.sendJson({ type: "unlock_prepare" });
  };
  const observeDesktop = (message: Record<string, unknown>) => {
    if (message.desktopState === "unavailable") {
      waitingUntil = undefined;
      if (!grant && state.host.unlock === null) return;
      grant?.revoke();
      grant = null;
      clearAttempt();
      setHost({ unlock: null, autoUnlock: null });
      return;
    }
    if (message.desktopLocked === false) {
      if (message.desktopState !== "asleep") waitingUntil = undefined;
      if (message.desktopState === "unlocked") unlockUsed = false;
      if (state.host.unlock === null) return;
      // Legacy peers have only a boolean that can also mean asleep or unavailable.
      const confirmed =
        message.desktopState === "unlocked" && submitted && state.host.unlock === "sent";
      if (confirmed && grant) {
        const generation = ++unlockGeneration;
        clearTimeout(unlockTimer);
        submitted = false;
        approvedRequest = false;
        void grant.confirm().then(() => {
          if (generation === unlockGeneration) setHost({ autoUnlock: approvalState() });
        });
      } else {
        clearAttempt();
      }
      setHost({ unlock: null, autoUnlock: approvalState() });
    } else if (message.desktopLocked === true && !unlockUsed && state.host.unlock === null) {
      setHost({ unlock: "locked", autoUnlock: approvalState() });
      if (waitingUntil !== undefined) prepareUnlock(waitingUntil);
    }
  };
  const fail = (message?: string | null, errorCode?: string | null) =>
    finish({ phase: "failed", message: message ?? null, errorCode: errorCode ?? null });

  const connectLink = (
    open: (handlers: ScreenTransportHandlers) => ScreenTransport,
    proveHost: ProveHost,
    hooks: LinkHooks,
    endpoint?: string,
  ): Link => {
    let granted: ScreenMode | null = null;
    let protocol = 1;
    let jpegAck: "off" | "requested" | "active" = "off";
    /** Paint acknowledgements for every codec (frameAck) rather than JPEG only. */
    let ackKind: "jpeg" | "frame" = "jpeg";
    let earlyFrameAck = false;
    let ackRequestedAt = 0;
    let highFpsOffered = false;
    let colorOffered = false;
    let cursorSync = false;
    // id → CSS cursor value for shapes already seen with their bitmap this session.
    const cursorCache = new Map<string, string>();
    let lastCursor: string | null = null;
    let receivedJpegs = 0;
    let paintedJpeg = 0;
    let signed = false;
    let proofSent = false;
    let unlockOffered = false;
    // The device processes this link in order and replies once per prepare or
    // submit, even if cancel is already queued behind a slow field check.
    let pendingUnlockReplies = 0;
    let closed = false;
    let lastMessage = now();
    let lastConfirmedPing = lastMessage;
    let ping: ReturnType<typeof setInterval> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    let wakeProbe: ReturnType<typeof setTimeout> | undefined;
    let suspended = false;
    let resumedAt = -Infinity;
    let stalledAt: number | null = null;
    let lastPing = -Infinity;
    const measureLivePath = request.touch || !!mobile;
    let mobilePing: number | null = null;
    // Tracks buffered bytes attributable to an in-flight clipboard frame so pasting > 64 KiB
    // does not falsely trip the input backlog guard while keeping input protection intact.
    let clipboardCredit = 0;
    let lastBuffered = 0;
    let images = false;
    let imageId = 0;
    let imageAcked: ((done: boolean, ok: boolean) => void) | null = null;
    let stopImage: (() => void) | null = null;
    const fileAck = clipboardReply<boolean>();
    const packed = clipboardReply<string>();
    let incoming: { id: number; pieces: Uint8Array<ArrayBuffer>[]; size: number } | null = null;

    const syncBackpressure = () => {
      const current = transport.buffered;
      if (current < lastBuffered) {
        clipboardCredit = Math.max(0, clipboardCredit - (lastBuffered - current));
      }
      if (clipboardCredit > current) clipboardCredit = current;
      lastBuffered = current;
    };

    const sendJson = (value: Record<string, unknown>) => {
      if (closed || !transport.open) return;
      syncBackpressure();
      if (value.type === "drive_reply") {
        // Keep large read replies out of the latency-sensitive input budget.
        let data = JSON.stringify(value);
        if (lastBuffered + data.length > MAX_TOTAL_BACKLOG)
          data = JSON.stringify({ ...value, payload: "" });
        transport.send(data);
        clipboardCredit = Math.min(
          transport.buffered,
          MAX_CLIPBOARD_FRAME,
          clipboardCredit + data.length,
        );
      } else transport.send(JSON.stringify(value));
      if (value.type === "unlock_prepare" || value.type === "unlock_submit") pendingUnlockReplies++;
      lastBuffered = transport.buffered;
    };

    const pingDevice = (at: number) => {
      lastPing = at;
      if (measureLivePath && granted !== null && !suspended) mobilePing = at;
      sendJson({ type: "ping", t: at });
    };

    const schedulePings = (period: number) => {
      clearInterval(ping);
      ping = setInterval(beat, period);
    };

    // The uplink may still work while the phone is looking at an old frame.
    // Release held keys and briefly speed up the existing heartbeat, without
    // opening another socket or replaying taps on recovery.
    const checkTouchLink = () => {
      if (
        !request.touch ||
        stalledAt !== null ||
        suspended ||
        wakeProbe !== undefined ||
        protocol < 2
      )
        return;
      const at = now();
      // Device stats and audio can continue when the phone cannot send
      // anything. Allow a full ping interval in addition to the silence
      // budget. A late reply confirms only the time its probe was sent.
      if (at - lastMessage < STALL_MS && at - lastConfirmedPing < PING_MS + STALL_MS) return;
      stalledAt = at;
      cancelUnlock();
      // The next response may arrive over a different network. Both the
      // bitrate estimate and the displayed delay need a fresh measurement.
      meter.resetRtt();
      if (granted === "control") sendJson({ type: "input", kind: "reset" });
      schedulePings(RECOVERY_PING_MS);
      if (lastPing < at) pingDevice(at);
      emit({ stalled: true, stats: null });
    };

    const sendInput = (input: ScreenInput): boolean => {
      if (closed || !transport.open) return true;
      checkTouchLink();
      if (stalledAt !== null) return true;
      syncBackpressure();
      const queued = lastBuffered - clipboardCredit;
      // Positions are absolute. Let a newer move catch up when the connection drains
      // and reserve the remaining space for button/key transitions and resets.
      // Precise scrolling goes out every frame too, and is not worth replaying after a stall.
      const replaceable = input.kind === "move" || (input.kind === "scroll" && input.precise);
      if (replaceable && queued >= MAX_INPUT_BACKLOG / 2) return true;
      if (queued > MAX_INPUT_BACKLOG) return false;
      // After a switch the receiver may still be finishing its first write
      // to the new display. Never let a click land on the previous one.
      const display = input.kind === "reset" ? undefined : inputDisplay;
      transport.send(JSON.stringify({ type: "input", ...input, display }));
      lastBuffered = transport.buffered;
      return true;
    };

    const sendClipboard = (bytes: Uint8Array<ArrayBuffer>): boolean => {
      if (closed || !transport.open) return false;
      checkTouchLink();
      if (stalledAt !== null) return false;
      syncBackpressure();
      if (lastBuffered - clipboardCredit > MAX_INPUT_BACKLOG) return false;
      if (lastBuffered + bytes.byteLength > MAX_TOTAL_BACKLOG) return false;
      transport.send(bytes);
      const after = transport.buffered;
      clipboardCredit = Math.min(after, MAX_CLIPBOARD_FRAME, clipboardCredit + bytes.byteLength);
      lastBuffered = after;
      return true;
    };

    const sendImage = (png: Uint8Array): Promise<boolean> => {
      stopImage?.();
      if (!images || closed || stalledAt !== null || granted !== "control")
        return Promise.resolve(false);
      if (png.byteLength === 0 || png.byteLength > PAC_SCREEN_IMAGE.total)
        return Promise.resolve(false);
      imageId = (imageId + 1) % 256;
      const id = imageId;
      return new Promise((resolve) => {
        let offset = 0;
        let waiting = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (ok: boolean) => {
          clearTimeout(timer);
          if (stopImage === stop) {
            stopImage = null;
            imageAcked = null;
          }
          resolve(ok);
        };
        const stop = () => finish(false);
        const pump = () => {
          clearTimeout(timer);
          timer = setTimeout(stop, IMAGE_ACK_MS);
          while (offset < png.byteLength && waiting < PAC_SCREEN_IMAGE.window) {
            if (closed || !transport.open || granted !== "control" || !wanted.clipboard)
              return stop();
            syncBackpressure();
            const piece = encodeImagePiece(id, png, offset);
            transport.send(piece);
            const after = transport.buffered;
            clipboardCredit = Math.min(after, clipboardCredit + piece.byteLength);
            lastBuffered = after;
            offset += PAC_SCREEN_IMAGE.piece;
            waiting++;
          }
        };
        stopImage = stop;
        imageAcked = (done, ok) => {
          waiting--;
          if (done) finish(ok);
          else pump();
        };
        pump();
      });
    };

    const receiveImage = (piece: ScreenImagePiece) => {
      if (!images) return;
      if (piece.first) incoming = { id: piece.id, pieces: [], size: 0 };
      if (incoming?.id !== piece.id) return;
      incoming.size += piece.data.byteLength;
      if (incoming.size > PAC_SCREEN_IMAGE.total) {
        incoming = null;
        return;
      }
      incoming.pieces.push(piece.data);
      sendJson({ type: "image_ack", id: piece.id });
      if (!piece.last) return;
      const png = new Uint8Array(incoming.size);
      let at = 0;
      for (const part of incoming.pieces) {
        png.set(part, at);
        at += part.byteLength;
      }
      incoming = null;
      if (state.switchingDisplay === null && granted === "control" && wanted.clipboard)
        events.clipboardImage?.(png);
    };

    const stopTimers = () => {
      stopImage?.();
      fileAck.stop();
      packed.stop();
      clearInterval(ping);
      clearInterval(tick);
      clearTimeout(wakeProbe);
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", visibility);
      ping = undefined;
      tick = undefined;
    };

    const teardown = (sendStop: boolean) => {
      if (closed) return;
      if (sendStop && transport.open) {
        if (granted === "control") sendJson({ type: "input", kind: "reset" });
        sendJson({ type: "stop" });
      }
      closed = true;
      stopTimers();
      transport.close();
    };
    const dispose = () => teardown(true);
    const lose = (message: string | null, errorCode: string | null = null) => {
      if (closed) return;
      teardown(true);
      hooks.lost(message, false, errorCode);
    };
    const sign = () => {
      if (signed) return;
      signed = true;
      hooks.signed();
    };

    const usesAutoH264Window = () =>
      wanted.quality === "auto" &&
      state.codec === "h264" &&
      ackKind === "frame" &&
      jpegAck === "active";

    const ready = (message: Record<string, unknown>) => {
      const mode = message.mode;
      if (mode !== "view" && !(mode === "control" && requested === "control")) return lose(null);
      if (granted === "view" && mode === "control") return lose(null);
      const first = granted === null;
      granted = mode;
      const info = readReady(message);
      protocol = info.protocol;
      const externalVideo =
        protocol === 2 &&
        info.codec === "h264" &&
        message.externalH264 === true &&
        message.frameAck !== true;
      // Never treat a keyless session or an ordinary video grant as accelerated.
      if (globalVideo && (!proofSent || !externalVideo)) {
        if (mode === "view") emit({ mode });
        return lose(null, "global_unavailable");
      }
      if (!globalVideo && message.externalH264 === true) return lose(null, "direct_unavailable");
      cursorSync = info.cursor;
      cursorCache.clear();
      lastCursor = null;
      sign();
      wanted.microphone = false;
      const controls = mode === "control" && protocol === 2;
      unlockOffered =
        controls &&
        proofSent &&
        state.path === "direct" &&
        request.window === undefined &&
        !message.window &&
        typeof message.desktopLocked === "boolean";
      waitingUntil = undefined;
      if (!first) {
        ++unlockGeneration;
        clearTimeout(unlockTimer);
        if (!unlockOffered) grant?.revoke();
        else grant?.discard();
      }
      grant =
        unlockOffered && request.unlockThread && endpoint && message.desktopState !== "unavailable"
          ? remoteUnlockGrant(api, request.unlockThread, target, endpoint, message.unlockBinding)
          : null;
      if (first) {
        clipboardFolder = controls ? info.clipboardFolder : null;
        folders = controls && info.supportsClipboardFolders && events.clipboardFiles !== undefined;
        clipboardBatch = 1;
      }
      images =
        controls &&
        info.supportsClipboardImages &&
        events.clipboardImage !== undefined &&
        (state.path !== "direct" || request.bridge?.supportsImageFrames === true);
      emit({
        host: {
          ...NO_HOST_CONTROLS,
          supportsDrive: controls && proofSent && info.supportsDrive && events.drive !== undefined,
          supportsMute: controls && info.supportsMuteHost,
          supportsLock: controls && info.supportsLockOnEnd,
          unlock: unlockOffered && !unlockUsed && message.desktopLocked === true ? "locked" : null,
          autoUnlock: approvalState(),
          supportsVirtualDisplays: controls && info.supportsVirtualDisplays,
          supportsPrivacy: controls && info.supportsPrivacy,
        },
        supportsHevc: false,
        supportsAv1: false,
        supportsHdr: false,
        manualVideo: null,
        videoFallback: null,
        supportsHevc444: false,
        hevc444Requested: false,
        supportsPreciseScroll: info.supportsPreciseScroll,
        phase: "ready",
        errorCode: null,
        mode,
        protocol,
        controllerFingerprint: null,
        displays: info.displays,
        display: info.display,
        sharedWindow: info.sharedWindow,
        quality: info.quality,
        rtcInput: !first && controls && state.rtcInput,
        rtcVideo: globalVideo && externalVideo,
        supportsSideView: info.supportsSideView,
        supportsLimits: info.supportsLimits,
        supportsAudio:
          info.supportsAudio &&
          events.audio !== undefined &&
          (state.path !== "direct" ||
            request.bridge?.supportsAudioFrames === true ||
            !!request.mobile) &&
          (first || state.supportsAudio),
        audio: false,
        supportsMicrophone:
          protocol === 2 &&
          mode === "control" &&
          state.path === "direct" &&
          message.microphone === true &&
          typeof request.bridge?.onMicrophoneStop === "function" &&
          typeof request.bridge?.canStartMicrophone === "function" &&
          (first || state.supportsMicrophone),
        microphone: false,
        codec: info.codec,
        clipboard: info.clipboard,
        clipboardReason: null,
        cursorSync: info.cursor,
        cursor: null,
      });
      // A consumer may reject a mismatched grant and stop from the ready callback.
      if (closed || abort.signal.aborted || !first) return;
      // The opening ping can be consumed by proof or time spent waiting for
      // human approval. Measure again on the live path, without blocking input.
      lastConfirmedPing = lastMessage;
      if (measureLivePath && protocol >= 2 && !suspended) pingDevice(now());
      let idleTicks = 0;
      let reportedRtt = 0;
      let sampleStart = now();
      tick = setInterval(() => {
        startup = null;
        checkTouchLink();
        if (displayDeadline !== null && now() >= displayDeadline) return fail();
        if (videoDeadline !== null && now() >= videoDeadline && !suspended) leaveManualVideo(true);
        if (colorDeadline !== null && now() >= colorDeadline) restoreColor();
        if (fastLimits && fastDeadline !== null && now() >= fastDeadline) {
          // A device may accept the settings message but fail to start a new stream.
          fastDeadline = null;
          sendJson({ type: "settings", limits: { ...fastLimits, fps: 60 } });
          emit({ highFpsRequest: { fps: fastLimits.fps, reduced: true } });
        }
        const sampleEnd = now();
        const stats = meter.tick(sampleEnd - sampleStart);
        sampleStart = sampleEnd;
        emit({ stats });
        if (protocol < 2) return;
        if (!suspended && stalledAt === null) checkHevc(stats);
        // The automatic H.264 sender already filters RTT samples over a rolling window.
        // Smoothing again here leaves it using the old path for seconds after a handoff.
        const automatic = usesAutoH264Window();
        const rttMs = (automatic ? meter.latestRttMs : stats.rttMs) ?? 0;
        // Keep sampling and pinging. Only skip redundant reports after a confirmed paint.
        const idle = automatic && paintedJpeg > 0 && !stats.fps && !stats.dropped && !stats.kbps;
        if (idle && idleTicks > 0 && idleTicks < 5 && Math.abs(rttMs - reportedRtt) < 1000 / 60) {
          idleTicks++;
          return;
        }
        idleTicks = idle ? 1 : 0;
        reportedRtt = rttMs;
        sendJson({
          type: "stats",
          fps: stats.fps,
          dropped: stats.dropped,
          decodeMs: stats.decodeMs,
          rttMs,
        });
      }, STATS_MS);
      if (protocol < 2) return;
      const change: { quality?: PacScreenQuality; clipboard?: boolean } = {};
      if (info.quality !== null && info.quality !== sendable(wanted.quality))
        change.quality = sendable(wanted.quality);
      if (mode === "control" && info.clipboard !== wanted.clipboard)
        change.clipboard = wanted.clipboard;
      // Never opt into high refresh from a stored preference or reconnect.
      const storedLimits = info.supportsLimits ? parsePacScreenLimits(request.limits) : null;
      const limits = storedLimits && { ...storedLimits, fps: Math.min(storedLimits.fps, 60) };
      const sendLimits = limits && (limits.fps > 0 || limits.maxEdge > 0 || limits.bitrateKbps > 0);
      // Paint acknowledgements bound the frames on their way to what one round trip needs, so
      // relay and network buffers never hold seconds of stale picture. frameAck covers H.264 too.
      const requestFrameAck = protocol === 2 && message.frameAck === true;
      highFpsOffered =
        requestFrameAck &&
        info.supportsLimits &&
        message.highFps === true &&
        state.path === "direct";
      colorOffered =
        requestFrameAck &&
        info.supportsLimits &&
        message.jpeg444 === true &&
        state.path === "direct";
      const requestJpegAck = !requestFrameAck && protocol === 2 && message.jpegAck === true;
      const viewport = encoderViewport(info.codec);
      if (requestFrameAck || requestJpegAck) {
        jpegAck = "requested";
        ackKind = requestFrameAck ? "frame" : "jpeg";
        ackRequestedAt = now();
      }
      if (
        requestFrameAck ||
        requestJpegAck ||
        sendLimits ||
        Object.keys(change).length > 0 ||
        viewport !== null
      )
        sendJson({
          type: "settings",
          ...change,
          ...(sendLimits ? { limits } : {}),
          ...(requestFrameAck ? { frameAck: true } : {}),
          ...(requestJpegAck ? { jpegAck: true } : {}),
          ...(viewport === null ? {} : { viewport }),
        });
      if (Object.keys(change).length > 0) emit(change);
      const host = {
        ...(images ? { clipboardImage: true } : {}),
        ...(clipboardFolder !== null && events.clipboardFiles ? { clipboardFiles: true } : {}),
        ...(folders ? { clipboardFolders: true } : {}),
        ...(state.host.supportsMute && request.muteHost ? { muteHost: true } : {}),
        ...(state.host.supportsLock && request.lockOnEnd ? { lockOnEnd: true } : {}),
      };
      if (Object.keys(host).length > 0) sendJson({ type: "settings", ...host });
      if (!globalVideo && request.hevc !== undefined) {
        const probe = deps.canDecodeManualVideo ?? canDecodeManualVideo;
        if (info.supportsAv1)
          void probe("av1").then((ok) => {
            if (ok && !closed) emit({ supportsAv1: true });
          });
        if (info.supportsHdr)
          void probe("hdr").then((ok) => {
            if (ok && !closed) emit({ supportsHdr: true });
          });
      }
      if (!globalVideo && info.supportsHevc && request.hevc !== undefined)
        void (async () => {
          const probe = deps.canDecodeHevc ?? canDecodeHevc;
          if (!(await probe()) || closed || granted === null) return;
          emit({ supportsHevc: true });
          updateHevc();
          if (!info.supportsHevc444 || state.path !== "direct") return;
          if ((await probe(true)) && !closed) emit({ supportsHevc444: true });
        })();
      restoreDisplay();
    };

    const restoreDisplay = () => {
      if (restoreDisplays <= 0 || !state.host.supportsVirtualDisplays) return;
      restoreDisplays--;
      setHost({ changingDisplays: true });
      sendJson({ type: "virtual_display", action: "add" });
    };

    const displaysChanged = (message: Record<string, unknown>) => {
      const displays = readDisplays(message.displays);
      const { display, added } = message;
      if (granted === null || displays.length === 0 || !Number.isInteger(display)) return;
      const problem = typeof message.reason === "string" ? message.reason : null;
      if (problem) restoreDisplays = 0;
      const current = display as number;
      // The same screen can have another number now. The device already follows it.
      if (inputDisplay !== undefined) inputDisplay = current;
      emit({
        displays,
        ...(state.switchingDisplay === null ? { display: current } : { switchingDisplay: current }),
        host: { ...state.host, changingDisplays: false, problem },
      });
      const show = showAdded && Number.isInteger(added);
      showAdded = false;
      if (show) session.settings({ display: added as number });
      restoreDisplay();
    };

    const received = () => {
      if (wakeProbe !== undefined) {
        clearTimeout(wakeProbe);
        wakeProbe = undefined;
      }
      lastMessage = now();
    };
    const control = (message: Record<string, unknown> | null) => {
      if (message === null) return lose(null);
      // Queued pongs can arrive on either side of visibilitychange. A timely
      // background reply still keeps the link alive, but must not tune the encoder.
      if (message.type === "pong" && typeof message.t === "number") {
        const age = now() - message.t;
        if (message.t < resumedAt || (suspended && age >= PING_MS)) return;
        const timely = message.t <= lastPing && age >= 0 && age < STALL_MS;
        if (stalledAt !== null && (suspended || message.t < stalledAt || !timely)) return;
        if (request.touch && timely) lastConfirmedPing = Math.max(lastConfirmedPing, message.t);
        if (stalledAt !== null) {
          // Discard older probes even if they arrive after the recovery pong.
          resumedAt = message.t;
          stalledAt = null;
          schedulePings(PING_MS);
          if (state.codec === "h264") sendJson({ type: "keyframe" });
          emit({ stalled: false });
        }
      }
      received();
      switch (message.type) {
        case "controller_challenge":
          if (granted !== null) return lose(null);
          sign();
          events.startup?.("challenge");
          void proveHost(message).then(
            ({ signature, fingerprint }) => {
              if (closed || !transport.open || granted !== null) return;
              proofSent = signature.length > 0;
              if (globalVideo && !proofSent) return lose(null, "global_unavailable");
              sendJson({ type: "controller_proof", signature });
              events.startup?.("proof-sent");
              if (fingerprint) emit({ phase: "waiting", controllerFingerprint: fingerprint });
            },
            () => lose(null, "proof_failed"),
          );
          return;
        case "ready":
          return ready(message);
        case "jpeg_ack_start":
        case "frame_ack_start":
          if (jpegAck !== "requested" || message.type !== `${ackKind}_ack_start`) return;
          jpegAck = "active";
          if (highFpsOffered || colorOffered)
            emit({ supportsHighFps: highFpsOffered, supportsJpeg444: colorOffered });
          // Proof can consume the opening ping. Time the settings exchange separately
          // from consent, but wait for actual paints before growing the window.
          // The early marker travels with ready and is not a response to settings.
          if (!usesAutoH264Window()) return;
          earlyFrameAck = message.early === true;
          if (!earlyFrameAck) {
            const rttMs = Math.round(now() - ackRequestedAt);
            if (rttMs > 0 && rttMs < STATS_MS) startup = { rttMs };
          }
          return;
        case "codec_fallback": {
          if (message.from === "hevc" && state.supportsHevc) {
            hevcOn = false;
            wantedHevc = "off";
            hevc444Deadline = null;
            emit({
              supportsHevc: false,
              supportsHevc444: false,
              hevc444Requested: false,
              videoFallback: "hevc",
            });
          } else if (message.from === "av1" || message.from === "hdr") {
            if (message.from === state.manualVideo) leaveManualVideo(true);
            emit(message.from === "av1" ? { supportsAv1: false } : { supportsHdr: false });
          }
          return;
        }
        case "stream": {
          const stream = readStream(message);
          if (granted === null || stream === null) return;
          if (globalVideo && (stream.codec !== "h264" || stream.hevc || stream.av1 || stream.hdr))
            return lose(null, "global_unavailable");
          // A display resize or previous quality update may still be in flight on activation.
          if (stream.jpeg444) colorDeadline = null;
          else if (colorDeadline === null) restoreCodec = null;
          if (stream.hevc444) hevc444Deadline = null;
          if (state.manualVideo && !stream[state.manualVideo] && videoDeadline === null)
            leaveManualVideo(true);
          if (fastLimits && stream.fps === fastLimits.fps) fastDeadline = null;
          // Until the new stream starts, the old stream's fps is not a downshift.
          const highFpsRequest = fastLimits
            ? {
                fps: fastLimits.fps,
                reduced:
                  state.highFpsRequest?.reduced === true ||
                  (fastDeadline === null && stream.fps < fastLimits.fps),
              }
            : null;
          emit({
            stream,
            highFpsRequest,
            jpeg444Requested: restoreCodec !== null,
            codec: stream.codec,
            display: state.switchingDisplay ?? stream.display,
            ...(stream.quality === "auto" && wanted.quality !== "auto"
              ? {}
              : { quality: stream.quality }),
          });
          events.stream(stream);
          // The device left 4:4:4 by itself. Turn the request off too, so it does not come back.
          if (!stream.hevc444 && hevc444Deadline === null) stopHevc444("color");
          updateHevc();
          return;
        }
        case "unlock_state":
          if (!pendingUnlockReplies) return;
          pendingUnlockReplies--;
          // Only the latest outstanding request can belong to the active attempt.
          if (pendingUnlockReplies || !unlockOffered || granted !== "control" || suspended) return;
          if (state.host.unlock === "checking") {
            if (message.state !== "ready") return unlockFailed("unavailable");
            fieldReady();
          } else if (state.host.unlock === "sent") {
            if (message.state !== "submitted") return unlockFailed("unconfirmed");
            submitted = true;
          }
          return;
        case "pong":
          if (unlockOffered && granted === "control" && !suspended) observeDesktop(message);
          if (!suspended && typeof message.t === "number") {
            const rtt = lastMessage - message.t;
            if (!measureLivePath || message.t === mobilePing) meter.rtt(rtt);
            if (measureLivePath && message.t === mobilePing) mobilePing = null;
          }
          return;
        case "device_stats": {
          const device = readDeviceStats(message);
          if (device)
            emit({
              device,
              ...(device.quality && wanted.quality === "auto" ? { quality: device.quality } : {}),
            });
          return;
        }
        case "audio_state": {
          if (granted === null || !state.supportsAudio) return;
          const supportsAudio = message.available === true;
          if (!supportsAudio) wanted.audio = false;
          emit({ supportsAudio, audio: supportsAudio && wanted.audio && message.enabled === true });
          return;
        }
        case "rtc_input_status":
          if (state.path === "direct" && granted === "control" && protocol === 2 && !state.rtcVideo)
            emit({ rtcInput: message.active === true });
          return;
        case "microphone_state": {
          if (granted !== "control" || !state.supportsMicrophone) return;
          const supportsMicrophone = message.available === true;
          if (!supportsMicrophone) wanted.microphone = false;
          emit({
            supportsMicrophone,
            microphone: supportsMicrophone && wanted.microphone && message.enabled === true,
          });
          return;
        }
        case "clipboard_state":
          emit({
            clipboard: message.enabled === true,
            clipboardReason: typeof message.reason === "string" ? message.reason : null,
          });
          return;
        case "host_state":
          if (granted !== "control") return;
          setHost({
            muted: message.muted === true,
            lockOnEnd: message.lockOnEnd === true,
            problem: typeof message.reason === "string" ? message.reason : null,
          });
          return;
        case "privacy_state": {
          if (granted !== "control") return;
          const on = message.enabled === true;
          setHost({
            supportsPrivacy: message.available === true,
            privacy: on ? "on" : "off",
            privacyFailed: !on && typeof message.reason === "string",
          });
          return;
        }
        case "drive_request":
        case "drive_state": {
          if (
            granted !== "control" ||
            !state.host.supportsDrive ||
            message.share !== driveShare ||
            driveShare === null
          )
            return;
          const event = parsePacScreenDriveEvent(message);
          if (!event) return;
          if (event.type === "drive_state" && event.state !== "mounted") driveShare = null;
          events.drive?.(event);
          return;
        }
        case "clipboard_files_ack":
          fileAck.receive(
            message.batch,
            granted === "control" && wanted.clipboard && message.ok === true,
          );
          return;
        case "clipboard_packed": {
          const path = message.path;
          const expected =
            clipboardFolder?.replaceAll("\\", "/") + "/copied-" + String(message.offer) + ".zip";
          packed.receive(
            message.offer,
            granted === "control" &&
              wanted.clipboard &&
              typeof path === "string" &&
              path.replaceAll("\\", "/") === expected
              ? path
              : null,
          );
          return;
        }
        case "clipboard_files": {
          const copied = readClipboardFiles(message);
          if (
            copied &&
            (copied.offer === undefined || folders) &&
            granted === "control" &&
            wanted.clipboard
          )
            events.clipboardFiles?.(copied);
          return;
        }
        case "displays":
          return displaysChanged(message);
        case "image_ack":
          if (message.id === imageId) imageAcked?.(message.done === true, message.ok === true);
          return;
        case "cursor": {
          if (!cursorSync || granted === null) return;
          const cursor = readCursor(message);
          if (cursor === null) return;
          const value = cursorCss(cursor, cursorCache);
          if (value !== lastCursor) {
            lastCursor = value;
            emit({ cursor: value });
          }
          return;
        }
        case "error":
          // A refusal from the device is final even before its first challenge.
          sign();
          return lose(
            typeof message.message === "string" ? message.message : null,
            typeof message.code === "string" ? message.code : null,
          );
        default:
          // Messages from a newer device are not this controller's business.
          return;
      }
    };

    const binary = (bytes: Uint8Array<ArrayBuffer>) => {
      const frame = parseScreenFrame(bytes);
      if (frame === null) return lose(null);
      if (frame.type === "control") return control(frame.message);
      if (granted === null) return lose(null);
      received();
      meter.received(bytes.byteLength);
      if (frame.type === "audio") {
        if (wanted.audio && state.audio) events.audio?.(frame.samples);
        return;
      }
      if (frame.type === "image") return receiveImage(frame.piece);
      if (frame.type !== "video") {
        if (state.switchingDisplay === null && granted === "control" && wanted.clipboard) {
          events.clipboard(frame.text);
        }
        return;
      }
      if (globalVideo && frame.frame.codec !== "h264") return lose(null, "global_unavailable");
      if (jpegAck !== "active" || (ackKind === "jpeg" && frame.frame.codec !== "jpeg"))
        return events.video(frame.frame);
      const seq = ++receivedJpegs;
      // Separate local decode and presentation from transfer time on the
      // first picture only. Reuse the paint acknowledgement already due.
      const arrivedAt = seq === 1 && earlyFrameAck ? now() : null;
      events.video({
        ...frame.frame,
        acknowledgePaint: () => {
          if (closed || seq <= paintedJpeg) return;
          paintedJpeg = seq;
          if (arrivedAt !== null) {
            sendJson({
              type: "frame_ack",
              seq,
              decodeMs: Math.max(0, Math.round(now() - arrivedAt)),
            });
          } else {
            sendJson({ type: `${ackKind}_ack`, seq });
          }
        },
      });
    };

    const noReply = () => {
      wakeProbe = undefined;
      if (!suspended) lose(m(msg("The connection to the device was lost.")), "connection_lost");
    };
    const visibility = () => {
      if (document.hidden) {
        cancelUnlock();
        suspended = true;
        mobilePing = null;
        return;
      }
      if (!suspended) return;
      suspended = false;
      if (closed || granted === null || protocol < 2 || wakeProbe !== undefined) return;
      resumedAt = now();
      const idle = resumedAt - lastMessage;
      if (stalledAt !== null) stalledAt = resumedAt;
      else checkTouchLink();
      if (stalledAt === null && idle < PING_MS) return;
      // On iOS the timers may run while native SSH is paused. Start the grace
      // period only once visible, on the existing socket and grant.
      if (idle >= SILENCE_MS - PING_MS) wakeProbe = setTimeout(noReply, PING_MS);
      if (lastPing < resumedAt || stalledAt === null) pingDevice(resumedAt);
      if (stalledAt === null && state.codec === "h264") sendJson({ type: "keyframe" });
    };

    function beat() {
      if (wakeProbe !== undefined) return;
      const responsive =
        stalledAt === null
          ? lastMessage
          : Math.min(lastMessage, Math.max(resumedAt, lastConfirmedPing));
      if (protocol >= 2 && granted !== null && now() - responsive > SILENCE_MS) return noReply();
      if (stalledAt === null || !suspended) pingDevice(now());
    }

    const transport = open({
      opened: () => {
        if (closed) return;
        lastMessage = now();
        hooks.opened?.();
        if (closed) return;
        if (typeof document !== "undefined") {
          suspended = document.hidden;
          document.addEventListener("visibilitychange", visibility);
        }
        schedulePings(PING_MS);
        beat();
      },
      message: (data) => {
        if (closed) return;
        if (typeof data === "string") control(parseControlMessage(data));
        else binary(data);
      },
      closed: (clean, reason) => {
        if (closed) return;
        teardown(false);
        const lost = !clean && granted !== null;
        hooks.lost(
          reason || (lost ? m(msg("The connection to the device was lost.")) : null),
          clean && granted !== null,
          lost ? "connection_lost" : null,
        );
      },
    });

    return {
      get granted() {
        return granted;
      },
      get protocol() {
        return protocol;
      },
      get open() {
        return !closed && transport.open;
      },
      get canUnlock() {
        return (
          unlockOffered &&
          granted === "control" &&
          !closed &&
          transport.open &&
          !suspended &&
          state.path === "direct" &&
          transport.buffered < MAX_INPUT_BACKLOG
        );
      },
      sendJson,
      fileAck,
      packed,
      sendInput,
      sendClipboard,
      sendClipboardImage: sendImage,
      sendMicrophone(samples) {
        if (closed || !transport.open || transport.buffered >= PAC_SCREEN_LIMITS.microphone * 3)
          return;
        const frame = new Uint8Array(PAC_SCREEN_LIMITS.microphone + 1);
        frame[0] = PAC_SCREEN_FRAME.microphone;
        frame.set(samples, 1);
        transport.send(frame);
      },
      viewOnly() {
        if (granted === "control") sendJson({ type: "input", kind: "reset" });
        granted = "view";
      },
      dispose,
    };
  };

  const lost = (message: string | null, ended: boolean, errorCode: string | null = null) => {
    if (ended) return finish({ phase: "ended" });
    // A native subscriber can close silently after proof but before the first grant.
    if (
      globalVideo &&
      (!errorCode || errorCode.startsWith("rtc_") || errorCode === "ticket_expired")
    )
      return fail(null, "global_unavailable");
    fail(message, errorCode);
  };

  const tryDirect = async (
    issue: IssueTicket,
    route: PacScreenRoute,
    computerId: string,
    retry?: DirectFailure["retry"],
  ): Promise<DirectFailure | null> => {
    const { bridge } = request;
    const directAbort = new AbortController();
    const onSessionAbort = () => directAbort.abort();
    abort.signal.addEventListener("abort", onSessionAbort, { once: true });
    const ticketPath = pacLinkPath(COMPUTER_LINK.screenDirectTicket, { slug });
    let settled = false;
    let candidate: Link | null = null;
    let wakeMobile: ReturnType<typeof setTimeout> | undefined;

    return await new Promise<DirectFailure | null>((resolve) => {
      const settle = (problem: DirectFailure | null, keepCandidate = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(wakeMobile);
        abort.signal.removeEventListener("abort", onAbortSettle);
        if (!keepCandidate) {
          abort.signal.removeEventListener("abort", onSessionAbort);
          directAbort.abort();
          candidate?.dispose();
          candidate = null;
        }
        resolve(problem);
      };
      const onAbortSettle = () => settle(null);
      // Bound ICE and ticket lookup even when a native call never returns.
      const timeout = () => settle({ message: null, code: "direct_timeout" });
      const mobileIce = mobile?.supportsScreenRoutes && route !== "weak";
      const lookupMs =
        deps.directTimeoutMs ?? (mobileIce ? MOBILE_ICE_TIMEOUT_MS : DIRECT_TIMEOUT_MS);
      let timer = setTimeout(
        timeout,
        retry ? Math.min(lookupMs, retry.deadline - now()) : lookupMs,
      );
      abort.signal.addEventListener("abort", onAbortSettle, { once: true });

      const attempt = async () => {
        // Cached panels, deep links and reconnects may have no opener. The
        // node coalesces this ICE-only hint with any existing negotiation.
        const prepare = () =>
          void native?.prepareDirect?.(computerId, target, route).catch(() => undefined);
        if (requested === "control" || mobile || bridge?.supportsScreenRoutes) prepare();
        // Native wait only observes an existing negotiation. Wake a failed one once.
        if (mobileIce) wakeMobile = setTimeout(prepare, DIRECT_TIMEOUT_MS);
        const address = mobile
          ? (await mobileController(mobile, computerId, target, route, directAbort.signal))
              ?.controller
          : await bridge!.localAddress(computerId);
        clearTimeout(wakeMobile);
        if (settled || directAbort.signal.aborted || abort.signal.aborted) return;
        if (!address) return settle({ message: null, code: "direct_unavailable" });
        const answer = await issue<PacScreenDirectTicket>(ticketPath, directAbort.signal, {
          controllerIp: address,
          ...(isScreenTargetId(request.target) ? { deviceId: request.target } : {}),
        });
        if (settled || directAbort.signal.aborted || abort.signal.aborted) return;
        events.startup?.("direct-ticket");
        const { port, ticket, proveHost } = answer;
        if (retry && retry.spentTicket === ticket)
          return settle({ message: null, code: "direct_unavailable" });
        const desktopDial = bridge?.supportsScreenRoutes && route !== "weak";
        const dialMs =
          deps.directTimeoutMs ?? (desktopDial ? DESKTOP_DIAL_TIMEOUT_MS : DIRECT_TIMEOUT_MS);
        const deadline = retry?.deadline ?? now() + dialMs;
        if (route !== "weak") {
          // A fresh ticket must not restart the original handshake budget.
          clearTimeout(timer);
          timer = setTimeout(timeout, retry ? deadline - now() : dialMs);
        }
        // A cloud computer behind the privacy gateway cannot see the device's address: this
        // App's own node can.
        const host =
          answer.host ??
          (typeof answer.hostname === "string" && bridge?.deviceAddress
            ? await bridge.deviceAddress(answer.hostname).catch(() => null)
            : null);
        if (settled || directAbort.signal.aborted || abort.signal.aborted) return;
        if (!host) return settle({ message: null, code: "direct_unavailable" });
        const remaining = Math.floor(deadline - now());
        if (desktopDial && remaining < (retry ? MIN_RETRY_MS : 1)) return timeout();
        // Keep time for one fresh ticket and a final reply within the same deadline.
        const dialTimeoutMs = retry
          ? remaining - DEVICE_REPLY_MS
          : Math.min(FIRST_DIAL_MS, remaining);
        let retryOffer = desktopDial && !retry ? { deadline, spentTicket: ticket } : undefined;
        const hello = {
          type: "direct_hello",
          ticket,
          protocol: 2,
          quality: wanted.quality,
          ...(mobile && !globalVideo ? { pacVideoOnly: true } : {}),
          ...(mobile && wanted.quality === "auto" && initialCodec !== "jpeg"
            ? { frameAck: true }
            : {}),
          ...(initialCodec ? { codec: initialCodec } : {}),
          ...(answer.initialViewport === true ? initialViewport() : {}),
          ...(request.takeover ? { takeover: true } : {}),
        };
        const channel = await bridge
          ?.openDirect({
            computerId,
            ...(bridge.supportsScreenRoutes ? { route } : {}),
            ...(desktopDial ? { dialTimeoutMs } : {}),
            host,
            port,
            // Only a port accepted below receives the immediate opening ping from connectLink.
            waitForPing: true,
            reportPath: true,
            hello,
          })
          .catch((error: unknown) => {
            // IPC also rejects on lock, sign-out and policy changes. Only a failed
            // network dial qualifies, never a refusal or an arbitrary IPC error.
            if (!retryOffer || !errorText(error)?.includes("PAC_SCREEN_DIAL_FAILED")) throw error;
            settle({ message: null, code: "direct_unavailable", retry: retryOffer });
            return null;
          });
        if (settled || directAbort.signal.aborted || abort.signal.aborted) {
          if (channel) {
            channel.onmessage = null;
            channel.close();
          }
          return;
        }
        events.startup?.("direct-open");
        // The local observation may precede the device's reply. Never publish
        // a discarded candidate's route, even if the report arrives late.
        let devicePath: PacScreenPathReport["screenPath"] | null = null;
        const publishPath = () => {
          if (devicePath !== "p2p") restoreColor();
          if (fastLimits && devicePath !== "p2p") {
            active?.sendJson({ type: "settings", limits: { ...fastLimits, fps: 60 } });
            fastLimits = null;
            fastDeadline = null;
          }
          emit({
            path: "direct",
            devicePath,
            highFpsRequest: fastLimits ? state.highFpsRequest : null,
            jpeg444Requested: restoreCodec !== null,
          });
          if (devicePath) events.startup?.(devicePath === "p2p" ? "ice-p2p" : "ice-turn");
          if (devicePath !== "p2p") stopHevc444("color");
          updateHevc();
        };
        const reportPath = (path: PacScreenPathReport["screenPath"]) => {
          if (directAbort.signal.aborted || abort.signal.aborted) return;
          if (route === "weak" && path !== "turn") {
            if (settled) fail(null, "direct_unavailable");
            else settle({ message: null, code: "direct_unavailable" });
            return;
          }
          devicePath = path;
          if (settled) publishPath();
        };
        const link = connectLink(
          (handlers) => {
            const callbacks: ScreenTransportHandlers = {
              ...handlers,
              devicePath: reportPath,
              message: (data) => {
                // Even an unrecognised reply means we reached the device.
                retryOffer = undefined;
                handlers.message(data);
              },
            };
            return mobile
              ? mobileScreenTransport(mobile, ticket, route, hello, callbacks)
              : openPort(channel!, callbacks);
          },
          proveHost,
          {
            signed: () => {
              if (settled || directAbort.signal.aborted || abort.signal.aborted) return;
              active = link;
              publishPath();
              settle(null, true);
            },
            lost: (message, ended, errorCode) => {
              if (!settled) {
                settle({
                  message,
                  code: errorCode ?? null,
                  refused: !!errorCode,
                  ...(retryOffer && !ended && !message && !errorCode ? { retry: retryOffer } : {}),
                });
              } else if (active === link) {
                lost(message, ended, errorCode);
              }
            },
          },
          JSON.stringify([computerId, host, port]),
        );
        candidate = link;
      };

      void attempt().catch((error: unknown) => {
        if (settled || directAbort.signal.aborted || abort.signal.aborted) return;
        const apiError = isPacApiError(error) ? error : null;
        const status = apiError?.status ?? 0;
        const unsupported =
          isMissingScreenRoute(error, ticketPath) ||
          (status === 409 && apiError?.code === "direct_unsupported");
        settle({
          message: apiError?.message ?? null,
          code: unsupported ? "direct_unsupported" : (apiError?.code ?? null),
          refused: !unsupported && status >= 400 && status < 500,
        });
      });
    });
  };

  const relay = async (issue: IssueTicket | null) => {
    // Limit ticket acquisition and the upgrade together. Once connected, a person
    // may need much longer to confirm access. Never replay a single-use ticket.
    relayDeadline = setTimeout(
      () => fail(m(msg("The connection to the device was lost.")), "relay_timeout"),
      RELAY_OPEN_MS,
    );
    const ticketPath = pacLinkPath(COMPUTER_LINK.screenTicket, { slug });
    let answer: Awaited<ReturnType<IssueTicket>>;
    try {
      if (issue === null) {
        const opening = request.opening?.take(request, abort.signal);
        if (!opening) return fail();
        answer = opening;
      } else
        answer = await issue(ticketPath, abort.signal, {
          ...(isScreenTargetId(request.target) ? { deviceId: request.target } : {}),
          ...initialViewport(),
          ...(request.quality !== "auto"
            ? { quality: request.quality === "original" ? "high" : request.quality }
            : {}),
          ...(request.codec ? { codec: request.codec } : {}),
          ...(request.window === undefined ? {} : { window: request.window }),
          ...(request.takeover ? { takeover: true } : {}),
        });
    } catch (error) {
      if (isMissingScreenRoute(error, ticketPath)) {
        return fail(
          m(msg("Update ACO on your cloud computer, then try screen sharing again.")),
          "not_found",
        );
      }
      return fail(errorText(error), isPacApiError(error) ? error.code : null);
    }
    if (abort.signal.aborted) return;
    if (!answer.ticket) return fail();
    events.startup?.("relay-ticket");
    const url = new URL(
      api.url(pacLinkPath(COMPUTER_LINK.screenSocket, { slug }), { wsTicket: answer.ticket }),
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    emit({ path: "relay" });
    active = connectLink((handlers) => openRelay(url.toString(), handlers), answer.proveHost, {
      opened: () => {
        clearTimeout(relayDeadline);
        if (state.phase === "connecting") emit({ phase: "waiting" });
      },
      signed: () => undefined,
      lost,
    });
  };

  const own = async (socketUrl: () => Promise<string>) => {
    let url: string;
    try {
      url = await socketUrl();
    } catch (error) {
      return fail(errorText(error), isPacApiError(error) ? error.code : null);
    }
    if (abort.signal.aborted) return;
    emit({ path: "relay" });
    active = connectLink((handlers) => openRelay(url, handlers), refuseProof, {
      opened: () => {
        if (state.phase === "connecting") emit({ phase: "waiting" });
      },
      signed: () => undefined,
      lost,
    });
  };

  const run = async () => {
    const { computerId, route } = request;
    const deviceAvailable = native && computerId && request.directAvailable !== false;
    if (
      globalVideo &&
      (!deviceAvailable ||
        !native.supportsScreenRoutes ||
        !native.supportsGlobalAcceleration ||
        request.socketUrl ||
        request.window !== undefined)
    )
      return fail(null, "global_unavailable");

    if (request.socketUrl) return own(request.socketUrl);
    if (request.opening && !request.takeover && !native && request.window === undefined)
      return relay(null);
    const issue = createScreenTicketIssuer(api, requested, target, {
      requireIdentity: globalVideo,
    });
    if (route === "relay" || request.window !== undefined) return relay(issue);
    if (!deviceAvailable || (route === "weak" && !native.supportsScreenRoutes)) {
      events.startup?.("direct-unavailable");
      return relay(issue);
    }
    let problem = await tryDirect(issue, route, computerId);
    const retry = problem?.retry;
    if (!abort.signal.aborted && retry && retry.deadline - now() >= MIN_RETRY_MS)
      problem = await tryDirect(issue, route, computerId, retry);
    if (abort.signal.aborted || !problem) return;
    if (problem.refused) return fail(problem.message, problem.code);
    if (globalVideo) return fail(null, "global_unavailable");
    // Ordinary sessions let native ICE exhaust P2P and TURN. Only weak-network
    // mode or a legacy host without a device listener uses a fresh relay ticket.
    if (route !== "weak" && (retry || problem.code !== "direct_unsupported"))
      return fail(
        null,
        problem.code === "direct_timeout" ? "direct_timeout" : "direct_unavailable",
      );
    events.startup?.("fallback");
    await relay(issue);
  };

  emit(INITIAL_SCREEN_STATE);
  // The owning view reports its actual layout in the same turn. A discarded mount
  // should never request a ticket, even when using the relay without a prior await.
  void Promise.resolve()
    .then(() => (abort.signal.aborted ? undefined : run()))
    .catch((error: unknown) => fail(errorText(error), isPacApiError(error) ? error.code : null));

  const session: ScreenSession = {
    stop() {
      finish({ phase: "ended" });
    },
    send(input) {
      const link = active;
      if (abort.signal.aborted || link === null || link.granted !== "control" || !link.open) return;
      if (
        state.stalled ||
        (input.kind !== "reset" &&
          (state.switchingDisplay !== null ||
            state.host.unlock === "checking" ||
            state.host.unlock === "ready"))
      )
        return;
      if (!link.sendInput(input)) return fail();
    },
    prepareUnlock,
    cancelUnlock,
    revokeAutoUnlock() {
      waitingUntil = undefined;
      grant?.revoke();
      if (approvedRequest) cancelUnlock();
      setHost({ autoUnlock: approvalState() });
    },
    submitUnlock(password, remember = false) {
      if (state.host.unlock !== "ready" || !password || /[\0\r\n]/u.test(password)) return false;
      const bytes = new TextEncoder().encode(password);
      try {
        return sendEntry(bytes, remember);
      } finally {
        bytes.fill(0);
      }
    },
    settings(change) {
      const link = active;
      if (abort.signal.aborted || link === null || link.granted === null) return;
      if (globalVideo && change.codec === "jpeg") return fail(null, "global_unavailable");
      const previousViewport = encoderViewport(state.codec);
      if (change.quality) wanted.quality = change.quality;
      if (change.clipboard !== undefined) wanted.clipboard = change.clipboard;
      if (change.clipboard === false || change.mode === "view") {
        link.fileAck.stop();
        link.packed.stop();
      }
      if (change.mode === "view" || change.display !== undefined) cancelUnlock();
      if (change.mode === "view") {
        grant?.revoke();
        grant = null;
        ++unlockGeneration;
        clearTimeout(unlockTimer);
        driveShare = null;
        link.viewOnly();
        wanted.microphone = false;
        emit({
          mode: "view",
          supportsMicrophone: false,
          microphone: false,
          host: NO_HOST_CONTROLS,
        });
      }
      if (link.protocol < 2) return;
      const display = change.display;
      if (display !== undefined) {
        if (
          state.switchingDisplay !== null ||
          !state.displays.some((item) => item.index === display)
        )
          return;
        if (display !== state.display) {
          // The device switches its coordinates when it sends the new frame.
          // The controller must wait until those pixels actually reach the canvas.
          if (link.granted === "control" && !link.sendInput({ kind: "reset" })) return fail();
          displayDeadline = now() + SILENCE_MS;
          emit({ switchingDisplay: display, cursor: null });
        }
      }
      const {
        limits: requestedLimits,
        audio,
        microphone,
        jpeg444,
        muteHost,
        lockOnEnd,
        hevc,
        hevc444,
        manualVideo,
        privacy,
        ...base
      } = change;
      const host = {
        ...(muteHost !== undefined && state.host.supportsMute ? { muteHost } : {}),
        ...(lockOnEnd !== undefined && state.host.supportsLock ? { lockOnEnd } : {}),
        ...(privacy !== undefined && state.host.supportsPrivacy ? { privacy } : {}),
      };
      if (Object.keys(host).length > 0) link.sendJson({ type: "settings", ...host });
      if ("privacy" in host)
        setHost({ privacy: privacy ? "pending" : "off", privacyFailed: false });
      if (hevc !== undefined) wantedHevc = hevc;
      if (
        hevc !== undefined ||
        hevc444 ||
        jpeg444 ||
        base.codec === "jpeg" ||
        (requestedLimits?.fps ?? 0) > 60
      )
        leaveManualVideo();
      else if (manualVideo !== undefined) chooseVideo(manualVideo);
      if (hevc444 === false || hevc === "off" || jpeg444 || base.codec === "jpeg")
        stopHevc444(null);
      if (hevc !== undefined) {
        emit({ hevcFallback: null });
        updateHevc(false);
      }
      if (
        hevc444 &&
        state.supportsHevc444 &&
        !state.hevc444Requested &&
        state.devicePath === "p2p" &&
        !restoreCodec
      ) {
        hevc444Deadline = now() + HEVC_444_START_MS;
        slowTicks = 0;
        emit({ hevc444Requested: true, hevcFallback: null });
        link.sendJson({ type: "settings", hevc444: true });
      }
      let limits = state.supportsLimits ? parsePacScreenLimits(requestedLimits) : null;
      // This high-bandwidth mode is never restored from preferences or across route changes.
      // Keep the user's regular quality separate so an explicit exit can recover it.
      let color: { jpeg444: boolean; codec: PacScreenCodec; quality: PacScreenQuality } | undefined;
      if (
        jpeg444 === true &&
        !restoreCodec &&
        !base.codec &&
        !base.quality &&
        state.supportsJpeg444 &&
        state.devicePath === "p2p" &&
        state.codec
      ) {
        restoreCodec = state.codec;
        colorDeadline = now() + 5_000;
        color = { jpeg444: true, codec: "jpeg", quality: "original" };
        limits ??= fastLimits;
      } else if (restoreCodec && (jpeg444 === false || base.codec || base.quality)) {
        color = { jpeg444: false, codec: restoreCodec, quality: wanted.quality };
        restoreCodec = null;
        colorDeadline = null;
      }
      const highFps =
        state.supportsHighFps &&
        !restoreCodec &&
        state.devicePath === "p2p" &&
        (change.codec ?? state.codec) === "h264" &&
        wanted.quality === "original";
      if (limits && limits.fps > 60 && !highFps) limits = { ...limits, fps: 60 };
      if (limits || !highFps) {
        fastLimits = limits && limits.fps > 60 ? limits : null;
        fastDeadline = fastLimits && state.stream?.fps !== fastLimits.fps ? now() + 5_000 : null;
      }
      const sendAudio = state.supportsAudio && typeof audio === "boolean";
      if (sendAudio) {
        wanted.audio = audio;
        if (!audio && state.audio) emit({ audio: false });
      }
      const sendMicrophone =
        state.supportsMicrophone &&
        typeof microphone === "boolean" &&
        wanted.microphone !== microphone;
      if (sendMicrophone) {
        wanted.microphone = microphone;
        if (!microphone && state.microphone) emit({ microphone: false });
      }
      const sent = base.quality ? { ...base, quality: sendable(base.quality) } : base;
      const viewport = encoderViewport(sent.codec ?? color?.codec ?? state.codec);
      if (
        !sendAudio &&
        !sendMicrophone &&
        !color &&
        limits === null &&
        Object.keys(sent).length === 0
      )
        return;
      link.sendJson({
        type: "settings",
        ...color,
        ...sent,
        ...(viewport !== previousViewport ? { viewport: viewport ?? { width: 0, height: 0 } } : {}),
        ...(limits ? { limits } : {}),
        ...(sendAudio ? { audio } : {}),
        ...(sendMicrophone ? { microphone } : {}),
      });
      const { mode: _mode, ...rest } = sent;
      if (Object.keys(rest).length > 0 || color || limits)
        emit({
          ...rest,
          jpeg444Requested: restoreCodec !== null,
          highFpsRequest: fastLimits
            ? limits
              ? { fps: fastLimits.fps, reduced: false }
              : state.highFpsRequest
            : null,
        });
    },
    viewport(width, height) {
      if (!Number.isFinite(width) || !Number.isFinite(height)) return;
      const next = {
        width: Math.min(PAC_SCREEN_MAX_VIEWPORT, Math.max(0, Math.round(width))),
        height: Math.min(PAC_SCREEN_MAX_VIEWPORT, Math.max(0, Math.round(height))),
      };
      if (wantedViewport?.width === next.width && wantedViewport.height === next.height) return;
      wantedViewport = next;
      if (encoderViewport(state.codec) === hdViewport) return;
      const link = active;
      if (abort.signal.aborted || link === null || link.granted === null || link.protocol < 2)
        return;
      link.sendJson({ type: "settings", viewport: next });
    },
    keyframe() {
      const link = active;
      if (!abort.signal.aborted && link !== null && link.protocol >= 2)
        link.sendJson({ type: "keyframe" });
    },
    videoFailed(format) {
      if (!abort.signal.aborted && state.manualVideo === format) leaveManualVideo(true);
    },
    hevcFailed() {
      if (!abort.signal.aborted) leaveHevc("failed");
    },
    sendClipboard(text) {
      const link = active;
      if (
        abort.signal.aborted ||
        state.stalled ||
        state.switchingDisplay !== null ||
        link === null ||
        link.granted !== "control" ||
        link.protocol < 2 ||
        !wanted.clipboard
      )
        return false;
      const frame = encodeClipboardFrame(text);
      if (frame === null) return false;
      return link.sendClipboard(frame);
    },
    async sendClipboardImage(png) {
      if (
        abort.signal.aborted ||
        state.stalled ||
        state.switchingDisplay !== null ||
        active?.granted !== "control" ||
        !wanted.clipboard
      )
        return false;
      return await active.sendClipboardImage(png);
    },
    clipboardFolder: () =>
      clipboardFolder === null || active?.granted !== "control" || !wanted.clipboard
        ? null
        : `${clipboardFolder}/${clipboardBatch}`,
    supportsClipboardFolders: () => folders && active?.granted === "control" && wanted.clipboard,
    mapDrive(share, enabled) {
      if (
        abort.signal.aborted ||
        active?.granted !== "control" ||
        !state.host.supportsDrive ||
        !isPacScreenDriveId(share) ||
        (enabled ? driveShare !== null || state.stalled : driveShare !== share)
      )
        return false;
      driveShare = enabled ? share : null;
      active.sendJson({ type: "drive_mount", action: enabled ? "add" : "remove", share });
      return true;
    },
    replyDrive(share, request, payload) {
      if (
        abort.signal.aborted ||
        active?.granted !== "control" ||
        !state.host.supportsDrive ||
        share !== driveShare ||
        !isPacScreenDriveId(request) ||
        !isPacScreenDrivePayload(payload)
      )
        return false;
      active.sendJson({ type: "drive_reply", share, request, payload });
      return true;
    },
    async packClipboardFiles(offer) {
      if (
        abort.signal.aborted ||
        !folders ||
        !wanted.clipboard ||
        active?.granted !== "control" ||
        !active.open ||
        active.packed.busy ||
        !Number.isInteger(offer) ||
        offer <= 0 ||
        offer > 0xffff_ffff
      )
        return null;
      const result = active.packed.wait(offer, 125_000);
      active.sendJson({ type: "clipboard_pack", offer });
      return result;
    },
    async sendClipboardFiles(paths, archive = false) {
      if (
        abort.signal.aborted ||
        clipboardFolder === null ||
        active?.granted !== "control" ||
        !active.open ||
        !wanted.clipboard ||
        active.fileAck.busy ||
        paths.length === 0 ||
        paths.length > PAC_SCREEN_MAX_CLIPBOARD_FILES ||
        (archive && (!folders || paths.length !== 1))
      )
        return false;
      const command = {
        type: "clipboard_files",
        paths,
        ...(folders ? { batch: clipboardBatch } : {}),
        ...(archive ? { archive: true } : {}),
      };
      if (new TextEncoder().encode(JSON.stringify(command)).byteLength > PAC_SCREEN_LIMITS.control)
        return false;
      const ack = folders
        ? active.fileAck.wait(clipboardBatch, archive ? 125_000 : IMAGE_ACK_MS)
        : null;
      clipboardBatch++;
      active.sendJson(command);
      return ack === null || (await ack) === true;
    },
    addVirtualDisplay() {
      if (
        abort.signal.aborted ||
        !active?.open ||
        !state.host.supportsVirtualDisplays ||
        state.host.changingDisplays ||
        state.switchingDisplay !== null
      )
        return;
      showAdded = true;
      setHost({ changingDisplays: true, problem: null });
      active.sendJson({ type: "virtual_display", action: "add" });
    },
    removeVirtualDisplay(display) {
      if (
        abort.signal.aborted ||
        !active?.open ||
        state.host.changingDisplays ||
        state.switchingDisplay !== null ||
        !state.displays.some((item) => item.index === display && item.virtual)
      )
        return;
      setHost({ changingDisplays: true, problem: null });
      active.sendJson({ type: "virtual_display", action: "remove", display });
    },
    sendMicrophone(samples) {
      if (
        abort.signal.aborted ||
        state.stalled ||
        state.path !== "direct" ||
        active?.granted !== "control" ||
        !wanted.microphone ||
        !state.microphone ||
        samples.byteLength !== PAC_SCREEN_LIMITS.microphone
      )
        return;
      active.sendMicrophone(samples);
    },
    painted(decodeMs, display) {
      if (openingDeadline !== undefined && state.phase === "ready") {
        clearTimeout(openingDeadline);
        openingDeadline = undefined;
      }
      if (
        display !== undefined &&
        display === state.switchingDisplay &&
        display === state.stream?.display
      ) {
        displayDeadline = null;
        inputDisplay = display;
        emit({ switchingDisplay: null });
      }
      if (state.manualVideo && state.stream?.[state.manualVideo]) videoDeadline = null;
      meter.painted(decodeMs);
      if (!startup || wanted.quality !== "auto" || state.codec !== "h264") return;
      // A short control round trip does not imply enough throughput for video.
      // Require two frames to arrive and paint at stream cadence before the first tick.
      const interval = Math.ceil(1_000 / (state.stream?.fps || 60));
      const paintedAt = now();
      const arrivedAt = paintedAt - decodeMs;
      if (decodeMs > interval) {
        startup = { rttMs: startup.rttMs };
      } else if (
        startup.arrivedAt !== undefined &&
        startup.paintedAt !== undefined &&
        arrivedAt - startup.arrivedAt <= interval &&
        paintedAt - startup.paintedAt <= interval
      ) {
        active?.sendJson({ type: "stats", rttMs: startup.rttMs });
        startup = null;
      } else {
        startup = { rttMs: startup.rttMs, arrivedAt, paintedAt };
      }
    },
    dropped() {
      startup = null;
      meter.dropped();
    },
  };
  return session;
}
