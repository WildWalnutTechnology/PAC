// Adapted from pingdotgg/t3code#46101 (MIT, see t3/LICENSE).
import {
  DesktopNotchActionSchema,
  type DesktopNotchAction,
  type DesktopNotchState,
} from "@t3tools/pac-bridge";
import * as Electron from "electron";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { pacClientLocked } from "../clientLockState.ts";

import {
  NOTCH_PAGE_ACTION_CHANNEL,
  NOTCH_PAGE_HIT_CHANNEL,
  NOTCH_PAGE_STATE_CHANNEL,
} from "../ipcChannels.ts";
import * as NodeURL from "node:url";

import {
  baseSize,
  notchLayout,
  resolveNotchPlacement,
  readNotchHardware,
  type NotchHardware,
} from "./NotchDisplay.ts";
export { resolveNotchPlacement } from "./NotchDisplay.ts";

const panels = new WeakSet<Electron.BrowserWindow>();
export const isNotchWindow = (window: Electron.BrowserWindow) => panels.has(window);

export function notchWindowBounds(
  displayBounds: Electron.Rectangle,
  size: { readonly width: number; readonly height: number },
): Electron.Rectangle {
  return {
    x: Math.round(displayBounds.x + (displayBounds.width - size.width) / 2),
    y: displayBounds.y,
    width: size.width,
    height: size.height,
  };
}

const decodeAction = Schema.decodeUnknownOption(DesktopNotchActionSchema);
const hiddenPanelLifetimeMs = 30_000;
const loadFailureCooldownMs = 30_000;

export interface NotchWindow {
  readonly setState: (state: DesktopNotchState | null) => void;
  readonly destroy: () => void;
}

export function makeNotchWindow(options: {
  readonly host?: Pick<typeof Electron, "ipcMain" | "screen">;
  readonly measure?: () => Promise<NotchHardware>;
  readonly preloadPath: string;
  readonly createWindow: (
    options: Electron.BrowserWindowConstructorOptions,
  ) => Electron.BrowserWindow;
  readonly onAction: (action: DesktopNotchAction) => void;
}): NotchWindow {
  const { screen, ipcMain } = options.host ?? Electron;
  let window: Electron.BrowserWindow | null = null;
  let loaded = false;
  let lastCameraWidth: number | undefined;
  let lastScope: string | undefined;
  let state: DesktopNotchState | null = null;
  let hardware: NotchHardware | undefined;
  const measure = options.measure ?? (options.host ? undefined : readNotchHardware);
  let reading = false;
  let refreshPending = false;
  let destroyed = false;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let failedOnce = false;
  let retryAfter = 0;

  const release = () => {
    const current = window;
    window = null;
    loaded = false;
    if (current && !current.isDestroyed()) current.destroy();
  };

  // Finder can start a drag outside the pass-through window. In that case AppKit
  // may never forward a mouse-enter. Arm only the core of the folded silhouette
  // until Chromium takes over with dragenter or the pointer moves away.
  let probe: ReturnType<typeof setInterval> | undefined;
  let armed = false;
  const stopProbe = () => {
    clearInterval(probe);
    probe = undefined;
    if (armed && window && !window.isDestroyed())
      window.setIgnoreMouseEvents(true, { forward: true });
    armed = false;
  };
  const fromNotchPage = (event: Electron.IpcMainEvent) =>
    window !== null && !window.isDestroyed() && event.sender.id === window.webContents.id;

  // Keep one stable viewport through the whole morph. The renderer owns the silhouette.
  const push = () => {
    if (window === null || window.isDestroyed() || !loaded) return;
    if (state === null) {
      stopProbe();
      window.setIgnoreMouseEvents(true, { forward: true });
      window.hide();
      window.webContents.send(NOTCH_PAGE_STATE_CHANNEL, null);
      return;
    }
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay();
    const placement = resolveNotchPlacement(displays, primary, hardware);
    const layout = notchLayout(placement);
    const { size, zoom } = layout;
    const bounds = notchWindowBounds(placement.display.bounds, size);
    const current = window.getBounds();
    if (
      current.x !== bounds.x ||
      current.y !== bounds.y ||
      current.width !== bounds.width ||
      current.height !== bounds.height
    ) {
      window.setBounds(bounds);
    }
    const zoomChanged = Math.abs(window.webContents.getZoomFactor() - zoom) > 0.001;
    // A new measurement or workspace remounts Island without firing mouseleave.
    if (zoomChanged || lastCameraWidth !== layout.cameraWidth || lastScope !== state.live?.scope) {
      lastCameraWidth = layout.cameraWidth;
      lastScope = state.live?.scope;
      stopProbe();
      window.setIgnoreMouseEvents(true, { forward: true });
      if (zoomChanged) window.webContents.setZoomFactor(zoom);
    }
    window.webContents.send(NOTCH_PAGE_STATE_CHANNEL, {
      state,
      metrics: {
        zoom,
        barHeight: layout.barHeight,
        capsuleTop: layout.capsuleTop,
        cameraWidth: layout.cameraWidth,
        hasNotch: placement.hasNotch,
        // Renderer resize can lag one frame behind the IPC carrying this layout.
        viewportWidth: bounds.width / zoom,
        viewportHeight: bounds.height / zoom,
      },
    });
    if (!pacClientLocked() && !window.isVisible()) window.showInactive();
  };

  // Coalesce a burst of screen notifications. Discard a slow measurement if
  // the display configuration has changed again since it began.
  const refresh = () => {
    if (!measure || destroyed) return;
    if (reading) {
      refreshPending = true;
      return;
    }
    reading = true;
    void measure().then((result) => {
      reading = false;
      if (destroyed) return;
      if (refreshPending) {
        refreshPending = false;
        refresh();
        return;
      }
      hardware = result;
      push();
    });
  };
  const onDisplaysChanged = () => {
    if (!window) return;
    push();
    refresh();
  };

  const onPageAction = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!fromNotchPage(event) || !state) return;
    const action = decodeAction(raw);
    if (Option.isSome(action)) options.onAction(action.value);
  };

  // Forward movement over the transparent margins without intercepting clicks underneath.
  const onPageHit = (event: Electron.IpcMainEvent, inside: unknown) => {
    if (!fromNotchPage(event) || !window || !state) return;
    if (typeof inside === "boolean") {
      if (inside) {
        stopProbe();
        window.setIgnoreMouseEvents(false);
      } else window.setIgnoreMouseEvents(true, { forward: true });
      return;
    }
    if (!Array.isArray(inside) || inside.length !== 3 || !inside.every(Number.isFinite)) return;
    stopProbe();
    if (!state.live) return;
    const [width, top, height] = inside as [number, number, number];
    if (width < 48 || width > 636 || height < 16 || height > 96 || top < 0 || top > 96) return;
    const zoom = window.webContents.getZoomFactor();
    // oxlint-disable-next-line effecttsgo/global-timers -- native hit testing lives only until the panel opens, hides or closes.
    probe = setInterval(() => {
      if (!window || window.isDestroyed() || !window.isVisible()) return;
      const bounds = window.getBounds();
      const cursor = screen.getCursorScreenPoint();
      const y = (cursor.y - bounds.y) / zoom - top;
      const x = Math.abs(cursor.x - bounds.x - bounds.width / 2) / zoom;
      const next = y >= 0 && y < height && x < width / 2 - height / 2;
      if (next === armed) return;
      armed = next;
      if (armed) window.setIgnoreMouseEvents(false);
      else window.setIgnoreMouseEvents(true, { forward: true });
    }, 100);
  };

  const create = () => {
    // A missing HUD bundle must not spawn a Chromium renderer on every thread update.
    const delay = retryAfter - performance.now();
    if (delay > 0) {
      // oxlint-disable-next-line effecttsgo/global-timers -- The native panel owns this retry across IPC calls and cancels it synchronously on hide.
      retryTimer ??= setTimeout(() => {
        retryTimer = undefined;
        if (!destroyed && state && !window) create();
      }, delay);
      return;
    }
    refresh();
    const created = options.createWindow({
      ...baseSize,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // Clicking the notch must not pull Pac in front of the app being used.
      focusable: false,
      acceptFirstMouse: true,
      enableLargerThanScreen: true,
      skipTaskbar: true,
      type: "panel",
      webPreferences: {
        preload: options.preloadPath,
        // Keep zoom independent from the app and other local file renderers.
        partition: "pac-notch",
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    panels.add(created);
    created.setIgnoreMouseEvents(true, { forward: true });
    // Status level sits above the menu bar, which the notch overlaps.
    created.setAlwaysOnTop(true, "status");
    created.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: false,
      // Electron's temporary UIElement transformation would remove the app from the Dock.
      skipTransformProcessType: true,
    });
    created.webContents.once("did-finish-load", () => {
      if (window !== created) return;
      failedOnce = false;
      retryAfter = 0;
      loaded = true;
      push();
    });
    created.once("closed", () => {
      if (window === created) {
        stopProbe();
        window = null;
        loaded = false;
      }
    });
    window = created;
    // Allow the next update to recover immediately from a single transient failure.
    const page = new URL("./pac-hud/index.html", NodeURL.pathToFileURL(options.preloadPath));
    void created.loadURL(page.href).catch(() => {
      if (window !== created) return;
      if (failedOnce) retryAfter = performance.now() + loadFailureCooldownMs;
      failedOnce = true;
      release();
    });
  };

  ipcMain.on(NOTCH_PAGE_ACTION_CHANNEL, onPageAction);
  ipcMain.on(NOTCH_PAGE_HIT_CHANNEL, onPageHit);
  screen.on("display-metrics-changed", onDisplaysChanged);
  screen.on("display-added", onDisplaysChanged);
  screen.on("display-removed", onDisplaysChanged);

  return {
    setState: (next) => {
      if (destroyed || (state === null && next === null)) return;
      if (next === null) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
        // oxlint-disable-next-line effecttsgo/global-timers -- The panel outlives the IPC effect. Reuse it across short gaps and cancel on reactivation.
        if (window) releaseTimer = setTimeout(release, hiddenPanelLifetimeMs);
      } else if (releaseTimer !== undefined) {
        clearTimeout(releaseTimer);
        releaseTimer = undefined;
      }
      state = next;
      if (state !== null && (window === null || window.isDestroyed())) create();
      else push();
    },
    destroy: () => {
      stopProbe();
      destroyed = true;
      clearTimeout(retryTimer);
      clearTimeout(releaseTimer);
      ipcMain.removeListener(NOTCH_PAGE_ACTION_CHANNEL, onPageAction);
      ipcMain.removeListener(NOTCH_PAGE_HIT_CHANNEL, onPageHit);
      screen.removeListener("display-metrics-changed", onDisplaysChanged);
      screen.removeListener("display-added", onDisplaysChanged);
      screen.removeListener("display-removed", onDisplaysChanged);
      release();
    },
  };
}
