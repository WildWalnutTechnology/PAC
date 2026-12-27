// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- PAC owns the SSH PTY and its bounded input window outside Effect.
import * as NodePath from "node:path";
import type { IPty } from "node-pty";

import { nodePtySpawn } from "../nativePty.ts";
import { isRecord } from "../util.ts";
import { deviceProxyCommand, type LinkDevice, SSH_FILES } from "./render.ts";

type DevicePty = Pick<IPty, "onData" | "onExit" | "resize" | "write" | "kill" | "pause" | "resume">;
export type TerminalTarget = LinkDevice & { user: string; hostKey: string };

export function startDeviceTerminal(
  device: TerminalTarget,
  home: string,
  node: { bin: string; socks: string },
  release: (terminal: DeviceTerminal) => void,
  spawn: (...args: Parameters<typeof nodePtySpawn>) => DevicePty = nodePtySpawn,
) {
  const sshDir = NodePath.join(home, ".ssh");
  // Force a fresh, pinned connection. Input must never reach an OpenSSH escape command
  // or a local shell, even on handshake failure or when a device alias gets reused.
  const pty = spawn(
    "ssh",
    [
      "-F",
      "none",
      "-tt",
      "-e",
      "none",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "GlobalKnownHostsFile=/dev/null",
      "-o",
      `UserKnownHostsFile=${NodePath.join(sshDir, SSH_FILES.knownHosts)}`,
      "-o",
      `HostKeyAlias=pac-device-${device.id}`,
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "ServerAliveInterval=10",
      "-o",
      "ServerAliveCountMax=3",
      "-o",
      `ProxyCommand=${deviceProxyCommand(device, node)}`,
      "-i",
      NodePath.join(sshDir, SSH_FILES.key),
      "-l",
      device.user,
      // Older Windows nodes only implement piped shells. Require the versioned
      // subsystem so a rejected PTY allocation cannot start one by accident.
      ...(device.os === "windows"
        ? ["-s", "--", device.hostname, "pac-terminal-v1"]
        : ["--", device.hostname]),
    ],
    {
      cwd: home,
      cols: 80,
      rows: 24,
      env: {
        HOME: home,
        TERM: "xterm-256color",
        PATH: process.env.PATH,
        LANG: process.env.LANG ?? "C.UTF-8",
      },
    },
  );
  return new DeviceTerminal(pty, release);
}

const WATERMARK = 64 * 1024;
const MAX_INPUT_PER_SECOND = 512 * 1024;
const dimension = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 1000;

export class DeviceTerminal {
  private readonly pty: DevicePty;
  private readonly release: (terminal: DeviceTerminal) => void;
  private output = "";
  private wake: (() => void) | null = null;
  private closed = false;
  private exitCode: number | undefined;
  private second = 0;
  private inputBytes = 0;

  constructor(pty: DevicePty, release: (terminal: DeviceTerminal) => void) {
    this.pty = pty;
    this.release = release;
    pty.onData((data) => {
      if (this.closed) return;
      this.output += data;
      if (this.output.length >= WATERMARK) pty.pause();
      this.wake?.();
    });
    pty.onExit(({ exitCode }) => {
      if (this.closed) return;
      this.exitCode = exitCode;
      this.wake?.();
      this.release(this);
    });
  }

  async read(): Promise<Uint8Array | string | null> {
    if (!this.closed && !this.output && this.exitCode === undefined) {
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = null;
    }
    if (this.closed) return null;
    if (this.output) {
      const data = this.output;
      this.output = "";
      if (data.length >= WATERMARK && this.exitCode === undefined) this.pty.resume();
      return Buffer.from(data);
    }
    this.closed = true;
    return JSON.stringify({ type: "exit", code: this.exitCode });
  }

  fromViewer(input: Uint8Array | string): boolean {
    if (this.closed || this.exitCode !== undefined) return false;
    const second = Math.floor(Date.now() / 1000);
    if (this.second !== second) {
      this.second = second;
      this.inputBytes = 0;
    }
    this.inputBytes += Math.max(input.length, 64);
    if (this.inputBytes > MAX_INPUT_PER_SECOND) return false;
    try {
      if (typeof input === "string") {
        if (input.length > 128) return false;
        const message: unknown = JSON.parse(input);
        if (
          !isRecord(message) ||
          message.type !== "resize" ||
          !dimension(message.cols) ||
          !dimension(message.rows)
        )
          return false;
        this.pty.resize(message.cols, message.rows);
      } else {
        if (input.length > WATERMARK || input.length === 0) return false;
        this.pty.write(Buffer.from(input));
      }
      return true;
    } catch {
      return false;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.output = "";
    this.wake?.();
    if (this.exitCode !== undefined) return;
    this.release(this);
    try {
      this.pty.kill();
    } catch {
      // The process may have exited between the socket close and its exit event.
    }
  }
}
