import { randomUUID } from "~/lib/utils";

const VIEWER_KEY = "pac:computer-viewer:v1";

/** Used when storage is blocked: stable for this page load only. */
let sessionViewerId: string | null = null;

/** This device's viewer id: the same across reloads, so control survives a page refresh. */
export function deviceViewerId(): string {
  try {
    const existing = window.localStorage.getItem(VIEWER_KEY);
    if (existing) return existing;
    const created = randomUUID();
    window.localStorage.setItem(VIEWER_KEY, created);
    return created;
  } catch {
    return (sessionViewerId ??= randomUUID());
  }
}
