import type * as Electron from "electron";

import { appDocument } from "./assistanceWindow.ts";
import { PAC_REMOTE_MICROPHONE_STOP_CHANNEL } from "./ipcChannels.ts";
import { isPacRemoteControlSender } from "./remoteWindows.ts";

interface Deps {
  readonly applicationUrl: string;
  readonly main: () => Electron.BrowserWindow | undefined;
  readonly windows: () => readonly Electron.BrowserWindow[];
  readonly idle: () => ReturnType<Electron.PowerMonitor["getSystemIdleState"]>;
}

type Pause = "locked" | "suspended" | "inactive" | "sign-out" | "unavailable" | "client-lock";

/** Never starts a microphone. Each viewer must ask again after every interruption. */
export function makeRemoteMicrophone(deps: Deps) {
  let account: string | null = null;
  const pauses = new Set<Pause>(["unavailable"]);

  const target = (window: Electron.BrowserWindow, main: Electron.BrowserWindow | undefined) => {
    if (window.isDestroyed()) return;
    const page = window.webContents;
    if (page.isDestroyed()) return;
    const frame = page.mainFrame;
    if (
      !frame ||
      (window !== main && !isPacRemoteControlSender({ sender: page, senderFrame: frame }))
    )
      return;
    if (
      appDocument(page.getURL(), deps.applicationUrl) &&
      appDocument(frame.url, deps.applicationUrl)
    )
      return frame;
  };

  const stop = () => {
    let main: Electron.BrowserWindow | undefined;
    let windows: readonly Electron.BrowserWindow[];
    try {
      windows = deps.windows();
      main = deps.main();
    } catch {
      // The App may already have released its Electron window services.
      return;
    }
    for (const window of windows) {
      try {
        target(window, main)?.send(PAC_REMOTE_MICROPHONE_STOP_CHANNEL);
      } catch {
        // One closing renderer must not prevent revocation in other windows.
      }
    }
  };

  return {
    setAccount(next: string | null) {
      const changed = account !== null && account !== next;
      account = next;
      if (changed && !pauses.has("sign-out")) stop();
    },
    pause(reason: Pause, blocked: boolean) {
      if (!blocked) {
        pauses.delete(reason);
        return;
      }
      pauses.add(reason);
      stop();
    },
    canStart(senderId: number, frame: unknown) {
      if (!frame || !account || pauses.size) return false;
      try {
        const state = deps.idle();
        if (state !== "active" && state !== "idle") return false;
        const main = deps.main();
        return deps
          .windows()
          .some(
            (window) =>
              !window.isDestroyed() &&
              window.webContents.id === senderId &&
              target(window, main) === frame,
          );
      } catch {
        return false;
      }
    },
  };
}
