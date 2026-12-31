import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadConnectionStatus,
  threadFollowsConnection,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { isBotThread } from "../bots/botProjects.logic";
import type { FactorySession } from "./FactoryBoard";

type FactoryThread = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "projectId" | "title" | "updatedAt" | "archivedAt" | "deletedAt"
> &
  Parameters<typeof resolveThreadListStatus>[0] & {
    readonly lineage: Pick<
      EnvironmentThreadShell["lineage"],
      "parentThreadId" | "relationshipToParent" | "sideChat" | "workflowStep"
    >;
    readonly modelSelection: Pick<EnvironmentThreadShell["modelSelection"], "instanceId">;
    readonly source?:
      | (Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest"> & {
          readonly tags?: ReadonlyArray<string> | undefined;
        })
      | undefined;
  };

/** What a session's card says while the session works, as its sidebar row does. */
function liveState(thread: FactoryThread): Pick<FactorySession, "phase" | "connection"> {
  // Work delegated to another computer counts, though the thread itself is done.
  if (!threadFollowsConnection(thread) && !thread.remoteWorking) return {};
  switch (resolveThreadListStatus(thread)) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return { phase: "waiting" };
    case "connecting":
    case "reconnecting":
    case "offline":
      return { phase: "running", connection: resolveThreadConnectionStatus(thread) ?? undefined };
    case "preparing":
      return { phase: "starting" };
    default:
      return { phase: "running" };
  }
}

/** The computer's sessions, newest first. The board gives a card to those with a `phase` that are not `internal`. */
export function factorySessions<T extends FactoryThread>(
  threads: readonly T[],
  environmentId: string,
  scratchProjectId?: string,
) {
  const own = threads.filter((t) => t.environmentId === environmentId && !t.deletedAt);
  const byId = new Map<string, T>(own.map((t) => [t.id, t]));
  // Bots, side chats and workflow steps show elsewhere, and so do the subagents under them.
  const internal = (thread: T) => {
    const seen = new Set<string>();
    for (let t: T | undefined = thread; t && !seen.has(t.id);) {
      if (isBotThread(t) || t.lineage.sideChat === true || t.lineage.workflowStep === true)
        return true;
      seen.add(t.id);
      const { relationshipToParent, parentThreadId }: FactoryThread["lineage"] = t.lineage;
      t =
        relationshipToParent === "subagent" && parentThreadId
          ? byId.get(parentThreadId)
          : undefined;
    }
    return false;
  };
  return own
    .map((thread) => ({
      id: thread.id,
      title: thread.title,
      projectId: thread.projectId === scratchProjectId ? null : thread.projectId,
      owner: thread.modelSelection.instanceId,
      subagent: thread.lineage.relationshipToParent === "subagent",
      time: thread.updatedAt,
      internal: !!thread.archivedAt || internal(thread),
      ...liveState(thread),
    }))
    .filter((session) => !session.subagent || session.phase)
    .sort((a, b) => b.time.localeCompare(a.time));
}
