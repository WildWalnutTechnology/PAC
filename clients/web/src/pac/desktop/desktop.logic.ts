import { isRemoteApp } from "../community";
import { appName, appNameAliases, appWindowTitle } from "../appNames";
import type { OrchestrationV2ShellThreadStatus } from "@t3tools/contracts";
import type { DesktopAppearance, DesktopSortCriterion } from "./appearance.logic";
/**
 * 桌面 without React: which icons the desktop shows, the tab strip built from the open windows,
 * how desktop events change the state, and the widgets' numbers. ARCHITECTURE 06 · 6.4, 6.10.
 */
import {
  APP_TICKET_QUERY,
  DEFAULT_DESKTOP_SPACE_ID,
  PAC_CREATE_APP_ID,
  PAC_DEV_BROWSER_APP,
  appDisplayTitle,
  appTitleAliases,
  canonicalDesktopAppId,
  hasAppUpdate,
  isAppSubdomainUrl,
  isLoopbackHostname,
} from "@t3tools/pac-contracts";
import type {
  AppInstallRequest,
  AppOpenResponse,
  AppState,
  CatalogApp,
  ComputerActivity,
  ComputerControlState,
  DesktopEvent,
  DesktopIcon,
  DesktopSpace,
  DesktopState,
  DesktopWindow,
  InstalledApp,
  SpaceAgentState,
  PacSystemInfo,
} from "@t3tools/pac-contracts";

export type SpaceTaskStatus =
  | SpaceAgentState["status"]
  | "completed"
  | "failed"
  | "interrupted"
  | "cancelled"
  | "idle";

export function spaceTaskStatus(
  agent: SpaceAgentState["status"] | undefined,
  thread: OrchestrationV2ShellThreadStatus | undefined,
  request: { readonly blocking?: boolean | undefined } | null | undefined,
): SpaceTaskStatus {
  if (agent === "takeover") return agent;
  if (agent && request && request.blocking !== false) return "waiting-input";
  if (agent) return agent;
  // ACO releases the desktop at turn end. A bound thread can still report its result.
  switch (thread) {
    case "completed":
    case "failed":
    case "interrupted":
    case "cancelled":
      return thread;
    default:
      return "idle";
  }
}

export function countSpaceTasks(states: readonly SpaceTaskStatus[]) {
  let running = 0;
  let waiting = 0;
  let takeover = 0;
  for (const state of states) {
    if (state === "running") running++;
    if (state === "waiting-input") waiting++;
    if (state === "takeover") takeover++;
  }
  return { running, waiting, takeover, total: running + waiting + takeover };
}

/** Apps the desktop knows without a container. `pac.files` opens the Files page, not a window. */
export const PAC_APP_IDS = {
  files: "pac.files",
  computer: "pac.computer",
  browser: "pac.browser",
  devBrowser: PAC_DEV_BROWSER_APP,
  terminal: "pac.terminal",
  appCenter: "pac.app-center",
  network: "pac.network",
  memory: "pac.memory",
  mail: "pac.mail",
  system: "pac.system",
  activity: "pac.activity",
} as const;

export const CREATE_APP_ICON_ID = PAC_CREATE_APP_ID;

export type DesktopEntryKind =
  | "files"
  | "computer"
  | "browser"
  | "dev-browser"
  | "terminal"
  | "app-center"
  | "create-app"
  | "network"
  | "memory"
  | "mail"
  | "system"
  | "activity"
  | "app";

export interface DesktopEntry {
  /** The icon's id: the app id, or CREATE_APP_ICON_ID. */
  readonly id: string;
  readonly kind: DesktopEntryKind;
  /** Display name for installed apps; null for built-ins, whose label the UI translates. */
  readonly title: string | null;
  readonly aliases?: readonly string[];
  readonly icon?: string;
  readonly state?: AppState;
}

/** Older ACOs and offline snapshots can still supply the previous product names. */
export function withAppDisplayTitle<T extends Pick<InstalledApp, "id" | "title">>(app: T): T {
  const title = appWindowTitle(app.id, appDisplayTitle(app.id, app.title));
  return title === app.title ? app : { ...app, title };
}

/** Older ACOs list both network apps. Prefer the current app's metadata when present. */
export function desktopApps(apps: readonly InstalledApp[]): InstalledApp[] {
  const result = new Map<string, InstalledApp>();
  for (const app of apps) {
    const id = canonicalDesktopAppId(app.id);
    if (isRemoteApp(id)) continue;
    if (id === app.id) result.set(id, withAppDisplayTitle(app));
    else if (!result.has(id)) result.set(id, withAppDisplayTitle({ ...app, id, icon: "network" }));
  }
  return [...result.values()];
}

export function matchesAppTitle(
  id: string,
  title: string,
  query: string,
  aliases: readonly string[] = [],
) {
  const needle = query.trim().toLocaleLowerCase();
  return (
    title.toLocaleLowerCase().includes(needle) ||
    [...appTitleAliases(id), ...appNameAliases(id), ...aliases].some((alias) =>
      alias.toLocaleLowerCase().includes(needle),
    )
  );
}

/** PAC's own office apps. The desktop shows them by default, right after 文件. */
export const DEFAULT_DESKTOP_APP_IDS = [
  "pac.paper",
  "pac.docs",
  "pac.sheets",
  "pac.slides",
] as const;

export function compareDesktopEntries(
  a: DesktopEntry,
  b: DesktopEntry,
  criterion: DesktopSortCriterion,
  titleOf: (entry: DesktopEntry) => string,
  locale: string,
): number {
  if (criterion === "kind" && (a.kind === "app") !== (b.kind === "app"))
    return a.kind === "app" ? 1 : -1;
  return titleOf(a).localeCompare(titleOf(b), locale, { numeric: true });
}

export function middleEllipsisName(name: string, maxChars = 24): string {
  if (name.length <= maxChars) return name;
  const dot = name.lastIndexOf(".");
  const hasExt = dot > 0 && name.length - dot <= 8;
  const tailLen = hasExt ? Math.min(maxChars - 6, Math.max(6, name.length - dot + 3)) : 7;
  const headLen = Math.max(6, maxChars - tailLen - 1);
  if (headLen + tailLen + 1 >= name.length) return name;
  return `${name.slice(0, headLen)}…${name.slice(name.length - tailLen)}`;
}

const BUILTIN_KINDS: Readonly<Record<string, DesktopEntryKind>> = {
  [PAC_APP_IDS.files]: "files",
  [PAC_APP_IDS.computer]: "computer",
  [PAC_APP_IDS.browser]: "browser",
  [PAC_APP_IDS.devBrowser]: "dev-browser",
  [PAC_APP_IDS.terminal]: "terminal",
  [PAC_APP_IDS.appCenter]: "app-center",
  [PAC_APP_IDS.network]: "network",
  [PAC_APP_IDS.memory]: "memory",
  [PAC_APP_IDS.mail]: "mail",
  [PAC_APP_IDS.system]: "system",
  [PAC_APP_IDS.activity]: "activity",
  [CREATE_APP_ICON_ID]: "create-app",
};

export const entryKindOf = (appId: string): DesktopEntryKind =>
  BUILTIN_KINDS[canonicalDesktopAppId(appId)] ?? "app";

/**
 * Built-in capabilities accessed through the PAC interface rather than as standalone apps:
 * - `pac.settings`: opened from the account menu.
 * - `pac.everything`: integrated search view inside Files (under Recent).
 */
export const EMBEDDED_CAPABILITY_APP_IDS: ReadonlySet<string> = new Set([
  "pac.settings",
  "pac.everything",
]);

export const isEmbeddedCapabilityApp = (appId: string): boolean =>
  EMBEDDED_CAPABILITY_APP_IDS.has(appId);

/** First-party editors that can request a download or print. */
export const EDITOR_APP_IDS: ReadonlySet<string> = new Set([
  "pac.board",
  "pac.docs",
  "pac.sheets",
  "pac.slides",
  "pac.paper",
]);

export const isEverythingAppId = (appId: string): boolean => appId === "pac.everything";

/**
 * A container app with a window: installed and with a `ui` section (tool-only apps have none). A link
 * app counts too: its icon opens the service's address in the browser.
 */
export function hasDesktopWindow(app: InstalledApp): boolean {
  if (app.state === "not-installed" || app.state === "installing" || app.retryableInstall)
    return false;
  if (app.id === CREATE_APP_ICON_ID || isEmbeddedCapabilityApp(app.id)) return false;
  if (app.kind === "link") return true;
  if (app.kind !== "docker") return false;
  return app.manifest === undefined || app.manifest.ui !== undefined;
}

const LEADING_BUILTINS = [PAC_APP_IDS.files] as const;
// With 文件 and the four office apps, the first three fill the desktop's first row of eight.
const TRAILING_BUILTINS = [
  PAC_APP_IDS.browser,
  PAC_APP_IDS.devBrowser,
  PAC_APP_IDS.computer,
  PAC_APP_IDS.appCenter,
  PAC_APP_IDS.terminal,
  PAC_APP_IDS.memory,
  PAC_APP_IDS.mail,
  CREATE_APP_ICON_ID,
  PAC_APP_IDS.network,
  PAC_APP_IDS.activity,
] as const;
// Only show these system apps when the connected ACO advertises them.
const LISTED_BUILTINS: ReadonlySet<string> = new Set([
  PAC_APP_IDS.devBrowser,
  PAC_APP_IDS.activity,
  PAC_APP_IDS.mail,
]);

export function homeShortcuts(
  entries: readonly DesktopEntry[],
  appearance: DesktopAppearance,
): DesktopEntry[] {
  const available = new Map(entries.map((entry) => [entry.id, entry]));
  // Old shortcuts can influence the order, never which installed apps appear.
  const order = new Set<string>([
    ...LEADING_BUILTINS,
    ...DEFAULT_DESKTOP_APP_IDS,
    ...TRAILING_BUILTINS,
    ...appearance.addedShortcuts,
    ...entries.map((entry) => entry.id),
  ]);
  return Array.from(order).flatMap((id) => {
    const entry = available.get(id);
    return entry ? [entry] : [];
  });
}

/**
 * The icons to draw, in the desktop's saved order. Only icons that open something: the built-ins
 * above and installed apps with a window. Anything else the runtime lists (设置, apps that were
 * uninstalled, ids this App does not know) is left out.
 */
export function buildDesktopIcons(input: {
  readonly icons: ReadonlyArray<DesktopIcon> | undefined;
  readonly apps: ReadonlyArray<InstalledApp> | undefined;
}): DesktopEntry[] {
  const apps = new Map((input.apps ?? []).filter(hasDesktopWindow).map((app) => [app.id, app]));
  const out: DesktopEntry[] = [];
  const seen = new Set<string>();
  const push = (appId: string) => {
    const id = canonicalDesktopAppId(appId);
    if (isRemoteApp(id) || seen.has(id) || id === PAC_APP_IDS.system) return;
    if (LISTED_BUILTINS.has(id) && !input.apps?.some((app) => app.id === id)) return;
    const kind = entryKindOf(id);
    if (kind !== "app") {
      seen.add(id);
      out.push({ id, kind, title: null });
      return;
    }
    const app = apps.get(id);
    if (!app) return;
    seen.add(id);
    out.push({
      id,
      kind,
      title: appName(app.id, app.title),
      state: app.state,
      ...(app.manifest?.ui?.aliases?.length ? { aliases: app.manifest.ui.aliases } : {}),
      ...(app.icon === undefined ? {} : { icon: app.icon }),
    });
  };
  const saved = [...(input.icons ?? [])].toSorted((a, b) => a.order - b.order);
  if (saved.length === 0) LEADING_BUILTINS.forEach(push);
  for (const icon of saved) push(icon.appId);
  LEADING_BUILTINS.forEach(push);
  for (const id of apps.keys()) push(id);
  TRAILING_BUILTINS.forEach(push);
  return out;
}

export const DESKTOP_TAB = "desktop";

export interface DesktopTab {
  readonly id: string;
  readonly appId: string;
  readonly kind: DesktopEntryKind;
  readonly title: string;
  readonly target?: string;
  readonly spaceId?: string;
  readonly openedBy?: "user" | "agent";
  /** Kept only on this device: the runtime did not accept the window (an older runtime). */
  readonly local: boolean;
}

export function sameDesktopWindow(
  candidate: DesktopWindow,
  window: Pick<DesktopWindow, "appId" | "spaceId" | "target">,
) {
  return (
    canonicalDesktopAppId(candidate.appId) === canonicalDesktopAppId(window.appId) &&
    (candidate.target ?? "") === (window.target ?? "") &&
    (candidate.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === (window.spaceId ?? DEFAULT_DESKTOP_SPACE_ID)
  );
}

/** One tab per open window, oldest first; local windows after the shared ones. */
export function buildDesktopTabs(
  windows: ReadonlyArray<DesktopWindow>,
  localWindows: ReadonlyArray<DesktopWindow> = [],
): DesktopTab[] {
  const tabs: DesktopTab[] = [];
  const seen = new Set<string>();
  function add(window: DesktopWindow, local: boolean) {
    const appId = canonicalDesktopAppId(window.appId);
    if (isRemoteApp(appId) || appId === PAC_APP_IDS.appCenter || isEmbeddedCapabilityApp(appId)) return;
    const key = `${window.spaceId ?? DEFAULT_DESKTOP_SPACE_ID}\u0000${appId}\u0000${window.target ?? ""}`;
    if ((local || appId === PAC_APP_IDS.network) && seen.has(key)) return;
    seen.add(key);
    tabs.push({
      id: window.windowId,
      appId,
      kind: entryKindOf(appId),
      title: window.target
        ? window.title
        : appWindowTitle(appId, appDisplayTitle(appId, window.title)),
      local,
      ...(window.openedBy === undefined ? {} : { openedBy: window.openedBy }),
      ...(window.target === undefined ? {} : { target: window.target }),
      ...(window.spaceId === undefined ? {} : { spaceId: window.spaceId }),
    });
  }
  for (const window of windows) add(window, false);
  for (const window of localWindows) add(window, true);
  return tabs;
}

/** The active tab while it is still open; otherwise the desktop itself. */
export function resolveActiveTab(active: string, tabs: ReadonlyArray<DesktopTab>): string {
  return active === DESKTOP_TAB || tabs.some((tab) => tab.id === active) ? active : DESKTOP_TAB;
}

/**
 * An app that keeps one window (manifest `ui.singleWindow`): opening another target switches that
 * window in place, and its page follows without reloading.
 */
export function isSingleWindowApp(
  apps: ReadonlyArray<InstalledApp> | undefined,
  appId: string,
): boolean {
  return apps?.find((app) => app.id === appId)?.manifest?.ui?.singleWindow === true;
}

/**
 * What a window's content is mounted under. By app and target, not window id, so the window shown
 * at once on click becomes the runtime's window without remounting; a single-window app's window
 * keeps its key when it switches targets, so its page stays loaded.
 */
export function windowMountKey(
  tab: Pick<DesktopTab, "appId" | "target" | "spaceId">,
  tabs: ReadonlyArray<Pick<DesktopTab, "appId" | "target" | "spaceId">>,
  apps: ReadonlyArray<InstalledApp> | undefined,
): string {
  const prefix =
    tab.spaceId && tab.spaceId !== DEFAULT_DESKTOP_SPACE_ID ? `${tab.spaceId}\u0000` : "";
  if (
    isSingleWindowApp(apps, tab.appId) &&
    tabs.find((other) => other.appId === tab.appId && other.spaceId === tab.spaceId) === tab
  )
    return `${prefix}${tab.appId}\u0000\u0001`;
  return `${prefix}${tab.appId}\u0000${tab.target ?? ""}`;
}

/** The window an `open` of `appId` (and `target`) lands in, when one is already open. */
export function findWindow(
  tabs: ReadonlyArray<DesktopTab>,
  appId: string,
  target?: string,
): DesktopTab | undefined {
  const id = canonicalDesktopAppId(appId);
  return tabs.find((tab) => tab.appId === id && (tab.target ?? null) === (target ?? null));
}

export interface DesktopEventResult {
  readonly state: DesktopState;
}

function sortSpaces(spaces: ReadonlyArray<DesktopSpace>): DesktopSpace[] {
  return [...spaces].toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || a.number - b.number);
}

/** Folds one event from `/pac/desktop/events` into the last known state. */
export function applyDesktopEvent(
  state: DesktopState | undefined,
  event: DesktopEvent,
): DesktopEventResult | null {
  if (event.type === "state") return { state: event.state };
  if (state === undefined) return null;
  if (event.type === "window-opened") {
    const previous = state.windows.find((window) => window.windowId === event.window.windowId);
    // The HTTP response and the event stream can deliver different opens in reverse order.
    if (previous && previous.openedAt > event.window.openedAt) return { state };
    const windows = previous
      ? state.windows.map((window) =>
          window.windowId === event.window.windowId ? event.window : window,
        )
      : [...state.windows, event.window];
    // A window notification, including a legacy activate hint, cannot take focus.
    return { state: { ...state, windows } };
  }
  if (event.type === "window-closed") {
    return {
      state: { ...state, windows: state.windows.filter((w) => w.windowId !== event.windowId) },
    };
  }
  if (event.type === "space-upserted") {
    const existing = state.spaces ?? [];
    const found = existing.some((space) => space.spaceId === event.space.spaceId);
    const nextSpaces = found
      ? existing.map((space) => (space.spaceId === event.space.spaceId ? event.space : space))
      : [...existing, event.space];
    return {
      state: { ...state, spaces: sortSpaces(nextSpaces) },
    };
  }
  if (event.type === "space-removed") {
    return {
      state: {
        ...state,
        spaces: (state.spaces ?? []).filter((space) => space.spaceId !== event.spaceId),
        activeSpaceId: event.activeSpaceId,
      },
    };
  }
  if (event.type === "space-agent") {
    const nextSpaces = (state.spaces ?? []).map((space) => {
      if (space.spaceId !== event.spaceId) return space;
      if (event.agent === null) {
        const { agent: _agent, ...rest } = space;
        return rest;
      }
      return { ...space, agent: event.agent };
    });
    return {
      state: { ...state, spaces: nextSpaces },
    };
  }
  if (event.type === "space-active") {
    return {
      state: { ...state, activeSpaceId: event.spaceId },
    };
  }
  return { state };
}

/** Narrows an SSE payload to a DesktopEvent, or null for anything else. */
export function parseDesktopEvent(data: unknown): DesktopEvent | null {
  if (typeof data !== "object" || data === null) return null;
  const event = data as {
    type?: unknown;
    state?: unknown;
    window?: unknown;
    windowId?: unknown;
    space?: unknown;
    spaceId?: unknown;
    activeSpaceId?: unknown;
    agent?: unknown;
  };
  if (event.type === "state" && typeof event.state === "object" && event.state !== null)
    return data as DesktopEvent;
  if (event.type === "window-opened" && typeof event.window === "object" && event.window !== null)
    return data as DesktopEvent;
  if (event.type === "window-closed" && typeof event.windowId === "string")
    return data as DesktopEvent;
  if (event.type === "space-upserted" && typeof event.space === "object" && event.space !== null)
    return data as DesktopEvent;
  if (
    event.type === "space-removed" &&
    typeof event.spaceId === "string" &&
    typeof event.activeSpaceId === "string"
  )
    return data as DesktopEvent;
  if (
    event.type === "space-agent" &&
    typeof event.spaceId === "string" &&
    (event.agent === null || (typeof event.agent === "object" && event.agent !== null))
  )
    return data as DesktopEvent;
  if (event.type === "space-active" && typeof event.spaceId === "string")
    return data as DesktopEvent;
  return null;
}

export interface ClockParts {
  /** "2026-11-16" */
  readonly date: string;
  /** Short weekday in the UI language, "周一" / "Mon". */
  readonly weekday: string;
  /** "14:32" */
  readonly time: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

export function clockParts(now: Date, locale: string): ClockParts {
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    weekday: new Intl.DateTimeFormat(locale, { weekday: "short" }).format(now),
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
  };
}

export interface SystemMeter {
  readonly key: "cpu" | "memory" | "disk";
  /** Whole percent, 0–100. */
  readonly percent: number;
}

const clampPercent = (value: number) =>
  Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 0;

/** 工作电脑 widget rows; disk is left out where the runtime cannot read it. */
export function systemMeters(info: PacSystemInfo): SystemMeter[] {
  return [
    { key: "cpu", percent: clampPercent(info.cpu.percent) },
    { key: "memory", percent: clampPercent(info.memory.percent) },
    ...(info.disk ? [{ key: "disk" as const, percent: clampPercent(info.disk.percent) }] : []),
  ];
}

export type ConnectionTone = "online" | "connecting" | "offline";

export interface ConnectionReadout {
  readonly tone: ConnectionTone;
  /** Route details, only when connected and known. */
  readonly path: "direct" | "relay" | null;
  readonly relayRegion: string | null;
  readonly latencyMs: number | null;
  /** The computer's private network name, when the App bridge reports it. */
  readonly tailnetHost?: string | null;
  readonly traffic?: { readonly down: number; readonly up: number } | null;
}

/**
 * The top-right readout ("已连接 直连 · 18 ms"). Route and latency come from pac-node through the
 * App bridge; without the bridge (a browser) only the status shows. Bandwidth is never guessed.
 */
export function connectionReadout(
  status: ConnectionTone,
  route: {
    readonly path: string;
    readonly relayRegion: string | null;
    readonly latencyMs: number | null;
    readonly tailnetHost?: string | null;
  } | null,
): ConnectionReadout {
  if (status !== "online" || route === null) {
    return { tone: status, path: null, relayRegion: null, latencyMs: null };
  }
  // Older clients report a relayed connection as "gateway".
  const path = route.path === "gateway" ? "relay" : route.path;
  const known = path === "direct" || path === "relay" ? path : null;
  return {
    tone: status,
    path: known,
    relayRegion: known === "relay" ? route.relayRegion : null,
    latencyMs:
      known !== null && route.latencyMs !== null && Number.isFinite(route.latencyMs)
        ? Math.round(route.latencyMs)
        : null,
    ...(typeof route.tailnetHost === "string" && route.tailnetHost !== ""
      ? { tailnetHost: route.tailnetHost }
      : {}),
  };
}

export type AppWindowPhase =
  | { readonly kind: "offline" }
  | { readonly kind: "starting" }
  | { readonly kind: "ready" }
  | { readonly kind: "error"; readonly message: string };

/** What an app window shows for the app's state; offline wins over everything. */
export function appWindowPhase(
  connected: boolean,
  app: { readonly state: AppState; readonly error?: string } | null,
  openError: string | null,
): AppWindowPhase {
  if (!connected) return { kind: "offline" };
  if (openError !== null) return { kind: "error", message: openError };
  if (app === null) return { kind: "starting" };
  if (app.state === "running") return { kind: "ready" };
  if (app.state === "error") return { kind: "error", message: app.error ?? "" };
  return { kind: "starting" };
}

function parseUrl(raw: string, base?: string): URL | null {
  try {
    return base ? new URL(raw, base) : new URL(raw);
  } catch {
    return null;
  }
}

function canReachAppSubdomain(
  baseUrl: string | null | undefined,
  pathUrl: string | undefined,
  fallbackOrigin?: string,
): boolean {
  const candidate = baseUrl === "" ? fallbackOrigin : (baseUrl ?? pathUrl);
  if (!candidate) return true;
  const parsed = parseUrl(candidate, fallbackOrigin);
  return parsed !== null && isLoopbackHostname(parsed.hostname);
}

/**
 * WebKit (Safari, and every browser on iOS) does not resolve `*.localhost` to loopback; Chromium,
 * Electron and Firefox do. Without it the per-app origin would not load.
 */
export function resolvesLocalhostSubdomains(userAgent: string): boolean {
  if (/iPhone|iPad|iPod/.test(userAgent)) return false;
  const safari =
    /Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\/|Firefox\//.test(userAgent);
  return !safari;
}

/**
 * Picks the isolated app origin (`http://<slug>.<scope>.localhost:<port>/...`) whenever the computer
 * is reached over loopback and the browser resolves `*.localhost`, so apps never share browser
 * storage; falls back to `pathUrl` otherwise.
 */
export function selectAppFrameUrl(
  response: Partial<Pick<AppOpenResponse, "url" | "pathUrl" | "external">>,
  baseUrl?: string | null,
  fallbackOrigin?: string,
  options: { readonly subdomains?: boolean } = {},
): string {
  if (response.external) return response.url || response.pathUrl || "";
  const address =
    response.url &&
    (!isAppSubdomainUrl(response.url) ||
      !response.pathUrl ||
      (options.subdomains !== false &&
        canReachAppSubdomain(baseUrl, response.pathUrl, fallbackOrigin)))
      ? response.url
      : response.pathUrl || "";

  return address;
}

export function hasAppTicket(url: string): boolean {
  const parsed = parseUrl(url);
  return parsed !== null && parsed.searchParams.has(APP_TICKET_QUERY);
}

export type CatalogAction = "get" | "installing" | "update" | "open";

/** The button on a catalog row: 获取, 更新 (a newer version than installed) or 打开. */
export function catalogAction(
  entry: CatalogApp,
  installed: InstalledApp | undefined,
): CatalogAction {
  if (installed?.state === "installing") return "installing";
  if (!entry.installed && installed === undefined) return "get";
  const version = installed?.version ?? entry.installedVersion;
  if (version !== undefined && hasAppUpdate(version, entry.version)) return "update";
  return "open";
}

export interface CustomAppForm {
  readonly name: string;
  readonly source: "dir" | "image" | "compose";
  readonly dir?: string;
  readonly replace?: boolean;
  readonly image: string;
  readonly compose: string;
  readonly service: string;
  readonly port: string;
  readonly memoryMb: string;
  readonly network: "none" | "egress";
  readonly mcpEndpoint?: string;
  readonly description?: string;
}

export const EMPTY_CUSTOM_APP: CustomAppForm = {
  name: "",
  source: "image",
  dir: "",
  replace: false,
  image: "",
  compose: "",
  service: "",
  port: "",
  memoryMb: "",
  network: "egress",
  mcpEndpoint: "",
  description: "",
};

export type CustomAppProblem =
  | "name"
  | "dir"
  | "image"
  | "compose"
  | "service"
  | "port"
  | "memory"
  | "mcpEndpoint";

/** Checks the 创建应用 form; either the problems to point at or the request to send. */
export function customAppRequest(form: CustomAppForm):
  | { readonly ok: true; readonly request: AppInstallRequest }
  | {
      readonly ok: false;
      readonly problems: ReadonlyArray<CustomAppProblem>;
    } {
  if (form.source === "dir") {
    const dir = (form.dir ?? "").trim();
    if (dir.length === 0) return { ok: false, problems: ["dir"] };
    return {
      ok: true,
      request: {
        dir,
        ...(form.replace ? { replace: true } : {}),
      },
    };
  }
  const problems: CustomAppProblem[] = [];
  const name = form.name.trim();
  if (name.length === 0) problems.push("name");
  const image = form.image.trim();
  if (form.source === "image" && !/^[a-z0-9][\w./:@-]*$/i.test(image)) problems.push("image");
  if (form.source === "compose") {
    if (form.compose.trim().length === 0) problems.push("compose");
    if (form.service.trim().length === 0) problems.push("service");
  }
  const port = Number(form.port.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("port");
  const memoryText = form.memoryMb.trim();
  const memory = memoryText === "" ? null : Number(memoryText);
  if (memory !== null && (!Number.isInteger(memory) || memory < 64)) problems.push("memory");
  const mcpEndpoint = (form.mcpEndpoint ?? "").trim();
  if (mcpEndpoint.length > 0 && !mcpEndpoint.startsWith("/")) problems.push("mcpEndpoint");
  if (problems.length > 0) return { ok: false, problems };
  const description = (form.description ?? "").trim();
  return {
    ok: true,
    request: {
      custom: {
        name,
        ...(form.source === "image"
          ? { image }
          : { compose: form.compose, service: form.service.trim() }),
        port,
        ...(memory === null ? {} : { memoryMb: memory }),
        network: form.network,
        ...(description ? { description } : {}),
        ...(mcpEndpoint ? { mcp: { endpoint: mcpEndpoint } } : {}),
      },
    },
  };
}

export type ComputerControlView =
  /** This viewer holds control: input goes through. */
  | { readonly kind: "you" }
  /** Another viewer holds it. */
  | { readonly kind: "other"; readonly label: string | null; readonly waiting: boolean }
  /** Nobody holds it; the agent may act. `step` counts its actions in the current run. */
  | { readonly kind: "agent"; readonly working: boolean; readonly step: number };

/** How long after its last action the agent still counts as "working". */
const AGENT_WORKING_MS = 30_000;

/**
 * The control bar's state (07 · 7.6, 7.8). The step is the number of consecutive latest actions
 * of the same thread, the closest the activity list has to "this run".
 */
export function computerControlView(input: {
  readonly control: ComputerControlState | null;
  readonly viewerId: string;
  readonly activity: ReadonlyArray<ComputerActivity>;
  readonly now: number;
}): ComputerControlView {
  const { control, viewerId } = input;
  if (control?.controller === viewerId && control.canControl) return { kind: "you" };
  if (control?.controller) {
    return {
      kind: "other",
      label: control.controllerLabel ?? null,
      waiting: control.waiting.includes(viewerId),
    };
  }
  const latest = input.activity.at(-1);
  if (latest === undefined) return { kind: "agent", working: false, step: 0 };
  let step = 0;
  for (let index = input.activity.length - 1; index >= 0; index--) {
    if (input.activity[index]!.threadId !== latest.threadId) break;
    step++;
  }
  const at = Date.parse(latest.at);
  const working = Number.isFinite(at) && input.now - at < AGENT_WORKING_MS;
  return { kind: "agent", working, step };
}

/** Appends live activity to the loaded list without duplicates, newest last, at most `limit`. */
export function mergeActivity(
  current: ReadonlyArray<ComputerActivity>,
  incoming: ReadonlyArray<ComputerActivity>,
  limit = 200,
): ComputerActivity[] {
  const seen = new Set(current.map((item) => item.id));
  const merged = [...current, ...incoming.filter((item) => !seen.has(item.id))];
  return merged.toSorted((a, b) => a.at.localeCompare(b.at)).slice(-limit);
}

/** "1920x1080" → "1920×1080". */
export const resolutionLabel = (screen: { readonly width: number; readonly height: number }) =>
  `${screen.width}×${screen.height}`;

/**
 * "<platform> · <client>" for the controller pill, from a viewer's user agent. `null` when the
 * platform is unrecognised — callers omit the label rather than show something meaningless.
 */
export function viewerDeviceLabel(userAgent: string): string | null {
  const ua = userAgent;
  let platform: string | null = null;
  if (/iPad/.test(ua)) platform = "iPad";
  else if (/iPhone/.test(ua)) platform = "iPhone";
  else if (/Android/.test(ua)) platform = "Android";
  else if (/Macintosh|Mac OS X/.test(ua)) platform = "Mac";
  else if (/Windows/.test(ua)) platform = "Windows";
  else if (/Linux|X11|CrOS/.test(ua)) platform = "Linux";
  if (platform === null) return null;

  let client: string | null = null;
  if (/Electron\//.test(ua)) client = "PAC";
  else if (/Edg\//.test(ua)) client = "Edge";
  else if (/Firefox\/|FxiOS/.test(ua)) client = "Firefox";
  else if (/Chrome\/|CriOS/.test(ua)) client = "Chrome";
  else if (/Safari\//.test(ua)) client = "Safari";

  return client === null ? platform : `${platform} · ${client}`;
}
