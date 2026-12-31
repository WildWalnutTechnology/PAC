// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Runs wmctrl / xdotool / xclip in the Agent 电脑 session.
/**
 * Windows, programs and the clipboard inside the Agent 电脑 (7.5): wmctrl for
 * the window list and focus, xclip for UTF-8 clipboard text (VNC's own
 * clipboard is Latin-1 only), and plain spawn for launching programs with the
 * desktop session's environment.
 */
import * as NodeChildProcess from "node:child_process";

import { PacHttpError } from "../util.ts";
import type { DesktopScope } from "./desktopScope.ts";

export interface SessionEnv {
  display: string;
  scope?: DesktopScope;
  env: Record<string, string>;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface X11Runner {
  run(
    command: string,
    args: string[],
    options: { env: Record<string, string>; input?: string; timeoutMs?: number },
  ): Promise<RunResult>;
  spawnDetached(
    command: string,
    args: string[],
    options: { env: Record<string, string>; cwd?: string },
  ): number | undefined;
}

export const nodeRunner: X11Runner = {
  run: (command, args, options) =>
    new Promise((resolve) => {
      const child = NodeChildProcess.spawn(command, args, {
        env: { ...process.env, ...options.env },
        // Writing (xclip -i): no output pipes, or the selection-serving child xclip leaves behind holds them open.
        stdio:
          options.input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "ignore", "ignore"],
      });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (result: RunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish({ code: 124, stdout, stderr: `${stderr}\ntimed out` });
      }, options.timeoutMs ?? 10_000);
      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error: NodeJS.ErrnoException) =>
        finish({ code: error.code === "ENOENT" ? 127 : 1, stdout, stderr: error.message }),
      );
      // Wait for complete output rather than guessing when the last bytes arrive.
      // xclip -i detaches with no output pipes and continues serving the selection.
      child.on(options.input === undefined ? "close" : "exit", (code: number | null) =>
        finish({ code: code ?? 1, stdout, stderr }),
      );
      if (options.input !== undefined) {
        child.stdin?.end(options.input);
      }
    }),
  spawnDetached: (command, args, options) => {
    const child = NodeChildProcess.spawn(command, args, {
      env: { ...process.env, ...options.env },
      ...(options.cwd ? { cwd: options.cwd } : {}),
      stdio: "ignore",
      detached: true,
    });
    child.on("error", () => undefined);
    child.unref();
    return child.pid;
  },
};

export const X11_PACKAGES = "wmctrl xdotool xclip";
const missing = (tool: string) =>
  new PacHttpError(
    501,
    "missing_package",
    PacHttpError.text`${tool} is not installed on the cloud computer. Run: sudo apt-get install -y --no-install-recommends ${X11_PACKAGES}`,
    { command: `sudo apt-get install -y --no-install-recommends ${X11_PACKAGES}` },
  );

export interface DesktopWindowInfo {
  id: string; // 0x... as wmctrl prints it
  title: string;
  pid?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  desktop: number;
  active: boolean;
  wmClass?: string;
}

/** Parses `wmctrl -lpGx`: id desktop pid x y w h class host title. */
export function parseWmctrl(output: string): Omit<DesktopWindowInfo, "active">[] {
  const windows: Omit<DesktopWindowInfo, "active">[] = [];
  for (const line of output.split("\n")) {
    const match =
      /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+(\S+(?: \([^\n]*?\)\.\S+)?)\s+\S+\s?(.*)$/i.exec(
        line.trim(),
      );
    if (!match) continue;
    const pid = Number(match[3]);
    windows.push({
      id: match[1]!.toLowerCase(),
      desktop: Number(match[2]),
      ...(pid > 0 ? { pid } : {}),
      x: Number(match[4]),
      y: Number(match[5]),
      width: Number(match[6]),
      height: Number(match[7]),
      wmClass: match[8]!,
      title: match[9] ?? "",
    });
  }
  return windows;
}

/** wmctrl pads ids differently from xdotool: compare numerically. */
const sameId = (a: string, b: string) => Number.parseInt(a, 16) === Number.parseInt(b, 16);

export class X11Tools {
  private readonly runner: X11Runner;
  constructor(runner: X11Runner = nodeRunner) {
    this.runner = runner;
  }

  private async run(
    session: SessionEnv,
    command: string,
    args: string[],
    options: { input?: string; timeoutMs?: number } = {},
  ) {
    // The supervisor queries focus several times per text insertion. These two fixed, bounded
    // reads cannot start a program on the desktop. Avoid migrating a process per observation,
    // but reject its output if the display was retired or reused while the query was in flight.
    const scope = session.scope;
    if (
      scope &&
      args.length === 1 &&
      ((command === "wmctrl" && args[0] === "-lpGx") ||
        (command === "xdotool" && args[0] === "getactivewindow"))
    ) {
      const check = () => {
        if (!scope.active()) throw new PacHttpError(409, "computer_unavailable", "该桌面已关闭。");
      };
      check();
      const result = await this.runner.run(command, args, { env: session.env });
      check();
      return result;
    }
    const [file, argv] = session.scope?.wrap(command, args) ?? [command, args];
    return this.runner.run(file, argv, { env: session.env, ...options });
  }

  private async wmctrl(session: SessionEnv, args: string[]) {
    const result = await this.run(session, "wmctrl", args);
    if (result.code === 127) throw missing("wmctrl");
    if (result.code !== 0)
      throw new PacHttpError(
        502,
        "x11_failed",
        PacHttpError.text`wmctrl failed: ${result.stderr.trim()}`,
      );
    return result.stdout;
  }

  async activeWindow(session: SessionEnv) {
    const active = await this.run(session, "xdotool", ["getactivewindow"]);
    return active.code === 0 && /^\d+$/.test(active.stdout.trim())
      ? Number(active.stdout.trim())
      : undefined;
  }

  async windows(session: SessionEnv): Promise<DesktopWindowInfo[]> {
    const [listed, activeId] = await Promise.all([
      this.wmctrl(session, ["-lpGx"]),
      this.activeWindow(session),
    ]);
    return (
      parseWmctrl(listed)
        // the dock and the desktop background are windows too; they are not useful to an agent
        .filter(
          (window) =>
            window.desktop >= 0 &&
            !/^(tint2|plank|pcmanfm\.Pcmanfm|desktop_window)/i.test(window.wmClass ?? ""),
        )
        .map((window) => ({
          ...window,
          active: Number(window.id) === activeId,
        }))
    );
  }

  async browserOnly(session: SessionEnv, pid: number | undefined): Promise<boolean> {
    // Unlike windows(), this must account for sticky windows and unparseable entries as well.
    const listed = await this.wmctrl(session, ["-lpGx"]);
    const windows = parseWmctrl(listed);
    if (windows.length !== listed.split("\n").filter((line) => line.trim()).length) return false;
    const apps = windows.filter(
      (window) =>
        window.desktop >= 0 || !/^(tint2\.tint2|pcmanfm\.Pcmanfm)$/i.test(window.wmClass ?? ""),
    );
    if (pid === undefined) return apps.length === 0;
    return (
      apps.length === 1 && apps[0]?.pid === pid && /chrome|chromium/i.test(apps[0].wmClass ?? "")
    );
  }

  async focus(
    session: SessionEnv,
    target: { id?: string; title?: string },
    assertCurrent?: () => void,
  ): Promise<DesktopWindowInfo> {
    const windows = await this.windows(session);
    const wanted = target.id
      ? windows.find((window) => sameId(window.id, target.id!))
      : windows.find((window) =>
          window.title.toLowerCase().includes((target.title ?? "").toLowerCase()),
        );
    if (!wanted)
      throw new PacHttpError(
        404,
        "not_found",
        "No such window. pac_computer_window_list shows the open ones.",
      );
    assertCurrent?.();
    await this.wmctrl(session, ["-ia", wanted.id]);
    return { ...wanted, active: true };
  }

  async browserWindow(session: SessionEnv, pid?: number) {
    const browsers = (await this.windows(session)).filter(
      (window) =>
        (pid === undefined || window.pid === pid) &&
        (window.wmClass?.endsWith(".AgentComputerBrowser") ||
          window.wmClass?.startsWith("AgentComputerBrowser.")),
    );
    return browsers.find((window) => window.active) ?? browsers[0];
  }

  /** Raise the supervised Chrome window without activating a different tab. */
  async focusBrowser(session: SessionEnv, assertCurrent: () => void, pid?: number) {
    const target = await this.browserWindow(session, pid).catch((error: unknown) => {
      // On a cold desktop wmctrl can run before the window manager publishes its client list.
      // Only browser focus can retry this as a missing window. Idle checks must still fail closed.
      if (
        error instanceof PacHttpError &&
        error.code === "x11_failed" &&
        error.message.includes("_NET_CLIENT_LIST")
      )
        return undefined;
      throw error;
    });
    if (!target) return false;
    assertCurrent();
    await this.wmctrl(session, ["-ia", target.id]);
    assertCurrent();
    await this.wmctrl(session, ["-ir", target.id, "-b", "add,maximized_vert,maximized_horz"]);
    return true;
  }

  async getClipboard(session: SessionEnv): Promise<string> {
    const result = await this.run(session, "xclip", ["-selection", "clipboard", "-o"], {
      timeoutMs: 3000,
    });
    if (result.code === 127) throw missing("xclip");
    // xclip exits 1 when the clipboard is empty
    return result.code === 0 ? result.stdout : "";
  }

  async setClipboard(session: SessionEnv, text: string): Promise<void> {
    const result = await this.run(session, "xclip", ["-selection", "clipboard", "-i"], {
      input: text,
      timeoutMs: 3000,
    });
    if (result.code === 127) throw missing("xclip");
    if (result.code !== 0)
      throw new PacHttpError(
        502,
        "x11_failed",
        PacHttpError.text`xclip failed: ${result.stderr.trim()}`,
      );
  }

  launch(session: SessionEnv, command: string, args: string[], cwd?: string): number | undefined {
    const [file, argv] = session.scope?.wrap(command, args) ?? [command, args];
    return this.runner.spawnDetached(file, argv, { env: session.env, ...(cwd ? { cwd } : {}) });
  }
}
