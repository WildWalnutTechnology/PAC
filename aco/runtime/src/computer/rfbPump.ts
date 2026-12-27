/**
 * RFB is pull-based, so noVNC gets one x11vnc update per round trip. Sitting next to x11vnc, the pump
 * asks for the next update itself while fewer than `window` are unacknowledged (noVNC's own requests
 * are the acks). The shared noVNC connection can also answer a known local greeting immediately.
 * Unknown traffic disables the pump.
 */

/** A pull parser step: read exactly `read` bytes, or drop `skip` bytes without buffering them. */
type Step = { readonly read: number } | { readonly skip: number };
type Parser = Generator<Step, void, Buffer>;

/** Feeds chunks into a generator parser; large payloads are skipped without being copied. */
class Feeder {
  private readonly parser: Parser;
  private step: Step | undefined;
  private pending: Buffer[] = [];
  private pendingLength = 0;
  done = false;

  constructor(parser: Parser) {
    this.parser = parser;
    this.advance(undefined);
  }

  /** True while no part of the next message has arrived. */
  get idle() {
    return this.pendingLength === 0;
  }

  private advance(value: Buffer | undefined) {
    const next = this.parser.next(value as Buffer);
    if (next.done) {
      this.done = true;
      this.step = undefined;
    } else this.step = next.value;
  }

  push(chunk: Buffer) {
    let offset = 0;
    while (!this.done && this.step !== undefined && offset < chunk.length) {
      const step = this.step;
      if ("skip" in step) {
        const take = Math.min(step.skip, chunk.length - offset);
        offset += take;
        if (take === step.skip) this.advance(undefined);
        else this.step = { skip: step.skip - take };
        continue;
      }
      const want = step.read - this.pendingLength;
      const take = Math.min(want, chunk.length - offset);
      this.pending.push(chunk.subarray(offset, offset + take));
      this.pendingLength += take;
      offset += take;
      if (this.pendingLength < step.read) break;
      const data =
        this.pending.length === 1
          ? this.pending[0]!
          : Buffer.concat(this.pending, this.pendingLength);
      this.pending = [];
      this.pendingLength = 0;
      this.advance(data);
    }
    // A step of zero bytes (e.g. an empty name) completes without input.
    while (
      !this.done &&
      this.step !== undefined &&
      ("skip" in this.step ? this.step.skip : this.step.read) === 0
    )
      this.advance("skip" in this.step ? undefined : Buffer.alloc(0));
  }
}

export interface RfbPumpOptions {
  /** Updates that may be on their way to the client before the pump waits for it. */
  readonly window: number;
  /** The authenticated PAC viewer requests a shared session on our local Unix socket. */
  readonly shared?: boolean;
  /** Writes injected requests to x11vnc. */
  readonly writeToServer: (data: Buffer) => void;
}

const TIGHT = 7;
const TIGHT_PNG = -260;
const VMWARE_CURSOR = 0x574d5664;

interface PixelFormat {
  bytesPerPixel: number;
  /** Bytes of a Tight "TPIXEL": 3 for 24-bit true colour in 32 bits. */
  tightPixel: number;
}

const pixelFormat = (format: Buffer): PixelFormat => {
  const bpp = format[0]!;
  const depth = format[1]!;
  const trueColour = format[3] !== 0;
  const max = (offset: number) => format.readUInt16BE(offset);
  const packed =
    trueColour && bpp === 32 && depth === 24 && max(4) === 255 && max(6) === 255 && max(8) === 255;
  return { bytesPerPixel: bpp / 8, tightPixel: packed ? 3 : bpp / 8 };
};

const compactLength = function* (): Generator<Step, number, Buffer> {
  let length = 0;
  for (let shift = 0; shift <= 14; shift += 7) {
    const byte = (yield { read: 1 })[0]!;
    length |= (byte & (shift === 14 ? 0xff : 0x7f)) << shift;
    if (shift === 14 || (byte & 0x80) === 0) break;
  }
  return length;
};

export class RfbUpdatePump {
  private readonly options: RfbPumpOptions;
  private readonly server: Feeder;
  private readonly client: Feeder;
  private off = false;
  /** The handshake is done and the client has asked for its first update. */
  private running = false;
  private width = 0;
  private height = 0;
  private extendedMouseButtons = false;
  private format: PixelFormat = { bytesPerPixel: 4, tightPixel: 3 };
  /** Updates x11vnc has started sending. */
  private started = 0;
  /** Requests the client sent after its first one: each says one update arrived. */
  private acknowledged = 0;
  /** x11vnc holds a request it has not answered yet. */
  private armed = false;
  private modern = false;
  private hasPixels = false;
  private continuousSupported = false;
  private fullRequested = false;
  private primeNative = false;
  private answerLocally: boolean;
  private expected = Buffer.alloc(0);
  /** The client stream sits between two messages, so a request can go in without splitting one. */
  private clientBoundary = false;
  /** Requests the pump added. */
  injected = 0;

  constructor(options: RfbPumpOptions) {
    this.options = options;
    this.answerLocally = options.shared === true;
    this.server = new Feeder(this.guard(this.serverStream()));
    this.client = new Feeder(this.guard(this.clientStream()));
  }

  get active() {
    return this.running && !this.off;
  }

  get waitingForPicture() {
    return this.active && !this.hasPixels;
  }

  // Keep every server byte intact. Only the exact version, a sole None offer
  // and shared ClientInit are predictable. Never answer an auth challenge.
  private reply(bytes: Buffer) {
    if (!this.answerLocally) return;
    this.expected = Buffer.concat([this.expected, bytes]);
    this.options.writeToServer(bytes);
  }

  /** Remove the client's matching replies (at most 14 bytes). A mismatch closes the pipe. */
  clientPayload(chunk: Buffer): Buffer | null {
    const n = Math.min(chunk.length, this.expected.length);
    if (n && !this.expected.subarray(0, n).equals(chunk.subarray(0, n))) return null;
    if (n) this.expected = this.expected.subarray(n);
    if (n < chunk.length) this.answerLocally = false;
    return n ? chunk.subarray(n) : chunk;
  }

  /** Bytes x11vnc sent toward the client (already forwarded by the caller). */
  fromServer(chunk: Buffer) {
    if (this.off) return;
    this.server.push(chunk);
    this.maybeRequest();
  }

  /** Bytes the client sent toward x11vnc (already forwarded by the caller). */
  fromClient(chunk: Buffer) {
    if (this.off) return;
    this.client.push(chunk);
    this.maybeRequest();
  }

  /** Whatever goes wrong while reading turns the pump off; the bridge keeps forwarding. */
  private *guard(parser: Parser): Parser {
    try {
      yield* parser;
    } catch {
      // Unknown or malformed traffic: stay a plain pipe.
    }
    this.off = true;
  }

  private stop(): never {
    this.off = true;
    throw new Error("The RFB stream is not one the pump follows.");
  }

  private maybeRequest() {
    if (!this.active || this.modern || this.armed || !this.clientBoundary || !this.client.idle)
      return;
    if (!this.primeNative && this.started - this.acknowledged >= this.options.window) return;
    if (this.width === 0 || this.height === 0) return;
    this.primeNative = false;
    const request = Buffer.alloc(10);
    request[0] = 3;
    request[1] = 1;
    request.writeUInt16BE(this.width, 6);
    request.writeUInt16BE(this.height, 8);
    this.armed = true;
    this.injected += 1;
    this.options.writeToServer(request);
  }

  private *serverStream(): Parser {
    const greeting = yield { read: 12 };
    const version = greeting.toString("latin1");
    this.modern = this.options.shared === true && version === "RFB 003.008\n";
    if (!this.modern && version !== "RFB 003.003\n") this.stop();
    this.reply(greeting);
    if (this.modern) {
      const offer = yield { read: 2 };
      if (offer[0] !== 1 || offer[1] !== 1) this.stop();
      this.reply(Buffer.from([1]));
      if ((yield { read: 4 }).readUInt32BE(0) !== 0) this.stop();
    } else if ((yield { read: 4 }).readUInt32BE(0) !== 1) this.stop();
    this.reply(Buffer.from([1]));
    const init = yield { read: 24 };
    this.width = init.readUInt16BE(0);
    this.height = init.readUInt16BE(2);
    this.format = pixelFormat(init.subarray(4, 20));
    yield { skip: init.readUInt32BE(20) };
    while (true) {
      const type = (yield { read: 1 })[0]!;
      if (type === 0) {
        this.started += 1;
        this.armed = false;
        yield* this.update();
        if (this.hasPixels && (this.modern || this.options.window === 0)) return;
        // TigerVNC can answer the first full request with just cursor and size.
        // Ask once for the pending pixels while noVNC negotiates continuous updates.
        this.primeNative =
          this.continuousSupported && this.fullRequested && this.started === 1 && !this.hasPixels;
      } else if (type === 1) {
        const header = yield { read: 5 };
        yield { skip: header.readUInt16BE(3) * 6 };
      } else if (type === 2) {
        // Bell.
      } else if (type === 3) {
        const header = yield { read: 7 };
        yield { skip: Math.abs(header.readInt32BE(3)) };
      } else if (type === 248 && this.options.window === 0) {
        const header = yield { read: 8 }; // ServerFence
        yield { skip: header[7]! };
      } else if (type === 150 && this.options.window === 0) {
        this.continuousSupported = true; // EndOfContinuousUpdates
      } else {
        this.stop();
      }
    }
  }

  private *update(): Parser {
    const header = yield { read: 3 };
    const count = header.readUInt16BE(1);
    // 0xffff: the update ends with a LastRect rectangle.
    const rects = count === 0xffff ? Number.POSITIVE_INFINITY : count;
    let pixels = false;
    for (let index = 0; index < rects; index += 1) {
      const rect = yield { read: 12 };
      const w = rect.readUInt16BE(4);
      const h = rect.readUInt16BE(6);
      const encoding = rect.readInt32BE(8);
      const pixel = this.format.bytesPerPixel;
      if (encoding === -224) break; // LastRect
      switch (encoding) {
        case 0: // Raw
          yield { skip: w * h * pixel };
          break;
        case 1: // CopyRect
          yield { skip: 4 };
          break;
        case 2: {
          // RRE
          const sub = (yield { read: 4 }).readUInt32BE(0);
          yield { skip: pixel + sub * (pixel + 8) };
          break;
        }
        case 6: // Zlib
        case 16: // ZRLE
          yield { skip: (yield { read: 4 }).readUInt32BE(0) };
          break;
        case TIGHT:
        case TIGHT_PNG:
          yield* this.tight(w, h, encoding === TIGHT_PNG);
          break;
        case VMWARE_CURSOR: {
          const kind = (yield { read: 2 })[0]!;
          if (kind > 1) this.stop();
          yield { skip: w * h * (kind === 0 ? 8 : 4) };
          break;
        }
        case -223: // DesktopSize
          this.width = w;
          this.height = h;
          break;
        case -308: {
          // ExtendedDesktopSize
          const screens = (yield { read: 4 })[0]!;
          yield { skip: screens * 16 };
          if (rect.readUInt16BE(2) === 0 && w > 0 && h > 0) {
            this.width = w;
            this.height = h;
          }
          break;
        }
        case -307: // DesktopName
          yield { skip: (yield { read: 4 }).readUInt32BE(0) };
          break;
        case -239: // Cursor
          yield { skip: w * h * pixel + ((w + 7) >> 3) * h };
          break;
        case -240: // XCursor
          if (w * h > 0) yield { skip: 6 + 2 * ((w + 7) >> 3) * h };
          break;
        case -261: // QEMU LED state
          yield { skip: 1 };
          break;
        case -316: // Extended mouse buttons
          this.extendedMouseButtons = true;
          break;
        case -258: // QEMU extended key events
        case -313: // ContinuousUpdates (an acknowledgement rect, no data)
        case -312: // Fence
          break;
        default:
          this.stop();
      }
      if (
        ((encoding >= 0 && encoding !== VMWARE_CURSOR) || encoding === TIGHT_PNG) &&
        w > 0 &&
        h > 0
      )
        pixels = true;
    }
    // noVNC only displays a completed update, not individual rectangles.
    if (pixels) this.hasPixels = true;
  }

  private *tight(w: number, h: number, png: boolean): Parser {
    const control = (yield { read: 1 })[0]!;
    const kind = control >> 4;
    const tpixel = this.format.tightPixel;
    if (kind === 8) {
      yield { skip: tpixel };
      return;
    }
    if (kind === 9 || (png && kind === 10)) {
      yield { skip: yield* compactLength() };
      return;
    }
    if (kind > 7) this.stop();
    let size = w * h * tpixel;
    if (control & 0x40) {
      const filter = (yield { read: 1 })[0]!;
      if (filter === 1) {
        const colours = (yield { read: 1 })[0]! + 1;
        yield { skip: colours * tpixel };
        size = colours === 2 ? ((w + 7) >> 3) * h : w * h;
      } else if (filter !== 0 && filter !== 2) this.stop();
    }
    yield { skip: size < 12 ? size : yield* compactLength() };
  }

  private *clientStream(): Parser {
    yield { skip: 12 }; // version
    yield { skip: this.modern ? 2 : 1 }; // RFB 3.8 security selection, then shared ClientInit
    let firstRequest = true;
    while (true) {
      this.clientBoundary = true;
      const type = (yield { read: 1 })[0]!;
      this.clientBoundary = false;
      switch (type) {
        case 0: // SetPixelFormat
          this.format = pixelFormat((yield { read: 19 }).subarray(3, 19));
          break;
        case 2: // SetEncodings
          yield { skip: (yield { read: 3 }).readUInt16BE(1) * 4 };
          break;
        case 3: {
          // FramebufferUpdateRequest
          if (firstRequest && this.options.window === 0 && this.options.shared && !this.modern) {
            const request = yield { read: 9 };
            this.fullRequested =
              request[0] === 0 &&
              request.readUInt32BE(1) === 0 &&
              request.readUInt16BE(5) === this.width &&
              request.readUInt16BE(7) === this.height;
          } else yield { skip: 9 };
          this.armed = true;
          if (firstRequest) {
            firstRequest = false;
            this.running = true;
          } else {
            this.acknowledged = Math.min(this.acknowledged + 1, this.started);
          }
          break;
        }
        case 4: // KeyEvent
          yield { skip: 7 };
          break;
        case 5: {
          // PointerEvent
          const mask = (yield { read: 1 })[0]!;
          const extraByte = this.extendedMouseButtons && (mask & 0x80) !== 0;
          yield { skip: extraByte ? 5 : 4 };
          break;
        }
        case 6: // ClientCutText (negative length: extended clipboard)
          yield { skip: Math.abs((yield { read: 7 }).readInt32BE(3)) };
          break;
        case 150: // EnableContinuousUpdates
          if (this.options.window !== 0) this.stop();
          this.primeNative = false;
          this.fullRequested = false;
          yield { skip: 9 };
          break;
        case 248: {
          // ClientFence
          const header = yield { read: 8 };
          yield { skip: header[7]! };
          break;
        }
        case 250: // xvp
          yield { skip: 3 };
          break;
        case 251: {
          // SetDesktopSize
          const header = yield { read: 7 };
          yield { skip: header[5]! * 16 };
          break;
        }
        case 255: // QEMU client message (extended key event)
          yield { skip: 11 };
          break;
        default:
          this.stop();
      }
    }
  }
}
