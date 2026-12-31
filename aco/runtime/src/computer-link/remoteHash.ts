// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- This helper owns one SSH subprocess and its deadlines outside Effect.
/**
 * computer-link, SHA-256 of a device file computed on the device. The path travels on stdin, never
 * on a command line. Every failure answers null: the caller then reads the bytes over SFTP.
 */
import * as NodeChildProcess from "node:child_process";

export interface RemoteHashTransport {
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  close(): void;
}

export interface RemoteHashes {
  /** SHA-256 of the first `offset` bytes. */
  readonly prefix: string;
  /** SHA-256 of everything after them. */
  readonly suffix: string;
}

/** Below this, one more login costs about as much as reading the bytes back. */
export const REMOTE_HASH_MIN_BYTES = 8 * 1024 * 1024;
/** The device reads the whole file once more at the end, so the skipped part must be a fair share. */
const MIN_SHARE = 4;
const HASH_BASE_MS = 20_000;
/** Give up on a disk slower than about 16 MiB/s. */
const HASH_BYTES_PER_MS = 16 * 1024;

export const remoteHashWorthwhile = (offset: number, total: number): boolean =>
  offset >= REMOTE_HASH_MIN_BYTES && offset * MIN_SHARE >= total;

// Reads the path and the offset, answers the prefix, then waits for a line before it answers
// prefix and suffix. The marker keeps the output of shell startup files from being read as an answer.
// No single quote may appear inside: the login shell (also fish) passes the script on as one word.
const SCRIPT = [
  "PATH=/usr/bin:/bin:/usr/sbin:/sbin:$PATH",
  "IFS= read -r p && read -r n || exit 2",
  "if command -v sha256sum >/dev/null 2>&1; then h() { sha256sum; }",
  // Six times less CPU than shasum on a Mac without sha256sum.
  'elif command -v openssl >/dev/null 2>&1; then h() { openssl dgst -sha256 | sed "s/.*= *//"; }',
  "elif command -v shasum >/dev/null 2>&1; then h() { shasum -a 256; }",
  "else exit 3; fi",
  'a() { x=$("$@" < "$p" | h) && echo "pac-hash ${x%% *}"; }',
  // macOS `tail -c +N` copies byte by byte (4 s of CPU for 50 MB), so it only trims one block.
  "b=1048576",
  "t() { dd bs=$b skip=$((n / b)) count=1 2>/dev/null | tail -c +$((n % b + 1))",
  'dd bs=$b skip=$((n / b + 1)) 2>/dev/null < "$p"; }',
  'a head -c "$n" && read -r go && a head -c "$n" && a t',
].join("\n");
export const REMOTE_HASH_COMMAND = `exec /bin/sh -c '${SCRIPT}'`;

export const spawnRemoteHash = (host: string, options: readonly string[]): RemoteHashTransport => {
  const child = NodeChildProcess.spawn("ssh", [...options, "--", host, REMOTE_HASH_COMMAND], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  child.once("error", () => child.stdout.destroy());
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    close: () => {
      child.stdin.destroy();
      child.kill();
    },
  };
};

export class RemoteHash {
  private readonly answers: string[] = [];
  private buffered = "";
  private wake: (() => void) | null = null;
  private closed = false;
  private readonly transport: RemoteHashTransport;

  /** Only logs in. Nothing about the file is sent before `prefix()`. */
  constructor(transport: RemoteHashTransport) {
    this.transport = transport;
    const end = () => this.close();
    transport.stdin.on("error", end);
    transport.stdout.on("error", end);
    transport.stdout.on("end", end);
    transport.stdout.on("close", end);
    transport.stdout.on("data", (chunk: Buffer | string) => {
      this.buffered += chunk.toString();
      const lines = this.buffered.split("\n");
      this.buffered = lines.pop()!.slice(-4_096);
      for (const line of lines) {
        const digest = /^pac-hash ([a-f0-9]{64})\r?$/u.exec(line)?.[1];
        if (digest) this.answers.push(digest);
      }
      this.wake?.();
    });
  }

  /** SHA-256 of the first `offset` bytes, read after this call; null when not known. */
  async prefix(path: string, offset: number): Promise<string | null> {
    // `read` ends at a newline, so such a name cannot be asked for this way.
    if (this.closed || /[\0\r\n]/u.test(path)) return null;
    this.transport.stdin.write(`${path}\n${offset}\n`);
    return (await this.take(1, offset))?.[0] ?? null;
  }

  /** Both digests, read after this call; null when not known. Ask once, after `prefix()`. */
  async whole(total: number): Promise<RemoteHashes | null> {
    if (this.closed) return null;
    this.transport.stdin.write("go\n");
    const found = await this.take(2, total);
    return found && { prefix: found[0]!, suffix: found[1]! };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.transport.close();
    this.wake?.();
  }

  private async take(count: number, bytes: number): Promise<string[] | null> {
    const timer = setTimeout(() => this.close(), HASH_BASE_MS + bytes / HASH_BYTES_PER_MS);
    try {
      while (this.answers.length < count) {
        if (this.closed) return null;
        await new Promise<void>((resolve) => (this.wake = resolve));
      }
      return this.answers.splice(0, count);
    } finally {
      clearTimeout(timer);
    }
  }
}
