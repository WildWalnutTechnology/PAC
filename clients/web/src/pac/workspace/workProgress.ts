import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
  type ThreadStructure,
  type ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import { commandProgramName } from "@t3tools/client-runtime/work-log/command-label";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { pacBrandDynamicToolTitle, pacBrandToolSource } from "../i18nBrand";

export interface WorkActivity {
  id: string;
  type: string;
  detail?: string | undefined;
  status: "running" | "done" | "failed";
  startedAt?: number | undefined;
  duration?: number | undefined;
}

export interface WorkProgress {
  startedAt: string | null;
  update?: string | undefined;
  plan?: readonly OrchestrationV2PlanStep[] | undefined;
  activities: WorkActivity[];
}

function activityDetail(item: ThreadStructureTurnItem) {
  switch (item.type) {
    case "command_execution":
      return commandProgramName(item.input) ?? undefined;
    case "file_change":
      return item.fileName.split(/[\\/]/).at(-1);
    case "dynamic_tool": {
      if (item.toolSource) {
        return pacBrandToolSource(item.toolSource).name;
      }
      const raw = item.toolName ?? item.title ?? undefined;
      return raw ? pacBrandDynamicToolTitle(raw, item.toolName, item.input) : undefined;
    }
    case "file_search":
      return item.pattern;
    case "web_search":
      return item.patterns?.join(" · ");
    default:
      return undefined;
  }
}

export function threadProgress(
  thread: Pick<EnvironmentThreadShell, "runtime" | "latestRun" | "pendingBackgroundTasks">,
  projection: Pick<ThreadStructure, "plans" | "visibleTurnItems" | "messages"> | undefined,
  background: boolean,
): WorkProgress {
  const pending = (thread.pendingBackgroundTasks ?? []).filter(
    (task) => !isPullRequestWatchTask(task) && task.kind !== "subagent",
  );
  const runId = background
    ? (pending[0]?.runId ?? thread.latestRun?.runId)
    : thread.runtime?.activeRunId;
  const activities: WorkActivity[] = [];
  const latest = thread.latestRun;
  const progress: WorkProgress = {
    startedAt:
      resolveThreadWorkingStartedAt(thread) ??
      (background && latest && latest.runId === runId ? latest.startedAt : null),
    activities,
  };
  if (projection && runId) {
    const plan = projection.plans.findLast(
      (p) => p.runId === runId && p.kind === "todo_list" && p.status !== "superseded",
    );
    if (plan?.kind === "todo_list") progress.plan = plan.steps;
    let updateId;
    let latestSteps;
    for (const { item, visibility } of projection.visibleTurnItems) {
      if (visibility === "inherited" || item.runId !== runId) continue;
      if (item.type === "todo_list" && (!plan || item.planId === plan.id)) {
        latestSteps = item.steps;
        continue;
      }
      if (item.type === "assistant_message" && item.phase === "commentary" && !item.streaming) {
        updateId = item.messageId;
        continue;
      }
      if (
        ![
          "reasoning",
          "file_change",
          "file_search",
          "web_search",
          "dynamic_tool",
          "command_execution",
          "proposed_plan",
        ].includes(item.type)
      )
        continue;
      if (item.status === "idle" || item.status === "pending" || item.status === "waiting")
        continue;
      if (background && item.status === "running") continue;
      const startedAt = item.startedAt ? DateTime.toEpochMillis(item.startedAt) : undefined;
      activities.push({
        id: item.id,
        type: item.type,
        detail: activityDetail(item),
        status:
          item.status === "running" ? "running" : item.status === "completed" ? "done" : "failed",
        startedAt,
        duration:
          startedAt !== undefined && item.completedAt
            ? DateTime.toEpochMillis(item.completedAt) - startedAt
            : undefined,
      });
    }
    if (
      plan?.detailInTurnItem ||
      (!plan && !projection.plans.some((p) => p.kind === "todo_list" && p.runId === runId))
    )
      progress.plan = latestSteps ?? progress.plan;
    if (updateId) {
      progress.update = projection.messages
        .findLast(
          (m) => m.id === updateId && m.runId === runId && m.role === "assistant" && !m.streaming,
        )
        ?.text.trim();
    }
  }
  if (background) {
    for (const task of pending) {
      activities.push({
        id: "bg:" + task.taskId,
        type: task.kind === "command" ? "command_execution" : task.kind,
        detail: task.command ? (commandProgramName(task.command) ?? undefined) : undefined,
        status: "running",
      });
    }
  }
  return progress;
}
