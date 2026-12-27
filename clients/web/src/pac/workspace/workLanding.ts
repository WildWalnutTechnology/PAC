import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";

import { sortScopedProjectsForSidebar } from "~/components/Sidebar.logic";
import { useComposerDraftStore, type DraftSessionState } from "~/composerDraftStore";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readDelegatedUnderParent, readProjects, type useServerConfigs } from "~/state/entities";
import { environmentShell } from "~/state/shell";
import { environmentThreadShells, environmentThreadStateAtom } from "~/state/threads";
import { isThreadPoppedOut } from "~/threadPopoutStore";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  type ThreadRouteTarget,
} from "~/threadRoutes";
import { isBotProject, isBotThread } from "../bots/botProjects.logic";
import { sortPacThreadsByActivity } from "../shell/workspaceSidebar.logic";
import { matchesPacWorkspace, workspaceItems } from "../workspaceScope";

type Configs = ReturnType<typeof useServerConfigs>;

declare module "@tanstack/react-router" {
  interface HistoryState {
    pacWorkEntry?: boolean;
  }
}

/** Both a rail click and a direct visit to /pac/bots/work use the same visible sessions. */
export function resolveWorkLanding(input: {
  readonly environmentId: EnvironmentId | null;
  readonly configs: Configs;
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly saved: ThreadRouteTarget | null;
  readonly draft: DraftSessionState | null;
  readonly promoted: ScopedThreadRef | null;
}): { project: EnvironmentProject | undefined; target: ThreadRouteTarget | null } {
  const { environmentId, configs, saved, draft, promoted } = input;
  const projects = input.projects.filter(
    (project) =>
      (environmentId === null || project.environmentId === environmentId) &&
      !project.archivedAt &&
      !isBotProject(project) &&
      !isScratchProject(project, configs.get(project.environmentId)?.scratchWorkspaceRoot),
  );
  const threads = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  }).filter(
    (thread) =>
      (environmentId === null || thread.environmentId === environmentId) && !isBotThread(thread),
  );
  const ref = saved?.kind === "server" ? saved.threadRef : promoted;
  const savedThread =
    ref && threads.find((t) => t.environmentId === ref.environmentId && t.id === ref.threadId);
  const session = savedThread ?? draft;
  const remembered =
    session &&
    projects.find((p) => p.environmentId === session.environmentId && p.id === session.projectId);
  if (remembered && draft && !promoted && saved?.kind === "draft") {
    return { project: remembered, target: saved };
  }
  const project = remembered ?? sortScopedProjectsForSidebar(projects, threads, "updated_at")[0];
  const latest =
    (remembered && savedThread) ||
    (project &&
      sortPacThreadsByActivity(
        threads.filter(
          (t) => t.environmentId === project.environmentId && t.projectId === project.id,
        ),
      )[0]);
  return {
    project,
    target: latest
      ? { kind: "server", threadRef: scopeThreadRef(latest.environmentId, latest.id) }
      : null,
  };
}

function hasLiveShell(environmentId: EnvironmentId) {
  return isThreadRouteSnapshotAuthoritative(
    appAtomRegistry.get(environmentShell.statusAtom(environmentId)),
  );
}

/** Start the same detail stream that the conversation will mount. Reconnects and
 * pop-outs must keep their ordinary route gates and ownership. */
export function mountLiveThread(ref: ScopedThreadRef) {
  const { environmentId, threadId } = ref;
  return matchesPacWorkspace(environmentId) &&
    !isThreadPoppedOut(ref) &&
    hasLiveShell(environmentId)
    ? appAtomRegistry.mount(environmentThreadStateAtom(environmentId, threadId))
    : null;
}

/** Resolve on demand. The rail must not subscribe to every session while another page is open. */
export function openWorkFromRail(
  router: AnyRouter,
  environmentId: EnvironmentId,
  configs: Configs,
  saved: ThreadRouteTarget | null,
): Promise<void> | null {
  const { project, target } = readWorkLanding(environmentId, configs, saved);
  if (target) return openWorkTarget(router, target);
  // A partial shell may still be missing the project's last conversation.
  if (!project || !hasLiveShell(environmentId)) return null;
  return createNewThreadHandler(router)(scopeProjectRef(environmentId, project.id), {
    pacWorkEntry: true,
  }).then(() => undefined);
}

/** Phone and PC share project selection. Only the PC resumes a prior session. */
export function readWorkLanding(
  environmentId: EnvironmentId,
  configs: Configs,
  saved: ThreadRouteTarget | null,
) {
  const store = useComposerDraftStore.getState();
  return resolveWorkLanding({
    environmentId,
    configs,
    projects: readProjects(),
    threads: workspaceItems(
      appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom),
      environmentId,
    ),
    delegatedUnderParent: readDelegatedUnderParent(),
    saved,
    draft: saved?.kind === "draft" ? store.getDraftSession(saved.draftId) : null,
    promoted: saved?.kind === "draft" ? store.getPromotedDraftRedirect(saved.draftId) : null,
  });
}

export async function openWorkTarget(
  router: AnyRouter,
  target: ThreadRouteTarget,
  replace = false,
) {
  if (target.kind === "draft") {
    return router.navigate({
      to: "/draft/$draftId",
      params: { draftId: target.draftId },
      replace,
      state: { pacWorkEntry: true },
    });
  }
  const release = mountLiveThread(target.threadRef);
  try {
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(target.threadRef),
      replace,
      state: { pacWorkEntry: true },
    });
  } finally {
    release?.();
  }
}
