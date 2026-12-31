// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- supervises child processes from the Electron main process.
/**
 * Runs and watches one `pac-node up` per direct-mode cloud computer (ARCHITECTURE 01 · 1.5).
 * Every ssh the App starts for that computer goes through its loopback SOCKS5 port, so the
 * tunnel, pairing and other commands share one private-network node. A crashed node is
 * restarted with backoff; all of them stop when the App quits.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  isNodeRunning,
  pacNodeUpArgs,
  parsePeerPath,
  restartDelayMs,
  type PacNodePath,
} from "@t3tools/pac-connection/pacNode";

export interface PacNodeUpOptions {
  readonly pacNodePath: string;
  readonly stateDir: string;
  readonly controlUrl: string;
  readonly authKeyFile: string;
  readonly hostname: string;
}

type ChildLike = Pick<NodeChildProcess.ChildProcess, "kill" | "once" | "pid"> & {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  exitCode: number | null;
};

export interface PacNodeSupervisorDeps {
  readonly spawn: (command: string, args: ReadonlyArray<string>) => ChildLike;
  readonly fetch: typeof globalThis.fetch;
  readonly freePort: () => Promise<number>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly readyTimeoutMs: number;
  readonly openLog: (stateDir: string) => NodeJS.WritableStream | null;
}

interface Entry {
  options: PacNodeUpOptions;
  readonly socksPort: number;
  readonly statusPort: number;
  child: ChildLike | null;
  ready: Promise<void> | null;
  stopped: boolean;
  failures: number;
  lastError: string | null;
}

export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

const defaultDeps = (): PacNodeSupervisorDeps => ({
  spawn: (command, args) =>
    NodeChildProcess.spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // pac-node gets a minimal environment, not the App's.
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
    }),
  fetch: globalThis.fetch,
  freePort: freeLoopbackPort,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
  readyTimeoutMs: 90_000,
  openLog: (stateDir) => {
    try {
      NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      return NodeFS.createWriteStream(NodePath.join(stateDir, "up.log"), {
        flags: "w",
        mode: 0o600,
      });
    } catch {
      return null;
    }
  },
});

export class PacNodeSupervisor {
  readonly #entries = new Map<string, Entry>();
  readonly #deps: PacNodeSupervisorDeps;

  constructor(deps: Partial<PacNodeSupervisorDeps> = {}) {
    this.#deps = { ...defaultDeps(), ...deps };
  }

  /** Starts (or reuses) the node for this computer and waits until it has joined. */
  async ensure(id: string, options: PacNodeUpOptions): Promise<{ readonly socksAddress: string }> {
    let entry = this.#entries.get(id);
    if (
      entry &&
      (entry.options.controlUrl !== options.controlUrl ||
        entry.options.stateDir !== options.stateDir ||
        entry.options.pacNodePath !== options.pacNodePath)
    ) {
      this.stop(id);
      entry = undefined;
    }
    if (!entry) {
      entry = {
        options,
        socksPort: await this.#deps.freePort(),
        statusPort: await this.#deps.freePort(),
        child: null,
        ready: null,
        stopped: false,
        failures: 0,
        lastError: null,
      };
      this.#entries.set(id, entry);
    } else {
      entry.options = options;
    }
    if (!entry.child || entry.child.exitCode !== null) {
      this.#start(entry);
    } else if (!entry.ready) {
      this.#checkReady(entry, entry.child);
    }
    await entry.ready;
    return { socksAddress: `127.0.0.1:${entry.socksPort}` };
  }

  isRunning(id: string): boolean {
    const child = this.#entries.get(id)?.child;
    return !!child && child.exitCode === null;
  }

  /** Whether traffic to the peer is direct or relayed, and its round trip; one ping. */
  async path(id: string, peer: string): Promise<PacNodePath | null> {
    const entry = this.#entries.get(id);
    if (!entry || !this.isRunning(id)) return null;
    try {
      const response = await this.#deps.fetch(
        `http://127.0.0.1:${entry.statusPort}/path?host=${encodeURIComponent(peer)}&ping=1`,
        { signal: AbortSignal.timeout(8_000) },
      );
      return response.ok ? parsePeerPath(await response.json()) : parsePeerPath(null);
    } catch {
      return parsePeerPath(null);
    }
  }

  stop(id: string): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    entry.stopped = true;
    this.#entries.delete(id);
    entry.child?.kill("SIGTERM");
  }

  stopAll(): void {
    for (const id of this.#entries.keys()) this.stop(id);
  }

  #start(entry: Entry): void {
    const { options } = entry;
    const child = this.#deps.spawn(
      options.pacNodePath,
      pacNodeUpArgs({
        stateDir: options.stateDir,
        controlUrl: options.controlUrl,
        authKeyFile: options.authKeyFile,
        hostname: options.hostname,
        socksPort: entry.socksPort,
        statusPort: entry.statusPort,
      }),
    );
    entry.child = child;
    const log = this.#deps.openLog(options.stateDir);
    if (log) {
      child.stdout?.pipe(log, { end: false });
      child.stderr?.pipe(log, { end: false });
    }
    let tail = "";
    child.stderr?.on("data", (chunk: Buffer | string) => {
      tail = (tail + String(chunk)).slice(-600);
    });
    child.once("error", (cause: Error) => {
      tail = cause.message;
    });
    child.once("close", (code: number | null) => {
      log?.end();
      if (entry.child !== child) return;
      entry.child = null;
      entry.lastError = tail.trim().split("\n").at(-1) || `PAC service exited with ${code}`;
      if (entry.stopped) return;
      entry.failures += 1;
      const delay = restartDelayMs(entry.failures, this.#deps.random());
      void this.#deps.sleep(delay).then(() => {
        if (entry.stopped || entry.child !== null) return;
        this.#start(entry);
        entry.ready?.catch(() => undefined);
      });
    });
    this.#checkReady(entry, child);
  }

  #checkReady(entry: Entry, child: ChildLike): void {
    const check = this.#waitReady(entry, child)
      .then(() => {
        entry.failures = 0;
        entry.lastError = null;
      })
      .finally(() => {
        if (entry.ready === check) entry.ready = null;
      });
    entry.ready = check;
    check.catch(() => undefined);
  }

  async #waitReady(entry: Entry, child: ChildLike): Promise<void> {
    const deadline = Date.now() + this.#deps.readyTimeoutMs;
    while (Date.now() < deadline) {
      if (entry.stopped || entry.child !== child || child.exitCode !== null) {
        throw new Error(
          `The direct connection could not start: ${entry.lastError ?? "PAC service exited"}`,
        );
      }
      let status: { backend_state?: unknown } | null = null;
      try {
        const response = await this.#deps.fetch(`http://127.0.0.1:${entry.statusPort}/status`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (response.ok) status = await response.json();
      } catch {
        // pac-node opens the status port once it has joined.
      }
      if (entry.stopped || entry.child !== child) continue;
      if (isNodeRunning(status)) return;
      if (status?.backend_state === "NeedsLogin") {
        child.kill("SIGTERM");
        throw new Error("The direct connection node needs to sign in again.");
      }
      await this.#deps.sleep(300);
    }
    throw new Error(
      "The direct connection timed out: the coordination service or PAC Channel could not be reached.",
    );
  }
}
