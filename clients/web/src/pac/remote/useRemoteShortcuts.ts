import type { PacRemoteScreenBridge } from "@t3tools/pac-contracts";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import {
  matchRemoteShortcut,
  readRemoteShortcuts,
  shortcutAccelerator,
  writeRemoteShortcuts,
  type RemoteShortcut,
  type RemoteShortcuts,
} from "../connection/remoteShortcuts";

/** Keeps the shortcuts of this computer and runs them before the remote keyboard sees a key. */
export function useRemoteShortcuts(input: {
  /** False for thumbnails and other surfaces that never own the keyboard. */
  readonly enabled: boolean;
  readonly bridge: PacRemoteScreenBridge | null;
  /** Whether this key press belongs to the remote screen. */
  readonly owns: (event: KeyboardEvent) => boolean;
  /** Returns false when the action is not available now: the key then goes on as usual. */
  readonly run: (shortcut: RemoteShortcut) => boolean;
}) {
  const { enabled, bridge } = input;
  const [mac] = useState(() => isMacPlatform(navigator.platform));
  const [shortcuts, setShortcuts] = useState(() => readRemoteShortcuts(mac));
  const [bossTaken, setBossTaken] = useState(false);

  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || !input.owns(event)) return;
    const shortcut = matchRemoteShortcut(shortcuts, event);
    if (!shortcut || (!event.repeat && !input.run(shortcut))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registered once on mount, so it runs before the capture listener of the remote keyboard
  useLayoutEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => press(event);
    window.addEventListener("keydown", listener, { capture: true });
    return () => window.removeEventListener("keydown", listener, { capture: true });
  }, [enabled]);

  const boss = enabled && shortcuts.boss ? shortcutAccelerator(shortcuts.boss, mac) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the system-wide key is held by the desktop process while this screen is open
  useEffect(() => {
    if (!boss || !bridge?.setBossKey) return;
    let live = true;
    void bridge.setBossKey(boss).then(
      (ok) => live && setBossTaken(!ok),
      () => live && setBossTaken(true),
    );
    return () => {
      live = false;
      setBossTaken(false);
      void bridge.setBossKey?.(null).catch(() => undefined);
    };
  }, [boss, bridge]);

  return {
    mac,
    shortcuts,
    bossTaken,
    change: (next: RemoteShortcuts) => {
      writeRemoteShortcuts(next);
      setShortcuts(next);
    },
  };
}
