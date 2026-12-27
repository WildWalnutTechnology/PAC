import { BotAvatar } from "@pac/mascot";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { BotIcon, ChevronDownIcon, ChevronRightIcon, PinIcon } from "lucide-react";
import { use, useState, type ReactNode } from "react";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import type { Project, SidebarThreadSummary } from "~/types";
import { useThreadTodoStore } from "~/threadTodoStore";
import { projectBotState } from "../bots/ProjectBotRows";
import { AgentStrip, WorkspaceThreadFamily } from "../shell/AgentStrip";
import { PacModelIconStack } from "../shell/PacSidebarVisuals";
import { PacThreadRenameInput } from "../shell/PacThreadRow";
import { EmptyWorkspaceLead, WorkProjectMembers, useWorkspaceBots } from "../shell/WorkProjectBots";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import {
  PAC_THREADS_INITIAL_COUNT,
  pacThreadActivityMs,
  pacThreadKey,
  resolvePacThreadModelKinds,
  resolvePacThreadProviderStack,
  workspaceBranchRows,
} from "../shell/workspaceSidebar.logic";
import { PhoneDrawerContext } from "./navigation";
import type { PhoneProject } from "./PhoneProjectCard";
import { PhoneTaskIcon } from "./PhoneTaskIcon";
import type { WorkPanel } from "./PhoneWorkActivity";
import { taskGroup } from "./taskGroups";
import { useItemMenuGesture } from "./useItemMenuGesture";
import "./phoneWorkspaceCard.css";

type CardProps = {
  node: PhoneProject;
  panel: WorkPanel;
  activeThreadKey: string | null;
  onOpen: () => void;
  toggle: () => void;
  visibleCount: number | undefined;
  more: () => void;
  children: (hasLead: boolean | null, manageLead: (() => void) | undefined) => ReactNode;
  canOperate: boolean;
};

export function PhoneWorkspaceCard(props: CardProps) {
  const gt = useGT();
  const drawer = use(PhoneDrawerContext);
  const { node, panel } = props;
  const { project, expanded } = node;
  const [visible, setVisible] = useState(false);
  const observe = (element: HTMLElement | null) => {
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      {
        rootMargin: "320px",
      },
    );
    observer.observe(element);
    return () => observer.disconnect();
  };
  const {
    lead,
    members,
    pending: loadingTeam,
  } = useWorkspaceBots(visible && panel.workspaceBots ? project : undefined);
  const pending = loadingTeam || (!visible && !!panel.workspaceBots && !!project.workspaceRoot);
  const offline = node.computer?.phase !== "connected";
  const manageLead =
    props.canOperate && panel.workspaceBots?.onLead && project.workspaceRoot && !offline
      ? () => panel.workspaceBots?.onLead?.(project)
      : undefined;
  const team = {
    selectedBotId: panel.workspaceBots?.selectedBotId,
    onOpen: (id: string) => panel.workspaceBots?.onOpen(project, id),
    offline,
  };
  const hold = useItemMenuGesture<Project>("data-pac-project-key", (entry, point) =>
    panel.onProjectMenu?.(entry, point),
  );
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <article data-phone-project="workspace" ref={observe}>
      <header className="flex min-h-12 items-center">
        {lead ? (
          <button
            type="button"
            className="grid size-12 shrink-0 place-items-center"
            aria-label={gt`Lead bot` + " · " + lead.name}
            onClick={() => team.onOpen(lead.botId)}
          >
            <BotAvatar
              bot={lead}
              size={drawer ? 30 : 46}
              motion={false}
              state={projectBotState(lead, offline)}
            />
          </button>
        ) : (
          <EmptyWorkspaceLead pending={pending} compact onClick={manageLead} />
        )}
        <button
          type="button"
          className="flex min-h-11 min-w-0 items-center gap-2 ps-2 text-start"
          data-pac-project-key={node.key}
          {...hold.bind(project, !!panel.onProjectMenu)}
          onClick={props.onOpen}
        >
          <span data-work-body="" className="truncate font-semibold">
            {project.title}
          </span>
          {!drawer && project.pinnedAt && (
            <PinIcon
              size={14}
              aria-label={gt`Pinned`}
              className="shrink-0 text-(--pac-touch-quiet)"
            />
          )}
        </button>
        <button
          type="button"
          className="flex min-h-11 min-w-11 flex-1 items-center ps-1.5 text-(--pac-touch-quiet)"
          aria-expanded={expanded}
          aria-label={(expanded ? gt`Collapse` : gt`Expand`) + " · " + project.title}
          onClick={props.toggle}
        >
          <Chevron size={16} />
        </button>
        {props.children(pending ? null : !!lead, manageLead)}
      </header>
      {expanded && (
        <>
          {members.length > 0 && <WorkProjectMembers lead={lead} members={members} {...team} />}
          <WorkspaceThreads {...props} visible={visible} />
        </>
      )}
    </article>
  );
}

function WorkspaceThreads({
  node,
  panel,
  activeThreadKey,
  more,
  visible,
  visibleCount = PAC_THREADS_INITIAL_COUNT,
}: CardProps & { visible: boolean }) {
  const gt = useGT();
  const drawer = use(PhoneDrawerContext);
  const locale = useLocale();
  const m = useMessages();
  const { environmentId, id } = node.project;
  const shelf = useOlderSettledShelf({
    scopes: [{ environmentId, projectIds: [id] }],
    expanded: visible,
    visibleCount,
  });
  const history = shelf.environments.get(environmentId);
  const hasHistory = (history?.older?.counts.get(id) ?? 0) > 0;
  useOlderSettledShelfGrowth(
    { ...shelf, visibleCount: visible && hasHistory ? visibleCount : 0 },
    node.visibleGroups,
  );
  const remote = hasHistory && history?.pages.frontier != null;
  const todo = useThreadTodoStore((state) => state.todoThreadKeys);
  const hold = useItemMenuGesture<SidebarThreadSummary>("data-pac-thread-key", (thread, point) =>
    panel.onThreadMenu(thread.environmentId, thread.id, point),
  );
  const groupOf = (thread: SidebarThreadSummary) =>
    taskGroup(panel.resolveStatus(thread), todo[pacThreadKey(thread)]);
  // Keep an outstanding decision visible even when the group falls beyond the first page.
  const waiting = node.hiddenCount
    ? node.allGroups?.find(
        (group) =>
          groupOf(group.root) === "attention" ||
          group.branches.some((thread) => groupOf(thread) === "attention"),
      )
    : undefined;
  const extra = waiting && !node.visibleGroups.includes(waiting);
  const groups = extra ? [waiting, ...node.visibleGroups] : node.visibleGroups;
  const row = (thread: SidebarThreadSummary, agent = false) => {
    const key = pacThreadKey(thread);
    const status = panel.resolveStatus(thread);
    const group = groupOf(thread);
    const providers = panel.providerEntriesByEnvironment?.get(thread.environmentId);
    const providersForThread =
      providers &&
      resolvePacThreadProviderStack(thread)
        .map((id) => providers.get(id))
        .filter((item) => item !== undefined);
    if (panel.renamingThreadKey === key) {
      return (
        <PacThreadRenameInput
          key={key}
          initialTitle={thread.title}
          onCancel={panel.onRenameCancel}
          onCommit={(name) => panel.onRenameCommit(thread.environmentId, thread.id, name)}
        />
      );
    }
    return (
      <button
        key={key}
        type="button"
        data-pac-thread-key={key}
        data-phone-thread={agent ? "agent" : "session"}
        aria-current={activeThreadKey === key ? "page" : undefined}
        {...hold.bind(thread, true)}
        onClick={() => panel.onOpenThread(thread.environmentId, thread.id)}
      >
        {group ? (
          <PhoneTaskIcon
            thread={thread}
            status={status}
            group={group}
            label={
              thread.hasPendingApprovals
                ? gt`Waiting for approval`
                : group === "attention"
                  ? gt`Needs your attention`
                  : group === "running"
                    ? gt`In progress`
                    : gt`Ready to review`
            }
          />
        ) : drawer ? null : agent ? (
          <BotIcon size={15} className="shrink-0" />
        ) : (
          <PacModelIconStack
            kinds={resolvePacThreadModelKinds(thread)}
            providerEntries={providersForThread}
            className="shrink-0 text-(--pac-touch-quiet)"
            size={16}
          />
        )}
        <span data-work-session="" className="min-w-0 truncate">
          {thread.title}
        </span>
        {thread.pinnedAt && (
          <PinIcon
            size={14}
            aria-label={gt`Pinned`}
            className="shrink-0 text-(--pac-touch-quiet)"
          />
        )}
        {!drawer && !agent && (
          <time
            data-work-time=""
            className="ms-auto shrink-0 tabular-nums text-(--pac-touch-quiet)"
          >
            {pacRelativeTimeLabel(pacThreadActivityMs(thread), panel.nowMs, m, locale)}
          </time>
        )}
      </button>
    );
  };
  return (
    <div data-phone-workspace-sessions="">
      {groups.map((group) => (
        <div key={pacThreadKey(group.root)}>
          {visible && <WorkspaceThreadFamily root={group.root} />}
          {row(group.root)}
          {workspaceBranchRows(group).map((branch) => (
            <div
              key={branch.key}
              data-phone-fork=""
              style={{ marginInlineStart: Math.min(branch.depth - 1, 3) * 16 }}
            >
              {branch.agents ? (
                <AgentStrip activeKey={activeThreadKey}>
                  {branch.threads.map((thread) => row(thread, true))}
                </AgentStrip>
              ) : (
                branch.threads.map((thread) => row(thread))
              )}
            </div>
          ))}
        </div>
      ))}
      {!groups.length && !shelf.loading && !shelf.failed && (
        <p className="px-4 py-3 text-sm text-(--pac-touch-quiet)">{gt`No threads yet`}</p>
      )}
      {(node.hiddenCount > (extra ? 1 : 0) || remote || shelf.failed) && (
        <button
          type="button"
          className="flex min-h-11 w-full items-center ps-10 text-sm text-(--pac-touch-quiet)"
          disabled={shelf.loading}
          onClick={shelf.failed ? shelf.retry : more}
        >
          {shelf.loading ? (
            gt`Loading…`
          ) : shelf.failed ? (
            gt`Retry`
          ) : (
            <T context="PAC sidebar: list more threads of this project">Show more</T>
          )}
        </button>
      )}
    </div>
  );
}
