import type { ScheduledTaskSchedule } from "@t3tools/contracts";
import { nextScheduledRunAt } from "@t3tools/shared/scheduledTaskSchedule";
import * as DateTime from "effect/DateTime";

// PAC: editor previews use the same scheduling and daylight-saving rules as the server.
export {
  isSameSchedule,
  nextScheduledRunAt,
  parseTimeOfDay,
} from "@t3tools/shared/scheduledTaskSchedule";

const MISSED_FIXED_TIME_GRACE_MS = 10 * 60_000;

export function isMissedFixedTimeRun(
  schedule: ScheduledTaskSchedule,
  dueAt: DateTime.DateTime,
  now: DateTime.DateTime,
): boolean {
  if (schedule.type !== "fixed_time") return false;
  return DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > MISSED_FIXED_TIME_GRACE_MS;
}

/**
 * The fixed-time slot that `now` is no more than the grace period past, if any. A server
 * back after missing one slot can still be on time for a later one.
 */
export function currentFixedTimeSlot(
  schedule: ScheduledTaskSchedule,
  now: DateTime.DateTime,
): DateTime.DateTime | null {
  if (schedule.type !== "fixed_time") return null;
  // The search starts after `from`, so start just before the earliest slot still on time.
  const slot = nextScheduledRunAt(
    schedule,
    DateTime.subtract(now, { milliseconds: MISSED_FIXED_TIME_GRACE_MS + 1 }),
  );
  return slot !== null && DateTime.toEpochMillis(slot) <= DateTime.toEpochMillis(now) ? slot : null;
}
