// oxlint-disable effecttsgo/global-timers -- Monitor hidden AppKit windows only during a client lock.
import type * as Electron from "electron";
import type { ClientLockHost } from "./clientLock.ts";

// An auxiliary window, a webview or its renderer can disappear during any one operation.
// A dead participant must never prevent the rest of the App from being protected.
function attempt<T>(operation: () => T, fallback: T): T {
  try {
    return operation();
  } catch {
    return fallback;
  }
}

type Release = (restore: boolean) => void;

/** Hide the native host, not just its HTML. A live PAC app can move between native hosts. */
function guardWindow(
  window: Electron.BaseWindow,
  created: boolean,
  mac: boolean,
  forget: () => void,
) {
  // In macOS Electron 44, setEnabled(false) did not survive hide().
  const enabled = attempt(() => (mac ? window.isFocusable() : window.isEnabled()), true);
  const enable = (value: boolean) => (mac ? window.setFocusable(value) : window.setEnabled(value));
  const opacity = attempt(() => window.getOpacity(), 1);
  const protectedBefore = attempt(() => window.isContentProtected(), false);
  const minimized = attempt(() => window.isMinimized(), false);
  let visible = attempt(() => window.isVisible(), false);
  let stopped = false;

  const hide = () => {
    if (window.isDestroyed()) return;
    attempt(() => window.setOpacity(0), undefined);
    attempt(() => window.hide(), undefined);
  };
  const shown = () => {
    // A window created with show:false may finish loading while the client is locked.
    if (created) visible = true;
    hide();
  };
  const check = () => {
    if (!stopped && !window.isDestroyed() && window.isVisible()) shown();
  };
  window.on("show", shown);
  window.on("restore", hide);
  window.on("focus", hide);
  window.once("closed", forget);
  attempt(() => window.setContentProtection(true), undefined);
  attempt(() => enable(false), undefined);
  hide();
  const release: Release = (restore) => {
    stopped = true;
    window.removeListener("show", shown);
    window.removeListener("restore", hide);
    window.removeListener("focus", hide);
    window.removeListener("closed", forget);
    if (!restore || window.isDestroyed()) return;
    attempt(() => window.setContentProtection(protectedBefore), undefined);
    attempt(() => enable(enabled), undefined);
    attempt(() => window.setOpacity(opacity), undefined);
    if (minimized) attempt(() => window.minimize(), undefined);
    else if (visible) attempt(() => window.showInactive(), undefined);
  };
  return { release, check };
}

const block = (event: Electron.Event) => event.preventDefault();

function guardPage(page: Electron.WebContents, forget: () => void): Release {
  const muted = attempt(() => page.isAudioMuted(), false);
  const closeInspector = () => {
    if (!page.isDestroyed()) attempt(() => page.closeDevTools(), undefined);
  };
  page.on("before-input-event", block);
  page.on("before-mouse-event", block);
  page.on("devtools-opened", closeInspector);
  page.once("destroyed", forget);
  attempt(() => page.setAudioMuted(true), undefined);
  if (attempt(() => page.isDevToolsOpened(), false)) closeInspector();
  return (restore) => {
    page.removeListener("before-input-event", block);
    page.removeListener("before-mouse-event", block);
    page.removeListener("devtools-opened", closeInspector);
    page.removeListener("destroyed", forget);
    if (restore && !page.isDestroyed()) attempt(() => page.setAudioMuted(muted), undefined);
  };
}

/** Created synchronously for every lock, including before app.ready on a locked launch. */
export function shieldClientWindows(host: ClientLockHost, mac: boolean) {
  const windows = new Map<Electron.BaseWindow, ReturnType<typeof guardWindow>>();
  const pages = new Map<Electron.WebContents, Release>();
  let prompt: Electron.BrowserWindow | undefined;
  let promptPage: Electron.WebContents | undefined;
  const watchWindow = (window: Electron.BaseWindow, created = false) => {
    if (window === prompt || window.isDestroyed() || windows.has(window)) return;
    windows.set(
      window,
      guardWindow(window, created, mac, () => windows.delete(window)),
    );
  };
  const watchPage = (page: Electron.WebContents) => {
    if (page === promptPage || page.isDestroyed() || pages.has(page)) return;
    pages.set(
      page,
      guardPage(page, () => pages.delete(page)),
    );
  };
  const created = (_event: Electron.Event, window: Electron.BrowserWindow) =>
    watchWindow(window, true);
  const added = (_event: Electron.Event, page: Electron.WebContents) => watchPage(page);
  host.app.on("browser-window-created", created);
  host.app.on("web-contents-created", added);
  // AppKit can order a transparent window on screen without emitting "show".
  // It remains transparent and unfocusable, but must not sit over other applications.
  const reconcile = mac
    ? setInterval(() => {
        for (const window of windows.values()) attempt(window.check, undefined);
      }, 500)
    : undefined;
  return {
    coverExisting() {
      for (const window of host.BaseWindow.getAllWindows()) watchWindow(window);
      for (const page of host.webContents.getAllWebContents()) watchPage(page);
    },
    // Electron can emit creation events inside the constructor. Exempt by exact object
    // identity only after construction, before loading the isolated, script-free page.
    exempt(window: Electron.BrowserWindow) {
      prompt = window;
      const page = window.webContents;
      promptPage = page;
      pages.get(page)?.(true);
      pages.delete(page);
      windows.get(window)?.release(true);
      windows.delete(window);
    },
    stop(restore: boolean) {
      clearInterval(reconcile);
      host.app.removeListener("browser-window-created", created);
      host.app.removeListener("web-contents-created", added);
      for (const release of pages.values()) attempt(() => release(restore), undefined);
      for (const window of windows.values()) attempt(() => window.release(restore), undefined);
      pages.clear();
      windows.clear();
    },
  };
}
