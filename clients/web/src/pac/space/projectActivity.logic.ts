import { stripInlineContextReferences } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import type { SidebarThreadSummary } from "~/types";
import {
  pacThreadActivityMs,
  pacThreadKey,
  resolvePacThreadStatus,
  resolvePacThreadProviderStack,
  resolvePacModelKindFromText,
  type PacThreadStatus,
} from "../shell/workspaceSidebar.logic";
import type { PhoneProject } from "../touch/PhoneProjectCard";

// Match Space's model artwork by model, not by the provider instance routing it.
export function projectModelMark(model: string | undefined) {
  return /grok|^xai[/:]/i.test(model ?? "") ? "grok" : resolvePacModelKindFromText([model]);
}

// Follow the desktop stack order. A routed model (e.g. GPT on PAC) supplies
// its own face. An opaque historical provider ID is not a known character.
export function projectSessionMarks(
  thread: SidebarThreadSummary,
): ReturnType<typeof projectModelMark>[] {
  const providers = resolvePacThreadProviderStack(thread);
  const selected = projectModelMark(thread.modelSelection?.model);
  const current = selected === "generic" ? projectModelMark(providers.at(-1)) : selected;
  const marks = new Set<ReturnType<typeof projectModelMark>>();
  for (const provider of providers.slice(0, -1)) {
    const mark = projectModelMark(provider);
    if (mark === "generic" || mark === current) continue;
    marks.add(mark);
  }
  return [...marks, current];
}

type TaskStatusInput = Parameters<typeof resolvePacThreadStatus>[0];
export type ActivityStatus = Exclude<PacThreadStatus, "idle"> | "queued";
export interface ProjectTask {
  node: PhoneProject;
  thread: SidebarThreadSummary;
  status: ActivityStatus;
}

// A live shell may be waiting for user input, queued, or already finished.
export function projectSessionRunning(
  thread: TaskStatusInput,
  status = resolvePacThreadStatus(thread),
) {
  return (
    status === "background" ||
    (status === "running" &&
      thread.runtime?.status !== "queued" &&
      thread.runtime?.status !== "waiting" &&
      !thread.blockedOnThreadWait &&
      !thread.latestRun?.turnEnded)
  );
}

export function projectTaskStatus(thread: TaskStatusInput): ActivityStatus | null {
  const status = resolvePacThreadStatus(thread);
  if (status === "decision" || status === "failed" || status === "limited" || status === "plan")
    return status;
  if (thread.runtime?.status === "queued") return "queued";
  if (status === "done") return "done";
  return status === "running" && projectSessionRunning(thread, status) ? "running" : null;
}

// The shell can omit both the last message and the run timestamps for an idle thread.
function excerpt(text: string) {
  return stripInlineContextReferences(text)
    .replace(/^[ \t]*#{1,6} +/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 300);
}

export function recentReply(
  thread: SidebarThreadSummary,
  rows: readonly {
    visibility: string;
    item: {
      type: string;
      streaming?: boolean | undefined;
      phase?: string | undefined;
      text?: string | undefined;
    };
  }[] = [],
) {
  const message = thread.source?.latestVisibleMessage;
  if (message?.role === "assistant") {
    const preview = excerpt(message.text);
    if (preview) return preview;
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const { item, visibility } = rows[i]!;
    if (
      visibility !== "local" ||
      item.type !== "assistant_message" ||
      item.streaming ||
      item.phase === "commentary" ||
      !item.text
    )
      continue;
    const preview = excerpt(item.text);
    if (preview) return preview;
  }
  return undefined;
}

export function projectAvatarModel(node: PhoneProject) {
  let active: SidebarThreadSummary | undefined;
  let latest: SidebarThreadSummary | undefined;
  for (const thread of node.allThreads) {
    if (
      !thread.modelSelection?.model ||
      thread.archivedAt ||
      thread.deletedAt ||
      thread.lineage?.relationshipToParent === "subagent"
    )
      continue;
    if (!latest || pacThreadActivityMs(thread) > pacThreadActivityMs(latest)) latest = thread;
    if (
      projectTaskStatus(thread) === "running" &&
      (!active || pacThreadActivityMs(thread) > pacThreadActivityMs(active))
    )
      active = thread;
  }
  return (active ?? latest)?.modelSelection?.model ?? node.project.defaultModelSelection?.model;
}

export function taskUpdate(thread: SidebarThreadSummary) {
  const message = thread.source?.latestVisibleMessage;
  if (message?.role !== "assistant") return;
  const start =
    resolveThreadWorkingStartedAt(thread) ??
    thread.latestRun?.startedAt ??
    thread.latestRun?.requestedAt;
  if (!start || !(DateTime.toEpochMillis(message.updatedAt) >= Date.parse(start))) return;
  return message.text.trim() || undefined;
}

// Use the same project ownership and ordering as the library, even for moved conversations.
// Do not use visibleThreads: a collapsed project or the sidebar's row limit would hide live work.
export function projectActivity(
  nodes: readonly PhoneProject[],
  withVisit: (thread: SidebarThreadSummary) => TaskStatusInput = (thread) => thread,
) {
  const running: { node: PhoneProject; tasks: ProjectTask[] }[] = [];
  const attention: ProjectTask[] = [],
    review: ProjectTask[] = [],
    background: ProjectTask[] = [],
    queued: ProjectTask[] = [];
  const seen = new Set<string>();
  let count = 0;
  const recent: { node: PhoneProject; thread: SidebarThreadSummary; at: number }[] = [];
  for (const node of nodes) {
    const tasks: ProjectTask[] = [];
    let latest: (typeof recent)[number] | undefined;
    let occupied = false;
    for (const thread of node.allThreads) {
      if (
        thread.archivedAt ||
        thread.deletedAt ||
        thread.lineage?.relationshipToParent === "subagent"
      )
        continue;
      const key = pacThreadKey(thread);
      if (seen.has(key)) continue;
      seen.add(key);
      // Commands may outlive a turn, or continue alongside a new one.
      if (
        thread.pendingBackgroundTasks?.some(
          (item) => item.kind !== "subagent" && !isPullRequestWatchTask(item),
        )
      ) {
        occupied = true;
        background.push({ node, thread, status: "background" });
      }
      // Match the Work badge immediately while an explicit visit is still in flight.
      const status = projectTaskStatus(withVisit(thread));
      if (!status) {
        const at = pacThreadActivityMs(thread);
        if (!latest || at > latest.at) latest = { node, thread, at };
        continue;
      }
      occupied = true;
      const task = { node, thread, status };
      switch (status) {
        case "running":
          tasks.push(task);
          break;
        case "queued":
          queued.push(task);
          break;
        case "done":
          review.push(task);
          break;
        default:
          attention.push(task);
      }
    }
    if (!occupied && latest) recent.push(latest);
    if (tasks.length) {
      running.push({ node, tasks });
      count += tasks.length;
    }
  }
  review.sort((a, b) => pacThreadActivityMs(b.thread) - pacThreadActivityMs(a.thread));
  recent.sort((a, b) => b.at - a.at);
  return { running, count, attention, review, background, queued, recent: recent.slice(0, 5) };
}

export function projectElapsed(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const parts = [Math.floor(total / 60) % 60, total % 60];
  if (total >= 3600) parts.unshift(Math.floor(total / 3600));
  return parts.map((part) => String(part).padStart(2, "0")).join(":");
}
