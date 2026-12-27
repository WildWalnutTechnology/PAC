import { CLIENT_SETTINGS_STORAGE_KEY } from "../../clientPersistenceKeys";

// Desktop Chromium pins navigator.languages to English. The native language list
// is more accurate, but its IPC handler can itself be unavailable during recovery.
export function preferredSystemLanguages(): ReadonlyArray<string> {
  try {
    return window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
  } catch {
    return [];
  }
}

// Read the same preference as the renderer without importing GT or its settings
// store. A broken bridge must not keep the retry button from appearing.
export async function readRecoveryLanguage(): Promise<string> {
  let timer: number | undefined;
  try {
    const bridge = window.desktopBridge;
    if (bridge) {
      const settings = await Promise.race([
        bridge.getClientSettings(),
        new Promise<null>((resolve) => {
          timer = window.setTimeout(() => resolve(null), 200);
        }),
      ]);
      return settings?.language ?? "system";
    }
    const raw = window.localStorage.getItem(CLIENT_SETTINGS_STORAGE_KEY);
    const value: unknown = raw && JSON.parse(raw);
    if (
      value &&
      typeof value === "object" &&
      "language" in value &&
      typeof value.language === "string"
    ) {
      return value.language;
    }
  } catch {
    // A failed settings read can be the reason we are here.
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
  return "system";
}
