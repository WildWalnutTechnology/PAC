import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

export interface WorkTaskTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export function workTaskRoute(target: WorkTaskTarget) {
  return { to: "/$environmentId/$threadId", params: target } as const;
}
