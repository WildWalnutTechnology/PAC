import type { PacRemoteScreenBridge } from "@t3tools/pac-bridge";
import type * as Electron from "electron";
import {
  PAC_REMOTE_MICROPHONE_CHECK_CHANNEL,
  PAC_REMOTE_MICROPHONE_STOP_CHANNEL,
} from "./ipcChannels.ts";

/** Keep the stop listener installed for the whole OS permission prompt, even if it outlives IPC. */
export function remoteMicrophonePreload(
  ipc: Pick<Electron.IpcRenderer, "on" | "removeListener" | "invoke">,
  platform: string,
  standaloneRoute: string | null,
): Pick<PacRemoteScreenBridge, "canStartMicrophone" | "onMicrophoneStop"> {
  // Electron reports lock-screen only on macOS and Windows.
  if (platform !== "darwin" && platform !== "win32") return {};
  if (standaloneRoute !== null) {
    const action = new URLSearchParams(standaloneRoute.split("?")[1]).get("remoteAction");
    if (!standaloneRoute.startsWith("#/pac/remote/") || (action ?? "control") !== "control")
      return {};
  }
  let generation = 0;
  const listeners = new Set<() => void>();
  const stop = () => {
    generation++;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Still revoke the other sessions in the same renderer.
      }
    }
  };
  return {
    async canStartMicrophone() {
      if (!listeners.size) return false;
      const start = generation;
      try {
        const allowed = await ipc.invoke(PAC_REMOTE_MICROPHONE_CHECK_CHANNEL);
        return allowed === true && start === generation;
      } catch {
        return false;
      }
    },
    onMicrophoneStop(listener) {
      const wrapped = () => listener();
      if (!listeners.size) ipc.on(PAC_REMOTE_MICROPHONE_STOP_CHANNEL, stop);
      listeners.add(wrapped);
      return () => {
        if (!listeners.delete(wrapped)) return;
        generation++;
        if (!listeners.size) ipc.removeListener(PAC_REMOTE_MICROPHONE_STOP_CHANNEL, stop);
      };
    },
  };
}
