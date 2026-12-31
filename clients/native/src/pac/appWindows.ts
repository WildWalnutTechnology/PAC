// oxlint-disable effecttsgo/global-date -- dock-backs are timestamped in the Electron main process.
import type {
  PacAppWindowBounds,
  PacAppWindowEvent,
  PacAppWindowInput,
  PacAppWindowTarget,
  PacOpenAppWindow,
} from "@t3tools/pac-bridge";
import type * as Electron from "electron";

import { PAC_APP_WINDOW_EVENT_CHANNEL } from "./ipcChannels.ts";
import {
  clearPacRemoteKeyboardCapture,
  isPacRemoteKeyboardCaptured,
} from "./remoteKeyboardCapture.ts";
import { isAppPage } from "./remoteWindows.ts";
import { liveAppViewFor } from "./liveAppViews.ts";
import { pacClientLocked } from "./clientLockState.ts";

const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;

export function parseAppWindowTarget(input: unknown): PacAppWindowTarget {
  const value = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const { environmentId, appId, target } = value;
  if (typeof appId !== "string" || !APP_ID.test(appId)) throw new Error("Unknown app.");
  if (
    typeof environmentId !== "string" ||
    environmentId.length === 0 ||
    environmentId.length > 256 ||
    CONTROL.test(environmentId)
  ) {
    throw new Error("Unknown environment.");
  }
  const singleWindow = value.singleWindow === true ? { singleWindow: true } : {};
  if (target !== undefined && target !== "") {
    if (typeof target !== "string" || target.length > 2048 || CONTROL.test(target)) {
      throw new Error("Invalid target.");
    }
    return { environmentId, appId, target, ...singleWindow };
  }
  return { environmentId, appId, ...singleWindow };
}

const MIN_WINDOW_WIDTH = 480;
const MIN_WINDOW_HEIGHT = 360;
const DEFAULT_WINDOW_WIDTH = 1200;
const DEFAULT_WINDOW_HEIGHT = 800;

function parseCoordinate(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 32_768
    ? Math.round(value)
    : undefined;
}

function parseAppWindowBounds(raw: unknown): PacAppWindowBounds | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { x, y, width, height, cursorX, cursorY } = raw as Record<string, unknown>;
  const roundedX = parseCoordinate(x);
  const roundedY = parseCoordinate(y);
  if (roundedX === undefined || roundedY === undefined) {
    return undefined;
  }
  const roundedWidth =
    typeof width === "number" && Number.isFinite(width) && width > 0
      ? Math.max(MIN_WINDOW_WIDTH, Math.min(8192, Math.round(width)))
      : undefined;
  const roundedHeight =
    typeof height === "number" && Number.isFinite(height) && height > 0
      ? Math.max(MIN_WINDOW_HEIGHT, Math.min(8192, Math.round(height)))
      : undefined;
  const roundedCursorX = parseCoordinate(cursorX);
  const roundedCursorY = parseCoordinate(cursorY);
  return {
    x: roundedX,
    y: roundedY,
    ...(roundedWidth !== undefined ? { width: roundedWidth } : {}),
    ...(roundedHeight !== undefined ? { height: roundedHeight } : {}),
    ...(roundedCursorX !== undefined ? { cursorX: roundedCursorX } : {}),
    ...(roundedCursorY !== undefined ? { cursorY: roundedCursorY } : {}),
  };
}

export function parseAppWindowInput(input: unknown): PacAppWindowInput {
  const base = parseAppWindowTarget(input);
  const value = input as Record<string, unknown>;
  const rawTitle = value.title;
  const title =
    typeof rawTitle === "string" && !CONTROL.test(rawTitle) ? rawTitle.trim().slice(0, 200) : "";
  const bounds = parseAppWindowBounds(value.bounds);
  return {
    ...base,
    title: title || base.appId,
    ...(bounds !== undefined ? { bounds } : {}),
    ...(typeof value.fullscreen === "boolean" ? { fullscreen: value.fullscreen } : {}),
    ...(typeof value.viewId === "string" ? { viewId: value.viewId } : {}),
  };
}

export function appWindowUrl(applicationUrl: string, input: PacAppWindowInput): string {
  const url = new URL(applicationUrl);
  const search = new URLSearchParams({
    environmentId: input.environmentId,
    title: input.title,
    ...(input.target !== undefined ? { target: input.target } : {}),
  });
  // The Electron renderer reads both the route and its search parameters from the hash.
  url.hash = `/pac/app/${encodeURIComponent(input.appId)}?${search}`;
  return url.toString();
}

const appWindowContents = new Map<number, Electron.WebContents>();

export function isPacAppWindowSender(event: {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}): boolean {
  const contents = appWindowContents.get(event.sender.id);
  return (
    contents !== undefined && !contents.isDestroyed() && contents.mainFrame === event.senderFrame
  );
}

export interface PacAppWindowsDeps {
  readonly applicationUrl: string;
  readonly preloadPath: string;
  readonly platform?: NodeJS.Platform;
  readonly create: (
    options: Electron.BrowserWindowConstructorOptions,
  ) => Promise<Electron.BrowserWindow>;
  readonly openExternal: (url: string) => void;
  readonly onEvent?: (event: PacAppWindowEvent) => void;
  readonly onCreated?: (window: Electron.BrowserWindow) => void;
  readonly isQuitting?: () => boolean;
  readonly displayWorkArea?: (point: { readonly x: number; readonly y: number }) => {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
}

function resolveAppWindowBounds(
  bounds: PacAppWindowBounds | undefined,
  displayWorkArea: PacAppWindowsDeps["displayWorkArea"],
): { readonly x?: number; readonly y?: number; readonly width: number; readonly height: number } {
  const requestedWidth = bounds?.width ?? DEFAULT_WINDOW_WIDTH;
  const requestedHeight = bounds?.height ?? DEFAULT_WINDOW_HEIGHT;
  if (bounds === undefined) {
    return { width: requestedWidth, height: requestedHeight };
  }
  const workArea =
    displayWorkArea?.({
      x: bounds.cursorX ?? bounds.x,
      y: bounds.cursorY ?? bounds.y,
    }) ?? null;
  if (!workArea || workArea.width < MIN_WINDOW_WIDTH || workArea.height < MIN_WINDOW_HEIGHT) {
    return { x: bounds.x, y: bounds.y, width: requestedWidth, height: requestedHeight };
  }
  const width = Math.max(MIN_WINDOW_WIDTH, Math.min(requestedWidth, workArea.width));
  const height = Math.max(MIN_WINDOW_HEIGHT, Math.min(requestedHeight, workArea.height));
  const x = Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width));
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height));
  return { x, y, width, height };
}

interface ManagedAppWindow {
  readonly window: Electron.BrowserWindow;
  key: string;
  meta: PacOpenAppWindow;
  loaded: boolean;
  closingKind: "user" | "dock-back" | "programmatic";
}

function windowKey(target: PacAppWindowTarget): string {
  return `${target.environmentId}\n${target.appId}\n${target.target ?? ""}`;
}

function isPersonalBrowser(target: PacAppWindowTarget): boolean {
  return target.appId === "pac.browser" && !target.target;
}

/** Send only to this renderer. Its document can still report visible while the OS hides it. */
function trackBrowserWindow(window: Electron.BrowserWindow) {
  const send = (inactive: boolean) => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send(PAC_APP_WINDOW_EVENT_CHANNEL, {
      type: "browser-window-state",
      active: !inactive && window.isVisible() && !window.isMinimized() && window.isFocused(),
      fullscreen: window.isFullScreen(),
    } satisfies PacAppWindowEvent);
  };
  const sync = () => send(false);
  const suspend = () => send(true);
  window.webContents.on("dom-ready", sync);
  window.on("blur", suspend);
  window.on("hide", suspend);
  window.on("minimize", suspend);
  window.on("show", sync);
  window.on("restore", sync);
  window.on("focus", sync);
  window.on("enter-full-screen", sync);
  window.on("leave-full-screen", sync);
}

/** One open at a time per window: per app for a single-window app, else per target. */
function openLock(target: PacAppWindowTarget): string {
  return target.singleWindow === true
    ? `${target.environmentId}\n${target.appId}\n*`
    : windowKey(target);
}

/** How long a dock-back waits for the main window to pick it up. */
const DOCK_BACK_TTL_MS = 60_000;

function toMeta(input: PacAppWindowInput): PacOpenAppWindow {
  return {
    environmentId: input.environmentId,
    appId: input.appId,
    title: input.title,
    ...(input.target !== undefined ? { target: input.target } : {}),
  };
}

export class PacAppWindows {
  readonly #deps: PacAppWindowsDeps;
  readonly #windows = new Map<string, ManagedAppWindow>();
  readonly #opening = new Map<string, Promise<void>>();
  #dockBacks: Array<{ readonly window: PacOpenAppWindow; readonly at: number }> = [];

  constructor(deps: PacAppWindowsDeps) {
    this.#deps = deps;
  }

  list(): PacOpenAppWindow[] {
    return [...this.#windows.values()]
      .filter((entry) => entry.loaded && !entry.window.isDestroyed())
      .map((entry) => entry.meta);
  }

  #emit(event: PacAppWindowEvent): void {
    this.#deps.onEvent?.(event);
  }

  #emitState(): void {
    this.#emit({ type: "state", windows: this.list() });
  }

  /** Queued until the main window takes it: it may still be loading and miss the event. */
  #emitDockBack(window: PacOpenAppWindow): void {
    this.#dockBacks.push({ window, at: Date.now() });
    this.#emit({ type: "dock-back", window });
  }

  takeDockBacks(): PacOpenAppWindow[] {
    const fresh = Date.now() - DOCK_BACK_TTL_MS;
    const taken = this.#dockBacks.filter((entry) => entry.at >= fresh).map((entry) => entry.window);
    this.#dockBacks = [];
    return taken;
  }

  #findEntry(target: PacAppWindowTarget, matchAnyTarget: boolean): ManagedAppWindow | undefined {
    const exact = this.#windows.get(windowKey(target));
    if (exact !== undefined && !exact.window.isDestroyed()) return exact;
    if (!matchAnyTarget) return undefined;
    for (const entry of this.#windows.values()) {
      if (
        !entry.window.isDestroyed() &&
        entry.meta.environmentId === target.environmentId &&
        entry.meta.appId === target.appId
      ) {
        return entry;
      }
    }
    return undefined;
  }

  async open(input: PacAppWindowInput): Promise<void> {
    // A second open waits for the first: retargeting a window that is still loading would abort
    // its first navigation and the window would be destroyed.
    const lock = openLock(input);
    for (let pending = this.#opening.get(lock); pending; pending = this.#opening.get(lock)) {
      await pending.catch(() => undefined);
    }
    const opening: Promise<void> = this.#openNow(input).finally(() => {
      if (this.#opening.get(lock) === opening) this.#opening.delete(lock);
    });
    this.#opening.set(lock, opening);
    return opening;
  }

  async #openNow(input: PacAppWindowInput): Promise<void> {
    if (pacClientLocked()) return;
    const key = windowKey(input);
    const existing = this.#findEntry(input, input.singleWindow === true);
    if (existing !== undefined) {
      const targetChanged =
        existing.meta.target !== input.target || existing.meta.title !== input.title;
      if (targetChanged) {
        if (existing.key !== key) {
          this.#windows.delete(existing.key);
          existing.key = key;
          this.#windows.set(key, existing);
        }
        const live = existing.meta.live;
        existing.meta = live ? { ...toMeta(input), live: true } : toMeta(input);
        existing.window.setTitle?.(input.title);
        if (!live) await existing.window.loadURL(appWindowUrl(this.#deps.applicationUrl, input));
        this.#emitState();
      }
      if (input.fullscreen && isPersonalBrowser(input)) {
        // Reset the mode before foregrounding so a suspended connection cannot resume first.
        existing.window.webContents.send(PAC_APP_WINDOW_EVENT_CHANNEL, {
          type: "reopen-browser",
        } satisfies PacAppWindowEvent);
      }
      if (existing.window.isMinimized()) existing.window.restore();
      if (input.bounds !== undefined) {
        const resolved = resolveAppWindowBounds(input.bounds, this.#deps.displayWorkArea);
        if (resolved.x !== undefined && resolved.y !== undefined) {
          existing.window.setBounds?.({
            x: resolved.x,
            y: resolved.y,
            width: resolved.width,
            height: resolved.height,
          });
        }
      }
      existing.window.show();
      if (input.fullscreen !== undefined) existing.window.setFullScreen(input.fullscreen);
      existing.window.focus();
      return;
    }
    await this.#create(key, input);
  }

  dockBack(target: PacAppWindowTarget): void {
    const entry = this.#findEntry(target, target.singleWindow === true);
    if (entry === undefined) {
      this.#emitDockBack({
        environmentId: target.environmentId,
        appId: target.appId,
        title: target.appId,
        ...(target.target !== undefined ? { target: target.target } : {}),
      });
      return;
    }
    entry.closingKind = "dock-back";
    entry.window.destroy();
  }

  close(target: PacAppWindowTarget): void {
    // Only this window: another window of a multi-window app shows something else.
    const entry = this.#findEntry(target, target.singleWindow === true);
    if (entry === undefined) return;
    entry.closingKind = "programmatic";
    entry.window.destroy();
  }

  async #create(key: string, input: PacAppWindowInput): Promise<void> {
    const live = liveAppViewFor(input);
    const browser = isPersonalBrowser(input);
    const isMac = this.#deps.platform === "darwin";
    const resolvedBounds = resolveAppWindowBounds(input.bounds, this.#deps.displayWorkArea);
    const window = await this.#deps.create({
      width: resolvedBounds.width,
      height: resolvedBounds.height,
      ...(resolvedBounds.x !== undefined && resolvedBounds.y !== undefined
        ? { x: resolvedBounds.x, y: resolvedBounds.y }
        : {}),
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT,
      show: false,
      title: input.title,
      fullscreenable: true,
      autoHideMenuBar: true,
      ...(isMac
        ? {
            titleBarStyle: "hiddenInset" as const,
            trafficLightPosition: { x: 16, y: 15 },
          }
        : {}),
      webPreferences: {
        ...(live ? {} : { preload: this.#deps.preloadPath }),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: browser,
      },
    });
    this.#deps.onCreated?.(window);
    if (browser) trackBrowserWindow(window);
    const contents = window.webContents;
    const contentsId = contents.id;
    const entry: ManagedAppWindow = {
      window,
      key,
      meta: live ? { ...toMeta(input), live: true } : toMeta(input),
      loaded: false,
      closingKind: "programmatic",
    };
    this.#windows.set(key, entry);
    if (!live) appWindowContents.set(contentsId, contents);
    // destroy() during teardown skips "close". Only a real close requests an app stop.
    window.on("close", () => {
      entry.closingKind = "user";
    });
    window.once("closed", () => {
      if (this.#windows.get(entry.key) === entry) this.#windows.delete(entry.key);
      appWindowContents.delete(contentsId);
      clearPacRemoteKeyboardCapture(contentsId);
      if (!entry.loaded) return;
      this.#emitState();
      if (entry.closingKind === "dock-back") {
        this.#emitDockBack(entry.meta);
      } else if (entry.closingKind === "user" && !this.#deps.isQuitting?.()) {
        this.#emit({ type: "closed-by-user", window: entry.meta });
      }
    });
    const show = () => {
      if (window.isDestroyed() || pacClientLocked()) return;
      window.show();
      if (input.fullscreen) window.setFullScreen(true);
    };
    if (live) {
      try {
        live.detach(window);
        show();
        entry.loaded = true;
        this.#emitState();
      } catch (cause) {
        window.destroy();
        throw cause;
      }
      return;
    }
    window.once("ready-to-show", show);
    contents.on("before-input-event", () => {
      if (!contents.isDestroyed()) {
        contents.setIgnoreMenuShortcuts?.(isPacRemoteKeyboardCaptured(contentsId));
      }
    });
    const stayOnApp = (event: Electron.Event, url: string) => {
      if (isAppPage(this.#deps.applicationUrl, url)) return;
      event.preventDefault();
      if (/^https?:\/\//iu.test(url)) this.#deps.openExternal(url);
    };
    contents.on("will-navigate", stayOnApp);
    contents.on("will-redirect", stayOnApp);
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//iu.test(url)) this.#deps.openExternal(url);
      return { action: "deny" };
    });
    try {
      await window.loadURL(appWindowUrl(this.#deps.applicationUrl, input));
      if (!window.isDestroyed()) {
        entry.loaded = true;
        this.#emitState();
      }
    } catch (cause) {
      window.destroy();
      throw cause;
    }
  }
}
