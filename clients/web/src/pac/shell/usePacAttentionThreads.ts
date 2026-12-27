import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import { useThreadTodoStore } from "~/threadTodoStore";
import type { SidebarThreadSummary } from "~/types";
import { usePacComputer } from "../usePacApi";
import { usePacSidebarThreads } from "./usePacSidebarThreads";
import {
  pacProjectKey,
  pacThreadAttention,
  pacThreadKey,
  resolvePacThreadStatus,
  type PacAttention,
} from "./workspaceSidebar.logic";

export interface PacAttentionThread {
  readonly thread: SidebarThreadSummary;
  readonly projectTitle: string;
  readonly attention: PacAttention;
  /** An ordinary chat, counted under Chats instead of Work. */
  readonly chat: boolean;
}

/** The sessions behind the navigation badges. The task overview lists these same rows. */
export function usePacAttentionThreads(): PacAttentionThread[] {
  const chatHost = usePacComputer().computer?.environmentId;
  const { workspaceProjects, workspaceThreads, scratchProjectKeys, withVisit } =
    usePacSidebarThreads(true);
  const todos = useThreadTodoStore((s) => s.todoThreadKeys);
  const visibleProjects = new Map(
    workspaceProjects
      .filter((project) => !project.archivedAt)
      .map((project) => [pacProjectKey(project), project]),
  );
  const items: PacAttentionThread[] = [];
  for (const thread of workspaceThreads) {
    const key = pacProjectKey({ environmentId: thread.environmentId, id: thread.projectId });
    const project = visibleProjects.get(key);
    if (!project) continue;
    // Subagent branches never count as separate work or chat reminders.
    if (thread.lineage.relationshipToParent === "subagent") continue;
    const chat = scratchProjectKeys.has(key);
    // Chats shows the current computer's own list.
    if (chat && chatHost && thread.environmentId !== chatHost) continue;
    const row = withVisit(thread);
    const status = resolvePacThreadStatus(row);
    // A runtime failure without a failed run can't be marked read, so it never counts.
    const settled = (status === "failed" || status === "limited") && !hasUnseenRunFailure(row);
    const attention = pacThreadAttention(
      settled ? "idle" : status,
      todos[pacThreadKey(thread)] === true,
    );
    if (attention) items.push({ thread, projectTitle: project.title, attention, chat });
  }
  return items;
}
