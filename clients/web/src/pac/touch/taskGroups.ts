import type { PacThreadStatus } from "../shell/workspaceSidebar.logic";

export const TASK_GROUPS = ["attention", "review", "running"] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];

/** A user-marked to-do stays actionable after it's read. A live run keeps its progress. */
export function taskGroup(status: PacThreadStatus, marked = false): TaskGroup | null {
  if (marked && status !== "running" && status !== "background") return "attention";
  switch (status) {
    case "decision":
    case "plan":
    case "failed":
    case "limited":
      return "attention";
    case "running":
    case "background":
      return "running";
    case "done":
      return "review";
    case "idle":
      return null;
  }
}

export function taskPriority(group: TaskGroup | null) {
  return group ? TASK_GROUPS.length - TASK_GROUPS.indexOf(group) : 0;
}
