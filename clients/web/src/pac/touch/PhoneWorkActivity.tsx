import { useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import { useThreadTodoStore } from "~/threadTodoStore";
import type { Project, SidebarThreadSummary } from "~/types";
import { PAC_THREAD_STATUS_LABELS, PacThreadRenameInput } from "../shell/PacThreadRow";
import type { PacWorkspacePanelProps } from "../shell/PacWorkspacePanel";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import {
  pacThreadActivityMs,
  pacThreadKey,
  type PacThreadStatus,
} from "../shell/workspaceSidebar.logic";
import type { PhoneProject } from "./PhoneProjectCard";
import type { WorkTaskFilter } from "./phoneWorkNavigation";
import { PhoneTaskIcon } from "./PhoneTaskIcon";
import { taskGroup, taskPriority, type TaskGroup } from "./taskGroups";
import { useItemMenuGesture } from "./useItemMenuGesture";

export type WorkPanel = PacWorkspacePanelProps<Project, SidebarThreadSummary>;
type Task = {
  title: string;
  thread: SidebarThreadSummary;
  status: PacThreadStatus;
  group: TaskGroup | null;
};

export function WorkSessions({
  panel,
  nodes,
  query,
  projectLimit,
  filter = "all",
  onFilter,
}: {
  panel: WorkPanel;
  nodes: readonly PhoneProject[];
  query?: string;
  projectLimit?: number;
  filter?: WorkTaskFilter | undefined;
  onFilter?: (filter: WorkTaskFilter) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const todo = useThreadTodoStore((state) => state.todoThreadKeys);
  const project = projectLimit !== undefined;
  const search = !project && query !== undefined;
  const needle = query?.trim().toLocaleLowerCase();
  const gesture = useItemMenuGesture<SidebarThreadSummary>("data-pac-thread-key", (thread, point) =>
    panel.onThreadMenu(thread.environmentId, thread.id, point),
  );
  const tasks = nodes
    .flatMap(({ project, allThreads }) =>
      allThreads.flatMap((thread): Task[] => {
        if (thread.lineage.relationshipToParent === "subagent") return [];
        if (needle && !thread.title.toLocaleLowerCase().includes(needle)) return [];
        const status = panel.resolveStatus(thread);
        return [
          {
            title: project.title,
            thread,
            status,
            group: taskGroup(status, todo[pacThreadKey(thread)]),
          },
        ];
      }),
    )
    .sort(
      (a, b) =>
        (search ? 0 : taskPriority(b.group) - taskPriority(a.group)) ||
        pacThreadActivityMs(b.thread) - pacThreadActivityMs(a.thread),
    );
  // Apply the page size after ranking. A quiet but unanswered approval can otherwise
  // disappear behind a full page of newer completed turns.
  const visible = project ? tasks.slice(0, projectLimit) : tasks;
  const labels = {
    all: gt`All`,
    attention: gt({ context: "PAC phone chat filter" })`Pending`,
    running: gt`Running`,
    completed: gt`Completed`,
  };
  const sections = search
    ? [{ label: gt`Threads`, rows: tasks }]
    : [
        {
          filter: "attention",
          label: gt`Needs your attention`,
          rows: visible.filter((task) => task.group === "attention"),
        },
        {
          filter: "completed",
          label: gt`Ready to review`,
          rows: visible.filter((task) => task.group === "review"),
        },
        {
          filter: "running",
          label: gt`In progress`,
          rows: visible.filter((task) => task.group === "running"),
        },
        {
          filter: "completed",
          label: project ? gt`Recent` : labels.completed,
          rows: visible.filter(
            (task) => !task.group && (project || task.thread.latestRun?.status === "completed"),
          ),
        },
      ].filter((section) => filter === "all" || section.filter === filter);
  return (
    <>
      {onFilter && (
        <div data-phone-segments="" className="mt-4" role="group" aria-label={gt`Task status`}>
          {(["all", "attention", "running", "completed"] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => onFilter(key)}
            >
              {labels[key]}
            </button>
          ))}
        </div>
      )}
      {sections.every((section) => !section.rows.length) && (
        <p role="status" className="py-8 text-center text-sm text-(--pac-touch-quiet)">
          {project && !needle
            ? gt`No threads yet`
            : query === undefined
              ? gt`No tasks yet`
              : gt`No matching conversations`}
        </p>
      )}
      {sections.map(({ label, rows }) =>
        !rows.length ? null : (
          <section className={project ? "mt-5" : "mt-7"} key={label}>
            <h2
              data-work-section={query === undefined ? "" : undefined}
              className={
                query === undefined
                  ? "ms-[3px] mb-2"
                  : "mb-1 text-sm font-medium text-(--pac-touch-quiet)"
              }
            >
              {label}
            </h2>
            <ul>
              {rows.map(({ thread, title, status, group }) => {
                const key = pacThreadKey(thread);
                const pending = group === "attention" || status === "done";
                const statusText = thread.hasPendingApprovals
                  ? gt`Waiting for approval`
                  : status === "idle"
                    ? todo[key]
                      ? gt({ context: "PAC thread marked as to-do" })`To-do`
                      : thread.latestRun?.status === "completed"
                        ? gt`Completed`
                        : null
                    : status === "done"
                      ? gt`Ready to review`
                      : m(PAC_THREAD_STATUS_LABELS[status]);
                const detail =
                  statusText === label || (!search && status === "running") ? null : statusText;
                const meta = (project ? [detail, thread.branch] : [title, detail ?? thread.branch])
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <li key={key} className="flex min-h-[73px] items-center">
                    {panel.renamingThreadKey === key ? (
                      <PacThreadRenameInput
                        initialTitle={thread.title}
                        onCancel={panel.onRenameCancel}
                        onCommit={(name) =>
                          panel.onRenameCommit(thread.environmentId, thread.id, name)
                        }
                      />
                    ) : (
                      <button
                        type="button"
                        className="flex min-h-[73px] w-full min-w-0 items-center gap-3 text-start"
                        data-pac-thread-key={key}
                        aria-current={panel.activeThreadKey === key ? "page" : undefined}
                        {...gesture.bind(thread, true)}
                        onClick={() => panel.onOpenThread(thread.environmentId, thread.id)}
                      >
                        <PhoneTaskIcon thread={thread} status={status} group={group} />
                        <span className="flex min-h-[73px] min-w-0 flex-1 items-center gap-3 border-b border-border">
                          <span className="min-w-0 flex-1">
                            <span data-work-lead="" className="block truncate">
                              {thread.title}
                            </span>
                            {meta && (
                              <span className="mt-1 block truncate text-sm text-(--pac-touch-quiet)">
                                {meta}
                              </span>
                            )}
                          </span>
                          <span
                            data-work-time=""
                            className="flex max-w-[28%] flex-col items-end gap-1 text-(--pac-touch-quiet)"
                          >
                            <time className="w-full truncate">
                              {pacRelativeTimeLabel(
                                pacThreadActivityMs(thread),
                                panel.nowMs,
                                m,
                                locale,
                                "relative",
                              )}
                            </time>
                            {pending && !project && (
                              <span className="font-semibold text-(--pac-touch-blue)">1</span>
                            )}
                          </span>
                        </span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ),
      )}
    </>
  );
}

/** Match the desktop Work list's settled-session paging when a project has older threads. */
export function ProjectSessions({
  node,
  panel,
  query,
}: {
  node: PhoneProject;
  panel: WorkPanel;
  query: string;
}) {
  const gt = useGT();
  const { environmentId, id } = node.project;
  const [count, setCount] = useState(30);
  const shelf = useOlderSettledShelf({
    scopes: [{ environmentId, projectIds: [id] }],
    expanded: true,
    visibleCount: count,
  });
  const env = shelf.environments.get(environmentId);
  const history = (env?.older?.counts.get(id) ?? 0) > 0;
  useOlderSettledShelfGrowth({ ...shelf, visibleCount: history ? count : 0 }, node.allThreads);
  const needle = query.trim().toLocaleLowerCase();
  const matches = needle
    ? node.allThreads.filter((thread) => thread.title.toLocaleLowerCase().includes(needle)).length
    : node.allThreads.length;
  return (
    <>
      <WorkSessions panel={panel} nodes={[node]} query={query} projectLimit={count} />
      {(matches > count || (history && env?.pages.frontier != null) || shelf.failed) && (
        <button
          type="button"
          className="min-h-11 w-full text-(--pac-touch-blue)"
          disabled={shelf.loading}
          onClick={shelf.failed ? shelf.retry : () => setCount(count + 30)}
        >
          {shelf.loading ? gt`Loading…` : shelf.failed ? gt`Retry` : gt`Show more`}
        </button>
      )}
    </>
  );
}
