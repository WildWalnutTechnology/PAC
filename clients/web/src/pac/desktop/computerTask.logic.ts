/**
 * The Agent 电脑 window's 任务 panel (07 · 7.8) without React: the thread that drives the Agent
 * 电脑 and the steps of its latest run. The steps are the run's todo list when the Harness keeps
 * one; otherwise its browser and screen actions. Nothing is stored twice: these are the same
 * events the workspace shows.
 */
import type { ComputerActivity } from "@t3tools/pac-contracts";

/** How long after its last action a thread still counts as driving the Agent 电脑. */
export const DRIVER_WINDOW_MS = 30 * 60_000;

/** The thread behind the newest Agent 电脑 activity, while it is recent. */
export function drivingThreadId(
  activity: ReadonlyArray<ComputerActivity>,
  now: number,
): string | null {
  for (let index = activity.length - 1; index >= 0; index--) {
    const item = activity[index]!;
    if (!item.threadId) continue;
    const at = Date.parse(item.at);
    return Number.isFinite(at) && now - at < DRIVER_WINDOW_MS ? item.threadId : null;
  }
  return null;
}

/** The fields of a T3 turn item this panel reads. */
export interface TaskTurnItem {
  readonly id: string;
  readonly type: string;
  readonly runId: string | null;
  readonly ordinal: number;
  readonly status: string;
  readonly title: string | null;
  readonly toolName?: string | null;
  readonly input?: unknown;
  readonly steps?: ReadonlyArray<{
    readonly id: string;
    readonly text: string;
    readonly status: string;
  }>;
}

export type TaskStepState = "done" | "active" | "pending" | "failed";

export interface TaskStep {
  readonly id: string;
  readonly text: string;
  readonly detail: string | null;
  readonly state: TaskStepState;
}

export interface ComputerTask {
  readonly title: string;
  readonly runId: string;
  readonly steps: ReadonlyArray<TaskStep>;
  /** 1-based step the agent is on (the active step, or the last one done). */
  readonly step: number;
  readonly running: boolean;
  /** "todo": the Harness's own plan; "actions": the run's browser and screen actions. */
  readonly source: "todo" | "actions";
}

const RUNNING_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const RUNNING_ITEM = new Set(["pending", "running", "waiting"]);
const FAILED_ITEM = new Set(["failed", "cancelled", "interrupted"]);

/** preview_* (T3's browser tools) and pac_computer_* (direct, or through pac_call). */
export function computerToolName(item: TaskTurnItem): string | null {
  const name = item.toolName ?? "";
  const direct = /(?:^|__|\.)((?:preview|pac_computer)_[a-z_]+)$/.exec(name);
  if (direct) return direct[1]!;
  if (/(?:^|__|\.)pac_call$/.test(name)) {
    const inner =
      typeof item.input === "object" && item.input !== null
        ? (item.input as { name?: unknown }).name
        : undefined;
    if (typeof inner === "string" && /^pac_computer_[a-z_]+$/.test(inner)) return inner;
  }
  return null;
}

function itemState(status: string): TaskStepState {
  if (FAILED_ITEM.has(status)) return "failed";
  if (RUNNING_ITEM.has(status)) return "active";
  return "done";
}

/** The task of the latest run of `thread`; null when it has no run with steps to show. */
export function computerTask(thread: {
  readonly title: string;
  readonly runs: ReadonlyArray<{ readonly id: string; readonly status: string }>;
  readonly turnItems: ReadonlyArray<TaskTurnItem>;
}): ComputerTask | null {
  const items = [...thread.turnItems].toSorted((a, b) => a.ordinal - b.ordinal);
  const runId = items.findLast((item) => item.runId !== null)?.runId ?? null;
  if (runId === null) return null;
  const run = items.filter((item) => item.runId === runId);
  const running = RUNNING_RUN.has(
    thread.runs.find((candidate) => candidate.id === runId)?.status ?? "",
  );
  const todo = run.findLast((item) => item.type === "todo_list" && (item.steps?.length ?? 0) > 0);
  if (todo?.steps) {
    const steps = todo.steps.map((step): TaskStep => ({
      id: step.id,
      text: step.text,
      detail: null,
      state:
        step.status === "completed" ? "done" : step.status === "running" ? "active" : "pending",
    }));
    const active = steps.findIndex((step) => step.state === "active");
    const done = steps.filter((step) => step.state === "done").length;
    return {
      title: thread.title,
      runId,
      steps,
      step: active >= 0 ? active + 1 : Math.max(1, Math.min(steps.length, done)),
      running,
      source: "todo",
    };
  }
  const actions = run.flatMap((item): TaskStep[] => {
    const tool = computerToolName(item);
    if (tool === null) return [];
    const state = itemState(item.status);
    return [
      {
        id: item.id,
        text: item.title && item.title.trim() !== "" ? item.title : tool,
        detail: item.title && item.title.trim() !== "" ? tool : null,
        state: state === "active" && !running ? "done" : state,
      },
    ];
  });
  if (actions.length === 0) return null;
  return {
    title: thread.title,
    runId,
    steps: actions,
    step: actions.length,
    running,
    source: "actions",
  };
}
