import type { PacNodeLogEntry } from "@t3tools/pac-bridge";
import { redactConnectionLog } from "@t3tools/pac-bridge/logRedaction";

export const recoveryLogText = redactConnectionLog;

/** Older desktop shells return individual, newest-first lines without masking their payloads. */
export function safeNodeLog(
  entries: ReadonlyArray<PacNodeLogEntry>,
): ReadonlyArray<PacNodeLogEntry> {
  const lines = entries
    .toReversed()
    .flatMap((entry) => entry.text.split("\n").map((text) => ({ time: entry.time, text })));
  const masked = recoveryLogText(lines.map((line) => line.text).join("\n")).split("\n");
  return lines
    .flatMap((entry, index) => {
      const text = masked[index]?.trim();
      return text ? [{ time: entry.time, text }] : [];
    })
    .reverse();
}

/** The node is shared by all computers. Never infer a target from a nearby timestamp or hostname. */
export function nodeLogScope(text: string, computerId?: string | null) {
  if (!computerId) return "device";
  const ids = text.split(/[^\w-]+/u).filter((part) => /server-/iu.test(part));
  if (!ids.length) return "device";
  return ids.every((id) => id === computerId || id === "pac-" + computerId) ? "computer" : "other";
}

export function scopedNodeLog(
  entries: ReadonlyArray<PacNodeLogEntry>,
  computerId: string,
): ReadonlyArray<PacNodeLogEntry> {
  return safeNodeLog(entries).filter(({ text }) => nodeLogScope(text, computerId) === "computer");
}

/** Remove common personal identifiers as well as credentials from copy and export. */
export function shareableLogText(text: string) {
  return recoveryLogText(text)
    .replace(/((?:https?|wss?|ssh):\/\/[^\s?#]+)[?#]\S+/giu, "$1?[…]")
    .replace(/[^\s@/]{1,128}@[^\s@/]+/gu, "[…]")
    .replace(/(?:\/(?:Users|home)\/|[a-z]:\\Users\\)[^/\\\r\n]+/giu, "[…]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu, "[…]")
    .replace(/(?:[\da-f]{0,4}:){2,7}[\da-f]{0,4}/giu, "[…]")
    .replace(/\b(?:pac-)?server-[a-z\d-]+\b/giu, "[…]");
}
