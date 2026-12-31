// Adapted from pingdotgg/t3code#46101 (MIT, see t3/LICENSE).
import { contextBridge, ipcRenderer } from "electron";

import {
  NOTCH_PAGE_ACTION_CHANNEL,
  NOTCH_PAGE_HIT_CHANNEL,
  NOTCH_PAGE_STATE_CHANNEL,
} from "../ipcChannels.ts";

contextBridge.exposeInMainWorld("notch", {
  onState: (listener: (state: unknown) => void) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state);
    ipcRenderer.on(NOTCH_PAGE_STATE_CHANNEL, wrappedListener);
    return () => ipcRenderer.removeListener(NOTCH_PAGE_STATE_CHANNEL, wrappedListener);
  },
  act: (action: unknown) => ipcRenderer.send(NOTCH_PAGE_ACTION_CHANNEL, action),
  dropZone: (width: number, top: number, height: number) =>
    ipcRenderer.send(NOTCH_PAGE_HIT_CHANNEL, [width, top, height]),
  hit: (inside: boolean) => ipcRenderer.send(NOTCH_PAGE_HIT_CHANNEL, inside),
});
