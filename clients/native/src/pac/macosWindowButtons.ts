import { PAC_ICON_RAIL_WIDTH_PX } from "@t3tools/pac-bridge";
import type * as Electron from "electron";

// Match --workspace-topbar-height in apps/web/src/index.css; native macOS buttons stay 14 points at any zoom.
const MACOS_WORKSPACE_TOPBAR_HEIGHT = 52;
const MACOS_WINDOW_BUTTON_RADIUS = 7;
// PAC: Electron positions native buttons in points, while the rail scales with page zoom.
export function macosWindowButtonPosition(zoom: number) {
  const groupWidth = 60;
  return {
    x: Math.max(0, Math.round((PAC_ICON_RAIL_WIDTH_PX * zoom - groupWidth) / 2)),
    y: Math.max(
      0,
      Math.round((MACOS_WORKSPACE_TOPBAR_HEIGHT * zoom) / 2 - MACOS_WINDOW_BUTTON_RADIUS),
    ),
  };
}

export function syncMacosWindowButtons(window: Electron.BrowserWindow): void {
  if (window.isDestroyed() || window.isFullScreen()) return;
  window.setWindowButtonPosition(macosWindowButtonPosition(window.webContents.getZoomFactor()));
}

export function trackMacosWindowButtons(window: Electron.BrowserWindow) {
  // Electron delivers title and navigation events before AppKit has finished laying out the titlebar.
  let pending = false;
  const afterLayout = () => {
    if (pending) return;
    pending = true;
    setImmediate(() => {
      pending = false;
      syncMacosWindowButtons(window);
    });
  };
  const align = () => {
    syncMacosWindowButtons(window);
    afterLayout();
  };
  window.on("focus", align);
  window.on("restore", align);
  window.on("resized", align);
  window.on("show", align);
  window.on("sheet-end", afterLayout);
  window.webContents.on("page-title-updated", afterLayout);
  window.webContents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
    if (isMainFrame) afterLayout();
  });
  return align;
}
