/**
 * screen-protocol-v2 §3 and §7: TCP frames are `type u8 | length u32BE | payload`; on the page's
 * MessagePort, as on the relay WebSocket, control is a JSON string and other frames an
 * ArrayBuffer `type u8 | payload`. Limits mirror `@t3tools/pac-contracts/remoteScreen`.
 */
import * as Schema from "effect/Schema";

export const SCREEN_FRAME = {
  control: 0x01,
  video: 0x02,
  clipboard: 0x03,
  audio: 0x04,
  microphone: 0x05,
  image: 0x06,
} as const;
export type ScreenFrameType = (typeof SCREEN_FRAME)[keyof typeof SCREEN_FRAME];

const LIMITS: Readonly<Record<ScreenFrameType, number>> = {
  [SCREEN_FRAME.control]: 64 * 1024,
  [SCREEN_FRAME.video]: 8 * 1024 * 1024,
  [SCREEN_FRAME.clipboard]: 1024 * 1024,
  [SCREEN_FRAME.audio]: 4096,
  [SCREEN_FRAME.microphone]: 960,
  [SCREEN_FRAME.image]: 2 + 32 * 1024,
};

const HEADER_BYTES = 5;

export class ScreenFrameError extends Schema.TaggedError<ScreenFrameError>()("ScreenFrameError", {
  message: Schema.String,
}) {}

export interface ScreenFrame {
  readonly type: ScreenFrameType;
  readonly payload: Buffer;
}

const isFrameType = (type: number): type is ScreenFrameType => type in LIMITS;

function checkFrame(type: number, length: number): ScreenFrameType {
  if (!isFrameType(type)) throw new ScreenFrameError({ message: `Unknown frame type ${type}.` });
  if (length > LIMITS[type]) {
    throw new ScreenFrameError({
      message: `Frame type ${type} of ${length} bytes is over its limit.`,
    });
  }
  if (type === SCREEN_FRAME.microphone && length !== LIMITS[type]) {
    throw new ScreenFrameError({
      message: "A microphone packet must contain exactly 20 ms of audio.",
    });
  }
  return type;
}

export function encodeScreenFrame(type: ScreenFrameType, payload: Uint8Array): Buffer {
  checkFrame(type, payload.byteLength);
  const frame = Buffer.allocUnsafe(HEADER_BYTES + payload.byteLength);
  frame[0] = type;
  frame.writeUInt32BE(payload.byteLength, 1);
  frame.set(payload, HEADER_BYTES);
  return frame;
}

/** A control payload must be a JSON object. */
export function parseControl(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ScreenFrameError({ message: "A control frame is not JSON." });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ScreenFrameError({ message: "A control frame is not a JSON object." });
  }
  return value as Record<string, unknown>;
}

/**
 * Splits a TCP byte stream into frames, handing each one over as soon as it is whole. A frame's
 * header is checked as soon as it arrives, so an oversized or unknown frame throws before its
 * payload is buffered, after the frames before it have been handed over.
 */
export class ScreenFrameDecoder {
  #chunks: Buffer[] = [];
  #buffered = 0;
  #header: { readonly type: ScreenFrameType; readonly length: number } | null = null;

  push(chunk: Buffer, onFrame: (frame: ScreenFrame) => void): void {
    this.#chunks.push(chunk);
    this.#buffered += chunk.length;
    for (;;) {
      if (this.#header === null) {
        if (this.#buffered < HEADER_BYTES) break;
        const header = this.#take(HEADER_BYTES);
        const length = header.readUInt32BE(1);
        this.#header = { type: checkFrame(header[0]!, length), length };
      }
      if (this.#buffered < this.#header.length) break;
      const frame = { type: this.#header.type, payload: this.#take(this.#header.length) };
      this.#header = null;
      onFrame(frame);
    }
  }

  #take(length: number): Buffer {
    const joined =
      this.#chunks.length === 1 ? this.#chunks[0]! : Buffer.concat(this.#chunks, this.#buffered);
    const taken = joined.subarray(0, length);
    const rest = joined.subarray(length);
    this.#chunks = rest.length > 0 ? [rest] : [];
    this.#buffered = rest.length;
    return taken;
  }
}

/** A frame from the device as the page receives it. */
export function frameToPortMessage(
  frame: ScreenFrame,
  onControl?: (control: Record<string, unknown>) => void,
): string | ArrayBuffer {
  if (frame.type === SCREEN_FRAME.control) {
    const text = frame.payload.toString("utf8");
    const control = parseControl(text);
    onControl?.(control);
    return text;
  }
  if (frame.type === SCREEN_FRAME.microphone) {
    throw new ScreenFrameError({ message: "A device may not send microphone packets." });
  }
  const message = new Uint8Array(1 + frame.payload.length);
  message[0] = frame.type;
  message.set(frame.payload, 1);
  return message.buffer;
}

/**
 * Direct sessions also allow one fixed-length microphone packet. Session-level permission and
 * congestion checks run before any microphone packet is written to the device.
 */
export function portMessageToFrame(
  data: unknown,
  onControl?: (control: Record<string, unknown>) => void,
): Buffer {
  if (typeof data === "string") {
    const control = parseControl(data);
    onControl?.(control);
    return encodeScreenFrame(SCREEN_FRAME.control, Buffer.from(data, "utf8"));
  }
  const bytes =
    data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : null;
  if (bytes === null || bytes.length === 0) {
    throw new ScreenFrameError({ message: "A frame from the page is neither text nor binary." });
  }
  if (
    bytes[0] !== SCREEN_FRAME.clipboard &&
    bytes[0] !== SCREEN_FRAME.microphone &&
    bytes[0] !== SCREEN_FRAME.image
  ) {
    throw new ScreenFrameError({ message: `The controller may not send frame type ${bytes[0]}.` });
  }
  return encodeScreenFrame(bytes[0], bytes.subarray(1));
}
