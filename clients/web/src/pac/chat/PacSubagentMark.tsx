import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { PacStatusDot } from "../shell/PacStatusDot";

const marks = {
  pending: "waiting",
  running: "running",
  waiting: "waiting",
  idle: "idle",
  completed: "done",
  failed: "failed",
  cancelled: "idle",
  interrupted: "idle",
} as const satisfies Record<
  OrchestrationV2TurnItem["status"],
  Parameters<typeof PacStatusDot>[0]["status"]
>;

export function PacSubagentMark({ status }: { status: OrchestrationV2TurnItem["status"] }) {
  return <PacStatusDot status={marks[status]} />;
}
