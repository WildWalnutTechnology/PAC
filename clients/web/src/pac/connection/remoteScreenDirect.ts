import { remoteScreenBridge } from "./remoteScreenAccess";
import { mobileScreen } from "./mobileScreen";
import { readRemoteScreenPrefs } from "./remoteScreenPrefs";

/**
 * Remembers, per cloud computer and device, that the direct connection just failed. "Auto" then
 * goes straight through the cloud computer for a while instead of waiting for the same timeout
 * on every open.
 */
export interface DirectMemory {
  /** Why the direct connection failed during the short retry cooldown. */
  recentFailure(key: string): string | null;
  failed(key: string, message: string): void;
  succeeded(key: string): void;
}

export const directKey = (computerId: string | null, target: string) =>
  `${computerId ?? ""}|${target}`;
const DIRECT_RETRY_AFTER_MS = 30_000;
const DIRECT_MEMORY_KEY = "pac.remoteScreen.directFailures";

type DirectFailures = Record<string, { at: number; message: string }>;

const readDirectFailures = (): DirectFailures => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DIRECT_MEMORY_KEY) ?? "{}");
    return value !== null && typeof value === "object" ? (value as DirectFailures) : {};
  } catch {
    return {};
  }
};

const writeDirectFailures = (failures: DirectFailures) => {
  try {
    const now = Date.now();
    const live = Object.fromEntries(
      Object.entries(failures).filter(([, entry]) => now - entry.at < DIRECT_RETRY_AFTER_MS),
    );
    localStorage.setItem(DIRECT_MEMORY_KEY, JSON.stringify(live));
  } catch {
    // Storage can be blocked or full: every open then tries the direct connection again.
  }
};

/** Shared by every remote screen window of this App (localStorage). */
export const storedDirectMemory: DirectMemory = {
  recentFailure(key) {
    const entry = readDirectFailures()[key];
    return entry &&
      typeof entry.message === "string" &&
      entry.at <= Date.now() &&
      Date.now() - entry.at < DIRECT_RETRY_AFTER_MS
      ? entry.message
      : null;
  },
  failed(key, message) {
    writeDirectFailures({ ...readDirectFailures(), [key]: { at: Date.now(), message } });
  },
  succeeded(key) {
    const failures = readDirectFailures();
    if (!(key in failures)) return;
    delete failures[key];
    writeDirectFailures(failures);
  },
};

/** Only after a device was chosen. Permission checks and ticket issuance stay on the open path. */
export function prepareRemoteScreen(computerId: string | null, target: string) {
  const bridge = remoteScreenBridge() ?? mobileScreen();
  if (!computerId || !bridge?.prepareDirect) return;
  const { route } = readRemoteScreenPrefs(target);
  if (route === "relay") return;
  if (route === "auto" && storedDirectMemory.recentFailure(directKey(computerId, target)) !== null)
    return;
  void bridge.prepareDirect(computerId, target).catch(() => undefined);
}
