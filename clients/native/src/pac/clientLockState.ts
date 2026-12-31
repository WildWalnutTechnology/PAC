// Shared by the desktop entry points. No Electron or renderer imports here.
interface LockedClient {
  readonly reveal: () => void;
  readonly released: Promise<void>;
}

let current: LockedClient | undefined;
const listeners = new Set<(locked: boolean) => void>();
const prompts = new WeakSet<object>();

export const pacClientLocked = () => current !== undefined;
export const awaitPacClientUnlock = () => current?.released ?? Promise.resolve();
export const isPacClientLockWindow = (window: object) => prompts.has(window);
export const identifyClientLockWindow = (window: object) => {
  prompts.add(window);
};

export function revealPacClientLock(): boolean {
  if (!current) return false;
  current.reveal();
  return true;
}

export function onPacClientLockChange(listener: (locked: boolean) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(locked: boolean) {
  for (const listener of listeners) {
    try {
      listener(locked);
    } catch {
      // A closing surface cannot prevent other observers from revoking access.
    }
  }
}

/** Only the installing main process holds the release callback for this specific lock. */
export function registerClientLock(client: LockedClient) {
  if (current) throw new Error("PAC is already locked.");
  current = client;
  notify(true);
  return (restored: boolean) => {
    if (current !== client) return;
    current = undefined;
    if (restored) notify(false);
  };
}
