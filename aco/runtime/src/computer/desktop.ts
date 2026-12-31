// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/global-fetch -- The Agent 电脑 supervisor owns child processes, timers and its Chrome CDP probe outside Effect.
/**
 * 07 · 7.2/7.3 The Agent 电脑 itself: starts the virtual display, session bus, window manager, dock,
 * wallpaper and VNC (Unix socket only). Chrome starts on a browser request and stays closed
 * after a clean exit. The upstream app has no server desktop, so PAC owns it here.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  chromeLanguageTag,
  PAC_UI_DEFAULT_LOCALE,
  posixLocale,
  type PacUiLocale,
} from "@t3tools/pac-contracts";
import { uiMessage, type UiMessage } from "../locale/messages.ts";

import { proxyEnvironment } from "../egress/botEgress.ts";
import type { PacLogger } from "../module.ts";
import { hostPlatform, isRecord, PacHttpError, sleep } from "../util.ts";
import {
  appearanceEnv,
  appearanceFiles,
  appearanceLayout,
  chromeIcon,
  desktopAssets,
  installedTheme,
  writeAppearance,
} from "./appearance.ts";
import {
  chromeHolding,
  chromeDownloadsIdle,
  closeChrome,
  dropRenamedHostLock,
  ensureOwnProfile,
} from "./chromeProfile.ts";
import { isEmptyChrome, openChromeTarget } from "./desktopChrome.ts";
import type { SharedLoginStore } from "./sharedLogin.ts";
import { X11Tools } from "./x11.ts";
import { startDesktopScope, type DesktopScope } from "./desktopScope.ts";
import { getDesktopOverrides, writeChromeDownloadDir } from "./overrides.ts";
import { XVFB_POLL_MS } from "./rfb.ts";
import type { BridgeStatus, DesktopBridge, DesktopSessionInfo } from "./service.ts";

const START_URL = "about:blank";
const READY_WAIT_MS = 20_000;
const HEALTHY_RUN_MS = 10_000;
const MAX_RESTART_DELAY_MS = 60_000;

/** Commands the desktop needs, with the Debian package that provides each. */
export const DESKTOP_TOOLS: ReadonlyArray<{ command: string; aptPackage: string }> = [
  { command: "dbus-daemon", aptPackage: "dbus-x11" },
  { command: "xdotool", aptPackage: "xdotool" },
  { command: "wmctrl", aptPackage: "wmctrl" },
  { command: "xclip", aptPackage: "xclip" },
];

/** Chrome for Testing locations, in order (PAC_COMPUTER_CHROME wins). */
export const TESTING_CHROME_PATHS = [
  "/opt/chrome-for-testing/chrome",
  "/opt/pac/chrome-for-testing/chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

export const CHROME_FLAGS = [
  // Each Bot and Space retains its own profile even after the desktop goes idle.
  `--disk-cache-size=${16 * 1024 ** 2}`,
  `--media-cache-size=${8 * 1024 ** 2}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--password-store=basic",
  "--ozone-platform=x11",
  "--remote-debugging-address=127.0.0.1",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
];

/**
 * Chrome counts `--remote-debugging-port=0` as automation and sets `navigator.webdriver`, which
 * makes Google refuse to sign in. A port picked here keeps it false.
 */
async function freeLoopbackPort(): Promise<number> {
  const server = NodeNet.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("没有可用的本机端口。");
  return address.port;
}

/** With a fixed port Chrome writes no DevToolsActivePort, so ask it for the browser target. */
async function readDevToolsEndpoint(port: number): Promise<string | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1000),
    });
    const body: unknown = response.ok ? await response.json() : undefined;
    const url = isRecord(body) ? body.webSocketDebuggerUrl : undefined;
    if (typeof url !== "string") return undefined;
    const path = new URL(url).pathname;
    return path.startsWith("/devtools/browser/") ? `ws://127.0.0.1:${port}${path}` : undefined;
  } catch {
    return undefined;
  }
}

/** Whether process `pid` holds the socket listening on loopback `port` (Linux /proc). */
function procListens(pid: number, port: number): boolean {
  const suffix = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  const inodes = new Set<string>();
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text = "";
    try {
      text = NodeFS.readFileSync(table, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/);
      // 0A is TCP_LISTEN; column 9 is the socket inode.
      if (cols[1]?.endsWith(suffix) && cols[3] === "0A" && cols[9]) inodes.add(cols[9]);
    }
  }
  if (inodes.size === 0) return false;
  let fds: string[];
  try {
    fds = NodeFS.readdirSync(`/proc/${pid}/fd`);
  } catch {
    return false;
  }
  return fds.some((fd) => {
    try {
      const inode = /^socket:\[(\d+)\]$/.exec(NodeFS.readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1];
      return inode !== undefined && inodes.has(inode);
    } catch {
      return false;
    }
  });
}

export interface DesktopHost {
  platform: string;
  isRoot: boolean;
  /** Whether a command is on PATH. */
  has(command: string): boolean;
  exists(path: string): boolean;
  spawn(
    command: string,
    args: string[],
    options: NodeChildProcess.SpawnOptions,
  ): NodeChildProcess.ChildProcess;
  /** Whether `pid` itself listens on loopback `port`, so a CDP endpoint is really its Chrome's. */
  listens?(pid: number, port: number): boolean;
}

export const nodeDesktopHost = (): DesktopHost => {
  const dirs = (process.env.PATH ?? "").split(":").filter(Boolean);
  return {
    platform: hostPlatform(),
    isRoot: typeof process.getuid === "function" && process.getuid() === 0,
    has: (command) => dirs.some((dir) => NodeFS.existsSync(NodePath.join(dir, command))),
    exists: (path) => NodeFS.existsSync(path),
    spawn: (command, args, options) => NodeChildProcess.spawn(command, args, options),
    listens: procListens,
  };
};

function localeEnvironment(language: PacUiLocale) {
  const locale = posixLocale(language);
  return {
    LANG: locale,
    LC_MESSAGES: locale,
    LANGUAGE: locale.replace(".UTF-8", "") + ":" + language.slice(0, 2),
  };
}

/** Debian packages the host lacks (the window manager counts once: xfwm4 or openbox). */
export function missingPackages(host: DesktopHost): string[] {
  const missing = DESKTOP_TOOLS.filter((tool) => !host.has(tool.command)).map((t) => t.aptPackage);
  if (!host.has("Xtigervnc") && !(host.has("Xvfb") && host.has("x11vnc"))) {
    missing.unshift("tigervnc-standalone-server");
  }
  if (!host.has("xfwm4") && !host.has("openbox")) missing.push("openbox");
  return missing;
}

export function findChrome(host: DesktopHost, kind: "testing" | "stable"): string | undefined {
  const override = getDesktopOverrides()?.chromeExecutable;
  if (override && host.exists(override)) return override;
  const env = process.env.PAC_COMPUTER_CHROME?.trim();
  if (env && host.exists(env)) return env;
  const stable = [
    "/opt/google/chrome/chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
  ];
  const order =
    kind === "stable" ? [...stable, ...TESTING_CHROME_PATHS] : [...TESTING_CHROME_PATHS, ...stable];
  return order.find((path) => host.exists(path));
}

type Phase =
  | { state: "idle" }
  | { state: "starting"; done: Promise<DesktopSessionInfo> }
  | {
      state: "running";
      session: DesktopSessionInfo;
    }
  | { state: "failed"; status: BridgeStatus };

interface Supervised {
  name: string;
  child?: NodeChildProcess.ChildProcess;
  stopped: boolean;
}

export interface DesktopSupervisorOptions {
  dataDir: string;
  /** Override session directory (used by per-bot desktops). */
  sessionDir?: string;
  /** Override Chrome profile directory (used by per-bot desktops). */
  profileDir?: string;
  log: PacLogger;
  host?: DesktopHost;
  slots?: number;
  /** A fresh, disposable home with no personal settings, startup pages or desktop launchers. */
  diagnostic?: boolean;
  /** Which Chrome the settings ask for. */
  chromeKind?: () => "testing" | "stable";
  /**
   * 出口 IP: the loopback proxy this desktop's Chrome and terminals go through, read at each
   * start; undefined = the computer's default address.
   */
  egressProxy?: () => Promise<{ ip: string; port: number } | undefined>;
  /** The login state this desktop shares with the user's other desktops. */
  sharedLogin?: SharedLoginStore;
  /** Read at each Chrome start: false keeps this desktop's own logins. Shared when absent. */
  sharesLogin?: () => boolean;
  /** A Bot's profile: on its first shared start, logins it already had on a site give way. */
  adoptSharedLogin?: boolean;
  /** A desktop shortcut bypasses the viewer API. Refresh activity before it races an idle sweep. */
  onBrowserRequest?: () => void;
  /** Runs once a verified Chrome CDP endpoint is ready, before callers navigate it. */
  onChromeReady?: (endpoint: string) => Promise<void>;
  /** Runs right before stopping a live Chrome so sub-interval cookie edits sync out. */
  onBeforeChromeStop?: () => Promise<void>;
  /** Runs after Chrome closes cleanly on its own (exit code 0, no signal). */
  onChromeCleanExit?: (profileDir: string) => void;
  onUnexpectedExit?: (kind: "browserExited" | "displayExited") => void;
}

/** Browser actions opt in to launch. Probes and login sync only read devToolsEndpoint(). */
export async function waitForDesktopChrome(
  bridge: DesktopBridge | undefined,
  locale: PacUiLocale = PAC_UI_DEFAULT_LOCALE,
): Promise<string> {
  if (bridge?.devToolsEndpoint) {
    await bridge.ensureBrowser?.();
    const deadline = Date.now() + READY_WAIT_MS;
    do {
      const endpoint = bridge.devToolsEndpoint();
      if (endpoint) return endpoint;
      await sleep(100);
    } while (Date.now() < deadline);
  }
  throw new PacHttpError(
    503,
    "browser_unavailable",
    uiMessage(locale, "Chrome is not ready on this Agent computer yet."),
  );
}

/** Every Chrome a supervisor of this process runs; none of them is a leftover. */
const supervisedChromes = new Set<number>();

export class DesktopSupervisor implements DesktopBridge {
  private phase: Phase = { state: "idle" };
  private stepKey: UiMessage = "Starting the desktop…";

  private get step(): string {
    return this.ui(this.stepKey);
  }
  private uiLocale: PacUiLocale = PAC_UI_DEFAULT_LOCALE;
  private processes: Supervised[] = [];
  private socketDir?: string | undefined;
  private useHomePageOnStart = false;
  private readonly host: DesktopHost;
  private scope: DesktopScope | undefined;
  private generation = 0;
  private readonly sessionDir: string;
  private readonly profileDir: string;
  private proxy: { ip: string; port: number } | undefined;
  /** The CDP port of this desktop's Chrome and the endpoint found for its current process. */
  private devTools: { port: number; pid?: number; endpoint?: string } | undefined;
  private browserStart: Promise<void> | undefined;
  private browserLauncher: NodeHttp.Server | undefined;
  private downloadDir: string | undefined;
  private devToolsLookup: Promise<void> | undefined;
  /** The last Chrome started on this profile; a new one waits for it to exit. */
  private chrome: NodeChildProcess.ChildProcess | undefined;
  private sharing = false;

  private readonly options: DesktopSupervisorOptions;

  constructor(options: DesktopSupervisorOptions) {
    this.options = options;
    this.host = options.host ?? nodeDesktopHost();
    this.sessionDir = options.sessionDir ?? NodePath.join(options.dataDir, "computer", "session");
    this.profileDir =
      options.profileDir ?? NodePath.join(options.dataDir, "computer", "chrome-profile");
    this.uiLocale = this.readUiLocale();
  }

  /** The viewer's catalog locale. Chrome and the desktop session follow it on the next start. */
  setUiLocale(locale: PacUiLocale): void {
    if (locale === this.uiLocale) return;
    this.uiLocale = locale;
    try {
      NodeFS.mkdirSync(this.sessionDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(this.sessionDir, "ui-locale"), locale);
    } catch {
      // The next request sends the language again.
    }
  }

  private readUiLocale(): PacUiLocale {
    try {
      const saved = NodeFS.readFileSync(NodePath.join(this.sessionDir, "ui-locale"), "utf8").trim();
      if (
        saved === "en" ||
        saved === "de" ||
        saved === "es" ||
        saved === "fr" ||
        saved === "ja" ||
        saved === "ko" ||
        saved === "pl" ||
        saved === "pt-BR" ||
        saved === "ru" ||
        saved === "sv" ||
        saved === "zh"
      ) {
        return saved;
      }
    } catch {
      // No saved language yet: English until a viewer names one.
    }
    return PAC_UI_DEFAULT_LOCALE;
  }

  private ui(message: UiMessage, value?: string): string {
    return uiMessage(this.uiLocale, message, value);
  }

  async status(): Promise<BridgeStatus> {
    if (this.host.platform !== "linux") {
      return {
        state: "unsupported",
        message: this.ui("The Agent computer needs a Linux cloud computer."),
      };
    }
    switch (this.phase.state) {
      case "idle":
        return { state: "idle" };
      case "starting":
        return { state: "starting", phase: this.step };
      case "running":
        return { state: "running" };
      case "failed":
        return this.phase.status;
    }
  }

  running(): ReturnType<NonNullable<DesktopBridge["running"]>> {
    const { phase, processes } = this;
    if (phase.state !== "starting" && phase.state !== "running") return undefined;
    const scope = this.scope?.unit;
    return {
      ...(scope ? { scope } : {}),
      ...(phase.state === "running" ? { session: phase.session } : {}),
      pids: processes.flatMap(({ child }) =>
        child?.pid && child.exitCode === null && child.signalCode === null ? [child.pid] : [],
      ),
    };
  }

  async ensure(): Promise<DesktopSessionInfo> {
    if (this.phase.state === "running") return this.phase.session;
    if (this.phase.state === "failed") this.phase = { state: "idle" };
    if (this.phase.state === "idle") {
      const generation = this.generation;
      const done = this.start(() => {
        if (generation !== this.generation) throw new Error("Desktop closed during startup");
      });
      this.phase = { state: "starting", done };
      done.then(
        (session) => {
          if (generation === this.generation) this.phase = { state: "running", session };
        },
        (error: unknown) => {
          if (generation !== this.generation) return;
          this.stopAll();
          const status: BridgeStatus =
            error instanceof PacHttpError && isRecord(error.details)
              ? { state: "failed", ...(error.details as Omit<BridgeStatus, "state">) }
              : {
                  state: "failed",
                  message: error instanceof Error ? error.message : String(error),
                };
          this.phase = { state: "failed", status };
        },
      );
    }
    const pending = (this.phase as { done: Promise<DesktopSessionInfo> }).done;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new PacHttpError(
              503,
              "computer_starting",
              this.ui("The Agent computer is starting: {0}", this.step),
              {
                phase: this.step,
              },
            ),
          ),
        READY_WAIT_MS,
      );
    });
    try {
      return await Promise.race([pending, timeout]);
    } catch (error) {
      if (error instanceof PacHttpError) throw error;
      const status = await this.status();
      throw new PacHttpError(503, "computer_failed", status.message ?? String(error), status);
    } finally {
      clearTimeout(timer);
    }
  }

  async isEmpty(): Promise<boolean> {
    if (this.phase.state !== "running") return false;
    const { session } = this.phase;
    const pid = this.browserPid();
    const endpoint = this.devToolsEndpoint();
    // A pending launch or a Chrome without a confirmed window might still be doing work.
    const idle = () =>
      !this.browserStart && !this.processes.some((entry) => entry.name === "chrome");
    if (pid ? !endpoint : !idle()) return false;
    const windows = await new X11Tools().browserOnly(session, pid);
    return (
      windows &&
      (!endpoint ||
        ((await isEmptyChrome(endpoint)) &&
          chromeDownloadsIdle(this.profileDir, this.downloadDir))) &&
      this.phase.session === session &&
      this.browserPid() === pid &&
      this.devToolsEndpoint() === endpoint &&
      (pid !== undefined || (idle() && chromeHolding(this.profileDir) === undefined)) &&
      (!this.scope || this.scope.onlyDesktopProcesses?.(this.running()?.pids ?? [], pid) === true)
    );
  }

  async stop(): Promise<void> {
    if (this.phase.state === "starting") await this.phase.done.catch(() => undefined);
    this.closeBrowserLauncher();
    // Let Chrome sync live cookie changes, flush the session and release its profile before X11 stops.
    const chrome = this.processes.find((entry) => entry.name === "chrome");
    const child = chrome?.child;
    if (chrome && child && child.exitCode === null && child.signalCode === null) {
      if (this.devToolsEndpoint()) {
        await this.options.onBeforeChromeStop?.().catch(() => undefined);
      }
      chrome.stopped = true;
      await this.chromeExited();
    }
    this.stopAll();
    this.phase = { state: "idle" };
  }

  async restart(): Promise<void> {
    await this.stop();
    this.useHomePageOnStart = true;
  }

  async egress(): Promise<{ enabled: boolean; label?: string }> {
    return this.proxy ? { enabled: true, label: this.proxy.ip } : { enabled: false };
  }

  devToolsEndpoint(): string | undefined {
    if (this.phase.state !== "running") return undefined;
    const pid = this.browserPid();
    const devTools = this.devTools;
    if (!pid || !devTools) return undefined;
    if (devTools.pid === pid) return devTools.endpoint;
    this.lookUpDevTools();
    return undefined;
  }

  /**
   * Finds the endpoint of the running Chrome for as long as that Chrome lives. Only a port the
   * Chrome process itself listens on counts: another local process could have taken it first.
   */
  private lookUpDevTools() {
    if (this.devToolsLookup) return;
    const lookup: Promise<void> = (async () => {
      let delay = 100;
      let warned = false;
      for (;;) {
        const devTools = this.devTools;
        const pid = this.browserPid();
        if (!devTools || !pid || (devTools.pid === pid && devTools.endpoint)) return;
        const endpoint = await readDevToolsEndpoint(devTools.port);
        if (endpoint && this.devTools === devTools && this.browserPid() === pid) {
          if (this.host.listens?.(pid, devTools.port) ?? true) {
            await this.options.onChromeReady?.(endpoint).catch(() => undefined);
            if (this.devTools === devTools && this.browserPid() === pid) {
              devTools.pid = pid;
              devTools.endpoint = endpoint;
              return;
            }
          }
          if (!warned) {
            warned = true;
            this.options.log.warn("Agent 电脑 Chrome debugging port is held by another process", {
              port: devTools.port,
            });
          }
        }
        await sleep(delay);
        delay = Math.min(delay * 2, 1000);
      }
    })().finally(() => {
      if (this.devToolsLookup === lookup) this.devToolsLookup = undefined;
    });
    this.devToolsLookup = lookup;
  }

  /** Whether the running Chrome started with the shared login. */
  get sharingLogin(): boolean {
    return this.sharing && this.browserPid() !== undefined;
  }

  browserPid(): number | undefined {
    const child = this.processes.find((entry) => entry.name === "chrome" && !entry.stopped)?.child;
    return child?.exitCode === null && child.signalCode === null ? child.pid : undefined;
  }

  async restoreBrowserWindow(assertCurrent: () => void) {
    // Recovery is passive. An explicit focus request already started the browser.
    const endpoint = this.devToolsEndpoint();
    if (endpoint && this.browserPid())
      await openChromeTarget(endpoint, undefined, READY_WAIT_MS, assertCurrent);
  }

  async openUrl(url: string, assertCurrent?: () => void) {
    let valid: URL;
    try {
      valid = new URL(url);
    } catch {
      throw new PacHttpError(400, "invalid_argument", this.ui("Enter a valid web address."));
    }
    if (
      (!["http:", "https:"].includes(valid.protocol) && valid.href !== START_URL) ||
      valid.username ||
      valid.password
    ) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        this.ui("Only http or https addresses without a username or password can be opened."),
      );
    }
    await this.ensure();
    assertCurrent?.();
    const endpoint = await waitForDesktopChrome(this, this.uiLocale);
    return openChromeTarget(endpoint, valid.href, READY_WAIT_MS, assertCurrent);
  }

  close() {
    this.stopAll();
    this.phase = { state: "idle" };
  }

  private chromeArgs(executable: string): string[] {
    const overrides = this.options.diagnostic ? undefined : getDesktopOverrides();
    const screenWidth = overrides?.width ?? 1920;
    // Leave the first column of software launchers accessible beside the initial browser.
    const margin = screenWidth >= 960 && this.host.exists("/usr/local/bin/pac-software") ? 160 : 80;
    const width = Math.max(640, screenWidth - margin * 2);
    const height = Math.max(400, (overrides?.height ?? 1080) - 220);
    return [
      executable,
      ...(this.host.isRoot ? ["--no-sandbox"] : []),
      `--user-data-dir=${this.profileDir}`,
      `--window-position=${margin},80`,
      `--window-size=${width},${height}`,
      "--class=AgentComputerBrowser",
      ...CHROME_FLAGS,
      ...(this.options.diagnostic
        ? [
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--disable-extensions",
            "--no-proxy-server",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
          ]
        : []),
      `--lang=${chromeLanguageTag(this.uiLocale)}`,
      ...(this.devTools ? [`--remote-debugging-port=${this.devTools.port}`] : []),
      // SOCKS5: Chrome hands host names to the proxy, so DNS goes the same way. WebRTC stays on
      // the proxy too (disable_non_proxied_udp in CHROME_FLAGS).
      ...(this.proxy ? [`--proxy-server=socks5://127.0.0.1:${this.proxy.port}`] : []),
    ];
  }

  private async start(assertCurrent: () => void): Promise<DesktopSessionInfo> {
    const host = this.host;
    if (host.platform !== "linux") {
      throw new PacHttpError(
        501,
        "unsupported",
        this.ui("The Agent computer needs a Linux cloud computer."),
      );
    }
    this.stepKey = "Checking desktop components…";
    const missing = missingPackages(host);
    if (missing.length > 0) {
      const setupCommand = `sudo apt-get update && sudo apt-get install -y --no-install-recommends ${missing.join(" ")}`;
      const names = missing.join(this.uiLocale === "zh" ? "、" : ", ");
      throw new PacHttpError(
        503,
        "computer_failed",
        this.ui("The cloud computer is missing {0}.", names),
        {
          message: this.ui(
            "The cloud computer is missing {0}. Run the command below on it, then try again.",
            names,
          ),
          setupCommand,
        },
      );
    }
    const chrome = findChrome(host, this.options.chromeKind?.() ?? "stable");

    NodeFS.mkdirSync(this.sessionDir, { recursive: true });
    const sharedWith = ensureOwnProfile(
      this.profileDir,
      NodePath.join(this.options.dataDir, "computer"),
    );
    if (sharedWith) {
      this.options.log.warn("Agent 电脑 profile was linked to another desktop; using its own", {
        profileDir: this.profileDir,
        sharedWith,
      });
    }
    // 出口 IP 不可用时不启动，免得 Bot 的浏览器从默认地址出去。
    const proxy = await this.options.egressProxy?.().catch((error: unknown) => {
      throw new PacHttpError(
        503,
        "computer_failed",
        this.ui("The egress address is unavailable."),
        {
          message: error instanceof Error ? error.message : String(error),
        },
      );
    });
    assertCurrent();
    this.proxy = proxy;
    const socketDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pac-computer-"));
    this.socketDir = socketDir;
    const overrides = this.options.diagnostic ? undefined : getDesktopOverrides();
    const geometry = `${overrides?.width ?? 1920}x${overrides?.height ?? 1080}`;

    this.stepKey = "Starting the screen…";
    if (!this.options.host) {
      const scope = await startDesktopScope(this.options.slots);
      if (this.socketDir !== socketDir) {
        scope?.close();
        throw new Error("Desktop closed during startup");
      }
      this.scope = scope;
      if (!scope) this.options.log.warn("Agent desktop resource limits unavailable");
    }
    const { display, socket, backend, viewerSocket } = await this.startDisplay(geometry, socketDir);
    assertCurrent();
    this.scope?.displayStarted();
    const env: Record<string, string> = {
      ...(this.options.diagnostic
        ? {
            HOME: this.options.dataDir,
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            XDG_CACHE_HOME: NodePath.join(this.options.dataDir, ".cache"),
          }
        : (process.env as Record<string, string>)),
      DISPLAY: display,
      CHROME_USER_DATA_DIR: this.profileDir,
      XDG_CONFIG_HOME: NodePath.join(this.sessionDir, "config"),
      XDG_RUNTIME_DIR: socketDir,
      ...localeEnvironment(this.uiLocale),
      // Terminals and other programs opened on this desktop leave from the same address.
      ...(this.proxy ? proxyEnvironment(this.proxy.port) : {}),
    };
    // A service-level LC_ALL would override the viewer's language in every GUI application.
    delete env.LC_ALL;
    this.stepKey = "Preparing the appearance…";
    const look = this.options.diagnostic
      ? undefined
      : this.prepareAppearance(chrome ?? "google-chrome", env);
    if (env.BROWSER && !this.options.diagnostic) {
      await this.listenForBrowser(socketDir);
      assertCurrent();
    }
    this.stepKey = "Starting the session…";
    env.DBUS_SESSION_BUS_ADDRESS = await this.startBus(env);
    assertCurrent();
    const wm = host.has("xfwm4") ? "xfwm4" : "openbox";
    this.supervise(wm, wm, [], env);
    if (look?.picom) this.supervise("picom", "picom", ["--config", look.picom], env);
    if (look && host.has("tint2"))
      this.supervise("tint2", "tint2", look.tint2rc ? ["-c", look.tint2rc] : [], env);
    if (look && host.has("pcmanfm"))
      this.supervise(
        "pcmanfm",
        look.pcmanfm ?? "pcmanfm",
        ["--desktop", "--profile", "default"],
        env,
      );
    this.stepKey = "Starting the picture…";
    const x11Socket = backend === "Xvfb" ? socket : viewerSocket;
    if (x11Socket)
      this.supervise(
        "x11vnc",
        "x11vnc",
        [
          "-display",
          display,
          "-unixsock",
          x11Socket,
          // "-rfbport 0" only turns TCP off for IPv4. x11vnc still serves [::]:5900 without
          // "-rfbportv6 -1"; its own -no6 and -noipv6 do not stop that.
          "-rfbport",
          "0",
          "-rfbportv6",
          "-1",
          "-nopw",
          "-forever",
          "-shared",
          // The authenticated WebSocket wraps a local, passwordless RFB socket. RFB 3.3
          // skips a security negotiation round trip on high-latency connections.
          "-rfbversion",
          "3.3",
          // SysV segments can outlive a killed X server and exhaust the whole host's SHMMNI.
          // Poll the local X socket instead. This also survives a forced cgroup shutdown.
          "-noshm",
          // Keep idle polling responsive to the first click after a minute away.
          "-sb",
          "0",
          // Xvfb needs polling from the first frame. Damage hints can leave
          // the agent looking at the previous window for half a second.
          "-defer",
          "5",
          "-wait",
          backend === "Xvfb" ? String(XVFB_POLL_MS) : "5",
          // The framebuffer is in RAM and RFB is local. Auto-probing a raw client
          // can stall both updates and input for seconds (MB/s, KB/s, ms).
          "-speeds",
          "100,100000,1",
          // Keep the viewer-only server's damage tracking to limit idle CPU.
          ...(backend === "Xvfb" ? ["-noxdamage"] : ["-xd_area", "20000"]),
          "-fs",
          "0.30",
          "-quiet",
        ],
        env,
        () => NodeFS.rmSync(x11Socket, { force: true }),
      );
    // Xtigervnc can accept connections while xfwm4 is still taking over the screen.
    // Chrome can report paint on that display before any of its pixels reach VNC.
    // Check the manager itself (-m), since an empty desktop may have no client list yet.
    const deadline = Date.now() + READY_WAIT_MS;
    for (let delay = 25; ; delay = Math.min(delay * 2, 200)) {
      const listening = host.exists(socket);
      const ready = listening && (await this.windowManagerReady(env));
      assertCurrent();
      if (ready) break;
      if (Date.now() >= deadline)
        throw new Error(
          this.ui(
            listening
              ? "The window manager failed to start."
              : "The VNC display service failed to start.",
          ),
        );
      await sleep(delay);
      assertCurrent();
    }
    this.options.log.info("Agent 电脑 started", {
      display,
      backend,
      viewer: x11Socket ? "x11vnc" : "Xtigervnc",
    });
    return {
      socket,
      display,
      env,
      displayBackend: backend,
      ...(this.scope ? { scope: this.scope } : {}),
      ...(viewerSocket ? { viewerSocket } : {}),
    };
  }

  private windowManagerReady(env: Record<string, string>): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const probe = this.spawn("wmctrl", ["-m"], {
        env,
        stdio: "ignore",
        timeout: 1000,
        killSignal: "SIGKILL",
      });
      probe.once("error", reject);
      probe.once("exit", (code) => resolve(code === 0));
    });
  }

  /** A desktop shortcut and an Agent request may arrive on the same frame. */
  async ensureBrowser(): Promise<void> {
    if (this.phase.state !== "running" || !this.socketDir)
      throw new PacHttpError(
        503,
        "browser_unavailable",
        this.ui("Chrome is not ready on this Agent computer yet."),
      );
    this.options.onBrowserRequest?.();
    if (this.browserStart) return this.browserStart;
    if (this.processes.some((entry) => entry.name === "chrome")) return;
    const start = this.startChrome(this.phase.session.env, this.socketDir).finally(() => {
      if (this.browserStart === start) this.browserStart = undefined;
    });
    this.browserStart = start;
    return start;
  }

  /** Only the desktop's private Unix socket accepts a wake-up. No URLs, flags or commands cross it. */
  private async listenForBrowser(socketDir: string) {
    const server = NodeHttp.createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/" || this.browserLauncher !== server) {
        response.writeHead(403).end();
        return;
      }
      const running = this.browserPid() !== undefined;
      void waitForDesktopChrome(this, this.uiLocale).then(
        () => response.end(running ? "running" : "started"),
        () => response.writeHead(503).end(),
      );
    });
    this.browserLauncher = server;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(NodePath.join(socketDir, "web.sock"), resolve);
      });
    } catch (error) {
      // Direct browser requests (PAC and Agent tools) still work without a desktop shortcut.
      if (this.browserLauncher === server) this.closeBrowserLauncher();
      this.options.log.warn("Agent 电脑 browser shortcut unavailable", { error: String(error) });
    }
  }

  private closeBrowserLauncher() {
    this.browserLauncher?.close();
    this.browserLauncher?.closeAllConnections();
    this.browserLauncher = undefined;
  }

  private async startChrome(env: Record<string, string>, socketDir: string) {
    const chrome = findChrome(this.host, this.options.chromeKind?.() ?? "stable");
    if (!chrome) {
      throw new PacHttpError(503, "computer_failed", this.ui("Chrome was not found."), {
        message: this.ui(
          "Chrome for Testing or Google Chrome was not found. Set PAC_COMPUTER_CHROME or install one, then try again.",
        ),
      });
    }
    const overrides = this.options.diagnostic ? undefined : getDesktopOverrides();
    // A desktop can stay up for hours before anyone opens Chrome. Pick its port now.
    await this.chromeExited();
    const port = await freeLoopbackPort();
    if (this.socketDir !== socketDir) throw new Error("Desktop closed during browser startup");
    this.devTools = { port };
    const downloadDir = overrides?.downloadDir;
    this.downloadDir = downloadDir;
    if (downloadDir) {
      try {
        writeChromeDownloadDir(this.profileDir, downloadDir);
      } catch (error) {
        this.options.log.warn("Agent 电脑 download folder not applied", { error: String(error) });
      }
    }
    const startup =
      !this.useHomePageOnStart &&
      NodeFS.existsSync(NodePath.join(this.profileDir, "Default", "Sessions"))
        ? "--restore-last-session"
        : (overrides?.homePage ?? START_URL);
    this.useHomePageOnStart = false;
    const sharedLogin = this.options.sharedLogin;
    this.supervise(
      "chrome",
      chrome,
      () => {
        const [, ...flags] = this.chromeArgs(chrome);
        return [...flags, startup];
      },
      { ...env, ...localeEnvironment(this.uiLocale) },
      () => {
        const prepare = () => {
          if (this.socketDir !== socketDir) return;
          this.sharing =
            sharedLogin !== undefined && (this.options.sharesLogin?.() ?? true) === true;
          if (this.sharing) sharedLogin?.seed(this.profileDir, this.options.adoptSharedLogin);
          else sharedLogin?.leave(this.profileDir);
          // A restarted Chrome reuses the port; its browser target is looked up again.
          if (this.devTools) this.devTools = { port: this.devTools.port };
          setTimeout(() => this.lookUpDevTools(), 0);
        };
        const leftover = chromeHolding(this.profileDir);
        if (leftover === undefined) {
          const host = dropRenamedHostLock(this.profileDir);
          if (host)
            this.options.log.warn("Agent 电脑 profile was locked under an earlier host name", {
              host,
            });
        }
        if (leftover === undefined || supervisedChromes.has(leftover)) return prepare();
        this.options.log.warn("Agent 电脑 profile is held by a leftover Chrome; closing it", {
          pid: leftover,
        });
        return closeChrome(leftover).then(prepare);
      },
      (child, code, signal) => {
        if (child.pid !== undefined) supervisedChromes.delete(child.pid);
        if (this.chrome !== child) return;
        this.chrome = undefined;
        if (!this.sharing) return;
        sharedLogin?.publish(this.profileDir);
        if (code === 0 && signal === null) this.options.onChromeCleanExit?.(this.profileDir);
      },
      (child) => {
        this.chrome = child;
        if (child.pid !== undefined) supervisedChromes.add(child.pid);
      },
    );
  }

  /** 7.3 step 3: WhiteSur theme, dock and wallpaper; any failure keeps the basic look. */
  private prepareAppearance(
    chrome: string,
    env: Record<string, string>,
  ): { tint2rc?: string; picom?: string; pcmanfm?: string } {
    const layout = appearanceLayout(this.sessionDir);
    const theme = installedTheme();
    try {
      const picom = this.host.has("picom");
      const assets = desktopAssets();
      writeAppearance(
        appearanceFiles({
          layout,
          theme,
          chromeCommand: this.chromeArgs(chrome),
          chromeIcon: chromeIcon((path) => this.host.exists(path)),
          wallpaper: assets.wallpaper,
          home: NodeOS.homedir(),
          fileManager: this.host.has("nemo") ? "nemo" : "pcmanfm",
          terminal: this.host.has("xfce4-terminal"),
          softwareManager:
            this.host.exists("/usr/local/bin/pac-software") &&
            this.host.exists("/usr/local/share/applications/pac-software.desktop"),
          picom,
        }),
      );
      Object.assign(env, appearanceEnv(layout, theme));
      env.BROWSER = NodePath.join(layout.dataHome, "pac-chrome.sh");
      if (!theme) this.options.log.warn("Agent 电脑 themes are missing; using the basic look");
      return {
        pcmanfm: assets.pcmanfm,
        tint2rc: NodePath.join(layout.configHome, "tint2", "tint2rc"),
        ...(picom ? { picom: NodePath.join(layout.configHome, "picom.conf") } : {}),
      };
    } catch (error) {
      this.options.log.warn("Agent 电脑 appearance failed; using the basic look", {
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  private async startDisplay(geometry: string, dir: string) {
    const legacyAvailable = this.host.has("Xvfb") && this.host.has("x11vnc");
    // One X display, two private endpoints. Local AI can read the display directly
    // without waiting for x11vnc to wake and poll. Keep x11vnc's WAN scroll path
    // for noVNC by default. An explicit choice applies to both clients.
    const requested = process.env.PAC_COMPUTER_VNC_BACKEND;
    const preferNative = requested !== "x11vnc" || !legacyAvailable;
    if (preferNative && this.host.has("Xtigervnc")) {
      const socket = NodePath.join(dir, "tiger.sock");
      try {
        // The X server encodes desktop damage itself. noVNC negotiates continuous updates
        // and fences, so a WAN round trip doesn't gate every screen refresh.
        const display = await this.launchDisplay(
          "Xtigervnc",
          [
            "-geometry",
            geometry,
            "-depth",
            "24",
            "-noreset",
            "-rfbport",
            "-1",
            "-rfbunixpath",
            socket,
            "-rfbunixmode",
            "0600",
            "-SecurityTypes",
            "None",
            "-AlwaysShared",
            // Security is established by the WebSocket route. RFB 3.3 saves a WAN
            // round trip during setup; ContinuousUpdates and Fence are negotiated later.
            "-Protocol3.3",
            "-AcceptSetDesktopSize=0",
          ],
          socket,
        );
        const viewerSocket =
          requested !== "tigervnc" && legacyAvailable ? NodePath.join(dir, "vnc.sock") : undefined;
        return { display, socket, backend: "Xtigervnc" as const, viewerSocket };
      } catch (error) {
        if (this.socketDir !== dir || !legacyAvailable) throw error;
        this.options.log.warn("Xtigervnc failed to start; using x11vnc", { error: String(error) });
      }
    }
    const display = await this.launchDisplay("Xvfb", ["-screen", "0", `${geometry}x24`]);
    return {
      display,
      socket: NodePath.join(dir, "vnc.sock"),
      backend: "Xvfb" as const,
      viewerSocket: undefined,
    };
  }

  private spawn(command: string, args: string[], options: NodeChildProcess.SpawnOptions) {
    const [file, argv] = this.scope?.wrap(command, args) ?? [command, args];
    if (this.options.diagnostic && !options.env) {
      options.env = { HOME: this.options.dataDir, PATH: process.env.PATH ?? "/usr/bin:/bin" };
    }
    return this.host.spawn(file, argv, options);
  }

  private async launchDisplay(command: string, args: string[], socket?: string): Promise<string> {
    const child = this.spawn(command, ["-displayfd", "1", "-nolisten", "tcp", ...args], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const entry: Supervised = { name: command, child, stopped: false };
    this.processes.push(entry);
    let number: string;
    try {
      number = (await firstLine(child, 10_000)).trim();
      if (!/^\d+$/.test(number) || child.exitCode !== null || child.signalCode !== null) {
        throw new Error(this.ui("{0} did not return a usable display number.", command));
      }
      if (socket && !this.host.exists(socket))
        throw new Error(this.ui("{0} did not create a VNC socket.", command));
    } catch (error) {
      entry.stopped = true;
      child.kill("SIGTERM");
      throw error;
    }
    child.on("exit", () => {
      if (entry.stopped) return;
      // The whole desktop goes with the screen; the next viewer starts it again (7.10).
      this.options.log.warn("Agent 电脑 display exited");
      this.options.onUnexpectedExit?.("displayExited");
      this.stopAll();
      this.phase = { state: "idle" };
    });
    return `:${number}`;
  }

  private startBus(env: Record<string, string>): Promise<string> {
    const child = this.spawn("dbus-daemon", ["--session", "--nofork", "--print-address=1"], {
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    this.processes.push({ name: "dbus", child, stopped: false });
    return firstLine(child, 10_000).then((line) => {
      if (!line.startsWith("unix:"))
        throw new Error(this.ui("The session bus did not return an address."));
      return line.trim();
    });
  }

  /** Runs a process and restarts it whenever it exits; quick exits back off up to a minute. */
  private supervise(
    name: string,
    command: string,
    args: readonly string[] | (() => readonly string[]),
    env: Record<string, string>,
    prepare?: () => void | Promise<void>,
    exited?: (
      child: NodeChildProcess.ChildProcess,
      code: number | null,
      signal: NodeJS.Signals | null,
    ) => void,
    spawned?: (child: NodeChildProcess.ChildProcess) => void,
  ) {
    const entry: Supervised = { name, stopped: false };
    this.processes.push(entry);
    let quickExits = 0;
    const run = () => {
      if (entry.stopped) return;
      const preparing = prepare?.();
      if (preparing) void preparing.then(launch);
      else launch();
    };
    const launch = () => {
      if (entry.stopped) return;
      const startedAt = Date.now();
      const nextArgs = typeof args === "function" ? args() : args;
      const child = this.spawn(command, [...nextArgs], {
        env,
        stdio: "ignore",
        cwd: this.options.diagnostic ? this.options.dataDir : NodeOS.homedir(),
      });
      entry.child = child;
      spawned?.(child);
      child.on("error", () => undefined);
      child.on("exit", (code, signal) => {
        exited?.(child, code, signal);
        if (entry.stopped) return;
        if (name === "chrome" && code === 0 && signal === null) {
          entry.stopped = true;
          this.processes = this.processes.filter((item) => item !== entry);
          return;
        }
        if (name === "chrome" && (code !== 0 || signal !== null))
          this.options.onUnexpectedExit?.("browserExited");
        quickExits = Date.now() - startedAt < HEALTHY_RUN_MS ? quickExits + 1 : 0;
        const delay = Math.min(1000 * 2 ** quickExits, MAX_RESTART_DELAY_MS);
        this.options.log.warn("Agent 电脑 process exited; restarting", {
          process: name,
          code,
          delay,
        });
        setTimeout(run, delay).unref?.();
      });
    };
    run();
  }

  private async chromeExited() {
    const child = this.chrome;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const kill = setTimeout(() => child.kill("SIGKILL"), 5_000);
      // Don't hold the desktop forever for a process that ignores even SIGKILL.
      const giveUp = setTimeout(resolve, 7_000);
      const done = () => {
        clearTimeout(kill);
        clearTimeout(giveUp);
        resolve();
      };
      child.once("exit", done);
      if (!child.kill("SIGTERM")) done();
    });
  }

  private stopAll() {
    this.generation++;
    this.closeBrowserLauncher();
    this.browserStart = undefined;
    this.devTools = undefined;
    for (const entry of this.processes.reverse()) {
      entry.stopped = true;
      try {
        const child = entry.child;
        if (!child?.kill("SIGTERM") || entry.name !== "x11vnc") continue;
        // If X11 exits during cleanup, x11vnc can remain blocked after SIGTERM.
        // Only the retiring child gets a deadline, even if a new session has started.
        const timer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }, 1000);
        timer.unref();
        child.once("exit", () => clearTimeout(timer));
      } catch {
        // already gone
      }
    }
    this.processes = [];
    this.scope?.close();
    this.scope = undefined;
    if (this.socketDir) {
      NodeFS.rmSync(this.socketDir, { recursive: true, force: true });
      this.socketDir = undefined;
    }
  }
}

function firstLine(child: NodeChildProcess.ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("进程没有按时响应。")), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline >= 0) {
        clearTimeout(timer);
        resolve(buffer.slice(0, newline));
      }
    });
    child.on("exit", () => {
      clearTimeout(timer);
      reject(new Error("进程提前退出。"));
    });
  });
}
