// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- supervises a child process from the Electron main process.
/**
 * The default desktop node runs as an App child, with backoff on unexpected exits.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { restartDelayMs } from "@t3tools/pac-connection/pacNode";

type ChildLike = Pick<NodeChildProcess.ChildProcess, "kill" | "once"> & {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  exitCode: number | null;
};

export interface PacNodeChildDeps {
  readonly spawn: (command: string, args: ReadonlyArray<string>) => ChildLike;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly openLog: (file: string) => NodeJS.WritableStream | null;
}

const defaultDeps = (): PacNodeChildDeps => ({
  spawn: (command, args) =>
    NodeChildProcess.spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // pac-node gets a minimal environment, not the App's (no proxy variables).
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
    }),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
  openLog: (file) => {
    try {
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 });
      return NodeFS.createWriteStream(file, { flags: "a", mode: 0o600 });
    } catch {
      return null;
    }
  },
});

export class PacNodeChild {
  readonly #deps: PacNodeChildDeps;
  #command: { readonly program: string; readonly args: ReadonlyArray<string> } | null = null;
  #child: ChildLike | null = null;
  #exited: Promise<void> | null = null;
  #failures = 0;
  #stopped = true;
  #disposed = false;
  #logFile = "";

  constructor(deps: Partial<PacNodeChildDeps> = {}) {
    this.#deps = { ...defaultDeps(), ...deps };
  }

  /** Starts the node, or restarts it when the command changed. */
  run(program: string, args: ReadonlyArray<string>, logFile: string): void {
    if (this.#disposed) return;
    const same =
      this.#command?.program === program &&
      this.#command.args.join("\0") === args.join("\0") &&
      this.#child !== null;
    this.#command = { program, args };
    this.#logFile = logFile;
    this.#stopped = false;
    if (same) return;
    this.#child?.kill("SIGTERM");
    this.#child = null;
    this.#start();
  }

  /** Stops the child and resolves when it has released the node's state and lock. */
  stop(): Promise<void> {
    this.#stopped = true;
    const child = this.#child;
    this.#child = null;
    if (child === null) return this.#exited ?? Promise.resolve();
    child.kill("SIGTERM");
    const exited = this.#exited ?? Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish();
      }, 5_000);
      timer.unref?.();
      void exited.then(finish);
    });
  }

  /** An in-flight sign-in or watchdog tick must not spawn a new child during App shutdown. */
  dispose(): void {
    this.#disposed = true;
    this.stop();
  }

  #start(): void {
    const command = this.#command;
    if (command === null || this.#stopped) return;
    const child = this.#deps.spawn(command.program, command.args);
    this.#child = child;
    let markExited!: () => void;
    this.#exited = new Promise<void>((resolve) => {
      markExited = resolve;
    });
    const log = this.#deps.openLog(this.#logFile);
    if (log) {
      child.stdout?.pipe(log, { end: false });
      child.stderr?.pipe(log, { end: false });
    }
    let settled = false;
    const onStopped = (cause?: Error) => {
      if (settled) return;
      settled = true;
      markExited();
      if (cause && log) {
        log.write(`PAC service failed to start: ${cause.message}\n`);
      }
      log?.end();
      if (this.#child !== child) return;
      this.#child = null;
      if (this.#stopped) return;
      this.#failures += 1;
      void this.#deps.sleep(restartDelayMs(this.#failures, this.#deps.random())).then(() => {
        if (this.#child === null && !this.#stopped) this.#start();
      });
    };
    child.once("error", (cause: Error) => onStopped(cause));
    child.once("exit", () => onStopped());
  }

  /** The node reached Running: the next crash backs off from one second again. */
  markHealthy(): void {
    this.#failures = 0;
  }
}
