import type * as Electron from "electron";

import type { DesktopIpcInvokeEvent } from "../ipc/DesktopIpc.ts";
import type { AssistanceWindow } from "./assistance.ts";
import { PAC_ASSISTANCE_STOP_CHANNEL } from "./ipcChannels.ts";

/** Only the main PAC document, including hash routes. App views share its origin. */
export function appDocument(url: string, applicationUrl: string) {
  return url.split("#", 1)[0] === applicationUrl && !url.includes("#/pac/app/");
}

export function assistanceWindow(
  owner: Electron.BrowserWindow,
  event: DesktopIpcInvokeEvent | undefined,
  applicationUrl: string,
  isCurrent: () => boolean,
): AssistanceWindow | null {
  if (!event || owner.isDestroyed()) return null;
  const page = owner.webContents;
  if (page.isDestroyed() || page.id !== event.sender.id) return null;
  const frame = page.mainFrame;
  if (!frame || frame !== event.senderFrame) return null;
  const sameDocument = () =>
    !owner.isDestroyed() &&
    !page.isDestroyed() &&
    page.mainFrame === frame &&
    appDocument(page.getURL(), applicationUrl) &&
    appDocument(frame.url, applicationUrl);
  const trusted = () => {
    try {
      return isCurrent() && sameDocument();
    } catch {
      return false;
    }
  };
  if (!trusted()) return null;
  return {
    frame,
    trusted,
    notify() {
      try {
        if (sameDocument()) frame.send(PAC_ASSISTANCE_STOP_CHANNEL);
      } catch {
        // The renderer may already be gone.
      }
    },
    onClose(close) {
      const navigate = (details: Electron.WebContentsDidStartNavigationEventParams) => {
        if (
          details.isMainFrame &&
          (!details.isSameDocument || !appDocument(details.url, applicationUrl))
        )
          close();
      };
      page.once("destroyed", close);
      page.once("render-process-gone", close);
      page.on("did-start-navigation", navigate);
      return () => {
        page.removeListener("destroyed", close);
        page.removeListener("render-process-gone", close);
        page.removeListener("did-start-navigation", navigate);
      };
    },
  };
}

/** Keep sleep and session-lock reasons independent. Waking need not unlock the session. */
export function observeAssistancePower(
  monitor: Electron.PowerMonitor,
  pause: (reason: "suspended" | "locked" | "inactive", enabled: boolean) => void,
) {
  const lock = () => pause("locked", true);
  const unlock = () => pause("locked", false);
  const sleep = () => pause("suspended", true);
  const wake = () => {
    if (monitor.getSystemIdleState(1) === "locked") lock();
    pause("suspended", false);
  };
  const away = () => pause("inactive", true);
  const back = () => pause("inactive", false);
  monitor.on("lock-screen", lock);
  monitor.on("unlock-screen", unlock);
  monitor.on("suspend", sleep);
  monitor.on("resume", wake);
  monitor.on("user-did-resign-active", away);
  monitor.on("user-did-become-active", back);
  if (monitor.getSystemIdleState(1) === "locked") lock();
  return () => {
    monitor.removeListener("lock-screen", lock);
    monitor.removeListener("unlock-screen", unlock);
    monitor.removeListener("suspend", sleep);
    monitor.removeListener("resume", wake);
    monitor.removeListener("user-did-resign-active", away);
    monitor.removeListener("user-did-become-active", back);
  };
}
