// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Runs the CLIs' own login commands in a PTY outside Effect.
/**
 * Runs a Harness CLI's own login on this computer and reads the link and one-time code it prints.
 * `device` logins finish by themselves; `paste` logins wait for the code the browser shows.
 * T3's in-app sign-ins (Cursor, Antigravity, Codex via ChatGPT) stay with T3's provider auth.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { harnessCliFor, type PacCliLoginState, type PacHarnessCli } from "@t3tools/pac-contracts";

import type { PacLoginEnvironment } from "../module.ts";
import { PacHttpError } from "../util.ts";
import { nodePtySpawn } from "../nativePty.ts";

const OUTPUT_LIMIT = 4_000;
/** Device codes and browser codes expire within about 15 minutes; a login left open ends then. */
const LOGIN_TIMEOUT_MS = 15 * 60_000;
/** Finished logins stay readable this long, so a reconnecting App still sees the result. */
const KEEP_FINISHED_MS = 10 * 60_000;

// CSI / OSC sequences and the other escapes CLIs print in a terminal.
const ANSI = /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/gu;
const URL_PATTERN = /https?:\/\/[^\s"'<>`]+/u;
const CODE_PATTERN = /\b[A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+\b/u;
const CODE_LINE = /\bcode\b/iu;
// Prompts such as "Paste code here if prompted >" (Claude Code).
const INPUT_PROMPT = /paste|enter (?:the |your )?(?:authorization |auth )?code/iu;

/** What the CLI printed, without escapes and carriage-return overwrites. */
export function plainOutput(raw: string): string {
  return raw
    .replace(ANSI, "")
    .split("\n")
    .map((line) => line.split("\r").findLast((part) => part.length > 0) ?? "")
    .join("\n")
    .replace(/[^\S\n]+$/gmu, "");
}

/** The sign-in link, the one-time code (if any) and whether the CLI waits for a pasted code. */
export function readLoginPrompt(output: string): {
  url: string | null;
  code: string | null;
  waitingForInput: boolean;
} {
  const url = URL_PATTERN.exec(output)?.[0]?.replace(/[).,;]+$/u, "") ?? null;
  const lines = output.split("\n").map((line) => line.trim());
  let code: string | null = null;
  for (const [index, line] of lines.entries()) {
    if (!CODE_LINE.test(line)) continue;
    // The code is on the line that names it, or on the next line with text.
    const own = CODE_PATTERN.exec(line.replace(URL_PATTERN, ""))?.[0];
    const next = lines.slice(index + 1).find((candidate) => candidate.length > 0);
    const following = next && !URL_PATTERN.test(next) ? CODE_PATTERN.exec(next)?.[0] : undefined;
    code = own ?? following ?? null;
    if (code) break;
  }
  const waitingForInput = url !== null && INPUT_PROMPT.test(output.slice(output.indexOf(url)));
  return { url, code, waitingForInput };
}

/** Where `bin` is on PATH, or null; a CLI that is not installed should not start a login. */
function findOnPath(bin: string, pathValue: string | undefined): string | null {
  for (const dir of (pathValue ?? "").split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, bin);
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      if (NodeFS.statSync(candidate).isFile()) return candidate;
    } catch {
      // Not in this directory.
    }
  }
  return null;
}

/** The environment a login runs with: no display, and browsers that only print the link. */
function loginEnvironment(env: NodeJS.ProcessEnv, homeDir: string): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env, HOME: env.HOME ?? homeDir, TERM: "xterm-256color" };
  delete next.DISPLAY;
  delete next.WAYLAND_DISPLAY;
  // The cloud computer's desktop is not where the user is; print the link instead of opening it.
  next.BROWSER = "echo";
  next.NO_BROWSER = "1";
  next.NO_OPEN_BROWSER = "1";
  return next;
}

interface PtyProcess {
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (event: { exitCode: number }) => void): unknown;
  write(data: string): void;
  kill(signal?: string): void;
}
export type PtySpawn = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; cols: number; rows: number },
) => PtyProcess;

interface Flow {
  readonly replaceAttempt: string;
  state: PacCliLoginState;
  raw: string;
  process: PtyProcess | null;
  timer: ReturnType<typeof setTimeout> | null;
  finishedAt: number | null;
  pressedEnter: boolean;
}

export interface CliLoginOptions {
  homeDir: string;
  env?: NodeJS.ProcessEnv;
  spawnPty?: PtySpawn;
  now?: () => number;
}

/** Each CLI writes one machine login. Replacing an active attempt requires its separate replacement reference. */
export class CliLogins {
  private readonly flows = new Map<string, Flow>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly spawnPty: PtySpawn;
  private readonly options: CliLoginOptions;

  constructor(options: CliLoginOptions) {
    this.options = options;
    const env = options.env ?? process.env;
    const localBin = NodePath.join(options.homeDir, ".local", "bin");
    this.env = {
      ...env,
      PATH: [
        ...new Set([...(env.PATH ?? "").split(NodePath.delimiter).filter(Boolean), localBin]),
      ].join(NodePath.delimiter),
    };
    this.spawnPty = options.spawnPty ?? nodePtySpawn;
  }

  private cli(driver: string, kinds: ReadonlyArray<string>): PacHarnessCli {
    const cli = harnessCliFor(driver);
    if (!cli || !kinds.includes(cli.login.kind)) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`${driver} does not sign in here.`,
      );
    }
    return cli;
  }

  /** This computer's environment, with the account's own values over it. */
  private environmentFor(account: PacLoginEnvironment | undefined): NodeJS.ProcessEnv {
    if (!account) return this.env;
    const env = { ...this.env, ...account.env };
    for (const name of account.unset) delete env[name];
    env.PATH = [
      ...new Set(
        [account.env.PATH, this.env.PATH]
          .flatMap((path) => (path ?? "").split(NodePath.delimiter))
          .filter(Boolean),
      ),
    ].join(NodePath.delimiter);
    return env;
  }

  private executable(cli: PacHarnessCli, env: NodeJS.ProcessEnv): string {
    const found = findOnPath(cli.bin, env.PATH);
    if (!found)
      throw new PacHttpError(
        409,
        "not_installed",
        PacHttpError.text`${cli.name} is not installed.`,
      );
    return found;
  }

  start(driver: string, replaceAttempt?: string, account?: PacLoginEnvironment): PacCliLoginState {
    const cli = this.cli(driver, ["device", "paste"]);
    const env = this.environmentFor(account);
    const file = this.executable(cli, env);
    for (const [id, flow] of this.flows) {
      if (flow.state.driver !== driver || flow.state.phase !== "running") continue;
      if (flow.replaceAttempt !== replaceAttempt)
        throw new PacHttpError(
          409,
          "login_in_progress",
          PacHttpError.text`Another ${cli.name} sign-in is in progress.`,
          flow.replaceAttempt,
        );
      this.finish(id, "cancelled", null);
    }
    this.prune();
    const id = NodeCrypto.randomUUID();
    const flow: Flow = {
      replaceAttempt: NodeCrypto.randomUUID(),
      state: {
        id,
        driver,
        phase: "running",
        url: null,
        code: null,
        waitingForInput: false,
        output: "",
        message: null,
      },
      raw: "",
      process: null,
      timer: null,
      finishedAt: null,
      pressedEnter: false,
    };
    this.flows.set(id, flow);
    let child: PtyProcess;
    try {
      // Wide enough that a long sign-in link is never wrapped onto two lines.
      child = this.spawnPty(file, cli.login.args, {
        cwd: this.options.homeDir,
        env: loginEnvironment(env, this.options.homeDir),
        cols: 1000,
        rows: 40,
      });
    } catch (error) {
      this.finish(id, "failed", `Could not start ${cli.name}: ${(error as Error).message}`);
      return flow.state;
    }
    flow.process = child;
    child.onData((data) => {
      if (flow.state.phase !== "running") return;
      flow.raw = (flow.raw + data).slice(-64_000);
      const output = plainOutput(flow.raw);
      flow.state = {
        ...flow.state,
        ...readLoginPrompt(output),
        output: output.slice(-OUTPUT_LIMIT),
      };
      if (cli.login.pressEnter && flow.state.url !== null && !flow.pressedEnter) {
        flow.pressedEnter = true;
        child.write("\r");
      }
    });
    child.onExit(({ exitCode }) => {
      if (flow.state.phase !== "running") return;
      flow.process = null;
      const lastLine = flow.state.output.trim().split("\n").at(-1) ?? "";
      if (exitCode === 0) this.finish(id, "succeeded", null);
      else this.finish(id, "failed", lastLine || `${cli.name} exited with code ${exitCode}.`);
    });
    flow.timer = setTimeout(
      () => this.finish(id, "failed", "The sign-in took too long. Start it again."),
      LOGIN_TIMEOUT_MS,
    );
    return flow.state;
  }

  get(id: string): PacCliLoginState {
    const flow = this.flows.get(id);
    if (!flow) throw new PacHttpError(404, "not_found", "This sign-in is no longer running.");
    return flow.state;
  }

  input(id: string, text: string): PacCliLoginState {
    const flow = this.flows.get(id);
    if (!flow?.process || flow.state.phase !== "running") {
      throw new PacHttpError(409, "conflict", "This sign-in is no longer running.");
    }
    const line = text.replace(/[\r\n]+/gu, "").trim();
    if (!line || line.length > 4_096) {
      throw new PacHttpError(400, "invalid_argument", "Paste the code from the sign-in page.");
    }
    flow.process.write(`${line}\r`);
    flow.state = { ...flow.state, waitingForInput: false };
    return flow.state;
  }

  cancel(id: string): PacCliLoginState {
    this.get(id);
    this.finish(id, "cancelled", null);
    return this.get(id);
  }

  close(): void {
    for (const id of this.flows.keys()) this.finish(id, "cancelled", null);
    this.flows.clear();
  }

  private finish(id: string, phase: PacCliLoginState["phase"], message: string | null): void {
    const flow = this.flows.get(id);
    if (!flow || flow.state.phase !== "running") return;
    if (flow.timer) clearTimeout(flow.timer);
    flow.timer = null;
    const child = flow.process;
    flow.process = null;
    if (child) {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }
    flow.state = { ...flow.state, phase, message, waitingForInput: false };
    flow.finishedAt = (this.options.now ?? Date.now)();
  }

  private prune(): void {
    const now = (this.options.now ?? Date.now)();
    for (const [id, flow] of this.flows) {
      if (flow.finishedAt !== null && now - flow.finishedAt > KEEP_FINISHED_MS) {
        this.flows.delete(id);
      }
    }
  }
}
