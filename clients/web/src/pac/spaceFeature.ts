import { useSyncExternalStore } from "react";

/** Space is the product name in every locale. */
export const PAC_SPACE_NAME = "Space";

/** Default state: Space is enabled across all front-end entry points. */
export const PAC_SPACE_ENABLED_DEFAULT = true;

// Keep personal Space available independently of invitations, members and team memory.
export const PAC_SPACE_COLLABORATION_ENABLED: boolean = false;

export const PAC_SPACE_STORAGE_KEY = "pac:feature:space";

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Gates all Space UI entry points (`localStorage["pac:feature:space"]` > `VITE_PAC_SPACE` > default `true`).
 */
export function isPacSpaceEnabled(): boolean {
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(PAC_SPACE_STORAGE_KEY);
      if (stored === "1") return true;
      if (stored === "0") return false;
    } catch {
      // Ignore storage access errors in restricted contexts.
    }
  }
  const envFlag = import.meta.env.VITE_PAC_SPACE;
  if (envFlag === "1") return true;
  if (envFlag === "0") return false;
  return PAC_SPACE_ENABLED_DEFAULT;
}

/** Toggles the runtime Space override (`null` clears the override back to the default). */
export function setPacSpaceEnabled(enabled: boolean | null): void {
  if (typeof window === "undefined") return;
  try {
    if (enabled === null) {
      window.localStorage.removeItem(PAC_SPACE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PAC_SPACE_STORAGE_KEY, enabled ? "1" : "0");
    }
  } catch {
    return;
  }
  emitChange();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PAC_SPACE_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function usePacSpaceEnabled(): boolean {
  return useSyncExternalStore(subscribe, isPacSpaceEnabled, () => PAC_SPACE_ENABLED_DEFAULT);
}
