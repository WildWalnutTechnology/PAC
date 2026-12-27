import {
  PAC_SCREEN_FRAME,
  validPacScreenVideoFormat,
  PAC_SCREEN_IMAGE,
  PAC_SCREEN_IMAGE_FLAG,
  PAC_SCREEN_LIMITS,
  PAC_SCREEN_MAX_CLIPBOARD_FILES,
  PAC_SCREEN_VIDEO_CODEC,
  PAC_SCREEN_VIDEO_HEADER_BYTES,
  type PacScreenCodec,
  type PacScreenDisplay,
  type PacScreenSharedWindow,
  type PacScreenQuality,
  type PacScreenStream,
  PAC_SCREEN_QUALITIES,
} from "@t3tools/pac-contracts";

export interface ScreenVideoFrame {
  readonly codec: PacScreenCodec;
  readonly key: boolean;
  /** 0 when unknown (a JPEG from an ACO that predates protocol 2). */
  readonly width: number;
  readonly height: number;
  readonly captureMs: number;
  readonly data: Uint8Array<ArrayBuffer>;
  /**
   * Attached by the receiving link after it negotiates paint acknowledgements. Call it once the
   * frame is painted, or dropped without painting: acknowledgements are cumulative, and an
   * unacknowledged frame holds the device's window.
   */
  readonly acknowledgePaint?: () => void;
}

export type ScreenFrame =
  | { readonly type: "video"; readonly frame: ScreenVideoFrame }
  | { readonly type: "audio"; readonly samples: Int16Array }
  | { readonly type: "clipboard"; readonly text: string }
  | { readonly type: "image"; readonly piece: ScreenImagePiece }
  | { readonly type: "control"; readonly message: Record<string, unknown> };

/** One piece of a clipboard PNG. */
export interface ScreenImagePiece {
  readonly id: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly data: Uint8Array<ArrayBuffer>;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * One binary message of the relay WebSocket or the direct port: `type u8 | payload`
 * (screen-protocol-v2.md 3 and 7). Null for anything the protocol does not allow.
 */
export function parseScreenFrame(bytes: Uint8Array<ArrayBuffer>): ScreenFrame | null {
  // An ACO from before protocol 2 sends each JPEG as it is. No frame type starts with 0xFF.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    if (bytes.byteLength > PAC_SCREEN_LIMITS.video) return null;
    return {
      type: "video",
      frame: { codec: "jpeg", key: true, width: 0, height: 0, captureMs: 0, data: bytes },
    };
  }
  const payload = bytes.subarray(1);
  switch (bytes[0]) {
    case PAC_SCREEN_FRAME.video:
      return parseVideo(payload);
    case PAC_SCREEN_FRAME.audio: {
      if (!payload.length || payload.length % 2 || payload.length > PAC_SCREEN_LIMITS.audio)
        return null;
      // The frame tag leaves PCM unaligned. Read explicitly in little-endian order.
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const samples = new Int16Array(payload.length / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true);
      return { type: "audio", samples };
    }
    case PAC_SCREEN_FRAME.clipboard: {
      if (payload.byteLength > PAC_SCREEN_LIMITS.clipboard) return null;
      try {
        return { type: "clipboard", text: strictUtf8.decode(payload) };
      } catch {
        return null;
      }
    }
    case PAC_SCREEN_FRAME.image: {
      if (
        payload.byteLength <= PAC_SCREEN_IMAGE.header ||
        payload.byteLength > PAC_SCREEN_LIMITS.image
      )
        return null;
      const flags = payload[1]!;
      return {
        type: "image",
        piece: {
          id: payload[0]!,
          first: (flags & PAC_SCREEN_IMAGE_FLAG.first) !== 0,
          last: (flags & PAC_SCREEN_IMAGE_FLAG.last) !== 0,
          data: payload.subarray(PAC_SCREEN_IMAGE.header),
        },
      };
    }
    case PAC_SCREEN_FRAME.control: {
      if (payload.byteLength > PAC_SCREEN_LIMITS.control) return null;
      try {
        const message = parseControlMessage(strictUtf8.decode(payload));
        return message ? { type: "control", message } : null;
      } catch {
        return null;
      }
    }
    default:
      return null;
  }
}

function parseVideo(payload: Uint8Array<ArrayBuffer>): ScreenFrame | null {
  if (
    payload.byteLength <= PAC_SCREEN_VIDEO_HEADER_BYTES ||
    payload.byteLength > PAC_SCREEN_LIMITS.video
  )
    return null;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const codecByte = view.getUint8(0);
  const codec: PacScreenCodec | null =
    codecByte === PAC_SCREEN_VIDEO_CODEC.jpeg
      ? "jpeg"
      : codecByte === PAC_SCREEN_VIDEO_CODEC.h264
        ? "h264"
        : null;
  if (codec === null) return null;
  return {
    type: "video",
    frame: {
      codec,
      key: (view.getUint8(1) & 1) === 1,
      width: view.getUint16(2),
      height: view.getUint16(4),
      captureMs: Number(view.getBigUint64(6)),
      data: payload.subarray(PAC_SCREEN_VIDEO_HEADER_BYTES),
    },
  };
}

/** A control message as JSON text; null unless it is an object within the size limit. */
export function parseControlMessage(text: string): Record<string, unknown> | null {
  if (text.length > PAC_SCREEN_LIMITS.control) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** `0x03 | UTF-8 text`; null when the text is over the 1 MiB limit. */
export function encodeClipboardFrame(text: string): Uint8Array<ArrayBuffer> | null {
  const body = new TextEncoder().encode(text);
  if (body.byteLength > PAC_SCREEN_LIMITS.clipboard) return null;
  const frame = new Uint8Array(body.byteLength + 1);
  frame[0] = PAC_SCREEN_FRAME.clipboard;
  frame.set(body, 1);
  return frame;
}

/** `0x06 | id | flags | data` for the piece of `image` that starts at `offset`. */
export function encodeImagePiece(
  id: number,
  image: Uint8Array,
  offset: number,
): Uint8Array<ArrayBuffer> {
  const data = image.subarray(offset, offset + PAC_SCREEN_IMAGE.piece);
  const frame = new Uint8Array(1 + PAC_SCREEN_IMAGE.header + data.byteLength);
  frame[0] = PAC_SCREEN_FRAME.image;
  frame[1] = id;
  frame[2] =
    (offset === 0 ? PAC_SCREEN_IMAGE_FLAG.first : 0) |
    (offset + data.byteLength >= image.byteLength ? PAC_SCREEN_IMAGE_FLAG.last : 0);
  frame.set(data, 1 + PAC_SCREEN_IMAGE.header);
  return frame;
}

const isQuality = (value: unknown): value is PacScreenQuality =>
  typeof value === "string" && (PAC_SCREEN_QUALITIES as readonly string[]).includes(value);
const isCodec = (value: unknown): value is PacScreenCodec => value === "jpeg" || value === "h264";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function readDisplays(value: unknown): PacScreenDisplay[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { index, width, height, main, virtual } = entry as Record<string, unknown>;
    return Number.isInteger(index) && isCount(width) && isCount(height)
      ? [
          {
            index: index as number,
            width,
            height,
            main: main === true,
            ...(virtual === true ? { virtual: true as const } : {}),
          },
        ]
      : [];
  });
}

/** What `ready` says beyond the granted mode. A ready without `protocol` comes from protocol 1. */
export function readReady(message: Record<string, unknown>) {
  const protocol =
    typeof message.protocol === "number" && Number.isInteger(message.protocol)
      ? message.protocol
      : 1;
  return {
    protocol,
    displays: readDisplays(message.displays),
    display: Number.isInteger(message.display) ? (message.display as number) : null,
    quality: isQuality(message.quality) ? message.quality : null,
    codec: isCodec(message.codec) ? message.codec : null,
    clipboard: message.clipboard === true,
    cursor: message.cursor === true,
    supportsSideView: protocol >= 2 && message.sideView === true,
    supportsLimits: protocol >= 2 && message.limits === true,
    supportsAudio: protocol >= 2 && message.audio === true,
    supportsMuteHost: protocol >= 2 && message.muteHost === true,
    supportsLockOnEnd: protocol >= 2 && message.lockOnEnd === true,
    supportsDrive: protocol === 2 && message.drive === true && !message.window,
    supportsClipboardImages: protocol >= 2 && message.clipboardImage === true,
    supportsVirtualDisplays: protocol >= 2 && message.virtualDisplay === true,
    supportsAv1: protocol === 2 && message.av1 === true,
    supportsHdr: protocol === 2 && message.hevc === true && message.hdr === true,
    supportsHevc: protocol >= 2 && message.hevc === true,
    supportsHevc444: protocol >= 2 && message.hevc === true && message.hevc444 === true,
    supportsPreciseScroll: protocol >= 2 && message.preciseScroll === true,
    supportsPrivacy: protocol >= 2 && message.privacy === true,
    supportsClipboardFolders:
      protocol >= 2 &&
      message.clipboardFolders === true &&
      typeof message.clipboardFiles === "string" &&
      message.clipboardFiles !== "",
    clipboardFolder:
      protocol >= 2 && typeof message.clipboardFiles === "string" && message.clipboardFiles !== ""
        ? message.clipboardFiles
        : null,
    sharedWindow: protocol >= 2 ? readSharedWindow(message.window) : null,
  };
}

/** Files copied on the device. Their contents stay there until someone asks for them. */
export interface CopiedDeviceFiles {
  readonly files: readonly { readonly path: string; readonly name: string }[];
  /** A folder selection can be packed only by the device that offered it. */
  readonly offer?: number;
  /** Entries that could not be sent. */
  readonly skipped: number;
}

export function readClipboardFiles(message: Record<string, unknown>): CopiedDeviceFiles | null {
  if (!Array.isArray(message.files) || message.files.length > PAC_SCREEN_MAX_CLIPBOARD_FILES)
    return null;
  const files = message.files.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { path, name } = entry as Record<string, unknown>;
    return typeof path === "string" && path !== "" && typeof name === "string" && name !== ""
      ? [{ path, name }]
      : [];
  });
  const { offer } = message;
  if (
    offer !== undefined &&
    (!isCount(offer) ||
      !Number.isInteger(offer) ||
      offer < 1 ||
      offer > 0xffff_ffff ||
      files.length === 0 ||
      files.length !== message.files.length)
  )
    return null;
  return {
    files,
    skipped: isCount(message.skipped) ? message.skipped : 0,
    ...(offer === undefined ? {} : { offer }),
  };
}

/** The window of a window share (`ready.window`); null when a display is shared. */
export function readSharedWindow(value: unknown): PacScreenSharedWindow | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, app, title } = value as Record<string, unknown>;
  if (!isCount(id) || !Number.isInteger(id) || id === 0 || id > 0xffffffff) return null;
  const text = (raw: unknown) => (typeof raw === "string" ? raw.slice(0, 200) : "");
  return { id, app: text(app), title: text(title) };
}

export function readStream(message: Record<string, unknown>): PacScreenStream | null {
  const { codec, codecString, width, height, fps, display, quality } = message;
  if (
    !validPacScreenVideoFormat(message) ||
    !isCodec(codec) ||
    typeof codecString !== "string" ||
    !isCount(width) ||
    !isCount(height)
  )
    return null;
  return {
    type: "stream",
    codec,
    codecString,
    width,
    height,
    fps: isCount(fps) ? fps : 0,
    display: Number.isInteger(display) ? (display as number) : 1,
    quality: isQuality(quality) ? quality : "auto",
    ...(message.jpeg444 === true &&
    codec === "jpeg" &&
    quality === "original" &&
    isCount(fps) &&
    fps > 0 &&
    fps <= 5 &&
    Math.max(width, height) <= 1920
      ? { jpeg444: true }
      : {}),
    ...(message.av1 === true ? { av1: true } : {}),
    ...(message.hdr === true ? { hdr: true } : {}),
    ...(message.hevc === true && codec === "h264"
      ? { hevc: true, ...(message.hevc444 === true ? { hevc444: true } : {}) }
      : {}),
  };
}

export interface DeviceStats {
  readonly fps: number;
  readonly kbps: number;
  readonly encodeMs: number;
  readonly targetKbps?: number;
  /** The automatic level right now. It can change without a new stream. */
  readonly quality?: PacScreenQuality;
}

export function readDeviceStats(message: Record<string, unknown>): DeviceStats | null {
  const { fps, kbps, encodeMs, targetKbps } = message;
  if (!isCount(fps) || !isCount(kbps)) return null;
  return {
    fps,
    kbps,
    encodeMs: isCount(encodeMs) ? encodeMs : 0,
    ...(isCount(targetKbps) &&
    Number.isInteger(targetKbps) &&
    targetKbps > 0 &&
    targetKbps <= 24_000
      ? { targetKbps }
      : {}),
    ...(isQuality(message.quality) ? { quality: message.quality } : {}),
  };
}

/** A device→controller `cursor` message (screen-protocol-v2.md 4): the remote cursor's shape. */
export interface ScreenCursor {
  readonly id: string;
  /** Base64 PNG of the best-resolution bitmap; null when the shape repeats an earlier id. */
  readonly png: string | null;
  /** Size and hotspot in points (CSS pixels). */
  readonly width: number;
  readonly height: number;
  readonly hotX: number;
  readonly hotY: number;
}

const CURSOR_ID = /^[0-9a-f]{16}$/;

export function readCursor(message: Record<string, unknown>): ScreenCursor | null {
  const { id, png, width, height, hotX, hotY } = message;
  if (typeof id !== "string" || !CURSOR_ID.test(id)) return null;
  if (png !== undefined && (typeof png !== "string" || png.length === 0)) return null;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    typeof hotX !== "number" ||
    typeof hotY !== "number" ||
    ![width, height, hotX, hotY].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0
  )
    return null;
  return {
    id,
    png: typeof png === "string" ? png : null,
    width,
    height,
    hotX,
    hotY,
  };
}
