/**
 * The remote screen of a device in a window of its own (remote-control-v2 §4.3), one per action.
 * It loads the App's page at `/pac/remote/<slug>`, with the same preload as the main window, so
 * its IPC is trusted like the main window's (`isPacRemoteWindowSender`).
 */
import {
  PAC_SCREEN_MAX_TABS,
  isPacRemoteWindowAction,
  isScreenTargetId,
  remoteActionUsesScreen,
  type PacRemoteWindowAction,
  type PacScreenTab,
  type PacScreenStartupStage,
} from "@t3tools/pac-contracts";
import type * as Electron from "electron";

import { PAC_REMOTE_WINDOW_ARG, PAC_SCREEN_GLOBAL_ARG } from "./product.ts";
import { PAC_REMOTE_SCREEN_SELECT_TAB_CHANNEL } from "./ipcChannels.ts";
import { remoteCompactWindow } from "./remoteCompact.ts";
import { onPacClientLockChange, pacClientLocked } from "./clientLockState.ts";
import {
  clearPacRemoteKeyboardCapture,
  isPacRemoteKeyboardCaptured,
} from "./remoteKeyboardCapture.ts";

export interface PacRemoteWindowInput {
  readonly environmentId: string;
  readonly slug: string;
  readonly name: string;
  readonly deviceId?: string;
  readonly action?: PacRemoteWindowAction;
  readonly prepareScreen?: boolean;
  readonly clickedAt?: number;
}

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;

export function parseRemoteWindowInput(input: unknown): PacRemoteWindowInput {
  const value = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const { environmentId, slug, name, deviceId, action } = value;
  if (typeof slug !== "string" || !SLUG.test(slug)) throw new Error("Unknown device.");
  if (deviceId !== undefined && !isScreenTargetId(deviceId)) throw new Error("Unknown device.");
  if (action !== undefined && !isPacRemoteWindowAction(action)) {
    throw new Error("Unknown remote action.");
  }
  if (action !== undefined && action !== "control" && deviceId === undefined) {
    throw new Error("Unknown device.");
  }
  if (
    typeof environmentId !== "string" ||
    environmentId.length === 0 ||
    environmentId.length > 256 ||
    CONTROL.test(environmentId)
  ) {
    throw new Error("Unknown environment.");
  }
  const title = typeof name === "string" && !CONTROL.test(name) ? name.trim().slice(0, 200) : "";
  return {
    environmentId,
    slug,
    name: title || slug,
    ...(deviceId === undefined ? {} : { deviceId }),
    ...(action === undefined ? {} : { action }),
    ...(remoteActionUsesScreen(action) && value.prepareScreen === true
      ? { prepareScreen: true }
      : {}),
    ...(typeof value.clickedAt === "number" && Number.isFinite(value.clickedAt)
      ? { clickedAt: value.clickedAt }
      : {}),
  };
}

/** The page of the remote screen, on the App's own origin. */
export function remoteWindowUrl(
  applicationUrl: string,
  input: PacRemoteWindowInput,
  screenOpen: string | null = null,
): string {
  const url = new URL(applicationUrl);
  const search = new URLSearchParams({ environmentId: input.environmentId, name: input.name });
  if (input.deviceId) search.set("screenTarget", input.deviceId);
  if (input.action) search.set("remoteAction", input.action);
  if (screenOpen) search.set("screenOpen", screenOpen);
  // The Electron renderer reads both the route and its search parameters from the hash.
  url.hash = `/pac/remote/${encodeURIComponent(input.slug)}?${search}`;
  return url.toString();
}

/** Custom-scheme URLs have an opaque origin in Node, so scheme and host are compared instead. */
export function isAppPage(applicationUrl: string, url: string): boolean {
  try {
    const app = new URL(applicationUrl);
    const target = new URL(url);
    return app.host !== "" && target.protocol === app.protocol && target.host === app.host;
  } catch {
    return false;
  }
}

interface RemoteWindowSender {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}

const remoteContents = new Map<
  number,
  {
    readonly contents: Electron.WebContents;
    readonly control: boolean;
    readonly environmentId: string;
    readonly tabs: Map<string, PacScreenTab> | null;
    readonly suspended: Set<string>;
    readonly compact: ReturnType<typeof remoteCompactWindow> | null;
    readonly filesOnlyDeviceId: string | undefined;
    readonly started: number;
    readonly clickToOpenMs: number | null;
    reported: Set<PacScreenStartupStage> | null;
    reloadCount: number;
  }
>();

/** Whether an IPC call comes from the top frame of a remote screen window. */
export function isPacRemoteWindowSender(event: RemoteWindowSender): boolean {
  const contents = remoteContents.get(event.sender.id)?.contents;
  return (
    contents !== undefined && !contents.isDestroyed() && contents.mainFrame === event.senderFrame
  );
}

/** The native launch action cannot be upgraded by navigating to a different hash route. */
export function isPacRemoteControlSender(event: RemoteWindowSender): boolean {
  const entry = remoteContents.get(event.sender.id);
  return (
    !pacClientLocked() &&
    !!entry?.control &&
    (!entry.tabs ||
      [...entry.tabs.values()].some(
        (tab) => tab.mode === "control" && !entry.suspended.has(tab.deviceId),
      )) &&
    isPacRemoteWindowSender(event)
  );
}

export function setRemoteCompactWindow(event: RemoteWindowSender, opacity: number | null) {
  if (!isPacRemoteWindowSender(event) || (opacity !== null && pacClientLocked())) return false;
  return remoteContents.get(event.sender.id)?.compact?.(opacity) ?? false;
}

/** A launch tab has the same lifetime as any other tab. A view window can never gain control. */
export function setPacSessionTab(
  event: RemoteWindowSender,
  environmentId: string,
  tab: PacScreenTab,
  open: boolean,
): boolean {
  const entry = remoteContents.get(event.sender.id);
  if (
    !entry?.tabs ||
    !isPacRemoteWindowSender(event) ||
    entry.environmentId !== environmentId ||
    !isScreenTargetId(tab.deviceId) ||
    !SLUG.test(tab.slug) ||
    (tab.mode !== "view" && (tab.mode !== "control" || !entry.control)) ||
    (open && pacClientLocked())
  )
    return false;
  const current = entry.tabs.get(tab.deviceId);
  if (current && (current.mode !== tab.mode || current.slug !== tab.slug)) return false;
  if (!open) {
    entry.tabs.delete(tab.deviceId);
    entry.suspended.delete(tab.deviceId);
    return true;
  }
  if (!current && entry.tabs.size >= PAC_SCREEN_MAX_TABS) return false;
  entry.tabs.set(tab.deviceId, tab);
  entry.suspended.delete(tab.deviceId);
  return true;
}

/** Hash navigation alone cannot change the trusted launcher's native file targets. */
export function isPacRemoteDownloadSender(event: RemoteWindowSender, deviceId: string): boolean {
  const entry = remoteContents.get(event.sender.id);
  return (
    !pacClientLocked() &&
    (entry?.filesOnlyDeviceId === deviceId ||
      (entry?.tabs?.get(deviceId)?.mode === "control" && !entry.suspended.has(deviceId))) &&
    isPacRemoteWindowSender(event)
  );
}

/** One clock for the whole open, including renderer bootstrap. Refocusing never starts a new open. */
export function remoteWindowStartup(event: RemoteWindowSender, stage: PacScreenStartupStage) {
  const entry = remoteContents.get(event.sender.id);
  if (!entry?.reported || !isPacRemoteWindowSender(event)) return null;
  const { reported } = entry;
  // The top-level preload runs once per document. A reload before first paint can
  // start a second handshake, but is still part of the user's original wait.
  if (stage === "preload" && reported.has("preload")) {
    if (reported.has("first-frame")) {
      entry.reported = null;
      return null;
    }
    reported.clear();
    entry.reloadCount++;
  }
  if (reported.has(stage) || (stage === "failed" && reported.has("first-frame"))) return null;
  if (stage === "failed" || stage === "input-ready") entry.reported = null;
  else reported.add(stage);
  const elapsedMs = Math.round(performance.now() - entry.started);
  return {
    windowId: event.sender.id,
    // Electron reuses webContents IDs after restart. Keep rotated log fragments together.
    openedAtMs: Math.round(performance.timeOrigin + entry.started),
    ...(entry.reloadCount ? { reloadCount: entry.reloadCount } : {}),
    stage,
    elapsedMs,
    ...(entry.clickToOpenMs === null
      ? {}
      : { clickToOpenMs: entry.clickToOpenMs, sinceClickMs: entry.clickToOpenMs + elapsedMs }),
  };
}

export interface PacRemoteWindowsDeps {
  readonly supportsGlobalAcceleration?: boolean;
  readonly applicationUrl: string;
  readonly createOpenId: () => string;
  readonly preloadPath: string;
  readonly create: (
    options: Electron.BrowserWindowConstructorOptions,
  ) => Promise<Electron.BrowserWindow>;
  readonly openExternal: (url: string) => void;
}

/** The remote window opened after this one, wrapping around; null when there is no other. */
export function nextRemoteContents(contentsId: number): Electron.WebContents | null {
  const open = [...remoteContents.values()].filter(({ contents }) => !contents.isDestroyed());
  const at = open.findIndex(({ contents }) => contents.id === contentsId);
  const next = open[(at + 1) % open.length]?.contents;
  return next && next.id !== contentsId ? next : null;
}

export class PacRemoteWindows {
  readonly #deps: PacRemoteWindowsDeps;
  readonly #windows = new Map<Electron.BrowserWindow, string>();
  readonly #opening = new Map<string, Promise<void>>();

  constructor(deps: PacRemoteWindowsDeps) {
    this.#deps = deps;
  }

  get count(): number {
    return [...this.#windows.keys()].filter((window) => !window.isDestroyed()).length;
  }

  open(input: PacRemoteWindowInput): Promise<string | null> {
    if (pacClientLocked()) return Promise.resolve(null);
    // A view-only or files request must never bring an input-enabled window to the front.
    const key = JSON.stringify([
      input.environmentId,
      input.deviceId,
      input.slug,
      input.action ?? "control",
    ]);
    for (const [existing, launchKey] of this.#windows) {
      if (existing.isDestroyed() || existing.webContents.isDestroyed()) continue;
      const entry = remoteContents.get(existing.webContents.id);
      if (entry?.tabs) {
        const mode = input.action ?? "control";
        const tab = input.deviceId && entry.tabs.get(input.deviceId);
        if (
          !tab ||
          entry.environmentId !== input.environmentId ||
          entry.control !== (mode === "control") ||
          tab.slug !== input.slug ||
          tab.mode !== mode
        )
          continue;
        existing.webContents.send(PAC_REMOTE_SCREEN_SELECT_TAB_CHANNEL, tab);
      } else if (launchKey !== key) continue;
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      existing.webContents.focus?.();
      return Promise.resolve(null);
    }
    const pending = this.#opening.get(key);
    if (pending !== undefined) return pending.then(() => null);
    const screenOpen = input.prepareScreen ? this.#deps.createOpenId() : null;
    const opening = this.#create(key, input, screenOpen).finally(() => this.#opening.delete(key));
    this.#opening.set(key, opening);
    return opening.then(() => screenOpen);
  }

  async #create(
    key: string,
    input: PacRemoteWindowInput,
    screenOpen: string | null,
  ): Promise<void> {
    const started = performance.now();
    // Relate the renderer's event clock to ours once. Discard impossible or stale timestamps.
    const offset =
      input.clickedAt === undefined
        ? -1
        : Math.round(performance.timeOrigin + started - input.clickedAt);
    const clickToOpenMs = offset >= 0 && offset <= 60_000 ? offset : null;
    const window = await this.#deps.create({
      width: 1280,
      height: 820,
      minWidth: 480,
      minHeight: 320,
      show: false,
      title: input.name,
      fullscreenable: true,
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.#deps.preloadPath,
        additionalArguments: [
          PAC_REMOTE_WINDOW_ARG,
          ...(this.#deps.supportsGlobalAcceleration ? [PAC_SCREEN_GLOBAL_ARG] : []),
        ],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const contents = window.webContents;
    if (pacClientLocked()) {
      window.destroy();
      return;
    }
    const contentsId = contents.id;
    this.#windows.set(window, key);
    const mode = input.action ?? "control";
    const first: PacScreenTab | null =
      input.deviceId && (mode === "control" || mode === "view")
        ? { deviceId: input.deviceId, slug: input.slug, mode }
        : null;
    const tabs = first ? new Map([[first.deviceId, first]]) : null;
    const suspended = new Set<string>();
    remoteContents.set(contentsId, {
      contents,
      control: (input.action ?? "control") === "control",
      environmentId: input.environmentId,
      tabs,
      suspended,
      compact: remoteActionUsesScreen(input.action) ? remoteCompactWindow(window) : null,
      filesOnlyDeviceId: input.action === "files" ? input.deviceId : undefined,
      started,
      clickToOpenMs,
      reported: new Set(),
      reloadCount: 0,
    });
    const resetTabs = () => {
      const entry = remoteContents.get(contentsId);
      tabs?.clear();
      suspended.clear();
      entry?.compact?.(null);
    };
    const stopWatching = onPacClientLockChange((locked) => {
      if (!locked) return;
      // Preserve routing to disconnected surfaces, but require a user reconnect
      // before any of them can open a new native file or microphone request.
      if (tabs) for (const id of tabs.keys()) suspended.add(id);
      remoteContents.get(contentsId)?.compact?.(null);
    });
    window.once("closed", () => {
      stopWatching();
      this.#windows.delete(window);
      remoteContents.delete(contentsId);
      clearPacRemoteKeyboardCapture(contentsId);
    });
    window.once("ready-to-show", () => {
      if (window.isDestroyed()) return;
      if (pacClientLocked()) {
        window.destroy();
        return;
      }
      window.show();
      window.focus();
      contents.focus?.();
    });
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) {
        resetTabs();
        if (first && !pacClientLocked()) tabs?.set(first.deviceId, first);
      }
    });
    contents.on("render-process-gone", resetTabs);
    contents.on("before-input-event", () => {
      if (!contents.isDestroyed()) {
        contents.setIgnoreMenuShortcuts?.(isPacRemoteKeyboardCaptured(contentsId));
      }
    });
    const stayOnApp = (event: Electron.Event, url: string) => {
      if (!isAppPage(this.#deps.applicationUrl, url)) event.preventDefault();
    };
    contents.on("will-navigate", stayOnApp);
    contents.on("will-redirect", stayOnApp);
    contents.setWindowOpenHandler(({ url }) => {
      if (!pacClientLocked() && /^https?:\/\//iu.test(url)) this.#deps.openExternal(url);
      return { action: "deny" };
    });
    try {
      await window.loadURL(remoteWindowUrl(this.#deps.applicationUrl, input, screenOpen));
    } catch (cause) {
      // A window that never showed its page must not linger hidden, counted as a session.
      window.destroy();
      throw cause;
    }
  }
}
