import type { PacRemoteScreenBridge } from "@t3tools/pac-contracts";
import { useEffect } from "react";

import { remoteScreenBridge } from "./remoteScreenAccess";

const activeCounts = new WeakMap<PacRemoteScreenBridge, number>();

/**
 * Coordinates Electron menu-shortcut capture via reference counting while any remote screen
 * surface on this page owns keyboard focus.
 */
export function useRemoteKeyboardCapture(
  active: boolean,
  bridge?: PacRemoteScreenBridge | null,
): void {
  const target = bridge === undefined ? remoteScreenBridge() : bridge;
  const setCapture = target?.setKeyboardCapture;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes Electron application-menu bypass while a remote screen holds keyboard focus
  useEffect(() => {
    if (!active || !target || !setCapture) return;
    const prev = activeCounts.get(target) ?? 0;
    activeCounts.set(target, prev + 1);
    if (prev === 0) {
      void target.setKeyboardCapture?.(true).catch(() => undefined);
    }
    return () => {
      const current = activeCounts.get(target) ?? 0;
      const next = Math.max(0, current - 1);
      if (next === 0) {
        activeCounts.delete(target);
        void target.setKeyboardCapture?.(false).catch(() => undefined);
      } else {
        activeCounts.set(target, next);
      }
    };
  }, [active, target, setCapture]);
}
