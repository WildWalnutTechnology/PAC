import type { DesktopPacBridge, PacSnapshot } from "@t3tools/pac-bridge";

/** The account bridge of the PAC desktop App; null anywhere else. */
export function pacBridge(): DesktopPacBridge | null {
  return typeof window === "undefined" ? null : (window.desktopBridge?.pac ?? null);
}

// A replacement bridge has its own initial read and must never see the old account.
const snapshots = new WeakMap<DesktopPacBridge, PacSnapshot | null>();
const listeners = new Set<() => void>();

export function startPacSnapshot() {
  const bridge = pacBridge();
  if (bridge === null || snapshots.has(bridge)) return;
  snapshots.set(bridge, null);
  const publish = (next: PacSnapshot) => {
    snapshots.set(bridge, next);
    if (pacBridge() === bridge) for (const listener of listeners) listener();
  };
  bridge.onSnapshot(publish);
  // A push may carry a newer policy or sign-out while the initial IPC read is in flight.
  return bridge.getSnapshot().then(
    (initial) => {
      if (snapshots.get(bridge) === null) publish(initial);
    },
    () => undefined,
  );
}

function subscribe(listener: () => void) {
  void startPacSnapshot();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readPacSnapshot(): PacSnapshot | null {
  const bridge = pacBridge();
  return bridge ? (snapshots.get(bridge) ?? null) : null;
}

export const subscribePacSnapshot = subscribe;
