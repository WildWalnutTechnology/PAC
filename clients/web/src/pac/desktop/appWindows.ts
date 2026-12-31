import { appUsage } from "../analytics";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  PacAppWindowEvent,
  PacAppWindowInput,
  PacAppWindowsBridge,
  PacAppWindowTarget,
  PacOpenAppWindow,
} from "@t3tools/pac-bridge";
import type { InstalledApp } from "@t3tools/pac-contracts";
import { useEffect, useRef } from "react";
import { create } from "zustand";

import type { PacApi } from "../api";
import { isPacProduct } from "../product";
import { appViewId } from "./liveAppRegistry";
import { isPacPhoneDevice, PAC_COMPACT_QUERY } from "../shell/pacPhone";
import { pacApiFor } from "../usePacApi";
import {
  browserStandaloneAppUrl,
  canPopOutDesktopApp,
  findPoppedOutAppWindow,
  isStandaloneAppLocation,
} from "./appWindows.logic";
import { findWindow, isSingleWindowApp, PAC_APP_IDS } from "./desktop.logic";
import {
  activateDesktopTab,
  closeDesktopWindow,
  collapseDesktopWindow,
  desktopCacheOf,
  desktopTabsOf,
  finishedTaskWindow,
  openDesktopWindow,
} from "./desktopStore";

const BROWSER_APP_WINDOWS_CHANNEL = "pac:app-windows:v1";
export const REOPEN_BROWSER_MESSAGE = "pac:reopen-browser";
interface BrowserAppWindowsBridge extends PacAppWindowsBridge {
  reopenBrowser(environmentId: string): Promise<boolean>;
}
let browserBridgeSingleton: BrowserAppWindowsBridge | null = null;
let browserPopupSequence = 0;
let browserDockBackSent = false;

function createBrowserAppWindowsBridge(): BrowserAppWindowsBridge {
  const entries = new Map<string, { handle: Window; meta: PacOpenAppWindow }>();
  const listeners = new Set<(event: PacAppWindowEvent) => void>();
  const pendingDockBacks: PacOpenAppWindow[] = [];
  const channel =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel(BROWSER_APP_WINDOWS_CHANNEL)
      : null;

  const keyOf = (target: { environmentId: string; appId: string; target?: string | undefined }) =>
    `${target.environmentId}\n${target.appId}\n${target.target ?? ""}`;

  const emit = (event: PacAppWindowEvent) => {
    for (const listener of listeners) listener(event);
  };

  const listLive = (): PacOpenAppWindow[] => {
    const live: PacOpenAppWindow[] = [];
    for (const [key, entry] of entries) {
      if (entry.handle.closed) {
        entries.delete(key);
        continue;
      }
      live.push(entry.meta);
    }
    return live;
  };

  const sweepClosed = () => {
    const removed: PacOpenAppWindow[] = [];
    for (const [key, entry] of entries) {
      if (entry.handle.closed) {
        entries.delete(key);
        removed.push(entry.meta);
      }
    }
    if (removed.length === 0) return;
    emit({ type: "state", windows: listLive() });
    for (const meta of removed) {
      emit({ type: "closed-by-user", window: meta });
    }
  };

  const findEntry = (target: PacAppWindowTarget) => {
    const exactKey = keyOf(target);
    const exact = entries.get(exactKey);
    if (exact && !exact.handle.closed) return { key: exactKey, entry: exact };
    if (!target.singleWindow) return undefined;
    for (const [key, entry] of entries) {
      if (
        !entry.handle.closed &&
        entry.meta.environmentId === target.environmentId &&
        entry.meta.appId === target.appId
      ) {
        return { key, entry };
      }
    }
    return undefined;
  };

  if (typeof window !== "undefined") {
    window.addEventListener("focus", sweepClosed);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) sweepClosed();
    });
  }

  if (channel) {
    channel.onmessage = (message) => {
      if (isStandaloneWindow()) return;
      const payload = message.data as {
        readonly type?: string;
        readonly target?: PacAppWindowTarget;
        readonly title?: string;
      } | null;
      if (!payload || typeof payload !== "object" || !payload.target) return;
      if (payload.type === "dock-back") {
        const found = findEntry(payload.target);
        const meta: PacOpenAppWindow = found?.entry.meta ?? {
          environmentId: payload.target.environmentId,
          appId: payload.target.appId,
          title: payload.title ?? payload.target.appId,
          ...(payload.target.target !== undefined ? { target: payload.target.target } : {}),
        };
        if (found) entries.delete(found.key);
        pendingDockBacks.push(meta);
        emit({ type: "state", windows: listLive() });
        emit({ type: "dock-back", window: meta });
      } else if (payload.type === "closed") {
        // pagehide fires on reload, too. Only a closed WindowProxy is a close.
        window.setTimeout(sweepClosed, 0);
      }
    };
  }

  return {
    reopenBrowser: async (environmentId) => {
      sweepClosed();
      const found = findEntry({ environmentId, appId: PAC_APP_IDS.browser });
      if (!found) return false;
      const child = found.entry.handle;
      try {
        if (!child.document.fullscreenElement) {
          await child.document.documentElement.requestFullscreen();
        }
      } catch {
        // The gesture belongs to the opener. Return the same remote session there while
        // it can still enter fullscreen, without closing a popup that has navigated away.
        if (document.fullscreenEnabled && navigator.userActivation?.isActive) {
          if (entries.get(found.key) !== found.entry) return false;
          entries.delete(found.key);
          emit({ type: "state", windows: listLive() });
          try {
            const page = new URL(child.location.href);
            if (
              page.origin === window.location.origin &&
              page.pathname === `/pac/app/${PAC_APP_IDS.browser}` &&
              page.searchParams.get("environmentId") === environmentId &&
              !page.searchParams.get("target")
            )
              child.close();
          } catch {
            // Cross-origin or closed since the request.
          }
          return false;
        }
      }
      child.postMessage({ type: REOPEN_BROWSER_MESSAGE, environmentId }, window.location.origin);
      child.focus();
      return true;
    },
    open: async (input: PacAppWindowInput) => {
      sweepClosed();
      const meta: PacOpenAppWindow = {
        environmentId: input.environmentId,
        appId: input.appId,
        title: input.title,
        ...(input.target !== undefined ? { target: input.target } : {}),
      };
      const url = browserStandaloneAppUrl(window.location.origin, input);
      const nextKey = keyOf(input);
      const found = findEntry(input);
      if (found) {
        const changed =
          found.entry.meta.target !== input.target || found.entry.meta.title !== input.title;
        if (found.key !== nextKey) {
          entries.delete(found.key);
          entries.set(nextKey, found.entry);
        }
        found.entry.meta = meta;
        if (changed) {
          try {
            found.entry.handle.location.replace(url);
          } catch {
            // Cross-navigation guard.
          }
          emit({ type: "state", windows: listLive() });
        }
        if (input.bounds) {
          try {
            found.entry.handle.moveTo(input.bounds.x, input.bounds.y);
            if (input.bounds.width && input.bounds.height) {
              found.entry.handle.resizeTo(input.bounds.width, input.bounds.height);
            }
          } catch {
            // Browsers may restrict moving windows across origins or monitors.
          }
        }
        const child = found.entry.handle;
        child.focus();
        if (input.fullscreen) {
          try {
            if (!child.document.fullscreenElement) {
              await child.document.documentElement.requestFullscreen();
            }
          } catch {
            // A navigated popup or a browser without user activation can still be focused.
          }
        }
        return;
      }
      const width = input.fullscreen ? window.screen.availWidth : (input.bounds?.width ?? 1200);
      const height = input.fullscreen ? window.screen.availHeight : (input.bounds?.height ?? 800);
      const features = [
        "popup",
        ...(input.fullscreen ? ["fullscreen"] : []),
        `width=${width}`,
        `height=${height}`,
        ...(input.bounds !== undefined ? [`left=${input.bounds.x}`, `top=${input.bounds.y}`] : []),
      ].join(",");
      browserPopupSequence += 1;
      const child = window.open(url, `pac-app-window:${browserPopupSequence}`, features);
      if (child === null) {
        throw new Error("Popup window was blocked by the browser.");
      }
      entries.set(nextKey, { handle: child, meta });
      emit({ type: "state", windows: listLive() });
    },
    list: async () => listLive(),
    dockBack: async (target: PacAppWindowTarget) => {
      if (isStandaloneWindow()) {
        browserDockBackSent = true;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes no targetOrigin
        channel?.postMessage({ type: "dock-back", target, title: document.title });
        try {
          (window.opener as Window | null)?.focus?.();
        } catch {
          // Opener may be unreachable.
        }
        window.close();
        return;
      }
      const found = findEntry(target);
      const meta: PacOpenAppWindow = found?.entry.meta ?? {
        environmentId: target.environmentId,
        appId: target.appId,
        title: target.appId,
        ...(target.target !== undefined ? { target: target.target } : {}),
      };
      if (found) {
        entries.delete(found.key);
        try {
          found.entry.handle.close();
        } catch {
          // Best effort.
        }
      }
      pendingDockBacks.push(meta);
      emit({ type: "state", windows: listLive() });
      emit({ type: "dock-back", window: meta });
    },
    close: async (target: PacAppWindowTarget) => {
      const found = findEntry(target);
      if (!found) return;
      entries.delete(found.key);
      try {
        found.entry.handle.close();
      } catch {
        // Best effort.
      }
      emit({ type: "state", windows: listLive() });
    },
    takeDockBacks: async () => pendingDockBacks.splice(0, pendingDockBacks.length),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function isMobileOrWebViewHost(): boolean {
  return (
    window.__pacFormFactor !== undefined ||
    "ReactNativeWebView" in window ||
    isPacPhoneDevice() ||
    window.matchMedia?.(PAC_COMPACT_QUERY)?.matches === true
  );
}

export function appWindowBridge(): PacAppWindowsBridge | null {
  if (typeof window === "undefined") return null;
  if (window.desktopBridge?.pac?.appWindows) return window.desktopBridge.pac.appWindows;
  if (window.desktopBridge !== undefined || !isPacProduct() || isMobileOrWebViewHost()) return null;
  browserBridgeSingleton ??= createBrowserAppWindowsBridge();
  return browserBridgeSingleton;
}

const useAppWindowsStore = create<{
  readonly windows: ReadonlyArray<PacOpenAppWindow>;
}>(() => ({ windows: [] }));

let boundBridge: PacAppWindowsBridge | null = null;
let unsubscribeBridge: (() => void) | null = null;

function isStandaloneWindow(): boolean {
  return (
    typeof window !== "undefined" &&
    isStandaloneAppLocation(window.location.pathname, window.location.hash)
  );
}

function desktopTabFor(environmentId: string, appId: string, target: string | undefined) {
  const cache = desktopCacheOf(environmentId);
  const tabs = desktopTabsOf(cache);
  return (
    findWindow(tabs, appId, target) ??
    (isSingleWindowApp(cache.apps, appId)
      ? tabs.findLast((candidate) => candidate.appId === appId)
      : undefined)
  );
}

/** Shows the computer's desktop in the main window; set by the main window's Dock. */
let showDesktop: ((environmentId: string) => void) | null = null;

/** The main window shows a docked-back app on its computer's desktop. */
export function useDockBackDesktop(show: (environmentId: string) => void): void {
  const latest = useRef(show);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest desktop opener for Electron events
  useEffect(() => {
    latest.current = show;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands Electron's queued dock-backs to the desktop once it can show them
  useEffect(() => {
    const handler = (environmentId: string) => latest.current(environmentId);
    showDesktop = handler;
    syncAppWindowsSubscription();
    void takeDockBacks();
    return () => {
      if (showDesktop === handler) showDesktop = null;
    };
  }, []);
}

function dockBackToDesktop(docked: PacOpenAppWindow): void {
  const { environmentId, appId, title, target } = docked;
  showDesktop?.(environmentId);
  const existing = desktopTabFor(environmentId, appId, target);
  if (existing) {
    activateDesktopTab(environmentId, existing.id);
    return;
  }
  void openDesktopWindow({
    api: pacApiFor(environmentId as EnvironmentId),
    key: environmentId,
    appId,
    title,
    ...(target !== undefined ? { target } : {}),
  }).catch(() => undefined);
}

/**
 * Electron queues every dock-back until the main window takes it, so one sent while this window
 * was still loading is not lost. Pop-out windows leave them for the main window.
 */
async function takeDockBacks(): Promise<void> {
  const bridge = boundBridge;
  if (bridge === null || isStandaloneWindow()) return;
  const docked = await bridge.takeDockBacks().catch(() => []);
  for (const window of docked) dockBackToDesktop(window);
}

function handleAppWindowEvent(event: PacAppWindowEvent): void {
  if (event.type === "state") {
    useAppWindowsStore.setState({ windows: event.windows });
    return;
  }
  if (
    event.type === "reopen-browser" ||
    event.type === "browser-window-state" ||
    isStandaloneWindow()
  )
    return;
  if (event.type === "dock-back") {
    void takeDockBacks();
    return;
  }
  const { environmentId, appId, target } = event.window;
  const existing = desktopTabFor(environmentId, appId, target);
  if (
    desktopCacheOf(environmentId).apps?.some((app) => app.id === appId && app.kind === "docker")
  ) {
    const key = environmentId as EnvironmentId;
    void import("../activity/quit")
      .then(async ({ closeUserWindow, closeAppView }) => {
        const computer = { api: pacApiFor(key), environmentId: key };
        if (existing) {
          if (!(await closeUserWindow(computer, existing))) dockBackToDesktop(event.window);
        } else if (!(await closeAppView(computer, event.window, event.window.title))) {
          dockBackToDesktop(event.window);
        }
      })
      .catch(() => dockBackToDesktop(event.window));
  } else if (existing) {
    collapseDesktopWindow(environmentId, existing.id);
  }
}

function syncAppWindowsSubscription(): () => void {
  const bridge = appWindowBridge();
  if (bridge === boundBridge) return () => {};
  unsubscribeBridge?.();
  unsubscribeBridge = null;
  boundBridge = bridge;
  if (bridge === null) {
    useAppWindowsStore.setState({ windows: [] });
    return () => {};
  }
  unsubscribeBridge = bridge.onEvent(handleAppWindowEvent);
  // After this commit's effects, so the Dock has registered how to show the desktop.
  queueMicrotask(() => void takeDockBacks());
  void bridge
    .list()
    .then((windows) => {
      if (boundBridge === bridge) useAppWindowsStore.setState({ windows });
    })
    .catch(() => undefined);
  return () => {};
}

export function canPopOutAppWindows(): boolean {
  return appWindowBridge() !== null;
}

export function usePoppedOutAppWindows(
  environmentId: string | null,
): ReadonlyArray<PacOpenAppWindow> {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to standalone app window state from Electron main
  useEffect(() => syncAppWindowsSubscription(), []);
  const windows = useAppWindowsStore((state) => state.windows);
  if (environmentId === null) return [];
  return windows.filter((window) => window.environmentId === environmentId);
}

export async function focusPoppedOutWindowIfOpen(input: {
  readonly api: PacApi | null;
  readonly environmentId: string;
  readonly appId: string;
  readonly title: string;
  readonly fullscreen?: boolean;
  readonly target?: string | undefined;
  readonly apps?: ReadonlyArray<InstalledApp> | undefined;
}): Promise<boolean> {
  const bridge = appWindowBridge();
  if (bridge === null) return false;
  syncAppWindowsSubscription();
  if (
    input.fullscreen &&
    input.appId === PAC_APP_IDS.browser &&
    !input.target &&
    browserBridgeSingleton === bridge
  ) {
    return browserBridgeSingleton.reopenBrowser(input.environmentId);
  }
  const poppedOut = findPoppedOutAppWindow(
    useAppWindowsStore.getState().windows,
    input.environmentId,
    input.appId,
    input.target,
    input.apps,
  );
  if (!poppedOut) return false;
  const usage = appUsage(input.environmentId, input.appId);
  const singleWindow = isSingleWindowApp(input.apps, input.appId);
  const nextTarget = input.target ?? poppedOut.target;
  if (singleWindow && (poppedOut.target ?? "") !== (nextTarget ?? "")) {
    void openDesktopWindow({
      api: input.api,
      key: input.environmentId,
      appId: input.appId,
      title: input.title,
      ...(nextTarget !== undefined ? { target: nextTarget } : {}),
      background: true,
    }).catch(() => undefined);
  }
  await bridge.open({
    environmentId: input.environmentId,
    appId: input.appId,
    title: input.title || poppedOut.title,
    ...(input.fullscreen ? { fullscreen: true } : {}),
    ...(nextTarget !== undefined ? { target: nextTarget } : {}),
    ...(singleWindow ? { singleWindow: true } : {}),
  });
  usage.action("app_popout_focused");
  return true;
}

export type AppWindowOptions = Pick<PacAppWindowInput, "bounds" | "fullscreen">;

export async function popOutDesktopWindow(
  input: AppWindowOptions & {
    readonly api: PacApi | null;
    readonly environmentId: string;
    readonly appId: string;
    readonly title: string;
    readonly target?: string | undefined;
    readonly apps?: ReadonlyArray<InstalledApp> | undefined;
    readonly windowId?: string | undefined;
  },
): Promise<boolean> {
  const bridge = appWindowBridge();
  if (bridge === null || !canPopOutDesktopApp(input.appId, input.apps)) return false;
  syncAppWindowsSubscription();
  const singleWindow = isSingleWindowApp(input.apps, input.appId);
  const tabs = desktopTabsOf(desktopCacheOf(input.environmentId));
  const existing = input.windowId
    ? tabs.find((tab) => tab.id === input.windowId)
    : (findWindow(tabs, input.appId, input.target) ??
      (singleWindow ? tabs.findLast((tab) => tab.appId === input.appId) : undefined));

  // The desktop window is collapsed only once the separate window is open, so a pop-out that
  // fails leaves the app where it was.
  let opened = false;
  const collapseLanded = () => {
    const landed = desktopTabFor(input.environmentId, input.appId, input.target);
    if (landed) collapseDesktopWindow(input.environmentId, landed.id);
  };
  const retarget = !existing || (singleWindow && (existing.target ?? "") !== (input.target ?? ""));
  if (retarget) {
    void openDesktopWindow({
      api: input.api,
      key: input.environmentId,
      appId: input.appId,
      title: input.title,
      ...(input.target !== undefined ? { target: input.target } : {}),
      background: true,
    })
      .then(() => {
        if (opened) collapseLanded();
      })
      .catch(() => undefined);
  }

  const usage = appUsage(input.environmentId, input.appId);
  const viewId = existing && appViewId(input.environmentId, existing.id);
  await bridge.open({
    environmentId: input.environmentId,
    appId: input.appId,
    title: input.title,
    ...(viewId ? { viewId } : {}),
    ...(input.target !== undefined ? { target: input.target } : {}),
    ...(singleWindow ? { singleWindow: true } : {}),
    ...(input.bounds !== undefined ? { bounds: input.bounds } : {}),
    ...(input.fullscreen ? { fullscreen: true } : {}),
  });
  usage.action("app_popout_opened");
  opened = true;
  if (retarget) collapseLanded();
  else if (existing) collapseDesktopWindow(input.environmentId, existing.id);
  return true;
}

export async function dockBackAppWindow(target: PacAppWindowTarget): Promise<void> {
  const singleWindow = isSingleWindowApp(desktopCacheOf(target.environmentId).apps, target.appId);
  await appWindowBridge()?.dockBack({ ...target, ...(singleWindow ? { singleWindow: true } : {}) });
}

export function useStandaloneAppWindowLifecycle(target: PacAppWindowTarget): void {
  const singleWindow = isSingleWindowApp(desktopCacheOf(target.environmentId).apps, target.appId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies the opener tab over BroadcastChannel when a browser standalone window closes
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      window.desktopBridge !== undefined ||
      typeof BroadcastChannel !== "function"
    ) {
      return;
    }
    browserDockBackSent = false;
    const onPageHide = () => {
      if (browserDockBackSent) return;
      const channel = new BroadcastChannel(BROWSER_APP_WINDOWS_CHANNEL);
      const closedTarget: PacAppWindowTarget = {
        environmentId: target.environmentId,
        appId: target.appId,
        ...(target.target !== undefined ? { target: target.target } : {}),
        ...(singleWindow ? { singleWindow: true } : {}),
      };
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes no targetOrigin
      channel.postMessage({ type: "closed", target: closedTarget });
      channel.close();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [singleWindow, target.appId, target.environmentId, target.target]);
}

export interface AppView {
  readonly appId: string;
  readonly target?: string | undefined;
  /** Its window on the desktop. A separate window can have one too, collapsed. */
  readonly windowId?: string | undefined;
}

/** Every window of this computer, on any virtual desktop and in windows of their own. */
export function openAppWindows(environmentId: string, skipFinishedTasks = false): AppView[] {
  const cache = desktopCacheOf(environmentId);
  const { windows } = useAppWindowsStore.getState();
  return [
    ...desktopTabsOf(cache)
      .filter((tab) => !skipFinishedTasks || !finishedTaskWindow(cache, tab))
      .map(({ id, appId, target }) => ({
        appId,
        target,
        windowId: id,
      })),
    ...windows
      .filter((window) => window.environmentId === environmentId)
      .map(({ appId, target }) => ({ appId, target })),
  ];
}

export async function closeAppAndDesktopWindow(
  input: AppView & {
    readonly api: PacApi | null;
    readonly environmentId: string;
  },
): Promise<void> {
  // Only a window that is popped out for this item: another separate window of the app shows
  // something else.
  const apps = desktopCacheOf(input.environmentId).apps;
  const bridge = appWindowBridge();
  syncAppWindowsSubscription();
  const poppedOut =
    bridge === null
      ? undefined
      : findPoppedOutAppWindow(
          useAppWindowsStore.getState().windows,
          input.environmentId,
          input.appId,
          input.target,
          apps,
        );
  if (bridge !== null && poppedOut !== undefined) {
    await bridge.close({
      environmentId: poppedOut.environmentId,
      appId: poppedOut.appId,
      ...(poppedOut.target !== undefined ? { target: poppedOut.target } : {}),
    });
  }
  const windowId =
    input.windowId ??
    findWindow(desktopTabsOf(desktopCacheOf(input.environmentId)), input.appId, input.target)?.id;
  if (windowId !== undefined) {
    await closeDesktopWindow({
      api: input.api,
      key: input.environmentId,
      windowId,
    });
  }
}
