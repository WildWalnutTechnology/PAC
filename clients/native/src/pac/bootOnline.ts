/**
 * 「开机即在线」 (remote-control-v2 §4.1): after one administrator approval the App's own node also
 * runs as a system service (macOS LaunchDaemon, Windows logon task). pac-node does the installing
 * with `app-service install|uninstall` (elevated) and `app-service status`; see `serviceArgv`.
 * The Mac service runs from the signed App. Older installations used a separate executable.
 */
import type { PacBootOnline, PacBootOnlineErrorCode } from "@t3tools/pac-bridge";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

/**
 * What runs the node, as `app-service status` says. `unknown`: the command failed or printed
 * something unreadable, so whether a service runs cannot be told from here.
 */
export type PacServiceState = "running" | "stopped" | "unhealthy" | "none" | "unknown";

export interface PacServiceCommand {
  readonly program: string;
  readonly args: ReadonlyArray<string>;
  readonly logFile: string;
}

export interface PacBootOnlineDeps {
  readonly platform: NodeJS.Platform;
  readonly pacNodePath: string;
  readonly run: (
    program: string,
    args: ReadonlyArray<string>,
  ) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;
  /** The command the App's node runs with; null before it has joined. */
  readonly nodeCommand: (options?: {
    readonly ensureProgram?: boolean;
  }) => Promise<PacServiceCommand | null>;
  /** Another App on this computer runs the node this one uses. */
  readonly sharedNode: () => boolean;
  readonly userName: () => string;
  readonly home: string;
  /** Where the App keeps what it last installed, beside the node's state. */
  readonly recordFile: string;
  readonly readText: (path: string) => Promise<string | null>;
  readonly writeText: (path: string, content: string) => Promise<void>;
  readonly remove: (path: string) => Promise<void>;
  readonly removeLegacyProgram?: () => Promise<void>;
}

const UNSUPPORTED: PacBootOnline = {
  supported: false,
  enabled: false,
  running: false,
  error: null,
};

/** One POSIX shell word. */
export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const appleScriptString = (value: string) =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** `do shell script` asks for an administrator password in the system's own dialog, with `prompt`. */
export function macElevatedCommand(
  argv: ReadonlyArray<string>,
  prompt?: string,
): { readonly program: string; readonly args: ReadonlyArray<string> } {
  const script = appleScriptString(argv.map(shellQuote).join(" "));
  const asking = prompt === undefined ? "" : ` with prompt ${appleScriptString(prompt)}`;
  return {
    program: "/usr/bin/osascript",
    args: ["-e", `do shell script ${script}${asking} with administrator privileges`],
  };
}

/** One argument of a Windows command line, as CommandLineToArgvW splits it. */
export function windowsQuote(value: string): string {
  if (value !== "" && !/[\s"]/u.test(value)) return value;
  let quoted = '"';
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    quoted += "\\".repeat(char === '"' ? backslashes * 2 + 1 : backslashes) + char;
    backslashes = 0;
  }
  return `${quoted}${"\\".repeat(backslashes * 2)}"`;
}

/** UAC: PowerShell starts the program elevated, waits, and exits with its code. */
export function windowsElevatedCommand(argv: ReadonlyArray<string>): {
  readonly program: string;
  readonly args: ReadonlyArray<string>;
} {
  const [program = "", ...rest] = argv;
  // PowerShell also ends a single-quoted string at the typographic single quotes.
  const literal = (value: string) =>
    `'${value.replaceAll(/['\u2018\u2019\u201a\u201b]/gu, "$&$&")}'`;
  const commandLine = rest.map(windowsQuote).join(" ");
  const script = [
    `$p = Start-Process -FilePath ${literal(program)}`,
    ...(commandLine === "" ? [] : [`-ArgumentList ${literal(commandLine)}`]),
    "-Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode",
  ].join(" ");
  return {
    program: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
  };
}

export function parseBootOnlineStatus(code: number, stdout: string): PacBootOnline {
  if (code !== 0) return UNSUPPORTED;
  try {
    const body = JSON.parse(stdout) as Record<string, unknown>;
    if (body.ok !== true || typeof body.installed !== "boolean") return UNSUPPORTED;
    if (body.supported === false) return UNSUPPORTED;
    return {
      supported: true,
      enabled: body.installed,
      running: body.running === true,
      error: null,
    };
  } catch {
    return UNSUPPORTED;
  }
}

/** `app-service status` read for running the node: who, if anyone, runs it. */
export function parseServiceState(code: number, stdout: string): PacServiceState {
  let body: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(stdout);
    if (typeof value === "object" && value !== null) body = value as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (code !== 0 || body?.ok !== true || typeof body.installed !== "boolean") return "unknown";
  if (!body.installed || body.supported === false) return "none";
  if (body.running === true) return "running";
  return body.processRunning === true ? "unhealthy" : "stopped";
}

export interface ServiceFailure {
  readonly code: PacBootOnlineErrorCode;
  readonly detail: string | null;
  readonly message: string;
}

/** Why an installed service is not ready, from the diagnostic fields of `app-service status`. */
export function serviceFailure(code: number, stdout: string): ServiceFailure | null {
  if (code !== 0) return null;
  let body: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(stdout);
    if (typeof value !== "object" || value === null) return null;
    body = value as Record<string, unknown>;
  } catch {
    return null;
  }
  if (body.ok !== true || body.installed !== true || body.supported === false) {
    return null;
  }
  if (body.programMissing === true) {
    return {
      code: "program_missing",
      detail: null,
      message: m(
        msg(
          "The device service is installed, but its program file is missing. Turn “Stay online from startup” off and on again to repair it.",
        ),
      ),
    };
  }
  if (body.staleProgram === true || (body.legacy === true && body.legacyOwned === true)) {
    return {
      code: "stale_program",
      detail: null,
      message: m(
        msg(
          "The device service points to an older copy of PAC. Turn “Stay online from startup” off and on again to repair it.",
        ),
      ),
    };
  }
  if (body.running === true) return null;
  const serviceError =
    typeof body.serviceError === "string" && body.serviceError !== "" ? body.serviceError : null;
  if (body.runtimeState === "starting") {
    return {
      code: "starting",
      detail: serviceError,
      message: m(
        msg(
          "The device service is installed but the device node has not started yet. Turn “Stay online from startup” off and on again to repair it.",
        ),
      ),
    };
  }
  if (body.runtimeState === "failed" && serviceError !== null) {
    return {
      code: "failed",
      detail: serviceError,
      message: m(
        msg`The device service could not start (${{ serviceError }}). Turn “Stay online from startup” off and on again to repair it.`,
      ),
    };
  }
  const state = typeof body.jobState === "string" && body.jobState !== "" ? body.jobState : null;
  const exit = typeof body.lastExitCode === "number" ? body.lastExitCode : null;
  const detail = [
    state === null ? null : m(msg`state ${{ state }}`),
    exit === null ? null : m(msg`last exit ${{ exit: String(exit) }}`),
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
  return {
    code: "not_running",
    detail: detail === "" ? serviceError : detail,
    message:
      detail === ""
        ? m(
            msg(
              "The device service is installed but is not running. Turn “Stay online from startup” off and on again to repair it.",
            ),
          )
        : m(
            msg`The device service is installed but is not running (${{ detail }}). Turn “Stay online from startup” off and on again to repair it.`,
          ),
  };
}

/** What `app-service install` was last given, to detect stale parameters without elevating. */
interface InstalledRecord {
  readonly argv: ReadonlyArray<string>;
}

const cancelledApproval = (stderr: string) => /-128|canceled|cancelled/iu.test(stderr);

const REMOVE_PROMPT = msg(
  "PAC is signing out. Allow it to remove the device service that keeps this computer online.",
);

const MIGRATION_PROMPT = msg(
  "PAC needs to update its existing startup service so file access is handled by PAC. Your device will reconnect automatically.",
);

const STALE_SERVICE_ERROR = msg(
  "The device service settings are out of date. Turn “Stay online from startup” off and on again.",
);

const REPAIR_PROMPT = msg(
  "PAC needs to restart its background device service so this computer stays reachable. Approve once to finish the repair.",
);

/** The service parameters from `--program` onward, independent of the installer binary path. */
const serviceParameters = (argv: ReadonlyArray<string>): ReadonlyArray<string> => {
  const index = argv.indexOf("--program");
  return index === -1 ? argv : argv.slice(index);
};

export class PacBootOnlineService {
  readonly #deps: PacBootOnlineDeps;

  constructor(deps: PacBootOnlineDeps) {
    this.#deps = deps;
  }

  get #elevates(): boolean {
    return this.#deps.platform === "darwin" || this.#deps.platform === "win32";
  }

  async #statusCommand() {
    return this.#deps
      .run(this.#deps.pacNodePath, ["app-service", "status"])
      .catch(() => ({ code: 1, stdout: "", stderr: "" }));
  }

  async status(): Promise<PacBootOnline> {
    if (!this.#elevates) return UNSUPPORTED;
    const result = await this.#statusCommand();
    const parsed = parseBootOnlineStatus(result.code, result.stdout);
    if (!parsed.supported || !parsed.enabled) return parsed;
    const failure = serviceFailure(result.code, result.stdout);
    if (failure !== null) {
      return {
        ...parsed,
        error: failure.message,
        errorCode: failure.code,
        ...(failure.detail === null ? {} : { errorDetail: failure.detail }),
      };
    }
    if (!this.#deps.sharedNode() && (await this.#parametersStale())) {
      return { ...parsed, error: m(STALE_SERVICE_ERROR), errorCode: "settings_stale" };
    }
    return parsed;
  }

  async serviceState(): Promise<PacServiceState> {
    if (!this.#elevates) return "none";
    const result = await this.#statusCommand();
    return parseServiceState(result.code, result.stdout);
  }

  /** The native helper verifies the OS user and the standard App state directory. */
  async hasStandardMacService(): Promise<boolean> {
    const service = await this.#macService();
    if (!service) throw new Error(m(msg("Could not check the PAC device service.")));
    if (!service.installed) return false;
    if (!service.currentOwned && !service.legacyOwned) {
      throw new Error(m(msg("Could not verify the owner of the PAC device service.")));
    }
    return true;
  }

  async #macService() {
    const { code, stdout } = await this.#statusCommand();
    const status = parseBootOnlineStatus(code, stdout);
    if (!status.supported) return null;
    const body = JSON.parse(stdout) as Record<string, unknown>;
    return {
      installed: status.enabled,
      legacyOwned: body.legacy === true && body.legacyOwned === true,
      currentOwned: body.legacy !== true && body.currentOwned === true,
    };
  }

  /**
   * The command `set(enabled)` runs elevated; null when there is nothing to run yet. pac-node runs
   * the service as `--user`, never with more rights than that user, since `--program` and the
   * state directory are the user's to write.
   */
  async serviceArgv(
    enabled: boolean,
    options?: { readonly ensureProgram?: boolean },
  ): Promise<ReadonlyArray<string> | null> {
    if (!enabled) return this.#uninstallArgv();
    const node = await this.#deps.nodeCommand(options);
    if (node === null) return null;
    return [
      this.#deps.pacNodePath,
      "app-service",
      "install",
      "--program",
      node.program,
      "--user",
      this.#deps.userName(),
      "--home",
      this.#deps.home,
      "--log",
      node.logFile,
      "--",
      ...node.args,
    ];
  }

  #uninstallArgv() {
    return [
      this.#deps.pacNodePath,
      "app-service",
      "uninstall",
      ...(this.#deps.platform === "darwin" ? ["--user", this.#deps.userName()] : []),
    ];
  }

  #elevated(argv: ReadonlyArray<string>, prompt?: string) {
    const command =
      this.#deps.platform === "darwin"
        ? macElevatedCommand(argv, prompt)
        : windowsElevatedCommand(argv);
    return this.#deps.run(command.program, command.args);
  }

  async #readRecord(): Promise<InstalledRecord | null> {
    try {
      const value = JSON.parse((await this.#deps.readText(this.#deps.recordFile)) ?? "null") as {
        argv?: unknown;
      } | null;
      return Array.isArray(value?.argv) && value.argv.every((part) => typeof part === "string")
        ? { argv: value.argv as string[] }
        : null;
    } catch {
      return null;
    }
  }

  async #installed(argv: ReadonlyArray<string>): Promise<void> {
    const record: InstalledRecord = { argv };
    await this.#deps.writeText(this.#deps.recordFile, `${JSON.stringify(record)}\n`);
  }

  /**
   * Whether the installed service's saved parameters are missing (e.g. sign-out after declining
   * removal) or no longer match the device node's current command (hostname, ports, control URL).
   */
  async #parametersStale(): Promise<boolean> {
    const record = await this.#readRecord();
    if (record === null) return true;
    const argv = await this.serviceArgv(true, { ensureProgram: false });
    if (argv === null) return false;
    return (
      JSON.stringify(serviceParameters(record.argv)) !== JSON.stringify(serviceParameters(argv))
    );
  }

  /** Signing out: the service goes with the account. False when it is still installed. */
  async remove(): Promise<boolean> {
    const result = await this.#elevated(this.#uninstallArgv(), m(REMOVE_PROMPT));
    const state = await this.serviceState();
    if (state === "none") await this.#deps.remove(this.#deps.recordFile).catch(() => undefined);
    return state === "none" && result.code === 0;
  }

  /**
   * `around` stops the App's own node for the change (`DeviceNode.handOver`): the service and the
   * App never run a node on the same state at once.
   */
  async set(
    enabled: boolean,
    around: <T>(change: () => Promise<T>) => Promise<T> = (change) => change(),
  ): Promise<PacBootOnline> {
    const before = await this.status();
    if (!before.supported) {
      throw new Error(
        m(msg("This version of PAC cannot keep the device online before sign-in yet.")),
      );
    }
    if (before.enabled === enabled && before.error === null && (!enabled || before.running)) {
      return before;
    }
    if (enabled && this.#deps.sharedNode()) {
      throw new Error(
        m(msg("Another copy of PAC on this computer runs the device service. Turn it on there.")),
      );
    }
    const argv = await this.serviceArgv(enabled);
    if (argv === null) {
      throw new Error(
        m(msg("This device has not joined the account network yet. Try again shortly.")),
      );
    }
    const repair = enabled && before.enabled && this.#deps.platform === "darwin";
    const migrate = repair && before.errorCode === "stale_program";
    const result = await around(async () => {
      const ran = await this.#elevated(
        argv,
        migrate ? m(MIGRATION_PROMPT) : repair ? m(REPAIR_PROMPT) : undefined,
      );
      if (ran.code === 0 && enabled) {
        await this.#installed(argv);
        if (migrate && (await this.#macService())?.currentOwned) {
          await this.#deps.removeLegacyProgram?.().catch(() => undefined);
        }
      }
      if (ran.code === 0 && !enabled) {
        await this.#deps.remove(this.#deps.recordFile).catch(() => undefined);
        if (this.#deps.platform === "darwin") {
          await this.#deps.removeLegacyProgram?.().catch(() => undefined);
        }
      }
      return ran;
    });
    const after = await this.status();
    if (after.enabled === enabled && after.error === null && (!enabled || after.running)) {
      return after;
    }
    if (result.code === 0 && after.error !== null) return after;
    // osascript: -128 when the person cancels the password dialog; PowerShell fails on a declined UAC.
    return {
      ...after,
      error: cancelledApproval(result.stderr)
        ? m(msg("Administrator approval was not given."))
        : result.stderr.trim().split("\n").at(-1) ||
          m(msg`The service could not be changed (${{ code: String(result.code) }}).`),
    };
  }
}
