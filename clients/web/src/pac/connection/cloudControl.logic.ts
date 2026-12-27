import type { PacCloudControlActivity } from "@t3tools/pac-bridge";

/** Number of activity entries shown before the user expands the full log. */
export const DEFAULT_VISIBLE_ACTIVITY_ROWS = 5;

const TRIVIAL_PROBE_COMMANDS = new Set(["true", ":", "exit 0"]);

/**
 * Connectivity checks run `ssh <device> true` (or `:` / `exit 0`). They are internal liveness
 * probes, not meaningful Agent actions, and clutter the audit log.
 */
export function isLivenessProbeCommand(command: string | null | undefined): boolean {
  const trimmed = command?.trim() ?? "";
  return trimmed === "" || TRIVIAL_PROBE_COMMANDS.has(trimmed);
}

/** Keeps user-meaningful cloud-control audit events, filtering session bookkeeping and probes. */
export function meaningfulCloudControlActivity(
  activity: ReadonlyArray<PacCloudControlActivity>,
  limit = 50,
): ReadonlyArray<PacCloudControlActivity> {
  return activity
    .filter((entry) => {
      if (entry.event === "session" || entry.event === "end") return false;
      if (entry.event === "exec" && isLivenessProbeCommand(entry.command)) return false;
      return true;
    })
    .slice(0, limit);
}

export type CloudControlCategory = "exec" | "shell" | "sftp" | "screen" | "refused";

export function cloudControlCategory(entry: PacCloudControlActivity): CloudControlCategory {
  if (entry.event === "refused" || (entry.event === "screen" && entry.reason !== null)) {
    return "refused";
  }
  if (entry.event === "exec") return "exec";
  if (entry.event === "shell") return "shell";
  if (entry.event === "sftp") return "sftp";
  return "screen";
}
