import type { SidebarThreadSummary } from "~/types";

export interface WorkResult {
  at: number;
  review: boolean;
}

export function completedRunAt(thread: Pick<SidebarThreadSummary, "latestRun">) {
  const run = thread.latestRun;
  return run?.status === "completed" && run.completedAt ? Date.parse(run.completedAt) : null;
}

/** Count actual results in local calendar days, including the current day across DST changes. */
export function taskWeek(now: number, results: readonly WorkResult[]) {
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(now);
    date.setDate(date.getDate() - (6 - index));
    return { key: date.toDateString(), date, count: 0, review: 0 };
  });
  for (const { at, review } of results) {
    if (!Number.isFinite(at) || at <= 0) continue;
    const key = new Date(at).toDateString();
    const day = days.find((day) => day.key === key);
    if (!day) continue;
    day.count++;
    if (review) day.review++;
  }
  const total = days.reduce((sum, day) => sum + day.count, 0);
  const review = days.reduce((sum, day) => sum + day.review, 0);
  return { days, total, review, completed: total - review };
}
