import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale, useMessages } from "gt-react";
import { ChevronRightIcon, LoaderCircleIcon } from "lucide-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import {
  useDelegatedUnderParent,
  useServerConfigs,
  useQuietThreadProjection,
} from "~/state/entities";
import { environmentProjects } from "~/state/projects";
import { liveShellEnvironmentIdsAtom } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { isBotProject, isBotThread } from "../bots/botProjects.logic";
import { isPacWeb } from "../product";
import { useCloudComputerChoices } from "../settings/useBridgeComputer";
import { WorkProgressCard } from "./WorkProgressCard";
import { threadProgress } from "./workProgress";
import { PacAttentionMark, usePacAttentionLabel } from "../shell/PacAttentionMark";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import { usePacAttentionThreads } from "../shell/usePacAttentionThreads";
import { useProjectOrganization } from "../shell/useProjectOrganization";
import {
  buildPacSidebarModel,
  pacProjectKey,
  pacThreadActivityMs,
  pacThreadKey,
  runningWorkStatus,
  sortPacThreadsByActivity,
  workspaceListThreads,
  type PacProjectNode,
} from "../shell/workspaceSidebar.logic";
import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import { enterWorkTask, usePacWorkspaceId } from "../workspaceScope";
import type { PacComputer } from "./computers.logic";
import { usePacComputers } from "./useComputers";
import { workTaskRoute, type WorkTaskTarget } from "./workTask";

export function RunningWork() {
  const gt = useGT();
  const current = usePacWorkspaceId();
  const computers = usePacComputers();
  const choices = useCloudComputerChoices(computers);
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const remote = isPacWeb() || document.documentElement.hasAttribute("data-pac-remote-boot");
  const sources = computers.filter(
    (computer) =>
      computer.environmentId === current ||
      (!remote &&
        (choices === null ||
          choices.some(
            (choice) => choice.environmentId === computer.environmentId && choice.canEnter,
          ))),
  );
  const online = sources.filter(
    (computer) => computer.status === "online" && live.has(computer.environmentId),
  );
  const ids = new Set(online.map((computer) => computer.environmentId));
  // The ordinary page hooks limit both lists to the entered computer.
  const configs = useServerConfigs();
  const projects = useAtomValue(environmentProjects.projectsAtom).filter(
    (project) =>
      ids.has(project.environmentId) &&
      !project.archivedAt &&
      !isBotProject(project) &&
      !isScratchProject(project, configs.get(project.environmentId)?.scratchWorkspaceRoot),
  );
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const delegatedUnderParent = useDelegatedUnderParent();
  const { workOrder, projectByThread } = useProjectOrganization(
    usePacWorkspaceSidebarStore((s) => s.userKey),
  );
  const model = buildPacSidebarModel({
    projects,
    threads: workspaceListThreads(threads, delegatedUnderParent, true).filter(
      (thread) =>
        ids.has(thread.environmentId) &&
        !isBotThread(thread) &&
        thread.lineage.relationshipToParent !== "subagent" &&
        runningWorkStatus(thread),
    ),
    projectByThread,
    projectOrder: workOrder,
    pinnedPlacement: "inline",
    computers: [],
    selectedComputerIds: null,
    grouping: "project",
    // A question can block an ordinary chat just as it can block a project session.
    scratchProjectKeys: new Set(
      projects
        .filter((project) =>
          isScratchProject(project, configs.get(project.environmentId)?.scratchWorkspaceRoot),
        )
        .map(pacProjectKey),
    ),
    collapsedProjectKeys: {},
    visibleCountByKey: {},
    activeThreadKey: null,
  });
  const syncing = sources.some(
    (computer) => computer.status !== "offline" && !ids.has(computer.environmentId),
  );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <header
        data-pac-section-header=""
        className={cn(
          "pac-sidebar-titlebar flex h-(--workspace-topbar-height) shrink-0 items-center border-b border-border px-5",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
      >
        <h1 className="text-sm font-semibold">{gt`Task overview`}</h1>
      </header>
      <main className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-5 py-6 [&:has(section)_[data-work-loading]]:hidden">
          <AttentionWork />
          {online.map((computer) => (
            <ComputerWork
              key={computer.environmentId}
              computer={computer}
              projects={model.projects.filter(
                (node) => node.project.environmentId === computer.environmentId,
              )}
            />
          ))}
          {syncing && <LoadingWork />}
          <p
            role="status"
            className="hidden py-12 text-center text-sm text-muted-foreground only:block"
          >
            {online.length ? gt`No active task` : gt`Offline`}
          </p>
        </div>
      </main>
    </div>
  );
}

/** Lists exactly the sessions the Work badge counts. Opening one marks it read. */
function AttentionWork() {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const nowMs = Date.parse(useNowMinute());
  const label = usePacAttentionLabel();
  const navigate = useNavigate();
  const items = new Map(
    usePacAttentionThreads()
      .filter((item) => !item.chat)
      .map((item) => [item.thread, item]),
  );
  if (!items.size) return null;
  return (
    <section data-work-attention="" className="min-w-0">
      <h2 className="mb-1 flex items-baseline gap-2 px-2 text-sm font-semibold">
        <span className="truncate">{gt`Needs your attention`}</span>
        <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">
          {items.size}
        </span>
      </h2>
      <ul className="mt-2 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
        {sortPacThreadsByActivity([...items.keys()]).map((thread) => {
          const { attention, projectTitle } = items.get(thread)!;
          const time = pacRelativeTimeLabel(
            pacThreadActivityMs(thread),
            toServerClock(thread.environmentId, nowMs),
            m,
            locale,
          );
          return (
            <li key={pacThreadKey(thread)}>
              <button
                type="button"
                onClick={() =>
                  void navigate(
                    workTaskRoute({ environmentId: thread.environmentId, threadId: thread.id }),
                  )
                }
                className="group flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{thread.title}</span>
                  <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <span aria-hidden className="flex">
                      <PacAttentionMark attention={attention} />
                    </span>
                    <span className="shrink-0 text-foreground">{label(attention)}</span>
                    <span className="truncate">
                      {[projectTitle, time].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden
                  size={16}
                  className="shrink-0 text-pac-dim group-hover:text-foreground"
                />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ComputerWork({
  computer,
  projects,
}: {
  computer: PacComputer;
  projects: readonly PacProjectNode<EnvironmentProject, EnvironmentThreadShell>[];
}) {
  const navigate = useNavigate();
  const current = usePacWorkspaceId();
  const { environmentId } = computer;
  const open = (target: WorkTaskTarget) => {
    if (current && current !== environmentId) enterWorkTask(target, computer.isLocal);
    else void navigate(workTaskRoute(target));
  };
  return projects.map(({ project, allThreads }) =>
    allThreads.length ? (
      <section key={pacProjectKey(project)} className="min-w-0">
        <h2 className="mb-1 flex items-baseline gap-2 px-2 text-sm font-semibold">
          <span className="truncate">{project.title}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">
            {computer.label}
          </span>
          <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">
            {allThreads.length}
          </span>
        </h2>
        {allThreads.map((thread) => (
          <ThreadWork
            key={thread.id}
            thread={thread}
            onOpen={() => open({ environmentId, threadId: thread.id })}
          />
        ))}
      </section>
    ) : null,
  );
}

function LoadingWork() {
  const gt = useGT();
  return (
    <LoaderCircleIcon
      aria-label={gt`Loading…`}
      data-work-loading=""
      className="mx-auto hidden size-4 text-muted-foreground first:block motion-safe:animate-spin"
    />
  );
}

function ThreadWork({ thread, onOpen }: { thread: EnvironmentThreadShell; onOpen: () => void }) {
  const detail = useQuietThreadProjection(scopeThreadRef(thread.environmentId, thread.id));
  const background = runningWorkStatus(thread) === "background";
  const progress = threadProgress(thread, detail?.projection, background);
  return (
    <WorkProgressCard
      key={thread.runtime?.activeRunId ?? thread.id}
      environmentId={thread.environmentId}
      title={thread.title}
      model={thread.modelSelection?.model}
      background={background}
      progress={progress}
      onOpen={onOpen}
    />
  );
}
