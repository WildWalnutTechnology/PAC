// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error -- the system terminal is found and started with Node APIs in the main process; its errors leave through a promise, never an Effect failure channel untagged.
/**
 * 打开终端: an SSH session to a purchased computer in the system's own terminal. The normal
 * system takes user `pac` over this device's route; the rescue system takes root on the
 * computer's public address. The argv is built here and quoted for each terminal, so no part of
 * it is ever read by a shell as anything but one argument.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

import { shellQuote } from "./bootOnline.ts";

export type TerminalMode = "normal" | "rescue";

export class TerminalLaunchError extends Error {
  override readonly name = "TerminalLaunchError";
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/u;

/** The ssh command the terminal runs, program first. */
export function terminalSshArgv(
  input:
    | {
        readonly mode: "normal";
        readonly ssh: string;
        /** `routeSshArgs` of the route this device holds. */
        readonly routeArgs: ReadonlyArray<string>;
        readonly alias: string;
      }
    | {
        readonly mode: "rescue";
        readonly ssh: string;
        readonly ipv4: string;
        readonly computerId: string;
        readonly rescueBoot?: string | undefined;
      },
): ReadonlyArray<string> {
  if (input.mode === "normal") {
    if (!/^pac-server-[A-Za-z0-9-]+$/u.test(input.alias)) {
      throw new TerminalLaunchError(m(msg("This is not a computer of the account.")));
    }
    return [input.ssh, ...input.routeArgs, "-t", input.alias];
  }
  if (!IPV4.test(input.ipv4)) {
    throw new TerminalLaunchError(m(msg("The computer has no public address yet.")));
  }
  if (
    !/^server-[A-Za-z0-9-]+$/u.test(input.computerId) ||
    (input.rescueBoot !== undefined && !/^[0-9a-f-]{36}$/u.test(input.rescueBoot))
  ) {
    throw new TerminalLaunchError(m(msg("Invalid rescue host identity.")));
  }
  const alias = `pac-rescue.${input.computerId}.${input.rescueBoot ?? "legacy"}`;
  return [
    input.ssh,
    "-F",
    "none",
    "-o",
    "StrictHostKeyChecking=ask",
    "-o",
    `HostKeyAlias=${alias}`,
    `root@${input.ipv4}`,
  ];
}

/** A `.command` file Terminal runs: it removes itself and its folder, then becomes ssh. */
export function macCommandScript(argv: ReadonlyArray<string>): string {
  return [
    "#!/bin/sh",
    'rm -rf -- "$(dirname -- "$0")"',
    "clear",
    `exec ${argv.map(shellQuote).join(" ")}`,
    "",
  ].join("\n");
}

/** One argument inside `cmd.exe`: always double-quoted; refused where cmd would still expand it. */
export function cmdQuote(value: string): string {
  if (/["%!\r\n]/u.test(value)) {
    throw new TerminalLaunchError(
      m(msg("The command cannot be passed to the Windows terminal safely.")),
    );
  }
  return `"${value}"`;
}

export interface TerminalPlan {
  readonly program: string;
  readonly args: ReadonlyArray<string>;
  /** The command line is passed as written (cmd.exe), not quoted again by Node. */
  readonly verbatim?: boolean;
  /** macOS: the script to write to `scriptPath` first. */
  readonly script?: string;
}

/** Terminals tried on Linux, in order, with the flag that starts the rest of argv. */
export const LINUX_TERMINALS: ReadonlyArray<{
  readonly program: string;
  readonly flag: ReadonlyArray<string>;
}> = [
  { program: "x-terminal-emulator", flag: ["-e"] },
  { program: "gnome-terminal", flag: ["--"] },
  { program: "konsole", flag: ["-e"] },
  { program: "xfce4-terminal", flag: ["-x"] },
  { program: "kitty", flag: [] },
  { program: "alacritty", flag: ["-e"] },
  { program: "xterm", flag: ["-e"] },
];

/**
 * How to open the terminal on this platform; null when none is found. `find` answers a
 * program's full path on PATH, or null.
 */
export function terminalPlan(input: {
  readonly platform: NodeJS.Platform;
  readonly argv: ReadonlyArray<string>;
  readonly find: (program: string) => string | null;
  /** macOS: where the `.command` file goes. */
  readonly scriptPath?: string;
}): TerminalPlan | null {
  const { argv } = input;
  if (input.platform === "darwin") {
    if (input.scriptPath === undefined) return null;
    return {
      program: "/usr/bin/open",
      args: ["-a", "Terminal", input.scriptPath],
      script: macCommandScript(argv),
    };
  }
  if (input.platform === "win32") {
    const wt = input.find("wt.exe");
    // Windows Terminal splits its own command line at `;`.
    if (wt !== null) {
      return {
        program: wt,
        args: ["new-tab", "--title", "PAC", ...argv.map((arg) => arg.replaceAll(";", "\\;"))],
      };
    }
    const commandLine = argv.map(cmdQuote).join(" ");
    return {
      program: "cmd.exe",
      args: ["/d", "/s", "/c", `"start "PAC" cmd.exe /k ${commandLine}"`],
      verbatim: true,
    };
  }
  for (const terminal of LINUX_TERMINALS) {
    const path = input.find(terminal.program);
    if (path !== null) return { program: path, args: [...terminal.flag, ...argv] };
  }
  return null;
}

/** A program's full path on PATH (with PATHEXT on Windows); null when it is not there. */
export function findOnPath(
  program: string,
  env: { readonly PATH?: string | undefined; readonly PATHEXT?: string | undefined },
  platform: NodeJS.Platform,
  exists: (path: string) => boolean,
): string | null {
  const windows = platform === "win32";
  const separator = windows ? ";" : ":";
  const join = windows ? NodePath.win32.join : NodePath.posix.join;
  const extensions =
    windows && NodePath.win32.extname(program) === ""
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];
  for (const directory of (env.PATH ?? "").split(separator)) {
    if (directory === "") continue;
    for (const extension of extensions) {
      const candidate = join(directory, program + extension);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

const isFile = (path: string): boolean => {
  try {
    return NodeFS.statSync(path).isFile();
  } catch {
    // Windows app execution aliases (wt.exe) cannot be stat'ed, only seen.
    try {
      NodeFS.lstatSync(path);
      return true;
    } catch {
      return false;
    }
  }
};

/** Opens the system terminal running `argv`. */
export async function openSystemTerminal(
  argv: ReadonlyArray<string>,
  host: {
    readonly platform: NodeJS.Platform;
    readonly env: { readonly PATH?: string | undefined; readonly PATHEXT?: string | undefined };
  },
): Promise<void> {
  const { platform } = host;
  let scriptPath: string | undefined;
  if (platform === "darwin") {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pac-terminal-"));
    await NodeFSP.chmod(directory, 0o700);
    scriptPath = NodePath.join(directory, "PAC.command");
  }
  const plan = terminalPlan({
    platform,
    argv,
    find: (program) => findOnPath(program, host.env, platform, isFile),
    ...(scriptPath === undefined ? {} : { scriptPath }),
  });
  if (plan === null) {
    throw new TerminalLaunchError(
      m(msg("No terminal app was found. Install one, such as GNOME Terminal or xterm.")),
    );
  }
  if (plan.script !== undefined && scriptPath !== undefined) {
    await NodeFSP.writeFile(scriptPath, plan.script, { mode: 0o700 });
    await NodeFSP.chmod(scriptPath, 0o700);
  }
  await new Promise<void>((resolve, reject) => {
    const child = NodeChildProcess.spawn(plan.program, [...plan.args], {
      detached: platform !== "win32",
      stdio: "ignore",
      windowsHide: false,
      ...(plan.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    child.once("error", (cause) =>
      reject(
        new TerminalLaunchError(m(msg`The terminal did not open: ${{ reason: cause.message }}`)),
      ),
    );
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
