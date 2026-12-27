// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- OpenSSH child lifetime and per-request deadlines.
import * as NodeChildProcess from "node:child_process";

import { PacHttpError } from "../util.ts";
import { encodeRecord, screenReplyReader } from "./screenProtocol.ts";
import type { LinkCommandResult } from "./service.ts";

const IDLE_MS = 15_000;
const REQUEST = 0x71;

type ScreenProcess = NodeChildProcess.ChildProcess &
  Pick<NodeChildProcess.ChildProcessWithoutNullStreams, "stdin" | "stdout" | "stderr">;

interface Pending {
  read: ReturnType<typeof screenReplyReader>;
  resolve(reply: LinkCommandResult): void;
  reject(reason: Error): void;
}

/**
 * The channel carries only the same one-shot operations as the binary CLI.
 * Never queue inputs. Before handshake the caller can use the normal SSH path.
 * After handing off a request there is no automatic fallback, even on timeout.
 */
export class ScreenChannel {
  readonly target: string;
  private readonly child: ScreenProcess;
  private readonly forget: () => void;
  private ready = false;
  private closed = false;
  private pending: Pending | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(target: string, child: ScreenProcess, forget: () => void) {
    this.target = target;
    this.child = child;
    this.forget = forget;
    const stop = () => this.close();
    child.on("error", stop);
    child.once("close", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stdout.once("end", stop);
    child.stderr.on("error", stop);
    child.stderr.resume();
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.closed) return;
      if (!this.ready) {
        if (chunk.length !== 1 || chunk[0] !== 1) return this.close();
        this.ready = true;
        this.arm(IDLE_MS);
        return;
      }
      const pending = this.pending;
      if (!pending) return this.close();
      try {
        const reply = pending.read(chunk);
        if (!reply) return;
        this.pending = undefined;
        pending.resolve(reply);
        if (reply.code !== 0) this.close();
        else this.arm(IDLE_MS);
      } catch {
        this.close();
      }
    });
    this.arm(10_000);
  }

  private arm(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), ms);
    this.timer.unref?.();
  }

  request(
    command: string,
    args: readonly (string | number)[],
    options: { timeoutMs: number; input?: string; binaryStdout?: boolean; maxOutput?: number },
  ): Promise<LinkCommandResult> | undefined {
    if (!this.ready || this.closed) return undefined;
    const capture = command === "snapshot" && options.binaryStdout;
    const input =
      command === "input" &&
      args.includes("--view") &&
      args.includes("--since") &&
      args.includes("--snapshot") === !!options.binaryStdout;
    if (!capture && !input) return undefined;
    if (this.pending) throw new PacHttpError(409, "device_busy", "请等上一条屏幕操作完成。");
    const line = [command, ...args].join(" ");
    const bytes = Buffer.from(line + "\n" + (options.input ?? ""));
    return new Promise((resolve, reject) => {
      this.pending = { read: screenReplyReader(options), resolve, reject };
      this.arm(options.timeoutMs);
      try {
        this.child.stdin.write(encodeRecord(REQUEST, bytes));
      } catch {
        this.close();
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.pending?.reject(new PacHttpError(502, "device_unreachable", "设备屏幕连接已中断。"));
    this.pending = undefined;
    this.forget();
    this.child.stdin.destroy();
    this.child.kill();
  }
}

export function openScreenChannel(
  slug: string,
  target: string,
  sshOptions: readonly string[],
  forget: () => void,
) {
  const child = NodeChildProcess.spawn(
    "ssh",
    [...sshOptions, "-o", "ControlMaster=no", "-T", "-s", slug, "pac-screen-v1"],
    {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  return new ScreenChannel(target, child, forget);
}
