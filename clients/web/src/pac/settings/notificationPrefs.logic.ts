import type { PacAccountComputer } from "@t3tools/pac-bridge";
import type { PacNotificationEvent, PacNotificationPrefsInfo } from "@t3tools/pac-contracts";

/** Official email availability is a compatibility hint only for computers predating PAC Mail. */
export function personalMailIssue(
  prefs:
    | Pick<PacNotificationPrefsInfo, "canSendEmail" | "personalEmailAvailable">
    | null
    | undefined,
  official: boolean | undefined,
) {
  if (prefs && !prefs.canSendEmail) return "offline";
  if (prefs?.personalEmailAvailable === false) return "unavailable";
  if (prefs?.personalEmailAvailable === undefined && official === false) return "legacy";
  return null;
}

/** Which row of 设置 · 通知 a thread notification of upstream's coordinator belongs to. */
export function threadNotificationEvent(kind: string, status: string): PacNotificationEvent {
  if (kind === "completion") return "task-finished";
  if (status === "failed") return "task-failed";
  if (status === "limited") return "usage-limit";
  // Approval, a question, a guest request: the Agent waits for you.
  return "approval";
}

export const OFFLINE_ALERT_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

/**
 * Computers whose subscription ends within 7 days (or 1 day), each announced at most once per
 * threshold; `announced` holds `<id>:<threshold>` keys already shown.
 */
export function expiryAlerts(
  computers: ReadonlyArray<
    Pick<PacAccountComputer, "id" | "label" | "renewsAt" | "cancelAtPeriodEnd" | "status">
  >,
  now: number,
  announced: ReadonlySet<string>,
): Array<{ key: string; label: string; endsAt: number }> {
  return computers.flatMap((computer) => {
    const ending = computer.cancelAtPeriodEnd || computer.status === "past_due";
    if (!ending || computer.renewsAt === null || computer.renewsAt <= now) return [];
    const left = computer.renewsAt - now;
    const threshold = left <= DAY_MS ? 1 : left <= 7 * DAY_MS ? 7 : null;
    if (threshold === null) return [];
    const key = `${computer.id}:${threshold}`;
    return announced.has(key) ? [] : [{ key, label: computer.label, endsAt: computer.renewsAt }];
  });
}
