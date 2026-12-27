// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error, effecttsgo/global-timers -- This SFTP client manages an SSH subsystem process and its timers outside Effect.
/**
 * computer-link, a small SFTP version 3 client (draft-ietf-secsh-filexfer-02) over the stdio of
 * `ssh -s <device> sftp`. Only what streaming a file in or out needs: the `sftp` program can only
 * copy through a local file, and a transfer must not land on the cloud computer's disk.
 */
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";

const FXP = {
  init: 1,
  version: 2,
  open: 3,
  close: 4,
  read: 5,
  write: 6,
  fstat: 8,
  setstat: 9,
  opendir: 11,
  readdir: 12,
  remove: 13,
  mkdir: 14,
  realpath: 16,
  stat: 17,
  rename: 18,
  extended: 200,
  status: 101,
  handle: 102,
  data: 103,
  name: 104,
  attrs: 105,
} as const;

export const SFTP_OPEN = { read: 0x01, write: 0x02, create: 0x08, truncate: 0x10, exclusive: 0x20 };
export const SFTP_STATUS = {
  ok: 0,
  eof: 1,
  noSuchFile: 2,
  permissionDenied: 3,
  failure: 4,
  unsupported: 8,
};

const ATTR = { size: 0x1, uidgid: 0x2, permissions: 0x4, times: 0x8, extended: 0x80000000 };
/** A READ answer carries at most this; servers cap their packets near 32 KiB plus headers. */
export const SFTP_CHUNK = 32 * 1024;
const MAX_PACKET = 256 * 1024;
const WINDOW = 16;

export class SftpError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** The source had more bytes than the caller allowed; nothing past the limit was written. */
export class SftpLimitError extends Error {}

export interface SftpAttrs {
  size: number | null;
  permissions: number | null;
}

export const isDirectory = (attrs: SftpAttrs) =>
  attrs.permissions !== null && (attrs.permissions & 0o170000) === 0o040000;

export const isSymlink = (attrs: SftpAttrs) =>
  attrs.permissions !== null && (attrs.permissions & 0o170000) === 0o120000;

/** One child of a listed directory; the attrs are of the entry itself (a link’s, not its target’s). */
export interface SftpDirEntry {
  readonly name: string;
  readonly attrs: SftpAttrs;
}

export interface SftpTransport {
  stdin: NodeStream.Writable;
  stdout: NodeStream.Readable;
  /** Ends the subsystem process. */
  close(): void;
  /** The last line ssh wrote to stderr, for an error message. */
  stderr(): string;
}

type Reply = { type: number; body: Buffer };

class Writer {
  private parts: Buffer[] = [];
  byte(value: number) {
    this.parts.push(Buffer.from([value]));
    return this;
  }
  u32(value: number) {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value >>> 0);
    this.parts.push(bytes);
    return this;
  }
  u64(value: number) {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64BE(BigInt(value));
    this.parts.push(bytes);
    return this;
  }
  string(value: string | Uint8Array) {
    const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : value;
    this.u32(bytes.length);
    this.parts.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    return this;
  }
  packet(): Buffer {
    const body = Buffer.concat(this.parts);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    return Buffer.concat([head, body]);
  }
}

class Cursor {
  at = 0;
  private readonly bytes: Buffer;
  constructor(bytes: Buffer) {
    this.bytes = bytes;
  }
  private need(size: number) {
    if (this.at + size > this.bytes.length) throw new SftpError(-1, "sftp: short packet");
  }
  u32(): number {
    this.need(4);
    const value = this.bytes.readUInt32BE(this.at);
    this.at += 4;
    return value;
  }
  u64(): number {
    this.need(8);
    const value = Number(this.bytes.readBigUInt64BE(this.at));
    this.at += 8;
    return value;
  }
  string(): Buffer {
    const length = this.u32();
    this.need(length);
    const value = this.bytes.subarray(this.at, this.at + length);
    this.at += length;
    return value;
  }
  attrs(): SftpAttrs {
    const flags = this.u32();
    const size = flags & ATTR.size ? this.u64() : null;
    if (flags & ATTR.uidgid) this.at += 8;
    const permissions = flags & ATTR.permissions ? this.u32() : null;
    if (flags & ATTR.times) this.at += 8;
    if (flags & ATTR.extended) {
      for (let count = this.u32(); count > 0; count -= 1) {
        this.string();
        this.string();
      }
    }
    return { size, permissions };
  }
}

export const SFTP_DEFAULT_TIMEOUT_MS = 60_000;

export class SftpClient {
  private readonly transport: SftpTransport;
  private readonly timeoutMs: number;
  private readonly pending = new Map<number, (reply: Reply | Error) => void>();
  private nextId = 1;
  private buffer: Buffer = Buffer.alloc(0);
  private failure: Error | null = null;
  private versionReply: ((reply: Reply | Error) => void) | null = null;
  private drain: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private transportClosed = false;
  private untrack: (() => void) | undefined;
  private resolveFailed!: (error: Error) => void;
  private readonly failedPromise: Promise<Error>;

  private constructor(transport: SftpTransport, timeoutMs: number) {
    this.transport = transport;
    this.timeoutMs = timeoutMs;
    this.failedPromise = new Promise<Error>((resolve) => {
      this.resolveFailed = resolve;
    });
    transport.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
    const lost = () =>
      this.fail(new SftpError(-1, transport.stderr() || "sftp: the connection closed"));
    transport.stdout.once("end", lost);
    transport.stdout.once("close", lost);
    transport.stdout.once("error", lost);
    transport.stdin.on("error", lost);
  }

  /** Starts the session (INIT, VERSION 3). */
  static async start(
    transport: SftpTransport,
    options: {
      timeoutMs?: number;
      /** Register for revocation before the greeting, and unregister when the transport closes. */
      track?: (client: SftpClient) => () => void;
    } = {},
  ): Promise<SftpClient> {
    const client = new SftpClient(transport, options.timeoutMs ?? SFTP_DEFAULT_TIMEOUT_MS);
    client.untrack = options.track?.(client);
    const reply = await new Promise<Reply | Error>((resolve) => {
      client.versionReply = resolve;
      client.syncTimer();
      client.send(new Writer().byte(FXP.init).u32(3).packet());
    });
    if (reply instanceof Error) {
      client.closeTransport();
      throw reply;
    }
    if (reply.type !== FXP.version) {
      client.closeTransport();
      throw new SftpError(-1, "sftp: unexpected greeting");
    }
    return client;
  }

  close() {
    this.fail(new SftpError(-1, "sftp: closed"));
    this.closeTransport();
  }

  private closeTransport() {
    if (this.transportClosed) return;
    this.transportClosed = true;
    this.untrack?.();
    this.transport.close();
  }

  private clearTimer() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private syncTimer() {
    this.clearTimer();
    if (this.failure || this.timeoutMs <= 0) return;
    if (!this.versionReply && this.pending.size === 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.fail(new SftpError(-1, "sftp: timed out waiting for the device"));
      this.closeTransport();
    }, this.timeoutMs);
  }

  private fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    this.clearTimer();
    this.resolveFailed(error);
    this.versionReply?.(error);
    this.versionReply = null;
    for (const resolve of this.pending.values()) resolve(error);
    this.pending.clear();
  }

  private receive(chunk: Buffer) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length < 1 || length > MAX_PACKET) {
        this.fail(new SftpError(-1, "sftp: malformed packet"));
        this.closeTransport();
        return;
      }
      if (this.buffer.length < 4 + length) return;
      const packet = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      const type = packet[0]!;
      if (type === FXP.version) {
        this.versionReply?.({ type, body: packet.subarray(1) });
        this.versionReply = null;
        this.syncTimer();
        continue;
      }
      if (packet.length < 5) continue;
      const id = packet.readUInt32BE(1);
      const resolve = this.pending.get(id);
      this.pending.delete(id);
      this.syncTimer();
      resolve?.({ type, body: packet.subarray(5) });
    }
  }

  private send(packet: Buffer): boolean {
    return this.transport.stdin.write(packet);
  }

  /** One wait for the pipe to the device to drain, shared by every request queued behind it. */
  private drained(): Promise<void> {
    this.drain ??= new Promise<void>((resolve) => {
      const stdin = this.transport.stdin;
      const done = () => {
        stdin.off("drain", done);
        stdin.off("close", done);
        this.drain = null;
        resolve();
      };
      stdin.once("drain", done);
      stdin.once("close", done);
    });
    return this.drain;
  }

  private async request(type: number, build: (writer: Writer) => Writer): Promise<Reply> {
    if (this.failure) throw this.failure;
    const id = this.nextId;
    this.nextId = (this.nextId + 1) >>> 0 || 1;
    const reply = new Promise<Reply | Error>((resolve) => {
      this.pending.set(id, resolve);
      this.syncTimer();
    });
    if (!this.send(build(new Writer().byte(type).u32(id)).packet()) && !this.failure) {
      await this.drained();
    }
    const answer = await reply;
    if (answer instanceof Error) throw answer;
    return answer;
  }

  private static status(reply: Reply): SftpError {
    const cursor = new Cursor(reply.body);
    const code = cursor.u32();
    let message = "";
    try {
      message = cursor.string().toString("utf8");
    } catch {
      // Version 3 servers may leave the message out.
    }
    return new SftpError(code, message || `sftp status ${code}`);
  }

  private static expect(reply: Reply, type: number): Cursor {
    if (reply.type === FXP.status) throw SftpClient.status(reply);
    if (reply.type !== type) throw new SftpError(-1, "sftp: unexpected reply");
    return new Cursor(reply.body);
  }

  private static ok(reply: Reply): void {
    if (reply.type !== FXP.status) throw new SftpError(-1, "sftp: unexpected reply");
    const error = SftpClient.status(reply);
    if (error.code !== SFTP_STATUS.ok) throw error;
  }

  async realpath(path: string): Promise<string> {
    const reply = await this.request(FXP.realpath, (w) => w.string(path));
    const cursor = SftpClient.expect(reply, FXP.name);
    if (cursor.u32() < 1) throw new SftpError(-1, "sftp: empty realpath");
    return cursor.string().toString("utf8");
  }

  async stat(path: string): Promise<SftpAttrs> {
    return SftpClient.expect(
      await this.request(FXP.stat, (w) => w.string(path)),
      FXP.attrs,
    ).attrs();
  }

  /** The attributes, or null when nothing is at that path. */
  async exists(path: string): Promise<SftpAttrs | null> {
    try {
      return await this.stat(path);
    } catch (error) {
      if (error instanceof SftpError && error.code === SFTP_STATUS.noSuchFile) return null;
      throw error;
    }
  }

  async fstat(handle: Buffer): Promise<SftpAttrs> {
    return SftpClient.expect(
      await this.request(FXP.fstat, (w) => w.string(handle)),
      FXP.attrs,
    ).attrs();
  }

  async open(path: string, flags: number): Promise<Buffer> {
    const reply = await this.request(FXP.open, (w) => w.string(path).u32(flags).u32(0));
    return Buffer.from(SftpClient.expect(reply, FXP.handle).string());
  }

  async closeHandle(handle: Buffer): Promise<void> {
    SftpClient.ok(await this.request(FXP.close, (w) => w.string(handle)));
  }

  /**
   * Every entry of a directory but `.` and `..`. Answers of one READDIR are a page; a STATUS eof
   * ends the listing, as the draft requires.
   */
  async list(path: string): Promise<SftpDirEntry[]> {
    const handle = Buffer.from(
      SftpClient.expect(
        await this.request(FXP.opendir, (w) => w.string(path)),
        FXP.handle,
      ).string(),
    );
    const entries: SftpDirEntry[] = [];
    try {
      for (;;) {
        const reply = await this.request(FXP.readdir, (w) => w.string(handle));
        if (reply.type === FXP.status) {
          const error = SftpClient.status(reply);
          if (error.code === SFTP_STATUS.eof) break;
          throw error;
        }
        const cursor = SftpClient.expect(reply, FXP.name);
        const count = cursor.u32();
        for (let index = 0; index < count; index++) {
          const name = cursor.string().toString("utf8");
          cursor.string(); // longname, a display string of no use here
          const attrs = cursor.attrs();
          if (name !== "." && name !== "..") entries.push({ name, attrs });
        }
        if (count === 0) break;
      }
    } finally {
      await this.closeHandle(handle).catch(() => undefined);
    }
    return entries;
  }

  async remove(path: string): Promise<void> {
    SftpClient.ok(await this.request(FXP.remove, (w) => w.string(path)));
  }

  async mkdir(path: string): Promise<void> {
    SftpClient.ok(await this.request(FXP.mkdir, (w) => w.string(path).u32(0)));
  }

  /** False after the session failed; the pool spawns a new one instead of using it again. */
  get broken(): boolean {
    return this.failure !== null;
  }

  /** Cuts a file to `size` bytes. */
  async truncate(path: string, size: number): Promise<void> {
    SftpClient.ok(await this.request(FXP.setstat, (w) => w.string(path).u32(ATTR.size).u64(size)));
  }

  /**
   * Moves `from` over `to`, replacing it in one step where the server can (OpenSSH and pkg/sftp
   * both offer posix-rename); otherwise removes `to` first.
   */
  async replace(from: string, to: string): Promise<void> {
    const reply = await this.request(FXP.extended, (w) =>
      w.string("posix-rename@openssh.com").string(from).string(to),
    );
    const error = reply.type === FXP.status ? SftpClient.status(reply) : null;
    if (error?.code === SFTP_STATUS.ok) return;
    if (error?.code !== SFTP_STATUS.unsupported)
      throw error ?? new SftpError(-1, "sftp: unexpected reply");
    await this.remove(to).catch((cause: unknown) => {
      if (!(cause instanceof SftpError && cause.code === SFTP_STATUS.noSuchFile)) throw cause;
    });
    SftpClient.ok(await this.request(FXP.rename, (w) => w.string(from).string(to)));
  }

  /** Up to `length` bytes at `offset`, or null at the end of the file. */
  async read(handle: Buffer, offset: number, length: number): Promise<Buffer | null> {
    const reply = await this.request(FXP.read, (w) => w.string(handle).u64(offset).u32(length));
    if (reply.type === FXP.status) {
      const error = SftpClient.status(reply);
      if (error.code === SFTP_STATUS.eof) return null;
      throw error;
    }
    return Buffer.from(SftpClient.expect(reply, FXP.data).string());
  }

  async write(handle: Buffer, offset: number, data: Uint8Array): Promise<void> {
    SftpClient.ok(await this.request(FXP.write, (w) => w.string(handle).u64(offset).string(data)));
  }

  /**
   * Read [start, size) in order with up to 16 reads in flight. A short read is completed
   * before what follows it; an end before `size` is an error.
   */
  async *readAll(handle: Buffer, size: number, start = 0): AsyncGenerator<Buffer> {
    const queue: { offset: number; length: number; data: Promise<Buffer | null> }[] = [];
    let next = start;
    const fill = () => {
      while (queue.length < WINDOW && next < size) {
        const length = Math.min(SFTP_CHUNK, size - next);
        const data = this.read(handle, next, length);
        data.catch(() => undefined);
        queue.push({ offset: next, length, data });
        next += length;
      }
    };
    fill();
    while (queue.length > 0) {
      const head = queue.shift()!;
      const data = await head.data;
      if (data === null || data.length === 0) {
        throw new SftpError(SFTP_STATUS.eof, "the file got shorter while it was read");
      }
      const piece = data.length > head.length ? data.subarray(0, head.length) : data;
      if (piece.length < head.length) {
        const offset = head.offset + piece.length;
        const length = head.length - piece.length;
        const rest = this.read(handle, offset, length);
        rest.catch(() => undefined);
        queue.unshift({ offset, length, data: rest });
      }
      yield piece;
      fill();
    }
  }

  /** Writes everything `source` yields from offset 0, with up to 16 writes in flight. */
  /**
   * Writes everything `source` yields from `start`, with up to 16 writes in flight, and returns
   * how many bytes that was. More than `limit` bytes throws SftpLimitError.
   */
  async writeAll(
    handle: Buffer,
    source: AsyncIterable<Uint8Array>,
    options: { start?: number; limit?: number } = {},
  ): Promise<number> {
    const start = options.start ?? 0;
    const limit = options.limit ?? Number.POSITIVE_INFINITY;
    const inFlight: Promise<void>[] = [];
    let offset = start;
    let carry: Buffer[] = [];
    let carried = 0;
    const flush = async (piece: Buffer) => {
      const write = this.write(handle, offset, piece);
      write.catch(() => undefined);
      inFlight.push(write);
      offset += piece.length;
      if (inFlight.length >= WINDOW) await inFlight.shift();
    };
    const iter = source[Symbol.asyncIterator]();
    const aborted = this.failedPromise.then((error): never => {
      throw error;
    });
    aborted.catch(() => undefined);
    try {
      for (;;) {
        if (this.failure) throw this.failure;
        const step = await Promise.race([iter.next(), aborted]);
        if (step.done) break;
        const chunk = step.value;
        if (offset - start + carried + chunk.byteLength > limit) {
          throw new SftpLimitError("more data than allowed");
        }
        carry.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        carried += chunk.byteLength;
        if (carried < SFTP_CHUNK) continue;
        let joined = Buffer.concat(carry, carried);
        while (joined.length >= SFTP_CHUNK) {
          await flush(joined.subarray(0, SFTP_CHUNK));
          joined = joined.subarray(SFTP_CHUNK);
        }
        carry = joined.length > 0 ? [joined] : [];
        carried = joined.length;
      }
      if (carried > 0) await flush(Buffer.concat(carry, carried));
      await Promise.all(inFlight);
    } catch (error) {
      void iter.return?.().catch(() => undefined);
      // Nothing may land after the caller cleans up (cuts the file back, removes it).
      await Promise.allSettled(inFlight);
      throw error;
    }
    return offset - start;
  }
}

const lastStderrLine = (text: string) => text.trim().split("\n").filter(Boolean).at(-1) ?? "";

/** The sftp subsystem of a device over ssh, as the client transport. */
export const spawnSftpProcess = (
  host: string,
  options: readonly string[] = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"],
): SftpTransport => {
  const child = NodeChildProcess.spawn("ssh", [...options, "-s", "--", host, "sftp"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-2_000);
  });
  child.once("error", (error) => {
    stderr = error.message;
    child.stdout.destroy();
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    close: () => {
      child.stdin.destroy();
      child.kill();
    },
    stderr: () => lastStderrLine(stderr),
  };
};
