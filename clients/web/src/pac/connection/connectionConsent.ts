export const ACKNOWLEDGED_KEY = "pac:direct-connection-acknowledged";

export function readAcknowledged(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(ACKNOWLEDGED_KEY) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}
