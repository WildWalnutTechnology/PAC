// noVNC answers the server's clipboard capability announcement even in view-only mode.
// It offers text with no unsolicited data. Consume that announcement locally.
const CLIPBOARD_CAPS = Buffer.from("06000000fffffff81f00000100000000", "hex");

/** Complete message size, zero for an incomplete header, negative for a forbidden message. */
function viewerMessageSize(bytes: Buffer): number {
  switch (bytes[0]) {
    case 0: // SetPixelFormat
      return 20;
    case 2: {
      // SetEncodings
      if (bytes.length < 4) return 0;
      const count = bytes.readUInt16BE(2);
      // noVNC negotiates a few dozen encodings. Bound the incomplete record we retain.
      return count <= 128 ? 4 + count * 4 : -1;
    }
    case 3: // FramebufferUpdateRequest
    case 150: // EnableContinuousUpdates
      return 10;
    case 6: // ClientCutText
      return CLIPBOARD_CAPS.subarray(0, bytes.length).equals(
        bytes.subarray(0, CLIPBOARD_CAPS.length),
      )
        ? CLIPBOARD_CAPS.length
        : -1;
    case 248: // Fence response (BlockBefore and BlockAfter only)
      if (bytes.length < 9) return 0;
      return bytes.readUInt32BE(4) <= 3 && bytes[8]! <= 64 ? 9 + bytes[8]! : -1;
    default:
      return -1;
  }
}

/**
 * A viewer speaks the local server's RFB version, None security and shared ClientInit.
 * Unlike the optional update pump this filter must reject unknown traffic. WebSocket
 * frames may split or combine RFB messages, so only release complete validated records.
 */
export class RfbViewOnly {
  private greeting = Buffer.alloc(0);
  private expected: Buffer | undefined;
  private pending: Buffer = Buffer.alloc(0);

  fromServer(bytes: Buffer) {
    if (this.greeting.length === 12) return;
    this.greeting = Buffer.concat([this.greeting, bytes.subarray(0, 12 - this.greeting.length)]);
    const version = this.greeting.toString("latin1");
    if (version === "RFB 003.003\n" || version === "RFB 003.008\n") {
      this.expected = Buffer.concat([
        this.greeting,
        Buffer.alloc(version === "RFB 003.003\n" ? 1 : 2, 1),
      ]);
    }
  }

  clientPayload(chunk: Buffer): Buffer | null {
    if (!this.expected) return null;
    const allowed: Buffer[] = [];
    if (this.expected.length) {
      // Each greeting reply may be needed before the server will send its next message.
      const reply = chunk.subarray(0, this.expected.length);
      if (!reply.equals(this.expected.subarray(0, reply.length))) return null;
      allowed.push(reply);
      this.expected = this.expected.subarray(reply.length);
      chunk = chunk.subarray(reply.length);
    }
    let rest = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    while (rest.length) {
      const size = viewerMessageSize(rest);
      if (size < 0) return null;
      if (size === 0 || rest.length < size) break;
      if (rest[0] !== 6) allowed.push(rest.subarray(0, size));
      rest = rest.subarray(size);
    }
    this.pending = Buffer.from(rest);
    return allowed.length === 1 ? allowed[0]! : Buffer.concat(allowed);
  }
}
