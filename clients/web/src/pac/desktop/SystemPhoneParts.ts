import type { CleanupTask } from "./systemInfo.logic";

export function matchesProcess(task: CleanupTask, query: string) {
  return [task.name, task.kind === "app" ? task.id : String(task.pid)].some((value) =>
    value.toLowerCase().includes(query.trim().toLowerCase()),
  );
}
