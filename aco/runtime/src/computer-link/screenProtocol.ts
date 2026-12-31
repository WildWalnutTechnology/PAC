/**
 * computer-link, 远程屏幕会话协议 2 (pac-node/docs/screen-protocol-v2.md 3, 4, 7): the stdio frames
 * of the device, the binary WebSocket messages of the controller, and what the cloud computer lets
 * through between them. No I/O here.
 */
import {
  parsePacScreenLimits,
  validPacScreenVideoFormat,
  parsePacScreenDriveEvent,
  PAC_SCREEN_FRAME,
  PAC_SCREEN_LIMITS,
  PAC_SCREEN_MAX_CLIPBOARD_FILES,
  PAC_SCREEN_MAX_PRECISE_SCROLL,
  PAC_SCREEN_MAX_VIEWPORT,
  PAC_SCREEN_MAX_WINDOW_QUERY,
  PAC_SCREEN_QUALITIES,
  PAC_SCREEN_VIDEO_CODEC,
  PAC_SCREEN_VIDEO_HEADER_BYTES,
  type PacLinkedDevice,
  type PacScreenCodec,
  type PacScreenDisplay,
  type PacScreenMode,
  type PacScreenOpenOptions,
  type PacScreenQuality,
  type PacScreenReady,
  type PacScreenShareInfo,
  type PacScreenSharedWindow,
  type PacScreenStream,
} from "@t3tools/pac-contracts";

import { isRecord, PacHttpError } from "../util.ts";

export type ScreenFrameType = (typeof PAC_SCREEN_FRAME)[keyof typeof PAC_SCREEN_FRAME];

export interface ScreenFrame<Type extends number = ScreenFrameType> {
  type: Type;
  payload: Buffer;
}

const LIMIT: Record<number, number> = {
  [PAC_SCREEN_FRAME.control]: PAC_SCREEN_LIMITS.control,
  [PAC_SCREEN_FRAME.video]: PAC_SCREEN_LIMITS.video,
  [PAC_SCREEN_FRAME.clipboard]: PAC_SCREEN_LIMITS.clipboard,
  [PAC_SCREEN_FRAME.audio]: PAC_SCREEN_LIMITS.audio,
  [PAC_SCREEN_FRAME.image]: PAC_SCREEN_LIMITS.image,
};

// oxlint-disable-next-line effecttsgo/extends-native-error -- The wire parser throws synchronous protocol errors outside Effect.
export class ScreenProtocolError extends Error {}

/** `type u8 | length u32 BE | payload`. */
export function encodeFrame(type: ScreenFrameType, payload: Uint8Array): Buffer {
  return encodeRecord(type, payload);
}

export function encodeRecord(type: number, payload: Uint8Array): Buffer {
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

export const encodeControlFrame = (message: Record<string, unknown>): Buffer =>
  encodeFrame(PAC_SCREEN_FRAME.control, Buffer.from(JSON.stringify(message)));

/**
 * Cuts a byte stream into frames, whatever the chunking. An unknown type or a length past the
 * type's limit throws before any of that payload is buffered.
 */
class RecordDecoder<Type extends number> {
  private chunks: Buffer[] = [];
  private buffered = 0;

  private readonly limits: Readonly<Record<number, number>>;
  constructor(limits: Readonly<Record<number, number>>) {
    this.limits = limits;
  }

  push(chunk: Uint8Array): ScreenFrame<Type>[] {
    this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    this.buffered += chunk.byteLength;
    const frames: ScreenFrame<Type>[] = [];
    while (this.buffered >= 5) {
      const head = this.peek(5);
      const type = head[0]!;
      const limit = this.limits[type];
      if (limit === undefined) throw new ScreenProtocolError(`unknown frame type ${type}`);
      const length = head.readUInt32BE(1);
      if (length > limit) throw new ScreenProtocolError(`frame of type ${type} is too long`);
      if (this.buffered < 5 + length) break;
      const whole = this.take(5 + length);
      frames.push({ type: type as Type, payload: whole.subarray(5) });
    }
    return frames;
  }

  /** True when the stream stopped in the middle of a frame. */
  get pending(): boolean {
    return this.buffered > 0;
  }

  private peek(size: number): Buffer {
    if (this.chunks[0]!.length >= size) return this.chunks[0]!;
    const joined = Buffer.concat(this.chunks);
    this.chunks = [joined];
    return joined;
  }

  private take(size: number): Buffer {
    const joined = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const out = joined.subarray(0, size);
    const rest = joined.subarray(size);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
    return out;
  }
}

export class FrameDecoder extends RecordDecoder<ScreenFrameType> {
  constructor() {
    super(LIMIT);
  }
}

// PAC App screen-host and the SSH screen channel share o/e/x records. Only
// release a response after a complete exit record, never on a clean EOF.
const STDOUT = 0x6f;
const STDERR = 0x65;
const EXIT = 0x78;
const OUTPUT_LIMITS = { [STDOUT]: 4 << 20, [STDERR]: 64 << 10, [EXIT]: 4 };

export function screenReplyReader(options: { maxOutput?: number; binaryStdout?: boolean }) {
  const decoder = new RecordDecoder<keyof typeof OUTPUT_LIMITS>(OUTPUT_LIMITS);
  const cap = options.maxOutput ?? 65_536;
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let outputSize = 0;
  let errorSize = 0;
  return (chunk: Buffer) => {
    const records = decoder.push(chunk);
    for (const record of records) {
      const { type, payload } = record;
      if (type === STDOUT) {
        if ((outputSize += payload.length) > cap)
          throw new ScreenProtocolError("screen response too large");
        if (payload.length) stdout.push(payload);
      } else if (type === STDERR) {
        if ((errorSize += payload.length) > OUTPUT_LIMITS[STDERR])
          throw new ScreenProtocolError("screen receipt too large");
        if (payload.length) stderr.push(payload);
      } else {
        if (payload.length !== 4 || record !== records.at(-1) || decoder.pending)
          throw new ScreenProtocolError("invalid screen exit record");
        const bytes = Buffer.concat(stdout, outputSize);
        return {
          code: payload.readInt32BE(0),
          stdout: options.binaryStdout ? "" : bytes.toString("utf8"),
          ...(options.binaryStdout ? { stdoutBytes: bytes } : {}),
          stderr: Buffer.concat(stderr, errorSize).toString("utf8"),
          timedOut: false,
          truncated: false,
        };
      }
    }
    return undefined;
  };
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Strict UTF-8, or null. */
export function utf8Text(bytes: Uint8Array): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/** A control payload as a JSON object, or null. */
export function controlObject(bytes: Uint8Array | string): Record<string, unknown> | null {
  const text = typeof bytes === "string" ? bytes : utf8Text(bytes);
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export interface VideoHeader {
  codec: number;
  key: boolean;
  width: number;
  height: number;
}

export function videoHeader(payload: Uint8Array): VideoHeader | null {
  if (payload.length <= PAC_SCREEN_VIDEO_HEADER_BYTES) return null;
  const bytes = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  const codec = bytes[0]!;
  if (codec !== PAC_SCREEN_VIDEO_CODEC.jpeg && codec !== PAC_SCREEN_VIDEO_CODEC.h264) return null;
  const width = bytes.readUInt16BE(2);
  const height = bytes.readUInt16BE(4);
  if (width === 0 || height === 0) return null;
  return { codec, key: (bytes[1]! & 1) === 1, width, height };
}

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** Width and height from the first start-of-frame marker of a JPEG, or null. */
export function jpegSize(jpeg: Uint8Array): { width: number; height: number } | null {
  const bytes = Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2) return null;
    if (SOF.has(marker)) {
      if (at + 9 > bytes.length) return null;
      const height = bytes.readUInt16BE(at + 5);
      const width = bytes.readUInt16BE(at + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    at += 2 + length;
  }
  return null;
}

/** A protocol 1 JPEG as the payload of a 0x02 frame: JPEG, key frame, size from its header. */
export function wrapJpeg(
  jpeg: Uint8Array,
  size: { width: number; height: number },
  captureMs: number,
): Buffer {
  const head = Buffer.alloc(PAC_SCREEN_VIDEO_HEADER_BYTES);
  head[0] = PAC_SCREEN_VIDEO_CODEC.jpeg;
  head[1] = 1;
  head.writeUInt16BE(size.width, 2);
  head.writeUInt16BE(size.height, 4);
  head.writeBigUInt64BE(BigInt(Math.max(0, Math.trunc(captureMs))), 6);
  return Buffer.concat([head, jpeg]);
}

/** A binary WebSocket message: `type u8 | payload`. */
export const socketMessage = (type: ScreenFrameType, payload: Uint8Array): Buffer =>
  Buffer.concat([Buffer.from([type]), payload]);

const CODECS: readonly PacScreenCodec[] = ["jpeg", "h264"];
const isQuality = (value: unknown): value is PacScreenQuality =>
  typeof value === "string" && (PAC_SCREEN_QUALITIES as readonly string[]).includes(value);
const isCodec = (value: unknown): value is PacScreenCodec =>
  typeof value === "string" && (CODECS as readonly string[]).includes(value);
const isDisplay = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 16;
/** `t` of ping and pong: the controller's monotonic clock, which runs as long as its page is open. */
const isTimestamp = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER;
const isDevicePath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0");
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1e9;

/** Only checked screen options may reach the device's command line. */
export function screenOpenOptions(
  body: Record<string, unknown>,
): Omit<PacScreenOpenOptions, "mode"> {
  const { display, quality, codec, window, takeover } = body;
  const viewport = body.viewport === undefined ? undefined : viewportOf(body.viewport);
  if (viewport === null || viewport?.width === 0 || viewport?.height === 0) {
    throw new PacHttpError(
      400,
      "invalid_viewport",
      PacHttpError.text`初始画面宽高须为 1 到 ${PAC_SCREEN_MAX_VIEWPORT} 的整数。`,
    );
  }
  if (display !== undefined && !isDisplay(display)) {
    throw new PacHttpError(400, "invalid_display", "display 要是 1 到 16 的整数。");
  }
  if (quality !== undefined && !isQuality(quality)) {
    throw new PacHttpError(
      400,
      "invalid_quality",
      PacHttpError.text`quality 要是 ${PAC_SCREEN_QUALITIES.join("、")} 之一。`,
    );
  }
  if (codec !== undefined && !isCodec(codec)) {
    throw new PacHttpError(400, "invalid_codec", "codec 要是 jpeg 或 h264。");
  }
  if (window !== undefined && !isWindowQuery(window)) {
    throw new PacHttpError(400, "invalid_window", "window 要是窗口 id、程序名或模拟器别名。");
  }
  if (takeover !== undefined && typeof takeover !== "boolean") {
    throw new PacHttpError(400, "invalid_takeover", "takeover 要是布尔值。");
  }
  return {
    ...(window === undefined ? {} : { window }),
    ...(display === undefined ? {} : { display }),
    ...(quality === undefined ? {} : { quality }),
    ...(codec === undefined ? {} : { codec }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(takeover === true ? { takeover: true } : {}),
  };
}

/** Resolve the opening options against this device's advertised preferences. */
export function negotiatedShareOptions(
  os: PacLinkedDevice["os"],
  share: PacScreenShareInfo | null,
  options: Omit<PacScreenOpenOptions, "mode">,
): Omit<PacScreenOpenOptions, "mode"> {
  if (!share || share.protocol < 2) return {};
  if (options.codec && !share.codecs.includes(options.codec)) {
    return { ...options, codec: share.codecs[0] ?? "jpeg" };
  }
  // A decoder-capable PAC App leaves the choice to the host. Windows SSH
  // uses the explicit codec to scope its send window to AVC sessions.
  if (os === "windows" && options.codec === undefined && share.codecs[0] === "h264") {
    return { ...options, codec: "h264" };
  }
  return { ...options };
}

/** The arguments of `pac-node screen share` for one protocol. */
export function shareArguments(
  protocol: 1 | 2,
  mode: PacScreenMode,
  options: Omit<PacScreenOpenOptions, "mode">,
  initialViewport = false,
): string[] {
  if (protocol === 1) return ["--mode", mode];
  const viewport = initialViewport ? viewportOf(options.viewport) : null;
  return [
    "--protocol",
    "2",
    "--mode",
    mode,
    ...(options.display === undefined ? [] : ["--display", String(options.display)]),
    ...(options.quality === undefined ? [] : ["--quality", options.quality]),
    ...(options.codec === undefined ? [] : ["--codec", options.codec]),
    ...(viewport && viewport.width > 0 && viewport.height > 0
      ? ["--viewport", `${viewport.width}x${viewport.height}`]
      : []),
    ...(options.window === undefined ? [] : ["--window", options.window]),
    ...(options.takeover === true ? ["--takeover"] : []),
  ];
}

/** Same rule as pac-node's ValidWindowQuery: printable, trimmed, short. */
export function isWindowQuery(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= PAC_SCREEN_MAX_WINDOW_QUERY &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

/** A window as `pac-node screen windows` lists it, front to back. */
export interface ListedWindow {
  readonly id: number;
  readonly app: string;
  readonly title: string;
}

const WINDOW_ALIASES: Record<string, (window: ListedWindow) => boolean> = {
  "ios-simulator": (window) => window.app === "Simulator",
  "android-emulator": (window) =>
    window.app.startsWith("qemu-system") ||
    window.app.toLowerCase() === "android emulator" ||
    window.title.startsWith("Android Emulator"),
};

/** The window `--window query` will share: same rules as pac-node's MatchWindow. */
export function matchListedWindow(
  windows: readonly ListedWindow[],
  query: string,
): ListedWindow | null {
  if (/^\d+$/u.test(query)) return windows.find((window) => String(window.id) === query) ?? null;
  const lower = query.toLowerCase();
  const alias = WINDOW_ALIASES[lower];
  const rules = alias
    ? [alias]
    : [
        (window: ListedWindow) => window.app.toLowerCase() === lower,
        (window: ListedWindow) => window.app.toLowerCase().includes(lower),
        (window: ListedWindow) => window.title.toLowerCase().includes(lower),
      ];
  for (const rule of rules) {
    const match = windows.find(rule);
    if (match) return match;
  }
  return null;
}

/** `windows` of a `screen windows` reply. */
export function listedWindows(reply: Record<string, unknown>): ListedWindow[] {
  const rows = Array.isArray(reply.windows) ? reply.windows : [];
  return rows.flatMap((row): ListedWindow[] => {
    const window = sharedWindowOf(row);
    return window ? [window] : [];
  });
}

function sharedWindowOf(value: unknown): PacScreenSharedWindow | null {
  if (!isRecord(value) || !isCount(value.id)) return null;
  const text = (raw: unknown) => (typeof raw === "string" ? raw.slice(0, 200) : "");
  return { id: Math.trunc(value.id), app: text(value.app), title: text(value.title) };
}

function displaysOf(value: unknown): PacScreenDisplay[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((raw, position): PacScreenDisplay[] => {
    if (!isRecord(raw)) return [];
    const index = isDisplay(raw.index) ? raw.index : position + 1;
    const width = isCount(raw.width) ? Math.round(raw.width) : 0;
    const height = isCount(raw.height) ? Math.round(raw.height) : 0;
    return [
      {
        index,
        width,
        height,
        main: raw.main === true || (raw.main === undefined && index === 1),
        ...(raw.virtual === true ? { virtual: true } : {}),
      },
    ];
  });
}

/** `share` of a `screen info` answer; null for a protocol 1 node. */
export function shareInfo(info: Record<string, unknown>): PacScreenShareInfo | null {
  const share = info.share;
  if (!isRecord(share) || typeof share.protocol !== "number" || !Number.isInteger(share.protocol)) {
    return null;
  }
  const codecs = Array.isArray(share.codecs) ? share.codecs.filter(isCodec) : [];
  return {
    protocol: share.protocol,
    codecs: codecs.length > 0 ? codecs : ["jpeg"],
    clipboard: share.clipboard === true,
    direct: share.direct === true,
    ...(share.initialViewport === true ? { initialViewport: true } : {}),
    ...(share.window === true ? { window: true } : {}),
    displays: displaysOf(share.displays),
  };
}

/** The displays a node of either protocol reported in `screen info`. */
export function infoDisplays(info: Record<string, unknown>): PacScreenDisplay[] {
  return shareInfo(info)?.displays ?? displaysOf(info.displays);
}

/** `ready` in the full shape of the contract, whatever the device sent. */
export function readyMessage(
  protocol: 1 | 2,
  mode: PacScreenMode,
  message: Record<string, unknown>,
  fallback: { displays: PacScreenDisplay[]; options: Omit<PacScreenOpenOptions, "mode"> },
): PacScreenReady {
  if (protocol === 1) {
    return {
      type: "ready",
      mode,
      protocol: 1,
      displays: fallback.displays,
      display: 1,
      quality: "balanced",
      codec: "jpeg",
      clipboard: false,
    };
  }
  const displays = displaysOf(message.displays);
  return {
    type: "ready",
    mode,
    protocol: 2,
    displays: displays.length > 0 ? displays : fallback.displays,
    display: isDisplay(message.display) ? message.display : (fallback.options.display ?? 1),
    quality: isQuality(message.quality) ? message.quality : (fallback.options.quality ?? "auto"),
    codec: isCodec(message.codec) ? message.codec : (fallback.options.codec ?? "jpeg"),
    clipboard: message.clipboard === true,
    ...(message.cursor === true ? { cursor: true } : {}),
    ...(message.jpegAck === true && message.codec === "jpeg" ? { jpegAck: true } : {}),
    ...(message.frameAck === true ? { frameAck: true } : {}),
    ...(message.limits === true ? { limits: true } : {}),
    ...(message.sideView === true ? { sideView: true } : {}),
    ...(message.audio === true ? { audio: true } : {}),
    ...(message.muteHost === true ? { muteHost: true } : {}),
    ...(message.lockOnEnd === true ? { lockOnEnd: true } : {}),
    ...(message.clipboardImage === true ? { clipboardImage: true } : {}),
    ...(mode === "control" && message.drive === true && !message.window ? { drive: true } : {}),
    ...(message.virtualDisplay === true ? { virtualDisplay: true } : {}),
    ...(message.av1 === true ? { av1: true } : {}),
    ...(message.hevc === true && message.hdr === true ? { hdr: true } : {}),
    ...(message.hevc === true ? { hevc: true } : {}),
    ...(message.preciseScroll === true ? { preciseScroll: true } : {}),
    ...(message.privacy === true ? { privacy: true } : {}),
    ...(mode === "control" && isDevicePath(message.clipboardFiles)
      ? {
          clipboardFiles: message.clipboardFiles,
          ...(message.clipboardFolders === true ? { clipboardFolders: true } : {}),
        }
      : {}),
    ...windowField(sharedWindowOf(message.window)),
  };
}

const windowField = (window: PacScreenSharedWindow | null) => (window ? { window } : {});

/** What a protocol 1 session says when the size of the JPEGs changes. */
export const legacyStream = (size: { width: number; height: number }): PacScreenStream => ({
  type: "stream",
  codec: "jpeg",
  codecString: "jpeg",
  width: size.width,
  height: size.height,
  fps: 15,
  display: 1,
  quality: "balanced",
});

/**
 * The device's own control messages that go to the controller unchanged (after a fresh
 * serialization). `controller_challenge`, `ready` and `error` are checked by the session.
 */
export function deviceMessage(message: Record<string, unknown>): Record<string, unknown> | null {
  switch (message.type) {
    case "codec_fallback":
      return message.from === "av1" || message.from === "hdr" || message.from === "hevc"
        ? { type: "codec_fallback", from: message.from }
        : null;
    case "stream":
      return validPacScreenVideoFormat(message) &&
        isCodec(message.codec) &&
        typeof message.codecString === "string" &&
        message.codecString.length <= 64 &&
        isCount(message.width) &&
        isCount(message.height)
        ? {
            type: "stream",
            codec: message.codec,
            codecString: message.codecString,
            width: message.width,
            height: message.height,
            fps: isCount(message.fps) ? message.fps : 0,
            display: isDisplay(message.display) ? message.display : 1,
            quality: isQuality(message.quality) ? message.quality : "auto",
            ...(message.av1 === true ? { av1: true } : {}),
            ...(message.hdr === true ? { hdr: true } : {}),
            ...(message.hevc === true ? { hevc: true } : {}),
          }
        : null;
    case "pong":
      return { type: "pong", ...(isTimestamp(message.t) ? { t: message.t } : {}) };
    case "device_stats":
      return {
        type: "device_stats",
        fps: isCount(message.fps) ? message.fps : 0,
        kbps: isCount(message.kbps) ? message.kbps : 0,
        encodeMs: isCount(message.encodeMs) ? message.encodeMs : 0,
        ...(isInteger(message.targetKbps, 1, 24_000) ? { targetKbps: message.targetKbps } : {}),
        ...(isQuality(message.quality) ? { quality: message.quality } : {}),
      };
    case "host_state":
      return {
        type: "host_state",
        muted: message.muted === true,
        lockOnEnd: message.lockOnEnd === true,
        ...(typeof message.reason === "string" ? { reason: message.reason.slice(0, 64) } : {}),
      };
    case "privacy_state":
      return {
        type: "privacy_state",
        available: message.available === true,
        enabled: message.enabled === true,
        ...(typeof message.reason === "string" ? { reason: message.reason.slice(0, 64) } : {}),
      };
    case "drive_request":
    case "drive_state":
      return parsePacScreenDriveEvent(message);
    case "clipboard_files_ack":
      return isInteger(message.batch, 1, 0xffff_ffff) && typeof message.ok === "boolean"
        ? { type: "clipboard_files_ack", batch: message.batch, ok: message.ok }
        : null;
    case "clipboard_packed":
      return isInteger(message.offer, 1, 0xffff_ffff)
        ? {
            type: "clipboard_packed",
            offer: message.offer,
            ...(isDevicePath(message.path) ? { path: message.path } : {}),
          }
        : null;
    case "clipboard_files": {
      if (!Array.isArray(message.files) || message.files.length > PAC_SCREEN_MAX_CLIPBOARD_FILES)
        return null;
      const files = message.files.flatMap((file: unknown) =>
        isRecord(file) &&
        isDevicePath(file.path) &&
        isDevicePath(file.name) &&
        isInteger(file.size, 0, Number.MAX_SAFE_INTEGER)
          ? [
              {
                path: file.path,
                name: file.name,
                size: file.size,
                ...(file.directory === true ? { directory: true } : {}),
              },
            ]
          : [],
      );
      return {
        type: "clipboard_files",
        files,
        ...(isInteger(message.offer, 1, 0xffff_ffff) ? { offer: message.offer } : {}),
        ...(isCount(message.skipped) ? { skipped: message.skipped } : {}),
      };
    }
    case "displays":
      return isDisplay(message.display)
        ? {
            type: "displays",
            displays: displaysOf(message.displays),
            display: message.display,
            ...(isDisplay(message.added) ? { added: message.added } : {}),
            ...(typeof message.reason === "string" ? { reason: message.reason.slice(0, 64) } : {}),
          }
        : null;
    case "image_ack":
      return imageAckMessage(message);
    case "clipboard_state":
      return {
        type: "clipboard_state",
        enabled: message.enabled === true,
        ...(typeof message.reason === "string" ? { reason: message.reason.slice(0, 300) } : {}),
      };
    case "cursor": {
      const { id, png, width, height, hotX, hotY } = message;
      if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id)) return null;
      if (
        png !== undefined &&
        (typeof png !== "string" ||
          png.length === 0 ||
          png.length > 48 * 1024 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(png))
      )
        return null;
      const point = (v: unknown, min: number, max: number): v is number =>
        typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
      if (
        !point(width, 1, 256) ||
        !point(height, 1, 256) ||
        !point(hotX, 0, 256) ||
        !point(hotY, 0, 256)
      )
        return null;
      return {
        type: "cursor",
        id,
        ...(png === undefined ? {} : { png }),
        width,
        height,
        hotX,
        hotY,
      };
    }
    default:
      return null;
  }
}

/** The answer to one image piece, in either direction. */
export function imageAckMessage(message: Record<string, unknown>): Record<string, unknown> | null {
  if (!isInteger(message.id, 0, 255)) return null;
  return {
    type: "image_ack",
    id: message.id,
    ...(message.done === true ? { done: true, ok: message.ok === true } : {}),
  };
}

/** `clipboard_files` of the controller; the device checks that the files are in its folder. */
export function clipboardFilesMessage(
  message: Record<string, unknown>,
): Record<string, unknown> | null {
  const { paths, batch, archive } = message;
  if (batch !== undefined && !isInteger(batch, 1, 0xffff_ffff)) return null;
  if (
    archive !== undefined &&
    (archive !== true || batch === undefined || !Array.isArray(paths) || paths.length !== 1)
  )
    return null;
  return Array.isArray(paths) &&
    paths.length > 0 &&
    paths.length <= PAC_SCREEN_MAX_CLIPBOARD_FILES &&
    paths.every(isDevicePath)
    ? {
        type: "clipboard_files",
        paths,
        ...(batch !== undefined ? { batch } : {}),
        ...(archive === true ? { archive: true } : {}),
      }
    : null;
}

/** `virtual_display` of the controller; the device checks the limits. */
export function virtualDisplayMessage(
  message: Record<string, unknown>,
): Record<string, unknown> | null {
  const { action, display, width, height } = message;
  if (action === "remove")
    return isDisplay(display) ? { type: "virtual_display", action, display } : null;
  if (action !== "add") return null;
  if (width === undefined && height === undefined) return { type: "virtual_display", action };
  return isInteger(width, 640, 3840) && isInteger(height, 480, 2160)
    ? { type: "virtual_display", action, width, height }
    : null;
}

const isInteger = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const isCoordinate = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e6;

/** The fields of protocol 1 `input`, checked; null when one of them is malformed. */
export function inputMessage(message: Record<string, unknown>): Record<string, unknown> | null {
  const { kind, x, y, button, clicks, dx, dy, code, display, precise } = message;
  if (typeof kind !== "string" || kind.length === 0 || kind.length > 32) return null;
  if (display !== undefined && !isDisplay(display)) return null;
  if (x !== undefined && !isCoordinate(x)) return null;
  if (y !== undefined && !isCoordinate(y)) return null;
  if (button !== undefined && !isInteger(button, 0, 8)) return null;
  if (clicks !== undefined && !isInteger(clicks, 0, 3)) return null;
  if (dx !== undefined && !isInteger(dx, -100_000, 100_000)) return null;
  if (dy !== undefined && !isInteger(dy, -100_000, 100_000)) return null;
  if (code !== undefined && (typeof code !== "string" || code.length > 64)) return null;
  if (precise !== undefined) {
    const limit = PAC_SCREEN_MAX_PRECISE_SCROLL;
    if (precise !== true || kind !== "scroll" || x === undefined || y === undefined) return null;
    if (!isInteger(dx, -limit, limit) || !isInteger(dy, -limit, limit)) return null;
  }
  return {
    type: "input",
    kind,
    ...(display === undefined ? {} : { display }),
    ...(x === undefined ? {} : { x }),
    ...(y === undefined ? {} : { y }),
    ...(button === undefined ? {} : { button }),
    ...(clicks === undefined ? {} : { clicks }),
    ...(dx === undefined ? {} : { dx }),
    ...(dy === undefined ? {} : { dy }),
    ...(code === undefined ? {} : { code }),
    ...(precise === undefined ? {} : { precise }),
  };
}

const isViewportEdge = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= PAC_SCREEN_MAX_VIEWPORT;

/** The controller's picture area in device pixels; null when malformed. */
function viewportOf(value: unknown): { width: number; height: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { width, height } = value as Record<string, unknown>;
  return isViewportEdge(width) && isViewportEdge(height) ? { width, height } : null;
}

/** `settings` checked: the mode may only go down to view. null when any field is wrong. */
export function settingsMessage(message: Record<string, unknown>): Record<string, unknown> | null {
  const { quality, display, codec, clipboard, mode, audio } = message;
  const {
    muteHost,
    lockOnEnd,
    clipboardImage,
    clipboardFiles,
    clipboardFolders,
    hevc,
    av1,
    hdr,
    privacy,
  } = message;
  for (const flag of [
    muteHost,
    lockOnEnd,
    clipboardImage,
    clipboardFiles,
    clipboardFolders,
    hevc,
    av1,
    hdr,
    privacy,
  ])
    if (flag !== undefined && typeof flag !== "boolean") return null;
  if ((av1 === true && (hevc === true || hdr === true)) || (hdr === true && hevc === true))
    return null;
  const limits = message.limits === undefined ? undefined : parsePacScreenLimits(message.limits);
  const viewport = message.viewport === undefined ? undefined : viewportOf(message.viewport);
  if (viewport === null) return null;
  if (quality !== undefined && !isQuality(quality)) return null;
  if (display !== undefined && !isDisplay(display)) return null;
  if (codec !== undefined && !isCodec(codec)) return null;
  if (clipboard !== undefined && typeof clipboard !== "boolean") return null;
  if (mode !== undefined && mode !== "view") return null;
  if (audio !== undefined && typeof audio !== "boolean") return null;
  if (limits === null) return null;
  return {
    type: "settings",
    ...(quality === undefined ? {} : { quality }),
    ...(display === undefined ? {} : { display }),
    ...(codec === undefined ? {} : { codec }),
    ...(clipboard === undefined ? {} : { clipboard }),
    ...(mode === undefined ? {} : { mode }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(limits === undefined ? {} : { limits: { ...limits, fps: Math.min(limits.fps, 60) } }),
    ...(audio === undefined ? {} : { audio }),
    ...(muteHost === undefined ? {} : { muteHost }),
    ...(lockOnEnd === undefined ? {} : { lockOnEnd }),
    ...(clipboardImage === undefined ? {} : { clipboardImage }),
    ...(clipboardFiles === undefined ? {} : { clipboardFiles }),
    ...(clipboardFolders === undefined ? {} : { clipboardFolders }),
    ...(hevc === undefined ? {} : { hevc }),
    ...(av1 === undefined ? {} : { av1 }),
    ...(hdr === undefined ? {} : { hdr }),
    ...(privacy === undefined ? {} : { privacy }),
  };
}

/** `stats` of the controller, numbers only. */
export function statsMessage(message: Record<string, unknown>): Record<string, unknown> | null {
  const fields = ["fps", "dropped", "decodeMs", "rttMs"] as const;
  const out: Record<string, unknown> = { type: "stats" };
  for (const field of fields) {
    const value = message[field];
    if (value === undefined) continue;
    if (!isCount(value)) return null;
    out[field] = value;
  }
  return out;
}

export const pingMessage = (message: Record<string, unknown>): Record<string, unknown> | null =>
  message.t === undefined
    ? { type: "ping" }
    : isTimestamp(message.t)
      ? { type: "ping", t: message.t }
      : null;
