// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- supervises a child process from the Electron main process.
/**
 * Pac runs `Pac screen-host` as its own child; the device service forwards every
 * `pac-node screen …` to it (pac-node/cmd/pac-node/screen_host.go). macOS attributes a child to
 * the App that started it, so the user allows Pac, never a separate pac-node.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const SCREEN_HOST_SOCKET = "screen-host.sock";
const MAX_DELAY_MS = 30_000;
const HEALTHY_MS = 60_000;

type HostChild = Pick<NodeChildProcess.ChildProcess, "kill" | "once">;

export interface ScreenHostOptions {
  /** The helper inside Pac.app: started by Pac, so its permissions are Pac's. */
  readonly program: string;
  /** The App's device directory, where the device service looks for the socket. */
  readonly directory: string;
  readonly volcHelper?: string | undefined;
  /** Only for a development publisher with a local ticket issuer. */
  readonly volcSocket?: string | undefined;
  readonly spawn?: (
    program: string,
    args: ReadonlyArray<string>,
    log: string,
    env: NodeJS.ProcessEnv,
  ) => HostChild;
  readonly now?: () => number;
  readonly schedule?: (run: () => void, ms: number) => () => void;
}

const defaultSpawn: NonNullable<ScreenHostOptions["spawn"]> = (program, args, log, env) => {
  let fd: number | "ignore" = "ignore";
  try {
    fd = NodeFS.openSync(log, "a", 0o600);
  } catch {
    // Without a log the host still works.
  }
  try {
    return NodeChildProcess.spawn(program, [...args], {
      stdio: ["ignore", "ignore", fd],
      env,
    });
  } finally {
    if (typeof fd === "number") NodeFS.closeSync(fd);
  }
};

export class ScreenHost {
  readonly #options: ScreenHostOptions;
  #child: HostChild | null = null;
  #cancelRestart: (() => void) | null = null;
  #stopped = false;
  #failures = 0;

  constructor(options: ScreenHostOptions) {
    this.#options = options;
  }

  get socket(): string {
    return NodePath.join(this.#options.directory, SCREEN_HOST_SOCKET);
  }

  get running(): boolean {
    return this.#child !== null;
  }

  start(): void {
    if (this.#stopped || this.#child !== null || this.#cancelRestart !== null) return;
    this.#spawn();
  }

  stop(): void {
    this.#stopped = true;
    this.#cancelRestart?.();
    this.#cancelRestart = null;
    const child = this.#child;
    this.#child = null;
    child?.kill("SIGTERM");
  }

  #spawn(): void {
    const now = this.#options.now ?? Date.now;
    const started = now();
    let child: HostChild;
    try {
      NodeFS.mkdirSync(this.#options.directory, { recursive: true, mode: 0o700 });
      const { volcHelper, volcSocket } = this.#options;
      child = (this.#options.spawn ?? defaultSpawn)(
        this.#options.program,
        ["screen-host", "--socket", this.socket],
        NodePath.join(this.#options.directory, "screen-host.log"),
        {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: process.env.HOME ?? "",
          ...(volcHelper ? { PAC_SCREEN_VOLC_HELPER: volcHelper } : {}),
          ...(volcHelper && volcSocket ? { PAC_SCREEN_VOLC_SOCKET: volcSocket } : {}),
        },
      );
    } catch {
      this.#restartLater();
      return;
    }
    this.#child = child;
    let gone = false;
    const onGone = () => {
      if (gone) return;
      gone = true;
      if (this.#child !== child) return;
      this.#child = null;
      if (this.#stopped) return;
      if (now() - started >= HEALTHY_MS) this.#failures = 0;
      this.#restartLater();
    };
    child.once("exit", onGone);
    child.once("error", onGone);
  }

  #restartLater(): void {
    const delay = Math.min(MAX_DELAY_MS, 1_000 * 2 ** this.#failures);
    this.#failures += 1;
    const schedule =
      this.#options.schedule ??
      ((run: () => void, ms: number) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      });
    this.#cancelRestart = schedule(() => {
      this.#cancelRestart = null;
      if (!this.#stopped) this.#spawn();
    }, delay);
  }
}
