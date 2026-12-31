// oxlint-disable effecttsgo/node-builtin-import -- PAC's desktop supervisor uses the host OS and filesystem outside Effect.
/** 07 Agent 电脑: COMPUTER routes, per-bot desktop pool, and the pac_computer_* tools. */
import * as NodePath from "node:path";

import {
  COMPUTER,
  DEFAULT_COMPUTER_DESKTOP_ID,
  WORKSPACE_COMPUTER_DESKTOP_ID,
  botComputerDesktopId,
  botIdFromComputerDesktopId,
  isComputerSiteOrigin,
  isExternalDesktopOwner,
  pacUiLocaleFromAcceptLanguage,
  spaceComputerDesktopId,
  spaceIdFromComputerDesktopId,
  type PacActivityWindow,
} from "@t3tools/pac-contracts";

import type { BotsService } from "../bots/module.ts";
import {
  checkAgentScreenDispatch,
  withAgentScreenSelection,
} from "../computer-link/computerUse.ts";
import { controlChanged, handBackSpace, readControlRequest } from "../desktop-shell/handoff.ts";
import type { DesktopShellService } from "../desktop-shell/service.ts";
import type { EgressModuleService } from "../egress/module.ts";
import type { PacToolkitService } from "../runtime.ts";
import type { DesktopActivity } from "../system/activity.ts";
import { canSleepAutomatically, EnergyPolicy } from "../system/energy.ts";
import { recordSystemEvent } from "../system/events.ts";
import {
  json,
  PAC_IDLE_GRACE_MS,
  PAC_MCP_CONTENT,
  pacWebSocketProxy,
  type PacCaller,
  type PacModule,
  type PacReleaseCounts,
  type PacRuntimeContext,
  type PacTool,
  type PacRequestContext,
} from "../module.ts";
import {
  isRecord,
  optionalString,
  PacHttpError,
  readBoundedJson,
  readJson,
  requireString,
  sleep,
} from "../util.ts";
import { DesktopSupervisor, waitForDesktopChrome } from "./desktop.ts";
import { diagnoseDesktop, type DesktopDiagnostic } from "./diagnostic.ts";
import { defaultMaxActiveDesktops } from "./desktopScope.ts";
import { countChromeTabs, readChromeCookies, writeChromeCookies } from "./desktopChrome.ts";
import { setPacPreviewBrowser } from "./previewBrowser.ts";
import { createTaskLauncher, isTaskDevPreview, taskDevPreview } from "./taskLauncher.ts";
import { readProfileCookieKeys, SharedCookieSync, SharedLoginStore } from "./sharedLogin.ts";
import { chromeSiteStorage, SharedSiteStorage, type SiteDesktop } from "./siteStorage.ts";
import { startScreenBridge, type ScreenBridge } from "./screenBridge.ts";
import { startVncBridge, type VncBridge } from "./vncBridge.ts";
import {
  ComputerService,
  snapshotOptions,
  type ComputerServiceOptions,
  type DesktopBridge,
  type DesktopSessionInfo,
  type InputAction,
} from "./service.ts";
import { X11Tools, type DesktopWindowInfo } from "./x11.ts";

export type {
  ComputerService,
  DesktopBridge,
  DesktopSessionInfo,
  BridgeStatus,
} from "./service.ts";

export interface ComputerModuleOptions extends Partial<ComputerServiceOptions> {
  /** Test seam: create a distinct bridge per desktopId ("default", "workspace" or "bot:<botId>"). */
  bridgeFactory?: (desktopId: string) => DesktopBridge;
  /** Idle sleep timeout in ms (0 disables automatic sleep). */
  idleSleepMs?: number;
  /** Maximum concurrently running desktops before LRU idle eviction. */
  maxActiveDesktops?: number;
}

export interface ComputerModuleService {
  readonly energy?: EnergyPolicy;
  probeDesktop?(): Promise<DesktopDiagnostic>;
  releaseIdle?(canRelease: (threadId?: string) => Promise<boolean>): Promise<PacReleaseCounts>;
  /** The personal Agent 电脑 opened from the Desktop icon. */
  computer: ComputerService;
  /** Resolve or lazily create the desktop for a personal, workspace or bot desktop. */
  computerFor(desktopId?: string): ComputerService;
  computerForCaller(caller: PacCaller): ComputerService;
  /** The desktops that run or start. Never starts one. */
  runningDesktops?(windows: boolean): Promise<DesktopActivity[]>;
  /** Stop and release a bot desktop (e.g. when a bot is deleted). */
  disposeDesktop(desktopId: string): Promise<void>;
  /** Start a running bot desktop again, e.g. on its new 出口 IP; a stopped one is left alone. */
  relaunchDesktop(desktopId: string): Promise<void>;
  /** Replaces the default desktop bridge (tests, or a different desktop implementation). */
  attachBridge(bridge: DesktopBridge | undefined): void;
}

const BOT_DESKTOP_RE = /^bot:[\w.-]{1,80}$/;
const SPACE_DESKTOP_RE = /^space:[\w.-]{1,80}$/;
const IDLE_SWEEP_MS = 60_000;
/** How soon a login in one running desktop reaches the others. */
const COOKIE_SYNC_MS = 3_000;
/** The same for logins that sites keep in Local Storage; reading them asks every open tab. */
const SITE_SYNC_MS = 10_000;
/** Copying them into a starting Chrome may take longer: the desktop opens meanwhile. */
const SITE_START_MS = 2_000;
/** A person opening a desktop may take the slot of one nobody has touched for this long. */
const PERSON_EVICT_MS = 60_000;
/** What a window still open on that desktop says. */
const EVICTED_PHASE = "已休眠，名额让给了刚打开的桌面。重新打开此窗口可继续使用。";
/** Agents pause longer between two steps on the desktops they work on. */
const AGENT_EVICT_MS = 5 * 60_000;

function normalizeDesktopId(raw: string | null | undefined): string {
  const value = raw?.trim();
  if (!value || value === DEFAULT_COMPUTER_DESKTOP_ID) return DEFAULT_COMPUTER_DESKTOP_ID;
  if (value === WORKSPACE_COMPUTER_DESKTOP_ID) return value;
  const isBot = BOT_DESKTOP_RE.test(value) && value !== "bot:." && value !== "bot:..";
  const isSpace = SPACE_DESKTOP_RE.test(value) && value !== "space:." && value !== "space:..";
  if (!isBot && !isSpace) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "desktopId must be 'default', 'workspace', 'bot:<id>' or 'space:<id>'.",
    );
  }
  return value;
}

function previewOperationLabel(operation?: string): string {
  switch (operation) {
    case "open":
    case "navigate":
    case "goto":
      return "正在打开网页";
    case "click":
      return "正在点击页面元素";
    case "type":
    case "fill":
    case "press":
      return "正在网页中输入内容";
    case "scroll":
      return "正在滚动浏览网页";
    case "snapshot":
    case "screenshot":
    case "evaluate":
      return "正在查看网页内容";
    default:
      return "正在浏览网页";
  }
}

interface PoolEntry {
  desktopId: string;
  computer: ComputerService;
  supervisor?: DesktopSupervisor;
  bridge?: DesktopBridge | undefined;
  pendingSession?: Promise<DesktopSessionInfo> | undefined;
  /** Starts a person is waiting for right now. */
  personStarts: number;
}

const point = { type: "number", minimum: 0 };
const buttonSchema = { type: "string", enum: ["left", "right", "middle"] };
const actionSchema = {
  type: "object",
  description:
    "One step. click {x,y,button?,count?,modifiers?}; move {x,y}; drag {x,y,toX,toY,button?}; mouse_down/mouse_up {x?,y?,button?}; " +
    "scroll {x,y,direction:up|down|left|right,amount?}; type {text}; key {keys:'ctrl+l'|'Return'|'F5',repeat?}; wait {ms<=5000}.",
  properties: {
    type: {
      type: "string",
      enum: ["click", "move", "drag", "mouse_down", "mouse_up", "scroll", "type", "key", "wait"],
    },
    x: point,
    y: point,
    toX: point,
    toY: point,
    button: buttonSchema,
    count: { type: "integer", minimum: 1, maximum: 3 },
    modifiers: { type: "array", items: { type: "string" } },
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "integer", minimum: 1, maximum: 30 },
    text: { type: "string" },
    keys: { type: "string" },
    repeat: { type: "integer", minimum: 1, maximum: 50 },
    ms: { type: "integer", minimum: 0, maximum: 5000 },
  },
  required: ["type"],
};

const snapshotFields = {
  maxWidth: {
    type: "integer",
    minimum: 320,
    maximum: 3840,
    description: "Downscale to at most this width (default 1280).",
  },
  region: {
    type: "object",
    description:
      "Return only this rectangle in full screen pixels before scaling. Omit for the whole desktop.",
    properties: {
      x: point,
      y: point,
      width: { type: "number", minimum: 1 },
      height: { type: "number", minimum: 1 },
    },
    required: ["x", "y", "width", "height"],
    additionalProperties: false,
  },
};

function snapshotResult<T extends { png: Buffer }>({ png, ...snapshot }: T) {
  return {
    ...snapshot,
    [PAC_MCP_CONTENT]: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }],
  };
}

export function createComputerModule(options: ComputerModuleOptions = {}): PacModule {
  const launcher = createTaskLauncher();
  let stopLauncher: (() => void) | undefined;
  let runtime: PacRuntimeContext | undefined;
  let defaultEntry: PoolEntry | undefined;
  const pool = new Map<string, PoolEntry>();
  let vnc: VncBridge | undefined;
  let screenBridge: ScreenBridge | undefined;
  let idleTimer: ReturnType<typeof setInterval> | undefined;
  let cookieTimer: ReturnType<typeof setInterval> | undefined;
  let sharedLogin: SharedLoginStore | undefined;
  let cookieTick: Promise<void> | undefined;
  let siteTimer: ReturnType<typeof setInterval> | undefined;
  let siteStorage: SharedSiteStorage | undefined;
  let siteTick: Promise<void> | undefined;

  const sharedLoginDir = (context: PacRuntimeContext) =>
    NodePath.join(context.dataDir, "computer", "shared-login");

  /** Every desktop shares one login, except the Bots set to keep their own. */
  const sharedLoginFor = (context: PacRuntimeContext) =>
    (sharedLogin ??= new SharedLoginStore(sharedLoginDir(context), context.log));

  /** A Bot with its own 出口 IP is a separate identity to the sites it visits. */
  const keepsOwnLogin = (botId: string) => {
    if (defaultEntry?.computer.settings().separateLoginBots?.includes(botId)) return true;
    try {
      return Boolean(botsService()?.store.getBot(botId)?.egressIp);
    } catch {
      return false; // the bots module is not running
    }
  };

  const cookieSync = new SharedCookieSync(
    { read: readChromeCookies, write: writeChromeCookies },
    undefined,
    (removed) => (runtime ? sharedLoginFor(runtime) : sharedLogin)?.remove(removed),
  );

  const collectSharingDesktops = (extra?: { id: string; endpoint: string }) => {
    const desktops: SiteDesktop[] = [];
    for (const entry of pool.values()) {
      if (!entry.supervisor?.sharingLogin) continue;
      const endpoint =
        extra?.id === entry.desktopId ? extra.endpoint : entry.supervisor.devToolsEndpoint();
      const bot = Boolean(botIdFromComputerDesktopId(entry.desktopId));
      if (endpoint) desktops.push({ id: entry.desktopId, endpoint, bot });
    }
    return desktops;
  };

  const runCookieSync = (extra?: { id: string; endpoint: string }): Promise<void> => {
    const run = () => cookieSync.tick(collectSharingDesktops(extra));
    const next = cookieTick ? cookieTick.then(run, run) : run();
    const tracked = next.finally(() => {
      if (cookieTick === tracked) cookieTick = undefined;
    });
    cookieTick = tracked;
    return tracked;
  };

  const syncCookies = () => {
    if (cookieTick) return;
    void runCookieSync();
  };

  /** One pass at a time; a caller that needs its desktop included waits for a pass of its own. */
  const withSiteStorage = (use: (storage: SharedSiteStorage) => Promise<void>): Promise<void> => {
    const run = async () => {
      if (!runtime) return;
      siteStorage ??= new SharedSiteStorage(
        sharedLoginDir(runtime),
        chromeSiteStorage(),
        runtime.log,
      );
      await use(siteStorage);
    };
    const next = siteTick ? siteTick.then(run, run) : run();
    const tracked = next
      .catch((error: unknown) =>
        runtime?.log.warn("Agent 电脑 site login sync failed", { error: String(error) }),
      )
      .finally(() => {
        if (siteTick === tracked) siteTick = undefined;
      });
    siteTick = tracked;
    return tracked;
  };

  const runSiteSync = (extra?: { id: string; endpoint: string }) =>
    withSiteStorage(async (storage) => {
      const desktops = collectSharingDesktops(extra);
      if (desktops.length > 0) await storage.tick(desktops);
    });

  const syncSites = () => {
    if (siteTick) return;
    void runSiteSync();
  };

  const maxActive = options.maxActiveDesktops ?? defaultMaxActiveDesktops();
  let energy: EnergyPolicy;

  const botsService = () => runtime?.getService<BotsService>("bots");

  const botWorkingDir = (desktopId: string): string | undefined => {
    const botId = botIdFromComputerDesktopId(desktopId);
    if (!botId) return undefined;
    return botsService()?.store.getBot(botId)?.defaultProjectPath;
  };

  /** 出口 IP: the listening proxy of the bot's chosen address, when it has one. */
  const botEgressProxy = async (botId: string) => {
    let ip: string | undefined;
    try {
      ip = botsService()?.store.getBot(botId)?.egressIp;
    } catch {
      return undefined; // the bots module is not running
    }
    if (!ip) return undefined;
    // A chosen address must be proxied; Chrome does not start from the default address instead.
    const egress = runtime?.getService<EgressModuleService>("egress")?.botEgress;
    if (!egress) throw new Error(`出口 IP ${ip} 暂不可用（出口模块没有运行）。`);
    const proxy = await egress.ready(ip);
    return { ip: proxy.localAddress, port: proxy.port };
  };

  // Serialize admission and eviction, but let admitted displays boot concurrently.
  let poolTransition = Promise.resolve();
  const inPool = <T>(run: () => Promise<T>) => {
    const result = poolTransition.then(run);
    poolTransition = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  // A check may use an empty slot only. It cannot evict a desktop or read a running session.
  let diagnostic: Promise<DesktopDiagnostic> | undefined;
  const probeDesktop = () =>
    inPool(async () => {
      if (!diagnostic && runtime) {
        let active = 0;
        for (const entry of pool.values()) {
          const state = (await entry.bridge?.status())?.state;
          if (entry.pendingSession || state === "starting" || state === "running") active++;
        }
        if (active < maxActive) {
          diagnostic = diagnoseDesktop(maxActive, runtime.log).finally(() => {
            diagnostic = undefined;
          });
        }
      }
      return { result: diagnostic };
    }).then(
      ({ result }): DesktopDiagnostic | Promise<DesktopDiagnostic> => result ?? { state: "busy" },
    );

  const canSleep = (entry: PoolEntry, waitMs = energy.desktopIdleMs) =>
    !entry.pendingSession &&
    !entry.computer.inUse &&
    // oxlint-disable-next-line effecttsgo/global-date -- Compare persisted desktop activity with wall time outside Effect.
    entry.computer.lastActiveAt <= Date.now() - waitMs;

  /** Someone only watching it does not hold a slot against a person opening another desktop. */
  const yieldsToPerson = (entry: PoolEntry) => {
    const { computer, desktopId } = entry;
    if (entry.pendingSession || computer.busy) return false;
    if (desktopShell()?.spaceForComputer(desktopId)?.agent) return false;
    const agentDesktop =
      desktopId === WORKSPACE_COMPUTER_DESKTOP_ID || botIdFromComputerDesktopId(desktopId);
    const waitMs = agentDesktop ? AGENT_EVICT_MS : PERSON_EVICT_MS;
    // oxlint-disable-next-line effecttsgo/global-date -- Compare persisted desktop activity with wall time outside Effect.
    return computer.lastActiveAt <= Date.now() - waitMs;
  };

  const evictIfOverCap = async (incomingDesktopId: string, person: boolean, warmup: boolean) => {
    let active = 0;
    const candidates: PoolEntry[] = [];
    for (const entry of pool.values()) {
      if (entry.desktopId === incomingDesktopId) continue;
      const status = await entry.bridge?.status();
      if (entry.pendingSession || status?.state === "starting" || status?.state === "running") {
        active++;
        if (status?.state === "running") candidates.push(entry);
      }
    }
    if (warmup && active + Number(!!diagnostic) >= maxActive) {
      throw new PacHttpError(409, "resource_busy", "No free desktop slot for warmup.");
    }
    if (diagnostic && active + 1 >= maxActive) await diagnostic.catch(() => undefined);
    candidates.sort((a, b) => a.computer.lastActiveAt - b.computer.lastActiveAt);
    const release = async (entries: PoolEntry[], allowed: (entry: PoolEntry) => boolean) => {
      for (const entry of entries) {
        if (active < maxActive) break;
        if (!(await safeToSleep(entry, allowed, automaticProbe))) continue;
        await entry.computer.sleep(EVICTED_PHASE);
        candidates.splice(candidates.indexOf(entry), 1);
        active--;
      }
    };
    await release([...candidates], (entry) => canSleep(entry));
    if (person) {
      await release(
        candidates.filter((entry) => entry.computer.viewerCount === 0),
        yieldsToPerson,
      );
      await release([...candidates], yieldsToPerson);
    }
    if (active >= maxActive) {
      throw new PacHttpError(
        409,
        "resource_busy",
        "云电脑的桌面名额已满，请等其他桌面空闲后重试。",
      );
    }
  };

  const ensureInPool = (desktopId: string, bridge: DesktopBridge, warmup = false) =>
    inPool(async () => {
      if (warmup && energy.mode !== "performance") {
        throw new PacHttpError(409, "resource_busy", "Desktop warmup is disabled.");
      }
      const entry = pool.get(desktopId);
      if (entry?.bridge !== bridge) {
        throw new PacHttpError(503, "unavailable", "该桌面已关闭。");
      }
      if (!entry.pendingSession) {
        const { state } = await bridge.status();
        if (state !== "running" && state !== "starting") {
          await evictIfOverCap(desktopId, entry.personStarts > 0, warmup);
          if (warmup) entry.computer.touch();
        }
        entry.pendingSession = bridge.ensure().finally(() => {
          entry.pendingSession = undefined;
        });
      }
      return { session: entry.pendingSession };
    }).then(({ session }) => session);

  const createEntry = (desktopId: string): PoolEntry => {
    if (!runtime) {
      throw new PacHttpError(503, "unavailable", "The Agent 电脑 service is not running.");
    }
    const isDefault = desktopId === DEFAULT_COMPUTER_DESKTOP_ID;
    const botId = botIdFromComputerDesktopId(desktopId);
    const spaceId = spaceIdFromComputerDesktopId(desktopId);
    const computerDir = NodePath.join(runtime.dataDir, "computer");
    const storageDir = botId
      ? NodePath.join(computerDir, "bots", botId)
      : spaceId
        ? NodePath.join(computerDir, "spaces", spaceId)
        : desktopId === WORKSPACE_COMPUTER_DESKTOP_ID
          ? NodePath.join(computerDir, "workspace")
          : undefined;

    let supervisor: DesktopSupervisor | undefined;
    let bridge: DesktopBridge | undefined;

    if (options.bridgeFactory) {
      bridge = options.bridgeFactory(desktopId);
    } else if (isDefault && options.bridge) {
      bridge = options.bridge;
    } else {
      supervisor = new DesktopSupervisor({
        slots: maxActive,
        dataDir: runtime.dataDir,
        ...(storageDir
          ? {
              sessionDir: NodePath.join(storageDir, "session"),
              profileDir: NodePath.join(storageDir, "chrome-profile"),
            }
          : {}),
        ...(botId
          ? {
              egressProxy: () => botEgressProxy(botId),
              adoptSharedLogin: true,
              sharesLogin: () => !keepsOwnLogin(botId),
            }
          : {}),
        sharedLogin: sharedLoginFor(runtime),
        onBrowserRequest: () => pool.get(desktopId)?.computer.touch(),
        onChromeReady: async (endpoint: string) => {
          if (!supervisor?.sharingLogin) {
            await withSiteStorage((storage) => storage.leave({ id: desktopId, endpoint }));
            return;
          }
          const needImmediate = cookieSync.hasLiveState() || collectSharingDesktops().length > 0;
          const sync = runCookieSync({ id: desktopId, endpoint });
          await Promise.race([runSiteSync({ id: desktopId, endpoint }), sleep(SITE_START_MS)]);
          if (needImmediate) await sync;
        },
        onBeforeChromeStop: async () => {
          if (!supervisor?.sharingLogin) return;
          await Promise.all([runCookieSync(), Promise.race([runSiteSync(), sleep(SITE_START_MS)])]);
        },
        onUnexpectedExit: (kind) => recordSystemEvent(runtime, kind),
        onChromeCleanExit: (profileDir: string) => {
          if (cookieSync.noteCleanExit(desktopId, readProfileCookieKeys(profileDir))) {
            void runCookieSync();
          }
        },
        log: runtime.log,
        chromeKind: () => defaultEntry?.computer.settings().chrome ?? "stable",
      });
      bridge = supervisor;
    }

    const service = new ComputerService({
      dataDir: runtime.dataDir,
      homeDir: runtime.homeDir,
      log: runtime.log,
      desktopId,
      ...(storageDir ? { storageDir, applyGlobalOverrides: false } : {}),
      ...(!isDefault && defaultEntry
        ? { sharedSettings: () => defaultEntry!.computer.settings() }
        : {}),
      bridge,
      handoffGeneration: (threadId) => desktopShell()?.handoffGeneration(threadId) ?? 0,
      controlTask: (change) => {
        const shell = desktopShell();
        if (!shell || (!botId && !spaceId)) return undefined;
        if (change) shell.syncComputerControl(desktopId, change);
        const space = shell.spaceForComputer(desktopId);
        if (!space?.agent?.threadId) return undefined;
        return {
          spaceId: space.spaceId,
          generation: space.agent.generation,
          title: space.agent.taskTitle,
          paused: space.agent.status === "waiting-input",
          ...(isExternalDesktopOwner(space.agent.threadId) ? { external: true } : {}),
        };
      },
      screenSupport: async () => screenBridge?.support() ?? null,
      ensureSession: (raw, warmup) => ensureInPool(desktopId, raw, warmup),
      ...(options.x11 ? { x11: options.x11 } : {}),
      ...(options.connect ? { connect: options.connect } : {}),
      ...(options.inputDelayMs !== undefined ? { inputDelayMs: options.inputDelayMs } : {}),
      ...(options.clipboardPollMs !== undefined
        ? { clipboardPollMs: options.clipboardPollMs }
        : {}),
    });

    const entry: PoolEntry = {
      desktopId,
      computer: service,
      personStarts: 0,
      ...(supervisor ? { supervisor } : {}),
      ...(bridge ? { bridge } : {}),
    };
    pool.set(desktopId, entry);
    const held = desktopShell()?.spaceForComputer(desktopId)?.agent?.takeoverBy;
    if (held) void service.control.take(held.viewerId, held.label ? { label: held.label } : {});
    return entry;
  };

  const entryFor = (rawDesktopId?: string | null): PoolEntry => {
    if (!defaultEntry) {
      throw new PacHttpError(503, "unavailable", "The Agent 电脑 service is not running.");
    }
    const desktopId = normalizeDesktopId(rawDesktopId);
    return pool.get(desktopId) ?? createEntry(desktopId);
  };

  const serviceFor = (rawDesktopId?: string | null): ComputerService =>
    entryFor(rawDesktopId).computer;

  /** Runs a start that a person asked for, as opposed to an agent. */
  const forPerson = async <T>(
    rawDesktopId: string | null | undefined,
    run: (computer: ComputerService) => Promise<T>,
  ): Promise<T> => {
    const entry = entryFor(rawDesktopId);
    entry.personStarts++;
    try {
      return await run(entry.computer);
    } finally {
      entry.personStarts--;
    }
  };

  const noteUiLocale = (request: Request, rawDesktopId?: string | null) => {
    const locale = pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language"));
    if (!locale) return;
    entryFor(rawDesktopId).supervisor?.setUiLocale(locale);
  };

  const desktopShell = () => runtime?.getService<DesktopShellService>("desktop-shell");

  const desktopIdForThread = (threadId: string | undefined): string => {
    if (!threadId) return DEFAULT_COMPUTER_DESKTOP_ID;
    const botId = botsService()?.lookupBotIdForThread(threadId);
    if (botId) return botComputerDesktopId(botId);
    const shell = desktopShell();
    const space = shell?.spaceForThread?.(threadId);
    if (
      space &&
      (shell?.hasComputerOpened?.(threadId) || pool.has(spaceComputerDesktopId(space.spaceId)))
    ) {
      return spaceComputerDesktopId(space.spaceId);
    }
    return WORKSPACE_COMPUTER_DESKTOP_ID;
  };

  const previewDesktopId = (threadId?: string, expected?: string) => {
    const desktopId = desktopIdForThread(threadId);
    if (expected !== undefined && desktopId !== expected) {
      const bothNonBot =
        !botIdFromComputerDesktopId(expected) && !botIdFromComputerDesktopId(desktopId);
      if (!bothNonBot) {
        throw new PacHttpError(409, "bot_changed", "Bot 电脑归属已变化，请重试。");
      }
      // Tabs stay in the Chrome they opened in, so control and CDP follow them there.
      return expected;
    }
    return desktopId;
  };

  const desktopIdForCaller = (caller: PacCaller): string => {
    if (caller.botId) return botComputerDesktopId(caller.botId);
    if (caller.kind === "thread" && !caller.threadId) return WORKSPACE_COMPUTER_DESKTOP_ID;
    const desktopId = desktopIdForThread(caller.threadId);
    if (caller.kind === "bot" && !botIdFromComputerDesktopId(desktopId)) {
      throw new PacHttpError(403, "unknown_bot", "The calling Bot has no desktop identity.");
    }
    return desktopId;
  };

  const serviceForCaller = (caller: PacCaller): ComputerService =>
    serviceFor(desktopIdForCaller(caller));

  const disposeDesktop = async (rawDesktopId: string): Promise<void> => {
    const desktopId = normalizeDesktopId(rawDesktopId);
    if (!botIdFromComputerDesktopId(desktopId) && !spaceIdFromComputerDesktopId(desktopId)) return;
    await inPool(async () => {
      const entry = pool.get(desktopId);
      if (!entry) return;
      await entry.pendingSession?.catch(() => undefined);
      await entry.computer.sleep();
      entry.computer.close();
      entry.supervisor?.close();
      pool.delete(desktopId);
    });
    await withSiteStorage(async (storage) => storage.forget(desktopId));
  };

  /** The profile stays, and the next open starts the desktop again. */
  const stopDesktop = (desktopId: string): Promise<void> =>
    inPool(async () => {
      const entry = pool.get(desktopId);
      await entry?.pendingSession?.catch(() => undefined);
      await entry?.computer.sleep();
    });

  const desktopTitle = (desktopId: string): string | undefined => {
    const botId = botIdFromComputerDesktopId(desktopId);
    const spaceId = spaceIdFromComputerDesktopId(desktopId);
    try {
      if (botId) return botsService()?.store.getBot(botId)?.name;
      return spaceId ? desktopShell()?.space(spaceId)?.title : undefined;
    } catch {
      return undefined; // the bots module is not running
    }
  };

  const x11 = options.x11 ?? new X11Tools();
  const runningDesktops = async (withWindows: boolean): Promise<DesktopActivity[]> => {
    const found = await Promise.all(
      [...pool.values()].map(async ({ desktopId, bridge, computer }) => {
        const state = (await bridge?.status())?.state;
        if (!bridge || (state !== "starting" && state !== "running")) return [];
        const { session, scope, pids = [] } = bridge.running?.() ?? {};
        const endpoint = bridge.devToolsEndpoint?.();
        const [windows, tabs] = await Promise.all([
          withWindows && session ? x11.windows(session).catch(() => undefined) : undefined,
          withWindows && endpoint ? countChromeTabs(endpoint) : undefined,
        ]);
        const title = desktopTitle(desktopId);
        // A person in control is the one who asks.
        const busy =
          Boolean(desktopShell()?.spaceForComputer(desktopId)?.agent) ||
          (computer.busy && computer.control.controller === null);
        const desktop: DesktopActivity = {
          desktopId,
          pids,
          ...(title ? { title } : {}),
          ...(state === "starting" ? { starting: true } : {}),
          ...(busy ? { busy } : {}),
          ...(scope ? { scope } : {}),
          ...(windows ? { windows: windows.map(activityWindow) } : {}),
          ...(tabs === undefined ? {} : { tabs }),
        };
        return [desktop];
      }),
    );
    return found.flat();
  };

  const relaunchDesktop = async (rawDesktopId: string): Promise<void> => {
    const entry = pool.get(normalizeDesktopId(rawDesktopId));
    if (!entry?.supervisor) return;
    await entry.pendingSession?.catch(() => undefined);
    if ((await entry.supervisor.status()).state !== "running") return;
    const hadBrowser = entry.supervisor.browserPid() !== undefined;
    await entry.computer.sleep();
    const status = await entry.computer.start();
    if (hadBrowser && status.state === "running") await entry.supervisor.ensureBrowser();
  };

  const hasDesktopWork = (id: string) => {
    const shell = desktopShell();
    if (!shell) return false;
    if (shell.spaceForComputer(id)?.agent) return true;
    // Desktop windows persist their target, but not the botId from the opening event.
    return shell.windows().some((win) => {
      if (win.appId === "pac.computer") return (win.target ?? DEFAULT_COMPUTER_DESKTOP_ID) === id;
      return win.appId === "pac.browser" && desktopIdForThread(win.target) === id;
    });
  };

  const automaticProbe = async (threadId?: string) =>
    !!runtime && canSleepAutomatically(runtime, threadId);

  const safeToSleep = async (
    entry: PoolEntry,
    allowed: (candidate: PoolEntry) => boolean,
    check: (threadId?: string) => Promise<boolean>,
  ) => {
    const { bridge, desktopId, computer } = entry;
    if (!bridge?.stop || !bridge.isEmpty || !allowed(entry) || hasDesktopWork(desktopId))
      return false;
    const activity = computer.lastActiveAt;
    const generation = computer.control.generation;
    // A different Agent can request the last slot. Only a bound Space has a single owner.
    const space = spaceIdFromComputerDesktopId(desktopId);
    const owner = () => (space ? desktopShell()?.space(space)?.boundThreadId : undefined);
    const threadId = owner();
    // During X11 and Agent probes, a new turn, window, connection or input may arrive.
    return (
      (await check(threadId)) &&
      (await bridge.isEmpty()) &&
      (await check(threadId)) &&
      threadId === owner() &&
      entry.bridge === bridge &&
      activity === computer.lastActiveAt &&
      generation === computer.control.generation &&
      !hasDesktopWork(desktopId) &&
      allowed(entry)
    );
  };

  const sweepIdleDesktops = (canRelease?: (threadId?: string) => Promise<boolean>) =>
    inPool(async () => {
      const result = { released: 0, skipped: 0, failed: 0 };
      const eligible = (entry: PoolEntry) =>
        canSleep(entry, canRelease ? PAC_IDLE_GRACE_MS : energy.desktopIdleMs);
      const entries = [...pool.values()];
      if (canRelease) entries.sort((a, b) => a.computer.lastActiveAt - b.computer.lastActiveAt);
      for (const entry of entries) {
        if (!canRelease && !eligible(entry)) continue;
        const { bridge } = entry;
        if (!bridge) continue;
        try {
          if ((await bridge.status()).state !== "running") continue;
          if (!(await safeToSleep(entry, eligible, canRelease ?? automaticProbe))) {
            result.skipped++;
            continue;
          }
          runtime?.log.info("Agent 电脑 sleeping idle desktop", { desktopId: entry.desktopId });
          await entry.computer.sleep();
          if ((await bridge.status()).state !== "idle") result.failed++;
          else result.released++;
        } catch {
          result.failed++;
        }
      }
      return result;
    });

  const tools = (): PacTool[] => [
    {
      name: "pac_computer_status",
      description:
        "State of the Agent 电脑 (the cloud computer's Linux desktop with Chrome, files and terminal): running or not, screen size, and whether a person controls it right now.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      approval: "never",
      handler: async (_args, caller) => {
        const { settings: _settings, control, ...status } = await serviceForCaller(caller).status();
        const { task, ...lease } = control;
        return {
          ...status,
          control: lease,
          ...(lease.controller || task?.paused ? { nextAction: "wait_for_user" } : {}),
        };
      },
    },
    {
      name: "pac_computer_snapshot",
      description:
        "Screenshot of the whole Agent 电脑 desktop (starts it when needed). Use it before mouse/keyboard input and again after a control change. " +
        "Use this to verify that the requested window or page is visible on your desktop. Returns a PNG image and the file path.",
      inputSchema: {
        type: "object",
        properties: snapshotFields,
        additionalProperties: false,
      },
      readOnly: true,
      approval: "never",
      handler: async (args, caller) => {
        const target = serviceForCaller(caller);
        const shell = desktopShell();
        const space = caller.threadId ? shell?.spaceForThread?.(caller.threadId) : undefined;
        return target.tracked("pac_computer_snapshot", "截图", caller, async () => {
          const snapshot = await target.snapshot(caller, snapshotOptions(args));
          if (shell && space) shell.setPreviewImage(space.spaceId, snapshot.png, "image/png");
          return snapshotResult(snapshot);
        });
      },
    },
    {
      name: "pac_computer_use",
      description:
        "Use your assigned VNC Agent 电脑 to check live websites and operate desktop apps. " +
        "Call with {} to see the desktop. Then send mouse or keyboard actions using pixels from " +
        "that screenshot. Optional region and maxWidth affect only the returned image. Use its local pixels next. Batch steps that need no intermediate decisions. Inspect the returned image before deciding the next step. If another task changes the desktop, call with {} again before acting. Human takeover stops input. For a user's physical computer use pac_link_screen_* on its selected device.",
      inputSchema: {
        type: "object",
        properties: {
          ...snapshotFields,
          waitForChangeMs: {
            type: "integer",
            minimum: 1,
            maximum: 1500,
            description:
              "With actions only. For a slow repaint, allow up to this much extra time for a visible change in the same view. Returns early on change.",
          },
          actions: { type: "array", items: actionSchema, minItems: 1, maxItems: 50 },
        },
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      handler: async (args, caller) => {
        if (
          Object.keys(args).some(
            (key) =>
              key !== "actions" && key !== "waitForChangeMs" && !Object.hasOwn(snapshotFields, key),
          ) ||
          (args.actions === undefined && args.waitForChangeMs !== undefined)
        ) {
          throw new PacHttpError(
            400,
            "invalid_argument",
            "Use actions, region and maxWidth. waitForChangeMs requires actions.",
          );
        }
        const options = snapshotOptions(args);
        const actions = args.actions as InputAction[] | undefined;
        const target = serviceForCaller(caller);
        return target.tracked("pac_computer_use", "操作 Agent 电脑", caller, async () =>
          snapshotResult(
            actions === undefined
              ? await target.snapshot(caller, options)
              : await target.inputAndSnapshot(caller, actions, options),
          ),
        );
      },
    },
    {
      name: "pac_computer_input",
      description:
        "Mouse and keyboard on the Agent 电脑: a list of actions run in order (click, move, drag, scroll, type, key combos like ctrl+l, wait). " +
        "Coordinates are pixels of your last pac_computer_snapshot image (space: snapshot) unless space is screen. " +
        "A human takeover stops input. After a control change (control_changed) or a change by another task (snapshot_required), take a fresh screenshot and locate the target again.",
      inputSchema: {
        type: "object",
        properties: {
          actions: { type: "array", items: actionSchema, minItems: 1, maxItems: 50 },
          space: { type: "string", enum: ["snapshot", "screen"] },
        },
        required: ["actions"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      handler: async (args, caller) => {
        const actions = Array.isArray(args.actions) ? (args.actions as InputAction[]) : [];
        const target = serviceForCaller(caller);
        return target.tracked("pac_computer_input", describeActions(actions), caller, () =>
          target.input(caller, actions, args.space === "screen" ? "screen" : "snapshot"),
        );
      },
    },
    {
      name: "pac_computer_window_list",
      description:
        "Windows open on the Agent 电脑: id, title, position, size, which one is active.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      approval: "never",
      handler: async (_args, caller) => ({ windows: await serviceForCaller(caller).windows() }),
    },
    {
      name: "pac_computer_window_focus",
      description:
        "Bring a window of the Agent 电脑 to the front, by id (from pac_computer_window_list) or by part of its title.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" }, title: { type: "string" } },
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      handler: async (args, caller) => {
        const id = optionalString(args, "id");
        const title = optionalString(args, "title");
        if (!id && !title) throw new PacHttpError(400, "invalid_argument", "Pass id or title.");
        const target = serviceForCaller(caller);
        return target.tracked(
          "pac_computer_window_focus",
          `切换到窗口 ${title ?? id}`,
          caller,
          () => target.focus(caller, { ...(id ? { id } : {}), ...(title ? { title } : {}) }),
        );
      },
    },
    {
      name: "pac_computer_launch",
      description:
        "Start a program on the Agent 电脑: 'terminal', 'files', 'browser' (args[0] = URL to open in its Chrome) or any command on the PATH with args. Returns the new windows. With screenshot access set snapshot:true to see the result immediately. If loading, observe again without relaunching.",
      inputSchema: {
        type: "object",
        properties: {
          program: { type: "string" },
          args: { type: "array", items: { type: "string" } },
          cwd: { type: "string" },
          snapshot: { type: "boolean" },
        },
        required: ["program"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      handler: async (args, caller) => {
        const program = requireString(args, "program");
        const list = Array.isArray(args.args) ? args.args.map(String) : [];
        if (isTaskDevPreview(caller)) {
          checkAgentScreenDispatch();
          const shell = desktopShell();
          shell?.assertAgentWriteAllowed(caller);
          if (
            !(await runtime?.t3?.openTaskPreview?.(
              caller.threadId,
              list[0]!,
              caller[taskDevPreview],
            ))
          )
            throw new PacHttpError(
              409,
              "preview_unavailable",
              "Could not open this task's local preview.",
            );
          shell?.noteAgentAction(caller, { actionLabel: previewOperationLabel("open") });
          return { ok: true };
        }
        const desktopId = desktopIdForCaller(caller);
        const target = serviceFor(desktopId);
        const cwd = optionalString(args, "cwd") ?? botWorkingDir(desktopId);
        if (args.snapshot !== undefined && typeof args.snapshot !== "boolean")
          throw new PacHttpError(400, "invalid_argument", "snapshot must be a boolean.");
        return target.tracked("pac_computer_launch", `打开 ${program}`, caller, async () => {
          if (!args.snapshot) return target.launch(caller, program, list, cwd);
          const allowed = async () =>
            (await runtime
              ?.getService<PacToolkitService>("toolkit")
              ?.canCallWithoutApproval?.("pac_computer_snapshot", caller)) === true &&
            desktopIdForCaller(caller) === desktopId;
          return snapshotResult(
            await target.launchAndSnapshot(caller, program, list, cwd, allowed),
          );
        });
      },
    },
    {
      name: "pac_computer_clipboard_read",
      description: "Text on the Agent 电脑's clipboard (UTF-8).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      approval: "never",
      handler: async (_args, caller) => ({
        text: await serviceForCaller(caller).agentGetClipboard(),
      }),
    },
    {
      name: "pac_computer_clipboard_write",
      description:
        "Put text on the Agent 电脑's clipboard, e.g. to paste Chinese text with key ctrl+v.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      handler: async (args, caller) => {
        const target = serviceForCaller(caller);
        return target.tracked("pac_computer_clipboard_write", "写入剪贴板", caller, () =>
          target.agentSetClipboard(caller, typeof args.text === "string" ? args.text : ""),
        );
      },
    },
  ];

  const viewerOf = (url: URL, body?: Record<string, unknown>) => {
    const viewerId =
      (typeof body?.viewerId === "string" ? body.viewerId : url.searchParams.get("viewerId")) ?? "";
    if (!/^[\w.-]{1,80}$/.test(viewerId))
      throw new PacHttpError(400, "invalid_argument", "viewerId is required.");
    return viewerId;
  };

  const desktopIdOf = (url: URL, body?: Record<string, unknown>) =>
    normalizeDesktopId(
      typeof body?.desktopId === "string" ? body.desktopId : url.searchParams.get("desktopId"),
    );

  // Loopback URLs are built below, never forwarded from the client. A viewer cannot
  // upgrade an existing watch socket by taking control on a different connection.
  const authorizeMedia = (url: URL) => {
    const generation = url.searchParams.get("expectedGeneration");
    if (generation === null) return undefined;
    const viewerId = url.searchParams.get("viewerId") ?? "";
    const connectionId = url.searchParams.get("connectionId") ?? "";
    const desktopId = desktopIdOf(url);
    const expected = Number(generation);
    return () =>
      pool.get(desktopId)?.computer.control.canControl(viewerId, connectionId, expected) ?? false;
  };

  const mediaSession = async (desktopId: string) => {
    const { bridge } = entryFor(desktopId);
    const session = bridge?.running?.()?.session;
    if (session) return session;
    if (bridge && !bridge.running && (await bridge.status()).state === "running") {
      return bridge.ensure();
    }
    throw new PacHttpError(409, "resource_busy", "Open the desktop before connecting a viewer.");
  };

  const mediaProxy = async (
    request: Request,
    { url, sessionId }: PacRequestContext,
    path: typeof COMPUTER.socket | typeof COMPUTER.screen,
  ) => {
    const desktopId = desktopIdOf(url);
    noteUiLocale(request, desktopId);
    const computer = serviceFor(desktopId);
    const { control } = computer;
    const query = url.searchParams;
    const raw = query.get("expectedGeneration");
    const generation = raw === null ? undefined : Number(raw);
    if (
      raw !== null &&
      (!/^(0|[1-9]\d*)$/.test(raw) ||
        !Number.isSafeInteger(generation) ||
        query.getAll("expectedGeneration").length !== 1)
    )
      throw new PacHttpError(400, "invalid_argument", "Invalid control generation.");
    const bound = query.has("viewerId") || query.has("connectionId") || generation !== undefined;
    const viewerId = bound ? viewerOf(url) : "";
    const connectionId = query.get("connectionId") ?? "";
    if (
      bound &&
      (!connectionId ||
        query.getAll("connectionId").length !== 1 ||
        query.getAll("viewerId").length !== 1)
    )
      throw new PacHttpError(400, "invalid_argument", "Expected one viewer and event connection.");

    const verify = () => {
      if (bound) control.assertConnection(viewerId, connectionId, sessionId);
      if (generation !== undefined && !control.canControl(viewerId, connectionId, generation))
        controlChanged();
    };
    verify();
    let target: URL;
    if (path === COMPUTER.screen) {
      if (!screenBridge || !(await screenBridge.support()))
        throw new PacHttpError(
          503,
          "unavailable",
          "This cloud computer cannot stream the Agent 电脑 as video.",
        );
      const sizes = query.getAll("viewport");
      target = new URL(screenBridge.urlFor(desktopId, sizes.length === 1 ? sizes[0] : undefined));
    } else {
      if (!vnc) throw new PacHttpError(503, "unavailable", "The VNC bridge is not running.");
      target = new URL(vnc.urlFor(desktopId, query.get("shared") === "1"));
      if (query.get("browser") === "1") {
        if (generation === undefined || desktopId !== DEFAULT_COMPUTER_DESKTOP_ID) controlChanged();
        target.searchParams.set("browser", "1");
      }
    }
    // A reconnect may outlive its window. Only a start request can wake the desktop.
    await mediaSession(desktopId);
    verify();
    // Only an explicit grant can enable input. Unbound and legacy viewers get a watch socket.
    if (generation !== undefined) {
      target.searchParams.set("viewerId", viewerId);
      target.searchParams.set("connectionId", connectionId);
      target.searchParams.set("expectedGeneration", String(generation));
    }
    if (!bound) return pacWebSocketProxy(target.href, {}, { compress: false });
    return pacWebSocketProxy(
      target.href,
      {},
      {
        compress: false,
        onConnect(disconnect) {
          const check = () => {
            try {
              verify();
            } catch {
              unsubscribe();
              disconnect?.();
            }
          };
          const unsubscribe = control.subscribe(check);
          // The stream may have ended during desktop startup or the WebSocket upgrade.
          check();
          return unsubscribe;
        },
      },
    );
  };

  const browserRequest = async (
    request: Request,
    { caller, url, sessionId }: PacRequestContext,
  ) => {
    if (caller.kind !== "user")
      throw new PacHttpError(403, "forbidden", "Only a viewer can control the desktop browser.");
    const body = await readBoundedJson(request, 1024);
    if (
      url.searchParams.has("desktopId") ||
      !isRecord(body) ||
      body.desktopId !== undefined ||
      (body.existingOnly !== undefined && typeof body.existingOnly !== "boolean") ||
      typeof body.viewerId !== "string" ||
      typeof body.connectionId !== "string" ||
      !body.connectionId ||
      typeof body.expectedGeneration !== "number" ||
      !Number.isSafeInteger(body.expectedGeneration) ||
      body.expectedGeneration < 0
    )
      throw new PacHttpError(400, "invalid_argument", "Invalid desktop control request.");
    const viewerId = viewerOf(url, body);
    serviceFor().control.assertConnection(viewerId, body.connectionId, sessionId);
    return {
      origin: body.origin,
      control: {
        viewerId,
        connectionId: body.connectionId,
        expectedGeneration: body.expectedGeneration,
        ...(body.existingOnly === true ? { existingOnly: true } : {}),
      },
    };
  };

  return {
    name: "computer",
    async start(ctx) {
      runtime = ctx;
      defaultEntry = createEntry(DEFAULT_COMPUTER_DESKTOP_ID);
      energy = new EnergyPolicy(ctx.dataDir, options.idleSleepMs);
      await ctx.t3?.setAgentPerformanceMode?.(energy.mode === "performance");
      vnc = await startVncBridge(mediaSession, authorizeMedia, async () =>
        serviceFor().browserWindow(await mediaSession(DEFAULT_COMPUTER_DESKTOP_ID)),
      );
      screenBridge = await startScreenBridge(mediaSession, { authorize: authorizeMedia });
      const ensurePreviewSpace = (threadId: string, actionLabel: string) => {
        const shell = desktopShell();
        if (!shell) return;
        const caller: PacCaller = { kind: "thread", threadId };
        const space = shell.noteAgentAction(caller, { actionLabel, autoClaim: true });
        if (space && !shell.windows(space.spaceId).some((win) => win.appId === "pac.browser")) {
          void shell
            .openWindow({
              appId: "pac.browser",
              target: threadId,
              title: "Browser",
              spaceId: space.spaceId,
              openedBy: "agent",
              threadId,
            })
            .catch(() => undefined);
        }
      };
      setPacPreviewBrowser({
        // Websites live in the thread's Agent 电脑's Chrome; ServerBrowser keeps local pages headless.
        desktopId: (threadId) => desktopIdForThread(threadId),
        withAgentControl: async (
          threadId,
          action,
          expectedBotDesktopId,
          access,
          operation,
          tabId,
        ) =>
          withAgentScreenSelection(ctx, threadId, async () => {
            const desktopId = previewDesktopId(threadId, expectedBotDesktopId);
            const shell = desktopShell();
            const caller: PacCaller = { kind: "thread", threadId };
            if (access !== "read") shell?.assertAgentWriteAllowed(caller);
            // Agents check preview_status before choosing a browser for their first page.
            if (
              (operation !== "status" || tabId !== undefined) &&
              (desktopId === WORKSPACE_COMPUTER_DESKTOP_ID ||
                spaceIdFromComputerDesktopId(desktopId))
            ) {
              ensurePreviewSpace(threadId, previewOperationLabel(operation));
            }
            const computer = serviceFor(desktopId);
            return computer.whileActive(() =>
              computer.preview(
                threadId,
                () => {
                  checkAgentScreenDispatch();
                  return action();
                },
                access,
                operation,
                tabId,
              ),
            );
          }),
        withDevBrowserControl: async (threadId, action, access, operation) => {
          const shell = desktopShell();
          const caller: PacCaller = { kind: "thread", threadId };
          if (access !== "read") shell?.assertAgentWriteAllowed(caller);
          shell?.noteAgentAction(caller, { actionLabel: previewOperationLabel(operation) });
          return action();
        },
        endpoint: async (threadId, expectedBotDesktopId) => {
          if (!threadId) return undefined;
          const desktopId = previewDesktopId(threadId, expectedBotDesktopId);
          const entry = entryFor(desktopId);
          return entry.computer.whileActive(async () => {
            await entry.computer.session();
            return waitForDesktopChrome(entry.bridge);
          });
        },
        opened: (threadId) => {
          const desktopId = desktopIdForThread(threadId);
          const entry = entryFor(desktopId);
          entry.computer.record("preview_open", "在浏览器里打开了一个页面", "ok", {
            kind: "thread",
            threadId,
          });
          if (!botIdFromComputerDesktopId(desktopId)) {
            ensurePreviewSpace(threadId, "正在浏览网页");
          }
        },
        capturePreview: (threadId, bytes, contentType) => {
          const shell = desktopShell();
          const space = shell?.spaceForThread?.(threadId);
          if (shell && space) {
            shell.setPreviewImage(space.spaceId, bytes, contentType ?? "image/jpeg");
          }
        },
      });
      if (energy.desktopIdleMs > 0) {
        // oxlint-disable-next-line effecttsgo/global-timers -- The desktop supervisor clears this interval on module stop.
        idleTimer = setInterval(() => void sweepIdleDesktops(), IDLE_SWEEP_MS);
        idleTimer.unref?.();
      }
      // oxlint-disable-next-line effecttsgo/global-timers -- Cleared on module stop.
      cookieTimer = setInterval(syncCookies, COOKIE_SYNC_MS);
      cookieTimer.unref?.();
      // oxlint-disable-next-line effecttsgo/global-timers -- Cleared on module stop.
      siteTimer = setInterval(syncSites, SITE_SYNC_MS);
      siteTimer.unref?.();
      stopLauncher = launcher.start(ctx);
    },
    async stop() {
      stopLauncher?.();
      stopLauncher = undefined;
      setPacPreviewBrowser(undefined);
      if (idleTimer) {
        clearInterval(idleTimer);
        idleTimer = undefined;
      }
      if (cookieTimer) {
        clearInterval(cookieTimer);
        cookieTimer = undefined;
      }
      if (siteTimer) {
        clearInterval(siteTimer);
        siteTimer = undefined;
      }
      await cookieTick;
      await siteTick;
      await vnc?.close();
      await screenBridge?.close();
      vnc = undefined;
      await inPool(async () => {
        defaultEntry = undefined;
        await diagnostic?.catch(() => undefined);
        for (const entry of pool.values()) {
          entry.computer.close();
          await entry.supervisor?.stop();
        }
        pool.clear();
      });
      runtime = undefined;
    },
    service: (): ComputerModuleService | undefined =>
      defaultEntry
        ? {
            computer: defaultEntry.computer,
            probeDesktop,
            energy,
            releaseIdle: sweepIdleDesktops,
            computerFor: (desktopId) => serviceFor(desktopId),
            computerForCaller: serviceForCaller,
            runningDesktops,
            disposeDesktop,
            relaunchDesktop,
            attachBridge: (bridge) => {
              if (!defaultEntry) return;
              defaultEntry.bridge = bridge;
              defaultEntry.computer.attachBridge(bridge);
            },
          }
        : undefined,
    tools,
    routes: (ctx) => [
      {
        method: "POST",
        path: "/pac/cli/launch",
        auth: false,
        handle: (request) => launcher.launch(ctx, request),
      },
      {
        method: "GET",
        path: COMPUTER.status,
        handle: async (request, { url }) => {
          const threadId = url.searchParams.has("desktopId")
            ? null
            : url.searchParams.get("threadId");
          const desktopId = threadId ? desktopIdForThread(threadId) : desktopIdOf(url);
          noteUiLocale(request, desktopId);
          return json({
            ...(await serviceFor(desktopId).status()),
            ...(threadId ? { threadId } : {}),
          });
        },
      },
      {
        // 7.4: noVNC's WebSocket (media ticket auth) observes a running desktop.
        method: "GET",
        path: COMPUTER.socket,
        handle: (request, ctx) => mediaProxy(request, ctx, COMPUTER.socket),
      },
      {
        // 7.4, video edition: screen protocol 2 from `pac-node agent-screen` (media ticket auth).
        method: "GET",
        path: COMPUTER.screen,
        handle: (request, ctx) => mediaProxy(request, ctx, COMPUTER.screen),
      },
      {
        method: "POST",
        path: COMPUTER.start,
        handle: async (request, { url, caller }) => {
          const warmup = url.searchParams.has("warmup");
          if (warmup && energy.mode !== "performance") {
            throw new PacHttpError(409, "resource_busy", "Desktop warmup is disabled.");
          }
          const desktopId = desktopIdOf(url);
          noteUiLocale(request, desktopId);
          return json(
            caller.kind === "user" && !warmup
              ? await forPerson(desktopId, (computer) => computer.start())
              : await serviceFor(desktopId).start(warmup),
          );
        },
      },
      {
        method: "POST",
        path: COMPUTER.restart,
        handle: async (request, { url }) => {
          const desktopId = desktopIdOf(url);
          noteUiLocale(request, desktopId);
          return json(await serviceFor(desktopId).restart());
        },
      },
      {
        method: "POST",
        path: COMPUTER.stop,
        handle: async (_request, { url }) => {
          const desktopId = desktopIdOf(url);
          await stopDesktop(desktopId);
          return json(await serviceFor(desktopId).status());
        },
      },
      {
        method: "POST",
        path: COMPUTER.focusBrowser,
        handle: async (request, ctx) => {
          const { control } = await browserRequest(request, ctx);
          await serviceFor().viewerFocusBrowser(control);
          return json({ ok: true });
        },
      },
      {
        method: "POST",
        path: COMPUTER.openSite,
        handle: async (request, ctx) => {
          const { control, origin } = await browserRequest(request, ctx);
          if (!isComputerSiteOrigin(origin))
            throw new PacHttpError(400, "invalid_argument", "Invalid site origin.");
          await serviceFor().viewerOpenSite({ ...control, origin });
          return json({ ok: true });
        },
      },
      {
        method: "GET",
        path: COMPUTER.events,
        handle: async (request, { url, sessionId }) => {
          const activity =
            url.searchParams.get("activity") === "sync"
              ? { after: request.headers.get("last-event-id") }
              : undefined;
          const stream = serviceFor(desktopIdOf(url)).eventStream(
            viewerOf(url),
            request.signal,
            activity,
            sessionId,
          );
          return new Response(stream, {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-store, no-transform",
              "x-accel-buffering": "no",
            },
          });
        },
      },
      {
        method: "POST",
        path: COMPUTER.control,
        handle: async (request, { url, caller, sessionId }) => {
          if (caller.kind !== "user")
            throw new PacHttpError(403, "forbidden", "Only a viewer can take control.");
          const parsed = await readControlRequest(request, url);
          const body = parsed.request;
          const { viewerId } = body;
          const target = serviceFor(parsed.desktopId ?? desktopIdOf(url));
          target.touch();
          const control = target.control;
          if (body.connectionId !== undefined)
            control.assertConnection(viewerId, body.connectionId, sessionId);
          if (
            body.expectedGeneration !== undefined &&
            body.expectedGeneration !== control.generation
          ) {
            controlChanged();
          }
          if (body.action === "release") {
            if (body.decision || body.completedStep || body.note) {
              const shell = desktopShell();
              const space = shell?.spaceForComputer(target.desktopId);
              if (
                !shell ||
                !space ||
                body.taskGeneration === undefined ||
                control.controller !== viewerId ||
                (body.connectionId !== undefined &&
                  !control.holdsConnection(viewerId, body.connectionId))
              ) {
                controlChanged();
              }
              await handBackSpace(shell, space.spaceId, body, control, runtime?.t3);
            } else {
              control.release(viewerId, body.connectionId);
            }
            // The handback can finish after a sibling window has already taken over.
            if (body.connectionId !== undefined)
              return json({ ...target.controlState(), canControl: false });
          } else {
            const { connectionId, label } = body;
            const extra = {
              ...(connectionId ? { connectionId } : {}),
              ...(label ? { label } : {}),
            };
            const pending =
              body.action === "take"
                ? control.take(viewerId, extra)
                : control.request(viewerId, extra);
            // Both operations assign or queue the holder synchronously, then take may wait for input.
            const generation = control.generation;
            await pending;
            if (connectionId !== undefined)
              return json({
                ...target.controlState(),
                canControl: control.canControl(viewerId, connectionId, generation),
              });
          }
          return json(target.controlState());
        },
      },
      {
        method: "GET",
        path: COMPUTER.settings,
        handle: async () => json(serviceFor(DEFAULT_COMPUTER_DESKTOP_ID).settings()),
      },
      {
        method: "PUT",
        path: COMPUTER.settings,
        handle: async (request) => {
          const computer = serviceFor(DEFAULT_COMPUTER_DESKTOP_ID);
          const input = await readJson<Record<string, unknown>>(request);
          const before = new Set(computer.settings().separateLoginBots);
          const saved = computer.updateSettings(input);
          const after = new Set(saved.separateLoginBots);
          // Logins are chosen when Chrome starts, so a running Bot 电脑 starts again now.
          for (const botId of before.symmetricDifference(after)) {
            void relaunchDesktop(botComputerDesktopId(botId)).catch((error: unknown) =>
              runtime?.log.warn("Agent 电脑 did not restart after its login setting changed", {
                botId,
                error: String(error),
              }),
            );
          }
          return json(saved);
        },
      },
      {
        method: "GET",
        path: COMPUTER.activity,
        handle: async (_request, { url }) =>
          json({ items: serviceFor(desktopIdOf(url)).activityList() }),
      },
      {
        method: "GET",
        path: COMPUTER.clipboard,
        handle: async (_request, { url }) =>
          json({ text: await serviceFor(desktopIdOf(url)).viewerGetClipboard(viewerOf(url)) }),
      },
      {
        method: "PUT",
        path: COMPUTER.clipboard,
        handle: async (request, { url }) => {
          const body = await readJson<Record<string, unknown>>(request);
          if (typeof body.text !== "string")
            throw new PacHttpError(400, "invalid_argument", "text is required.");
          await serviceFor(desktopIdOf(url, body)).viewerSetClipboard(
            viewerOf(url, body),
            body.text,
          );
          return json({ ok: true });
        },
      },
    ],
  };
}

function activityWindow({ title, wmClass }: DesktopWindowInfo): PacActivityWindow {
  const app = wmClass?.split(".").at(-1) ?? "";
  return /chrom(?:e|ium)|^AgentComputerBrowser$/i.test(app)
    ? { title, app: "Chrome", chrome: true }
    : { title, app };
}

function describeActions(actions: InputAction[]): string {
  const parts = actions.slice(0, 4).map((action) => {
    switch (action?.type) {
      case "click":
        return `点击 (${Math.round(action.x)}, ${Math.round(action.y)})`;
      case "type":
        return typeof action.text === "string"
          ? `输入 ${[...action.text].length} 个字符`
          : "输入文本";
      case "key":
        return "按键";
      case "scroll":
        return ["up", "down", "left", "right"].includes(action.direction)
          ? `滚动 ${action.direction}`
          : "滚动";
      case "drag":
        return "拖动";
      case "move":
      case "mouse_down":
      case "mouse_up":
      case "wait":
        return action.type;
      default:
        return "桌面操作";
    }
  });
  return actions.length > 4 ? `${parts.join("，")} 等 ${actions.length} 步` : parts.join("，");
}

export const computerModule = createComputerModule();
