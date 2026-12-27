import { MIN_SCHEDULED_TASK_INTERVAL_MS, type ScheduledTask } from "@t3tools/contracts";
import { isSameSchedule, nextScheduledRunAt } from "@t3tools/shared/scheduledTaskSchedule";
import * as DateTime from "effect/DateTime";

import {
  scheduleFromDraft,
  type DraftState,
} from "~/components/settings/scheduledTasksSettings.logic";

type Preview =
  | { state: "scheduled" | "estimate"; at: string }
  | { state: "paused" | "webhook" | "no-zone" | "invalid" | "invalid-interval" | "past" | "none" };

export function scheduledTaskPreview(
  draft: DraftState,
  task: Pick<ScheduledTask, "enabled" | "schedule" | "nextRunAt"> | null,
  timeZone: string | undefined,
  now: number,
): Preview {
  if (!draft.enabled) return { state: "paused" };
  if (draft.scheduleMode === "webhook") return { state: "webhook" };
  const schedule = scheduleFromDraft(draft);
  if (!schedule || schedule.type === "webhook") return { state: "invalid" };
  if (
    schedule.type === "interval" &&
    (!Number.isSafeInteger(schedule.everyMs) || schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS)
  )
    return { state: "invalid-interval" };

  // Editing a title or prompt must not postpone a pending run or re-arm a one-time task.
  if (task?.enabled && isSameSchedule(task.schedule, schedule)) {
    return task.nextRunAt ? { state: "scheduled", at: task.nextRunAt } : { state: "none" };
  }
  if (schedule.type === "fixed_time" && !timeZone) return { state: "no-zone" };
  try {
    const from = DateTime.makeZonedUnsafe(now, { timeZone: timeZone ?? "UTC" });
    const next = nextScheduledRunAt(schedule, from);
    if (next === null) return { state: schedule.type === "once" ? "past" : "invalid" };
    return {
      state: schedule.type === "interval" ? "estimate" : "scheduled",
      at: DateTime.formatIso(next),
    };
  } catch {
    return { state: "invalid" };
  }
}
