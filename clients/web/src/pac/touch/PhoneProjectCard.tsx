import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { part, plural, useGT, useLocale, useMessages } from "gt-react";
import { FolderIcon, GitBranchIcon, PinIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";
import { useThreadTodoStore } from "~/threadTodoStore";
import type { Project, SidebarThreadSummary } from "~/types";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import {
  pacProjectKey,
  pacThreadKey,
  pacThreadActivityMs,
  resolvePacThreadStatus,
  type PacProjectNode,
  type PacThreadStatus,
} from "../shell/workspaceSidebar.logic";
import { TouchIcon } from "./TouchIcon";
import { PhoneTaskIcon } from "./PhoneTaskIcon";
import { taskGroup, taskPriority, type TaskGroup } from "./taskGroups";
import { useItemMenuGesture } from "./useItemMenuGesture";
import "./phoneWork.css";

export type PhoneProject = PacProjectNode<Project, SidebarThreadSummary>;

export function useProjectStatus(project: Project | undefined) {
  return useEnvironmentQuery(
    project?.workspaceRoot
      ? vcsEnvironment.status({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        })
      : null,
    useMessages(),
  );
}

function WorkspaceIcon() {
  return <TouchIcon name="work" size={40} />;
}

export function PhoneProjectCard({
  node,
  activeThreadKey,
  device,
  onOpen,
  onOpenThread,
  onReview,
  onHold,
  resolveStatus = resolvePacThreadStatus,
  children,
  now,
}: {
  readonly node: PhoneProject;
  readonly activeThreadKey?: string | null;
  readonly device?: string | undefined;
  readonly onOpen: () => void;
  readonly onOpenThread: (thread: SidebarThreadSummary) => void;
  readonly onReview: () => void;
  readonly onHold?: ((project: Project, point: { x: number; y: number }) => void) | undefined;
  readonly resolveStatus?: (thread: SidebarThreadSummary) => PacThreadStatus;
  readonly children: ReactNode;
  readonly now: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const { project, allThreads } = node;
  const gesture = useItemMenuGesture<Project>("data-pac-project-key", (entry, point) =>
    onHold?.(entry, point),
  );
  const [visible, setVisible] = useState(false);
  const observe = (element: HTMLElement | null) => {
    if (!element) return;
    // Reuse the VCS cache for visible projects without opening every checkout on entry.
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(Boolean(entry?.isIntersecting)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  };
  const repo = useProjectStatus(
    visible && node.computer?.phase === "connected" ? project : undefined,
  ).data;
  const todo = useThreadTodoStore((state) => state.todoThreadKeys);
  const { latest, group, status } = allThreads.reduce<{
    status?: PacThreadStatus;
    latest?: SidebarThreadSummary;
    group: TaskGroup | null;
  }>(
    (summary, thread) => {
      const status = resolveStatus(thread);
      const group = taskGroup(status, todo[pacThreadKey(thread)]);
      const order = taskPriority(group) - taskPriority(summary.group);
      if (
        !summary.latest ||
        order > 0 ||
        (order === 0 && pacThreadActivityMs(thread) > pacThreadActivityMs(summary.latest))
      )
        return { latest: thread, group, status };
      return summary;
    },
    { group: null },
  );
  const changes = repo?.isRepo && repo.hasWorkingTreeChanges ? repo.workingTree : null;
  const count = changes?.fileCount ?? changes?.files.length ?? 0;
  const detail =
    changes && count > 0
      ? gt`${plural({ count }, { "=1": "1 file to review", other: part`${{ count }} files to review` })}`
      : null;
  const branch = repo?.refName ?? latest?.branch;
  const info = [branch, device].filter(Boolean).join(" · ") || project.workspaceRoot;
  const InfoIcon = branch ? GitBranchIcon : FolderIcon;
  return (
    <article data-phone-project="" className="min-w-0 px-4 pb-2.25" ref={observe}>
      <div className="flex min-h-[75px] items-center gap-2">
        <button
          data-pac-project-key={pacProjectKey(project)}
          type="button"
          onClick={onOpen}
          className="flex min-h-[68px] min-w-0 flex-1 items-center gap-2.75 text-start"
          {...gesture.bind(project, Boolean(onHold))}
        >
          {project.projectIcon || project.faviconPath ? (
            <ProjectFavicon
              project={project}
              fallbackIcon={WorkspaceIcon}
              defer
              className="size-10 shrink-0 rounded-xl"
            />
          ) : (
            <WorkspaceIcon />
          )}
          <span className="min-w-0 flex-1">
            <span data-work-project-title="" className="flex items-center gap-1.5">
              <span className="truncate">{project.title}</span>
              {project.pinnedAt && (
                <PinIcon
                  className="shrink-0 text-(--pac-touch-quiet)"
                  size={14}
                  aria-label={gt`Pinned`}
                />
              )}
            </span>
            <span className="mt-0.5 flex items-center gap-1.25 text-sm/4.75 text-(--pac-touch-quiet)">
              <InfoIcon size={15} className="shrink-0" />
              <span className="truncate">{info}</span>
            </span>
          </span>
        </button>
        {children}
      </div>
      <div className="border-t border-border">
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-3 text-start"
          aria-current={latest && activeThreadKey === pacThreadKey(latest) ? "page" : undefined}
          onClick={() => (latest ? onOpenThread(latest) : onOpen())}
        >
          <PhoneTaskIcon
            thread={latest}
            status={status}
            group={group}
            label={
              latest?.hasPendingApprovals
                ? gt`Waiting for approval`
                : group === "attention"
                  ? gt`Needs your attention`
                  : group === "running"
                    ? gt`In progress`
                    : group === "review"
                      ? gt`Ready to review`
                      : undefined
            }
          />
          <span data-work-session="" className="min-w-0 flex-1 truncate">
            {latest?.title || gt`No threads yet`}
          </span>
          {latest && (
            <time data-work-time="" className="max-w-[30%] truncate text-(--pac-touch-quiet)">
              {pacRelativeTimeLabel(pacThreadActivityMs(latest), now, m, locale, "relative")}
            </time>
          )}
        </button>
        {changes && detail && (
          <button
            type="button"
            data-work-secondary=""
            className="flex min-h-11 w-full items-center gap-3 text-start text-(--pac-touch-quiet)"
            onClick={onReview}
          >
            <PullRequestGlyph.pullRequest className="shrink-0" size={19} strokeWidth={1.65} />
            <span className="min-w-0 flex-1 truncate">{detail}</span>
            <PhoneDiffCount additions={changes.insertions} deletions={changes.deletions} />
          </button>
        )}
      </div>
    </article>
  );
}

export function PhoneDiffCount({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span dir="ltr" className="flex shrink-0 gap-3 text-sm/4.75 font-medium tabular-nums">
      <span data-work-added="">+{additions}</span>
      <span data-work-removed="">−{deletions}</span>
    </span>
  );
}
