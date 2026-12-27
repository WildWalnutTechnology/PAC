// oxlint-disable effecttsgo/global-timers, effecttsgo/extends-native-error -- RFB runs outside Effect on a local Unix socket.
/**
 * 07 · 7.5 a minimal shared VNC (RFB 3.8) client on x11vnc's Unix socket for screenshots and input:
 * security None, raw encoding, 32-bit colour, pointer/key events, clipboard text.
 */
import * as NodeNet from "node:net";

/** Polling interval for the agent's x11vnc connection to Xvfb. */
export const XVFB_POLL_MS = 12;

export function pointerPixel(value: number, size: number) {
  return Math.max(0, Math.min(size - 1, Math.round(value)));
}

export interface Framebuffer {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, row-major. */
  rgba: Uint8Array;
}

export interface FrameRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PendingFrame extends FrameRegion {
  rgba: Uint8Array;
  covered: number;
  marked?: Uint8Array;
  refresh: boolean;
  started: boolean;
  resolve: (frame: Framebuffer) => void;
  reject: (error: Error) => void;
}

function checkSize(width: number, height: number) {
  if (!width || !height || width * height > 16_777_216)
    throw new RfbError("Invalid Agent 电脑 frame size.");
}

class ByteReader {
  private chunks: Buffer[] = [];
  private length = 0;
  private waiter:
    | { size: number; resolve: (value: Buffer) => void; reject: (error: Error) => void }
    | undefined;
  private failure: Error | undefined;

  push(chunk: Buffer) {
    this.chunks.push(chunk);
    this.length += chunk.length;
    this.flush();
  }

  fail(error: Error) {
    this.failure = error;
    const waiter = this.waiter;
    this.waiter = undefined;
    waiter?.reject(error);
  }

  private take(size: number): Buffer {
    const all =
      this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.length);
    const out = all.subarray(0, size);
    const rest = all.subarray(size);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.length = rest.length;
    return out;
  }

  private flush() {
    const waiter = this.waiter;
    if (waiter && this.length >= waiter.size) {
      this.waiter = undefined;
      waiter.resolve(this.take(waiter.size));
    }
  }

  read(size: number): Promise<Buffer> {
    if (size === 0) return Promise.resolve(Buffer.alloc(0));
    if (this.length >= size) return Promise.resolve(this.take(size));
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiter = { size, resolve, reject };
    });
  }
}

export class RfbError extends Error {}

/** Button bits in a PointerEvent mask. */
export const BUTTON = {
  left: 1,
  middle: 2,
  right: 4,
  wheelUp: 8,
  wheelDown: 16,
  wheelLeft: 32,
  wheelRight: 64,
} as const;

export class RfbClient {
  width = 0;
  height = 0;
  name = "";
  private readonly socket: NodeNet.Socket;
  private readonly reader = new ByteReader();
  private readClipboard = true;
  private serverCutText: string | undefined;
  private messageLoop: Promise<void> | undefined;
  private updateWaiter: PendingFrame | undefined;
  private closed = false;

  private constructor(socket: NodeNet.Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.reader.push(chunk));
    socket.on("error", (error) => this.reader.fail(error));
    socket.on("close", () => {
      this.closed = true;
      this.reader.fail(new RfbError("The VNC connection closed."));
    });
  }

  get reusable() {
    return !this.closed && !this.socket.destroyed && !this.updateWaiter;
  }

  static connect(path: string, timeoutMs = 5000, readClipboard = true): Promise<RfbClient> {
    return new Promise((resolve, reject) => {
      const socket = NodeNet.createConnection({ path });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new RfbError("Timed out connecting to the Agent 电脑 picture service."));
      }, timeoutMs);
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(new RfbError(`Cannot reach the Agent 电脑 picture service: ${error.message}`));
      });
      socket.once("connect", () => {
        const client = new RfbClient(socket);
        client.readClipboard = readClipboard;
        client
          .handshake()
          .then(() => {
            clearTimeout(timer);
            resolve(client);
          })
          .catch((error: unknown) => {
            clearTimeout(timer);
            socket.destroy();
            reject(error instanceof Error ? error : new RfbError(String(error)));
          });
      });
    });
  }

  private write(bytes: Buffer) {
    if (this.closed || !this.socket.writable) throw new RfbError("The VNC connection closed.");
    this.socket.write(bytes);
  }

  private async handshake() {
    const version = (await this.reader.read(12)).toString("latin1");
    const match = /^RFB (\d{3})\.(\d{3})\n$/.exec(version);
    if (!match) throw new RfbError(`Not a VNC server (${JSON.stringify(version)}).`);
    const minor = Number(match[1]) > 3 ? 8 : Math.min(Number(match[2]), 8);
    const use = minor >= 8 ? 8 : minor >= 7 ? 7 : 3;
    this.write(Buffer.from(`RFB 003.00${use}\n`, "latin1"));
    if (use === 3) {
      const type = (await this.reader.read(4)).readUInt32BE(0);
      if (type === 0) throw new RfbError(await this.reason());
      if (type !== 1)
        throw new RfbError(`The VNC server wants a password (security type ${type}).`);
    } else {
      const count = (await this.reader.read(1))[0]!;
      if (count === 0) throw new RfbError(await this.reason());
      const types = [...(await this.reader.read(count))];
      if (!types.includes(1))
        throw new RfbError(`The VNC server wants a password (security types ${types.join(",")}).`);
      this.write(Buffer.from([1]));
      if (use === 8) {
        const result = (await this.reader.read(4)).readUInt32BE(0);
        if (result !== 0) throw new RfbError(await this.reason());
      }
    }
    this.write(Buffer.from([1])); // ClientInit: shared, so the people watching stay connected
    const init = await this.reader.read(24);
    this.width = init.readUInt16BE(0);
    this.height = init.readUInt16BE(2);
    checkSize(this.width, this.height);
    const nameLength = init.readUInt32BE(20);
    this.name = (await this.reader.read(nameLength)).toString("utf8");
    // 32 bpp, depth 24, little endian, true colour, r<<16 g<<8 b.
    const format = Buffer.alloc(20);
    format[0] = 0; // SetPixelFormat
    format[4] = 32;
    format[5] = 24;
    format[6] = 0;
    format[7] = 1;
    format.writeUInt16BE(255, 8);
    format.writeUInt16BE(255, 10);
    format.writeUInt16BE(255, 12);
    format[14] = 16;
    format[15] = 8;
    format[16] = 0;
    this.write(format);
    const encodings = [0, -223]; // Raw, DesktopSize
    const set = Buffer.alloc(4 + 4 * encodings.length);
    set[0] = 2;
    set.writeUInt16BE(encodings.length, 2);
    encodings.forEach((encoding, index) => set.writeInt32BE(encoding, 4 + 4 * index));
    this.write(set);
    this.messageLoop = this.readMessages().catch((error: unknown) => {
      this.socket.destroy();
      const waiter = this.updateWaiter;
      this.updateWaiter = undefined;
      waiter?.reject(error instanceof Error ? error : new RfbError(String(error)));
    });
  }

  private async reason(): Promise<string> {
    const length = (await this.reader.read(4)).readUInt32BE(0);
    return (
      (await this.reader.read(length)).toString("utf8") || "The VNC server refused the connection."
    );
  }

  private async readMessages() {
    while (!this.closed) {
      const type = (await this.reader.read(1))[0]!;
      switch (type) {
        case 0: {
          if (this.updateWaiter) this.updateWaiter.started = true;
          const header = await this.reader.read(3);
          const rects = header.readUInt16BE(1);
          for (let index = 0; index < rects; index++) {
            const rect = await this.reader.read(12);
            const x = rect.readUInt16BE(0);
            const y = rect.readUInt16BE(2);
            const w = rect.readUInt16BE(4);
            const h = rect.readUInt16BE(6);
            const encoding = rect.readInt32BE(8);
            if (encoding === -223) {
              checkSize(w, h);
              if (this.updateWaiter && (w !== this.width || h !== this.height))
                throw new RfbError("The Agent 电脑 changed size. Take a new screenshot.");
              this.width = w;
              this.height = h;
              continue;
            }
            if (encoding !== 0) throw new RfbError(`Unexpected VNC encoding ${encoding}.`);
            if (x + w > this.width || y + h > this.height)
              throw new RfbError("VNC pixels outside the Agent 电脑 screen.");
            const pixels = await this.reader.read(w * h * 4);
            if (this.updateWaiter) this.paint(this.updateWaiter, x, y, w, h, pixels);
          }
          const waiter = this.updateWaiter;
          if (
            waiter &&
            (waiter.refresh ||
              (waiter.covered >= waiter.width * waiter.height && !waiter.marked?.includes(0)))
          ) {
            this.updateWaiter = undefined;
            waiter.resolve({ width: waiter.width, height: waiter.height, rgba: waiter.rgba });
          }
          break;
        }
        case 1: {
          const header = await this.reader.read(5);
          await this.reader.read(header.readUInt16BE(3) * 6);
          break;
        }
        case 2:
          break;
        case 3: {
          const header = await this.reader.read(7);
          const bytes = await this.reader.read(header.readUInt32BE(3));
          if (this.readClipboard) this.serverCutText = bytes.toString("latin1");
          break;
        }
        default:
          throw new RfbError(`Unexpected VNC message ${type}.`);
      }
    }
  }

  private paint(frame: PendingFrame, x: number, y: number, w: number, h: number, pixels: Buffer) {
    // Some servers return tiles extending beyond the requested rectangle.
    const left = Math.max(frame.x, x);
    const right = Math.min(frame.x + frame.width, x + w);
    const top = Math.max(frame.y, y);
    const bottom = Math.min(frame.y + frame.height, y + h);
    if (right <= left || bottom <= top) return;
    const span = right - left;
    // Whole rows in order need no bitmap. With overlapping/out-of-order tiles
    // a pixel count alone could incorrectly certify a frame with holes.
    if (
      !frame.refresh &&
      !frame.marked &&
      (span !== frame.width || (top - frame.y) * frame.width !== frame.covered)
    ) {
      frame.marked = new Uint8Array(frame.width * frame.height);
      frame.marked.fill(1, 0, frame.covered);
    }
    // Raw rows can start at an unaligned byte offset on the wire. Read and
    // write one whole pixel at a time, including the opaque alpha channel.
    const src = new DataView(pixels.buffer, pixels.byteOffset, pixels.length);
    const dst = new DataView(frame.rgba.buffer);
    for (let row = top; row < bottom; row++) {
      const offset = (row - frame.y) * frame.width + left - frame.x;
      frame.marked?.fill(1, offset, offset + span);
      let target = offset * 4;
      const start = ((row - y) * w + left - x) * 4;
      const end = start + span * 4;
      for (let i = start; i < end; i += 4) {
        // B,G,R,X as a little-endian word becomes R,G,B,A in big-endian order.
        dst.setUint32(target, (src.getUint32(i, true) << 8) | 255);
        target += 4;
      }
    }
    frame.covered += span * (bottom - top);
  }

  /** A fresh, non-incremental frame. Request only pixels the caller will use. */
  capture(timeoutMs = 10_000, region?: FrameRegion): Promise<Framebuffer> {
    return this.requestFrame(timeoutMs, region);
  }

  /** Apply the next RFB update to the full frame just read in this same observation.
   * No pixels survive on the client between tool calls. An idle server need
   * never answer an incremental request, so expire only an unstarted update.
   */
  refresh(frame: Framebuffer, region: FrameRegion | undefined, waitMs: number) {
    return this.requestFrame(10_000, region, { frame, waitMs });
  }

  private async requestFrame(
    timeoutMs: number,
    region?: FrameRegion,
    refresh?: { frame: Framebuffer; waitMs: number },
  ): Promise<Framebuffer> {
    if (!this.reusable) throw new RfbError("The VNC connection is busy or closed.");
    const { x, y, width, height } = region ?? {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    };
    if (
      ![x, y, width, height].every(Number.isInteger) ||
      x < 0 ||
      y < 0 ||
      width < 1 ||
      height < 1 ||
      x + width > this.width ||
      y + height > this.height
    )
      throw new RfbError("Invalid VNC capture region.");
    if (
      refresh &&
      (refresh.frame.width !== width ||
        refresh.frame.height !== height ||
        refresh.frame.rgba.length !== width * height * 4)
    )
      throw new RfbError("VNC refresh requires the same region as the initial capture.");
    const request = Buffer.alloc(10);
    request[0] = 3;
    request[1] = refresh ? 1 : 0;
    request.writeUInt16BE(x, 2);
    request.writeUInt16BE(y, 4);
    request.writeUInt16BE(width, 6);
    request.writeUInt16BE(height, 8);
    const { promise, resolve, reject } = Promise.withResolvers<Framebuffer>();
    this.updateWaiter = {
      x,
      y,
      width,
      height,
      rgba: refresh?.frame.rgba ?? new Uint8Array(width * height * 4),
      refresh: !!refresh,
      started: false,
      covered: 0,
      resolve,
      reject,
    };
    const idle =
      refresh &&
      setTimeout(() => {
        if (!this.updateWaiter || this.updateWaiter.started) return;
        // A pending request cannot be cancelled on this wire. Retire only this
        // socket, so a late update cannot satisfy another operation.
        this.updateWaiter = undefined;
        this.socket.destroy();
        resolve(refresh.frame);
      }, refresh.waitMs);
    const timer = setTimeout(() => {
      // A late reply must never satisfy a future capture.
      this.socket.destroy();
      reject(new RfbError("The Agent 电脑 did not send a picture in time."));
    }, timeoutMs);
    try {
      this.write(request);
      return await promise;
    } finally {
      clearTimeout(idle);
      clearTimeout(timer);
      this.updateWaiter = undefined;
    }
  }

  pointer(x: number, y: number, buttons: number) {
    const message = Buffer.alloc(6);
    message[0] = 5;
    message[1] = buttons & 0xff;
    message.writeUInt16BE(pointerPixel(x, this.width), 2);
    message.writeUInt16BE(pointerPixel(y, this.height), 4);
    this.write(message);
  }

  key(keysym: number, down: boolean) {
    const message = Buffer.alloc(8);
    message[0] = 4;
    message[1] = down ? 1 : 0;
    message.writeUInt32BE(keysym >>> 0, 4);
    this.write(message);
  }

  /** Puts Latin-1 text on the remote clipboard. */
  cutText(text: string) {
    const body = Buffer.from(text, "latin1");
    const message = Buffer.alloc(8 + body.length);
    message[0] = 6;
    message.writeUInt32BE(body.length, 4);
    body.copy(message, 8);
    this.write(message);
  }

  lastServerCutText(): string | undefined {
    return this.serverCutText;
  }

  /** Waits until everything written has been handed to the socket, then closes. */
  async close() {
    if (this.closed || this.socket.destroyed) return;
    // end() flushes pending writes even if write() never signalled backpressure.
    await new Promise<void>((resolve) => this.socket.end(() => resolve()));
    this.socket.destroy();
    void this.messageLoop;
  }
}
