import type { InstalledApp } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import type { DesktopTab } from "./desktop.logic";

// A hidden recorder or media player must not keep running after Close.
const editors = new Set(["pac.sheets", "pac.docs", "pac.board", "pac.paper"]);
const loaded = new WeakMap<PacApi, Map<string, symbol>>();

export function registerLoadedEditor(api: PacApi, windowId: string, appId: string) {
  if (!editors.has(appId)) return;
  const windows = loaded.get(api) ?? new Map<string, symbol>();
  loaded.set(api, windows);
  const page = Symbol();
  windows.set(windowId, page);
  return () => {
    if (windows.get(windowId) === page) windows.delete(windowId);
  };
}

export interface ClosedAppWindow {
  readonly tab: DesktopTab;
  readonly windowKey: string;
  readonly page: symbol;
  readonly expires: number;
  readonly version: string;
  readonly restarts: number;
}

export function hasLoadedPage(api: PacApi, entry: ClosedAppWindow) {
  return loaded.get(api)?.get(entry.tab.id) === entry.page;
}

function closedWindowLimit() {
  try {
    const limit = window.desktopBridge?.pac?.appWindows?.closedWindowLimit?.();
    if (limit !== undefined) return limit;
    return "deviceMemory" in navigator && Number(navigator.deviceMemory) <= 4 ? 1 : 3;
  } catch {
    // A failed memory probe must never prevent the user from closing a window.
    return 0;
  }
}

function runningEditor(app: InstalledApp | undefined): app is InstalledApp {
  return (
    app?.state === "running" && app.kind === "docker" && app.source === "pac" && editors.has(app.id)
  );
}

export function rememberClosedApp(
  api: PacApi,
  tab: DesktopTab,
  windowKey: string,
  app: InstalledApp | undefined,
  previous: readonly ClosedAppWindow[] = [],
): readonly ClosedAppWindow[] | undefined {
  const page = loaded.get(api)?.get(tab.id);
  if (!page || !runningEditor(app) || app.id !== tab.appId) return;
  const expires = Date.now() + 5 * 60_000;
  return [
    { tab, windowKey, page, version: app.version, restarts: app.restarts ?? 0, expires },
    ...previous,
  ].slice(0, closedWindowLimit());
}

export function validClosedApps(
  entries: readonly ClosedAppWindow[],
  apps: readonly InstalledApp[] | undefined,
) {
  const now = Date.now();
  const valid = entries.filter(({ tab, expires, version, restarts }) => {
    const app = apps?.find((item) => item.id === tab.appId);
    return (
      expires > now &&
      runningEditor(app) &&
      app.version === version &&
      (app.restarts ?? 0) === restarts
    );
  });
  return valid.length === entries.length ? entries : valid;
}

/** The desktop re-arms this watcher only when its list of hidden pages changes. */
export function watchClosedApps(
  entries: readonly ClosedAppWindow[],
  replace: (remaining: readonly ClosedAppWindow[]) => void,
) {
  if (!entries.length) return;
  const trim = (now: number) => {
    const keep = entries.filter((entry) => entry.expires > now).slice(0, closedWindowLimit());
    if (keep.length < entries.length) replace(keep);
  };
  // Timers can fire slightly early. Always release at least the oldest page on expiry.
  const expiry = Math.min(...entries.map((entry) => entry.expires));
  const timer = window.setTimeout(
    () => trim(Math.max(expiry, Date.now())),
    Math.max(0, expiry - Date.now()),
  );
  const pressure = window.desktopBridge?.pac?.appWindows?.closedWindowLimit
    ? window.setInterval(() => trim(Date.now()), 30_000)
    : undefined;
  const release = () => replace([]);
  document.addEventListener("freeze", release);
  return () => {
    window.clearTimeout(timer);
    window.clearInterval(pressure);
    document.removeEventListener("freeze", release);
  };
}
