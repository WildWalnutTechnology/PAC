
import type { SpaceSummary } from "@t3tools/pac-contracts";
import { AgentStrip, WorkspaceThreadFamily } from "./AgentStrip";
import { SpaceSidebar } from "../space/SpaceSidebar";
import {
  WorkCategories,
  workCategoryLayout,
  type useWorkCategories,
  type WorkSectionTarget,
} from "./WorkCategories";
import {
  ArchiveIcon,
  ListChecksIcon,
  ListPlusIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useProjectOrganization } from "./useProjectOrganization";
import { moveRelative } from "../useOrderedDrag";
import {
  SidebarRowSlot,
  useSidebarRows,
  useSidebarVisit,
  type SidebarHistory,
} from "./SidebarRows";
import { ProjectBotCollapsedAvatars } from "../bots/ProjectBotRows";

import {
  useWorkspaceBots,
  WorkspaceLead,
  EmptyWorkspaceLead,
  WorkProjectMembers,
  type WorkspaceBotActions,
} from "./WorkProjectBots";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import {
  lazy,
  Suspense,
  useState,
  useRef,
  useImperativeHandle,
  useEffect,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";

import { flushSync } from "react-dom";
import { SidebarPointerSensor } from "~/components/Sidebar.pointer";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
} from "~/components/chat/threadContextDrag";
import { useStableCallback } from "~/hooks/useStableCallback";
import { openCommandPalette } from "~/commandPaletteBus";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

import {
  PacComputerCircleDock,
  WorkComputerList,
  PacComputerFilter,
  PacConnectionDot,
  PacLocalTag,
  pacConnectionTone,
  usePacConnectionLabel,
  type WorkComputerActions,
} from "./PacComputerFilter";
import {
  PacBranchConnectorList,
  PacFolderCurveSvg,
  PacModelIcon,
  PacProjectAddMenu,
  PacRowAction,
  PacSessionRail,
  pacBranchIndent,
  runRowAction,
  type PacBranchCurveItem,
} from "./PacSidebarVisuals";
import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { useThreadSelectionStore } from "~/threadSelectionStore";
import { useThreadTodoStore } from "~/threadTodoStore";

import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import { ProjectId, type EnvironmentId } from "@t3tools/contracts";
import { useOpenWorkspaceScreen, type WorkspaceScreenTarget } from "./WorkspaceScreen";
import { ScreenPreviewActions } from "./ScreenPreviewActions";
import { LocalScreenPreview } from "./LocalScreenPreview";
import { LiveDesktopThumbnail } from "../desktop/LiveDesktopThumbnail";
import { PacSidebarToolbar, ToolbarButton } from "./PacSidebarToolbar";
import { useItemMenuGesture } from "../touch/useItemMenuGesture";
import { usePacCompact, usePaperTouch } from "./pacPhone";
import { PacAttentionMark } from "./PacAttentionMark";
import { PacStatusDot } from "./PacStatusDot";
import { PacThreadRow, type PacThreadRowProps } from "./PacThreadRow";
import { pacRelativeTimeLabel } from "./relativeTimeLabel";
import { ChevronIcon, ComputerIcon, FilesIcon, FolderPlusIcon, PinIcon, PlusIcon } from "./icons";
import {
  buildPacChatModel,
  buildPacSidebarModel,
  canForkPacThread,
  nextPacVisibleCount,
  PAC_CHAT_SECTION_KEY,
  PAC_PINNED_SECTION_KEY,
  PAC_SCRATCH_SECTION_KEY,
  PAC_THREADS_INITIAL_COUNT,
  pacProjectKey,
  pacThreadKey,
  resolvePacThreadModelKinds,
  resolvePacThreadProviderStack,
  type PacAttention,
  type PacComputer,
  type PacProjectNode,
  type PacSidebarProject,
  type PacSidebarThread,
  workspaceBranchRows,
  type PacThreadBranchGroup,
  type PacThreadStatus,
  mostUrgentAttention,
  pacThreadAttention,
} from "./workspaceSidebar.logic";
import { useSidebarComputerCardsSetting } from "./sidebarComputerCardsSetting";
import { useWorkspaceTrees } from "./useWorkspaceTrees";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";

/** The device a project's work happens on, when a cloud computer's Agent does it over ssh. */
export interface PacProjectDevice {
  readonly name: string;
  /** The device this App runs on. */
  readonly isLocal: boolean;
  /** The cloud computer whose Agent controls it. */
  readonly cloudName: string;
}

/** A thread that exists only in the composer so far; it gets a row so the list shows where it will land. */
export interface PacDraftRow {
  readonly key: string;
  /** `null` puts it under "No project". */
  readonly projectKey: string | null;
}

export interface SpaceProjectSelection<P> {
  readonly onOpenBot?: (project: P, botId: string) => void;
  readonly onPin?: (project: P, pin: boolean) => void;
  readonly canPin?: (project: P) => boolean;
  readonly additionalSpaces?: readonly SpaceSummary[];
  readonly selectedSpaceId?: string | undefined;
  readonly onOpenSpace?: (id: string) => void;
  readonly additionalComputerId?: string | undefined;
  readonly onSearch?: () => void;
  readonly selectedKey: string | undefined;
  readonly onSelect: (project: P) => void;
  readonly renderCollaborators?: (project: P) => ReactNode;
  readonly onInvite?: (project: P) => void;
}

type WorkGroups = ReturnType<typeof useWorkCategories>;

export interface PacWorkspacePanelProps<P extends PacSidebarProject, T extends PacSidebarThread> {
  readonly projects: readonly P[];
  readonly threadOrderRef?: Ref<readonly string[]>;
  readonly sidebarHistory?: SidebarHistory;
  readonly projectsOnly?: boolean;
  readonly onTasks?: () => void;
  readonly tasksActive?: boolean;
  readonly spaceProject?: SpaceProjectSelection<P> | undefined;
  readonly threads: readonly T[];
  readonly listedThreads?: readonly T[];
  readonly computers: readonly PacComputer[];
  readonly providerEntriesByEnvironment?:
    | ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>
    | undefined;
  readonly scratchProjectKeys: ReadonlySet<string>;
  /** Projects that stand for a folder on one of the account's devices, by project key. */
  readonly computerIdByProjectKey?: ReadonlyMap<string, string>;
  readonly screenTargets?: ReadonlyMap<string, WorkspaceScreenTarget>;
  readonly deviceReconnectByGroup?: ReadonlyMap<string, () => void>;
  readonly workComputerActions?: WorkComputerActions | undefined;
  readonly onSetPinned?: (thread: T, pinned: boolean) => Promise<boolean>;
  readonly onMoveConversation?: (
    thread: T,
    target: P | null,
  ) => Promise<{ readonly key: string } | null>;
  readonly onMoveDraft?: (target: P | null) => void;
  readonly onNewThreadInProject?: (project: P) => void;
  readonly onNewQuickChatInProject?: (project: P) => void;
  /** Work list: each workspace's Bots, and "New bot" in its + menu. */
  readonly workspaceBots?: WorkspaceBotActions<P> | undefined;
  readonly onForkThread?: (thread: T) => void;
  /** The Work list: workspaces as folder cards, sorted into the person's groups. */
  readonly workGroups?: WorkGroups | undefined;
  readonly workActions?:
    | {
        readonly canPinProject: (project: P) => boolean;
        readonly unpinProject: (project: P) => Promise<void>;
        readonly canRefreshTitle: (thread: T) => boolean;
        readonly refreshTitle: (thread: T) => Promise<void>;
      }
    | undefined;
  readonly deviceByProjectKey?: ReadonlyMap<string, PacProjectDevice>;
  readonly activeThreadKey: string | null;
  readonly draft: PacDraftRow | null;
  /** Shown at the sidebar footer: the plan allowance left for the open thread's provider. */
  readonly quotaSummary?: ReactNode;
  readonly openAppComputer?: (id: EnvironmentId) => void;
  readonly localPreviewLabel?: string | undefined;
  readonly appComputer?: {
    label: string;
    environmentId: EnvironmentId;
    status: "online" | "connecting" | "offline";
    open: () => void;
    collapsePanel?: (() => void) | undefined;
  } | null;
  readonly newThreadShortcut: string | null;
  readonly nowMs: number;
  readonly renamingThreadKey: string | null;
  readonly renamingProjectKey?: string | null;
  readonly resolveStatus: (thread: T) => PacThreadStatus;
  readonly resolveAttention?: (thread: T, todo: boolean) => PacAttention | null;
  readonly onNewThread: () => void;
  readonly onNewProject: (
    target?: WorkSectionTarget,
    onSpaceCreated?: (key: string) => void,
  ) => void;
  readonly onCollapse: () => void;
  readonly onOpenThread: PacThreadRowProps["onOpen"];
  readonly onThreadMenu: (
    ...args: [...Parameters<PacThreadRowProps["onMenu"]>, fork?: () => void]
  ) => void;
  readonly onMultiThreadMenu?: (
    threadKeys: readonly string[],
    position: { readonly x: number; readonly y: number },
  ) => void;
  readonly onBulkArchiveThreads?: (threadKeys: readonly string[]) => void;
  readonly onBulkDeleteThreads?: (threadKeys: readonly string[]) => void;
  readonly onRenameCommit: PacThreadRowProps["onRenameCommit"];
  readonly onRenameCancel: PacThreadRowProps["onRenameCancel"];
  readonly onProjectMenu?: (
    project: P,
    position: { readonly x: number; readonly y: number },
  ) => void;
  readonly onProjectRenameCommit?: (project: P, title: string) => void;
  readonly onProjectRenameCancel?: () => void;
}

const SECTION_PINNED = "pinned";
const SECTION_SCRATCH = "scratch";
const SECTION_PROJECTS = "projects";
const SECTION_COMPUTERS = "work-computers";

const threadDropSelector = "[data-pac-drop-group], [data-pac-thread-group]";

function draggedRow(element: Element) {
  const row = element.closest<HTMLElement>("[draggable=true][data-pac-thread-group]");
  const key = row?.dataset.pacThreadKey ?? row?.dataset.pacDraftKey;
  const group = row?.dataset.pacThreadGroup;
  if (!row || !key || !group) return null;
  return {
    key,
    group,
    draft: !!row.dataset.pacDraftKey,
  };
}

function sidebarHit(list: HTMLElement, point: { x: number; y: number }) {
  const hit = document.elementFromPoint(point.x, point.y);
  if (!hit || !list.contains(hit) || hit.closest(threadDropSelector)) return hit;
  for (const offset of [-3, 3]) {
    const neighbor = document.elementFromPoint(point.x, point.y + offset);
    if (neighbor && list.contains(neighbor) && neighbor.closest(threadDropSelector))
      return neighbor;
  }
  return hit;
}

function targetProps(group: string, hovered: string | null) {
  return { "data-pac-drop-group": group, "data-pac-drop-active": hovered === group || undefined };
}

function SectionHeader(props: {
  readonly label: string;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly children?: ReactNode;
  readonly dropProps?: ReturnType<typeof targetProps> | undefined;
  readonly sectionKey?: string;
  readonly mark?: ReactNode;
}) {
  return (
    <div
      {...props.dropProps}
      data-pac-peek-section={props.sectionKey}
      className={cn(
        "flex shrink-0 items-center justify-between gap-2 pl-2 not-first:mt-pac-sidebar-section",
        props.children ? "min-h-9 pointer-coarse:min-h-13" : "min-h-8",
      )}
    >
      <button
        type="button"
        aria-expanded={!props.collapsed}
        className="flex min-h-8 min-w-0 items-center gap-1 rounded-lg text-left text-pac-sm leading-4.5 font-semibold text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
        onClick={props.onToggle}
      >
        <span className="truncate">{props.label}</span>
        <ChevronIcon direction={props.collapsed ? "right" : "down"} size={12} />
        {props.collapsed && props.mark}
      </button>
      {props.children}
    </div>
  );
}

function ShowMoreRow(props: {
  readonly nested: boolean;
  readonly compact?: boolean | undefined;
  readonly mark?: ReactNode;
  readonly onClick?: (() => void) | undefined;
  readonly onShowLess?: (() => void) | undefined;
}) {
  return (
    <li
      className={cn(
        "flex min-h-8 items-center gap-4",
        props.compact ? "pl-7" : "pl-8",
        props.nested && !props.compact && "ml-4",
      )}
    >
      {props.onClick ? (
        <button
          type="button"
          className="flex min-h-8 items-center gap-1.5 rounded-lg text-pac-sm leading-4.5 text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          onClick={props.onClick}
        >
          <T context="PAC sidebar: list more threads of this project">Show more</T>
          {props.mark}
        </button>
      ) : null}
      {props.onShowLess ? (
        <button
          type="button"
          className="min-h-8 rounded-lg text-pac-sm leading-4.5 text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          onClick={props.onShowLess}
        >
          <T>Show less</T>
        </button>
      ) : null}
    </li>
  );
}

function ProjectHistory(props: {
  readonly project: PacSidebarProject;
  readonly listed: readonly PacSidebarThread[];
  readonly visibleCount: number;
  readonly hasMoreLocal: boolean;
  readonly mark?: ReactNode;
  readonly compact?: boolean | undefined;
  readonly onMore: () => void;
  readonly onLess: () => void;
}) {
  const { environmentId, id } = props.project;
  const projectId = ProjectId.make(id);
  const shelf = useOlderSettledShelf({
    scopes: [{ environmentId, projectIds: [projectId] }],
    expanded: true,
    visibleCount: props.visibleCount,
  });
  const history = shelf.environments.get(environmentId);
  const hasHistory = (history?.older?.counts.get(projectId) ?? 0) > 0;
  useOlderSettledShelfGrowth(
    { ...shelf, visibleCount: hasHistory ? props.visibleCount : 0 },
    props.listed,
  );
  const hasMoreRemote = hasHistory && history?.pages.frontier != null;
  const hasMore = props.hasMoreLocal || hasMoreRemote;
  const canShowLess = props.visibleCount > PAC_THREADS_INITIAL_COUNT;
  return hasMore || canShowLess ? (
    <ShowMoreRow
      nested={!props.compact}
      compact={props.compact}
      mark={props.mark}
      onClick={hasMore ? (shelf.failed ? shelf.retry : props.onMore) : undefined}
      onShowLess={canShowLess ? props.onLess : undefined}
    />
  ) : null;
}

function ComputerBadge({ computer }: { readonly computer: PacComputer }) {
  const gt = useGT();
  const offline = pacConnectionTone(computer.phase) === "offline";
  return (
    <span
      data-pac-project-computer=""
      className={cn(
        "flex h-5 max-w-[60%] shrink-0 items-center gap-1 rounded-full border border-sidebar-foreground/12 px-1.5 text-xs leading-4",
        offline ? "text-sidebar-muted-foreground" : "text-sidebar-foreground",
      )}
    >
      <ComputerIcon
        machine={computer.machine}
        size={11}
        className={offline ? "text-sidebar-foreground/35" : "text-sidebar-muted-foreground"}
      />
      <span className="truncate">
        {computer.isLocal
          ? gt({ context: "PAC tag on the computer this App runs on" })`This computer`
          : computer.label}
      </span>
      {offline ? <PacConnectionDot phase={computer.phase} size="sm" /> : null}
    </span>
  );
}

function DeviceBadge({ device }: { readonly device: PacProjectDevice }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-pac-project-device
            className="flex h-5 max-w-[45%] shrink-0 items-center gap-1 rounded-full border border-sidebar-foreground/12 px-1.5 text-xs leading-4 text-sidebar-foreground"
          />
        }
      >
        <span className="truncate">
          {device.isLocal
            ? gt({ context: "PAC tag on the computer this App runs on" })`This computer`
            : device.name}
        </span>
        <span className="shrink-0 text-sidebar-muted-foreground">SSH</span>
      </TooltipTrigger>
      <TooltipPopup side="right">
        {gt`Controlled over SSH by the Agent of ${{ computer: device.cloudName }}`}
      </TooltipPopup>
    </Tooltip>
  );
}

function ProjectRenameInput(props: {
  readonly work?: boolean;
  readonly initialTitle: string;
  readonly onCommit: (title: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [title, setTitle] = useState(props.initialTitle);
  // Escape also blurs the field; only the first way out counts.
  const [settled, setSettled] = useState(false);
  const finish = (commit: boolean) => {
    if (settled) return;
    setSettled(true);
    if (commit) props.onCommit(title);
    else props.onCancel();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  };
  return (
    <input
      autoFocus
      aria-label={props.work ? gt`Workspace name` : gt`Project name`}
      className="h-8 min-w-0 flex-1 rounded-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring border border-sidebar-foreground/30 bg-sidebar px-1.5 text-sm font-medium text-sidebar-foreground outline-none"
      value={title}
      onChange={(event) => setTitle(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={() => finish(true)}
      onKeyDown={onKeyDown}
    />
  );
}

function ProjectFolderBranchGroup<T extends PacSidebarThread>(props: {
  readonly group: PacThreadBranchGroup<T>;
  readonly work: boolean;
  readonly activeThreadKey: string | null;
  readonly activeRootKey: string | null;
  readonly renderThreadRow: (
    thread: T,
    options: {
      readonly isBranch: boolean;
      readonly branchDepth?: number;
      readonly railActive: boolean;
      readonly onHoverChange?: ((hovered: boolean) => void) | undefined;
    },
  ) => ReactNode;
  readonly resolveStatus: (thread: T) => PacThreadStatus;
}) {
  const [hoveredBranchKey, setHoveredBranchKey] = useState<string | null>(null);
  const rootKey = pacThreadKey(props.group.root);
  const rows = workspaceBranchRows(props.group);
  const branchCurveItems: PacBranchCurveItem[] = rows.map(({ key, threads, depth }) => ({
    key,
    depth,
    active: threads.some((branch) => pacThreadKey(branch) === props.activeThreadKey),
    hovered: key === hoveredBranchKey,
    running: threads.some((branch) => {
      const status = props.resolveStatus(branch);
      return status === "running" || status === "background";
    }),
  }));

  return (
    <>
      {props.work && <WorkspaceThreadFamily root={props.group.root} />}
      {props.renderThreadRow(props.group.root, {
        isBranch: false,
        railActive: rootKey === props.activeRootKey,
      })}
      {rows.length > 0 && (
        <li className="min-w-0 list-none" data-pac-branch-container={rootKey}>
          <PacBranchConnectorList items={branchCurveItems}>
            {rows.map(({ key, threads, agents, depth }) => {
              const hover = (hovered: boolean) =>
                setHoveredBranchKey((current) =>
                  hovered ? key : current === key ? null : current,
                );
              const children = threads.map((branch) =>
                props.renderThreadRow(branch, {
                  isBranch: true,
                  branchDepth: depth,
                  railActive: false,
                  onHoverChange: hover,
                }),
              );
              return agents ? (
                <li
                  key={key}
                  data-pac-subagents=""
                  style={depth > 1 ? { marginInlineStart: pacBranchIndent(depth) } : undefined}
                  onMouseEnter={() => hover(true)}
                  onMouseLeave={() => hover(false)}
                >
                  <AgentStrip activeKey={props.activeThreadKey}>{children}</AgentStrip>
                </li>
              ) : (
                children
              );
            })}
          </PacBranchConnectorList>
        </li>
      )}
    </>
  );
}

interface ProjectReorderBindings {
  readonly cardProps: {
    readonly "data-pac-project-order-item": string;
    readonly "data-pac-project-dragging": "true" | undefined;
    readonly "data-project-drop-edge": "before" | "after" | undefined;
    readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
    readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
    readonly onDrop: (event: DragEvent<HTMLElement>) => void;
  };
  readonly handleProps: {
    readonly draggable: boolean;
    readonly "aria-keyshortcuts": string;
    readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
    readonly onDragEnd: () => void;
    readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
}

export function ProjectFolderCard<P extends PacSidebarProject, T extends PacSidebarThread>(props: {
  readonly phone?: {
    readonly open: () => void;
    readonly actions: ReactNode;
    readonly visible: boolean;
    readonly observe: (element: HTMLElement | null) => void | (() => void);
  };
  readonly node: PacProjectNode<P, T>;
  readonly dropProps?: ReturnType<typeof targetProps> | undefined;
  readonly reorder?: ProjectReorderBindings | undefined;
  readonly onNewThreadInProject: ((node: PacProjectNode<P, T>) => void) | undefined;
  readonly onForkThread: PacWorkspacePanelProps<P, T>["onForkThread"];
  readonly onNewQuickChatInProject: ((project: P) => void) | undefined;
  readonly bots?: WorkspaceBotActions<P> | undefined;
  readonly openComputer?: (() => void) | undefined;
  readonly device: PacProjectDevice | undefined;
  readonly showComputer: boolean;
  readonly renaming: boolean;
  readonly activeThreadKey: string | null;
  readonly work: boolean;
  readonly onUnpin: (() => Promise<void>) | undefined;
  readonly collapsedMark?: ReactNode;
  readonly draftNode?: ReactNode;
  readonly history?: ReactNode;
  readonly resolveStatus: (thread: T) => PacThreadStatus;
  readonly renderThreadRow: (
    thread: T,
    options: {
      readonly isBranch: boolean;
      readonly branchDepth?: number;
      readonly railActive: boolean;
      readonly onHoverChange?: ((hovered: boolean) => void) | undefined;
    },
  ) => ReactNode;
  readonly onToggle: (key: string, collapsed: boolean) => void;
  readonly onMenu:
    | ((project: P, position: { readonly x: number; readonly y: number }) => void)
    | undefined;
  readonly onRenameCommit: ((project: P, title: string) => void) | undefined;
  readonly onRenameCancel: (() => void) | undefined;
}) {
  const { node } = props;
  const compact = usePacCompact();
  const [unpinning, setUnpinning] = useState(false);
  const showPinAction = props.work && !compact && node.project.pinnedAt != null;
  const gesture = useItemMenuGesture<P>("data-pac-project-key", (project, point) =>
    props.onMenu?.(project, point),
  );
  const gt = useGT();
  const connectionLabel = usePacConnectionLabel();
  const tone = node.computer && pacConnectionTone(node.computer.phase);
  const offline = tone === "offline";
  const warning =
    node.computer && (offline || tone === "check-failed")
      ? (props.device?.name ?? node.computer.label) + " · " + connectionLabel(node.computer.phase)
      : undefined;
  const openMenu = (event: MouseEvent) => {
    if (!props.onMenu || props.renaming) return;
    event.preventDefault();
    props.onMenu(node.project, { x: event.clientX, y: event.clientY });
  };

  const groups = node.visibleGroups;
  const activeGroup =
    props.activeThreadKey === null
      ? undefined
      : groups.find(
          (group) =>
            pacThreadKey(group.root) === props.activeThreadKey ||
            group.branches.some((branch) => pacThreadKey(branch) === props.activeThreadKey),
        );
  const activeRootKey = activeGroup ? pacThreadKey(activeGroup.root) : null;
  const activeThreadInProject = activeGroup
    ? [activeGroup.root, ...activeGroup.branches].find(
        (item) => pacThreadKey(item) === props.activeThreadKey,
      )
    : undefined;
  const activeStatus = activeThreadInProject ? props.resolveStatus(activeThreadInProject) : "idle";
  const activeRootIsRunning = activeStatus === "running" || activeStatus === "background";
  const containsActive = activeGroup !== undefined || Boolean(props.draftNode);

  const deferred =
    !!props.phone && !props.phone.visible && !!props.bots && !!node.project.workspaceRoot;
  const {
    lead,
    members,
    pending: loadingBots,
    retry,
  } = useWorkspaceBots(props.bots ? node.project : undefined, deferred);
  // A card with no team lookup must use the empty lead and its shorter header.
  const pending = !!props.bots && !!node.project.workspaceRoot && (loadingBots || deferred);
  const openBot = (id: string) => props.bots?.onOpen(node.project, id);
  const selectedBotId = props.bots?.selectedBotId;
  const canManageBots =
    !!node.project.workspaceRoot && !offline && props.bots?.canManage?.(node.project) !== false;
  const manageLead =
    props.bots?.onLead && canManageBots && !pending && !retry
      ? () => props.bots?.onLead?.(node.project)
      : undefined;
  const hideBadge = props.work && !compact;
  const srComputerName = props.device
    ? props.device.isLocal
      ? gt({ context: "PAC tag on the computer this App runs on" })`This computer`
      : props.device.name
    : props.showComputer && node.computer !== null
      ? node.computer.isLocal
        ? gt({ context: "PAC tag on the computer this App runs on" })`This computer`
        : node.computer.label
      : null;

  const hasSessions =
    Boolean(props.draftNode) ||
    groups.length > 0 ||
    node.hiddenCount > 0 ||
    Boolean(props.phone && props.history);

  return (
    <li
      className="min-w-0"
      ref={props.phone?.observe}
      data-phone-team-deferred={deferred ? "" : undefined}
      data-pac-work-card={props.work ? "" : undefined}
      data-pac-folder-card=""
      data-pac-folder-active={containsActive ? "true" : undefined}
      {...props.dropProps}
      {...props.reorder?.cardProps}
      onContextMenu={openMenu}
    >
      <div data-pac-folder-top="">
        {lead ? (
          <WorkspaceLead
            lead={lead}
            offline={offline}
            selectedBotId={selectedBotId}
            onOpen={openBot}
          />
        ) : props.work ? (
          <EmptyWorkspaceLead
            pending={pending}
            onClick={manageLead}
            phone={!!props.phone}
            retry={retry}
          />
        ) : null}
        {props.renaming ? (
          <div data-pac-folder-tab="" data-pac-project-key={node.key}>
            <ChevronIcon
              direction={node.expanded ? "down" : "right"}
              size={13}
              className="shrink-0 text-sidebar-foreground/45"
            />
            <ProjectRenameInput
              work={props.work}
              initialTitle={node.project.title}
              onCommit={(title) => props.onRenameCommit?.(node.project, title)}
              onCancel={() => props.onRenameCancel?.()}
            />
          </div>
        ) : (
          <SharedTooltipTrigger
            side="right"
            label={
              <>
                {node.project.title}
                {hideBadge && srComputerName && !warning && (
                  <div className="text-xs text-pac-muted">{srComputerName}</div>
                )}
                {warning && <div className="text-xs text-pac-muted">{warning}</div>}
              </>
            }
            render={
              <button
                type="button"
                aria-expanded={props.phone ? undefined : node.expanded}
                aria-description={warning}
                data-pac-folder-tab=""
                className={cn(
                  "text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                  props.reorder && "cursor-grab active:cursor-grabbing",
                )}
                data-pac-project-key={node.key}
                {...props.reorder?.handleProps}
                {...(props.onMenu ? gesture.bind(node.project, true) : {})}
                onClick={props.phone?.open ?? (() => props.onToggle(node.key, node.expanded))}
              >
                {!props.phone && (
                  <ChevronIcon
                    direction={node.expanded ? "down" : "right"}
                    size={13}
                    className="shrink-0 text-sidebar-foreground/50"
                  />
                )}
                <span
                  className={cn(
                    "min-w-0 truncate text-sm leading-5 font-semibold",
                    !warning && "flex-1",
                    offline ? "text-sidebar-muted-foreground" : "text-sidebar-foreground",
                  )}
                >
                  {props.phone ? (
                    node.project.title
                  ) : (
                    node.project.title
                  )}
                </span>
                {warning && (
                  <TriangleAlertIcon
                    aria-hidden
                    size={14}
                    data-pac-connection-warning=""
                    className="shrink-0 text-warning"
                  />
                )}
                {node.project.pinnedAt != null && !showPinAction ? (
                  <PinIcon
                    size={11}
                    data-pac-project-pinned=""
                    className="shrink-0 text-sidebar-foreground/45"
                  />
                ) : null}
                {hideBadge ? (
                  srComputerName && <span className="sr-only"> {srComputerName}</span>
                ) : props.device ? (
                  <DeviceBadge device={props.device} />
                ) : props.showComputer && node.computer !== null ? (
                  <ComputerBadge computer={node.computer} />
                ) : null}
              </button>
            }
          />
        )}
        {props.phone && (
          <button
            type="button"
            aria-expanded={node.expanded}
            aria-label={(node.expanded ? gt`Collapse` : gt`Expand`) + " · " + node.project.title}
            className="flex size-11 shrink-0 self-center items-center justify-start rounded-lg ps-1.25 text-sidebar-muted-foreground active:bg-sidebar-row-hover"
            onClick={() => props.onToggle(node.key, node.expanded)}
          >
            <ChevronIcon direction={node.expanded ? "down" : "right"} size={18} />
          </button>
        )}
        <PacFolderCurveSvg />
        <div data-pac-folder-pocket="">
          {showPinAction &&
            !props.renaming &&
            (props.onUnpin && !offline ? (
              <PacRowAction
                label={gt`Unpin workspace`}
                data-pac-project-pinned=""
                disabled={unpinning}
                onClick={async () => {
                  if (unpinning || !props.onUnpin) return;
                  await runRowAction(props.onUnpin, setUnpinning);
                }}
              >
                <PinIcon />
              </PacRowAction>
            ) : (
              <PinIcon data-pac-project-pinned="" className="text-sidebar-muted-foreground" />
            ))}
          {props.openComputer && (
            <button
              type="button"
              data-pac-plus-btn=""
              data-pac-plus-surface="pocket"
              aria-label={gt`Open desktop` + " · " + node.project.title}
              disabled={offline}
              onClick={props.openComputer}
            >
              <ComputerIcon machine="desktop" size={16} />
            </button>
          )}
          {props.phone || props.onNewThreadInProject || props.onNewQuickChatInProject ? (
            <PacProjectAddMenu
              phoneActions={props.phone?.actions}
              projectTitle={node.project.title}
              onMore={
                (undefined)
              }
              onNewConversation={
                props.onNewThreadInProject ? () => props.onNewThreadInProject?.(node) : undefined
              }
              threads={node.allThreads}
              onFork={
                props.onForkThread
                  ? (thread) => {
                      if (!node.expanded) props.onToggle(node.key, false);
                      props.onForkThread?.(thread);
                    }
                  : undefined
              }
              onNewQuickChat={
                props.onNewQuickChatInProject
                  ? () => props.onNewQuickChatInProject?.(node.project)
                  : undefined
              }
              onLead={manageLead}
              hasLead={pending ? null : !!lead}
              onNewBot={
                props.bots && canManageBots ? () => props.bots?.onCreate(node.project) : undefined
              }
            />
          ) : null}
        </div>
      </div>

      {node.expanded && members.length > 0 && (
        <WorkProjectMembers
          lead={lead}
          members={members}
          selectedBotId={selectedBotId}
          onOpen={openBot}
          offline={offline}
        />
      )}
      {node.expanded ? (
        <div data-pac-folder-body="">
          {hasSessions ? (
            <PacSessionRail
              activeKey={props.draftNode ? "__draft__" : activeRootKey}
              activeIsRunning={activeRootIsRunning}
            >
              {props.draftNode}
              {groups.map((group) => (
                <ProjectFolderBranchGroup
                  key={pacThreadKey(group.root)}
                  group={group}
                  work={props.work && !props.phone}
                  activeThreadKey={props.activeThreadKey}
                  activeRootKey={activeRootKey}
                  resolveStatus={props.resolveStatus}
                  renderThreadRow={props.renderThreadRow}
                />
              ))}
              {props.history}
            </PacSessionRail>
          ) : null}
        </div>
      ) : (
        <div
          data-pac-folder-collapsed-foot=""
          className="cursor-pointer text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground"
          onClick={() => props.onToggle(node.key, node.expanded)}
        >
          <span className="flex min-w-0 items-center gap-2">
            {props.bots && <ProjectBotCollapsedAvatars bots={members} offline={offline} />}
            <span className="min-w-0 truncate tabular-nums">
              {gt`${plural({ count: node.threadCount }, { one: part`${{ count: node.threadCount }} thread`, other: part`${{ count: node.threadCount }} threads` })}`}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {props.collapsedMark}
            <span className="text-2xs opacity-65">
              {gt({ context: "PAC collapsed project folder hint" })`Expand`}
            </span>
          </span>
        </div>
      )}
    </li>
  );
}

function ProjectRow<P extends PacSidebarProject, T extends PacSidebarThread>(props: {
  readonly node: PacProjectNode<P, T>;
  readonly dropProps?: ReturnType<typeof targetProps> | undefined;
  readonly reorder?: ProjectReorderBindings | undefined;
  readonly onNewThreadInProject: ((node: PacProjectNode<P, T>) => void) | undefined;
  readonly device: PacProjectDevice | undefined;
  readonly showComputer: boolean;
  readonly renaming: boolean;
  readonly onToggle: (key: string, collapsed: boolean) => void;
  readonly onMenu:
    | ((project: P, position: { readonly x: number; readonly y: number }) => void)
    | undefined;
  readonly onRenameCommit: ((project: P, title: string) => void) | undefined;
  readonly onRenameCancel: (() => void) | undefined;
}) {
  const { node } = props;
  const gt = useGT();
  const offline = node.computer !== null && pacConnectionTone(node.computer.phase) === "offline";
  const addClass =
    "flex size-8 shrink-0 items-center justify-center rounded-lg text-sidebar-foreground/45 outline-none hover:bg-sidebar-control-surface hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40";
  const openMenu = (event: MouseEvent) => {
    if (!props.onMenu || props.renaming) return;
    event.preventDefault();
    props.onMenu(node.project, { x: event.clientX, y: event.clientY });
  };
  return (
    <li
      className="min-w-0"
      {...props.dropProps}
      {...props.reorder?.cardProps}
      onContextMenu={openMenu}
    >
      {props.renaming ? (
        <div
          className="flex h-9 min-w-0 items-center gap-2 pointer-coarse:h-11 rounded-lg bg-sidebar-row-hover px-2"
          data-pac-project-key={node.key}
        >
          <ChevronIcon
            direction={node.expanded ? "down" : "right"}
            size={14}
            className="shrink-0 text-sidebar-foreground/45"
          />
          <ProjectRenameInput
            initialTitle={node.project.title}
            onCommit={(title) => props.onRenameCommit?.(node.project, title)}
            onCancel={() => props.onRenameCancel?.()}
          />
        </div>
      ) : (
        <div className="group/project flex h-9 pointer-coarse:h-11 min-w-0 items-center gap-1 rounded-lg pr-1 hover:bg-sidebar-row-hover">
          <button
            type="button"
            aria-expanded={node.expanded}
            className={cn(
              "flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40",
              props.reorder && "cursor-grab active:cursor-grabbing",
            )}
            data-pac-project-key={node.key}
            {...props.reorder?.handleProps}
            onClick={() => props.onToggle(node.key, node.expanded)}
          >
            <ChevronIcon
              direction={node.expanded ? "down" : "right"}
              size={14}
              className="shrink-0 text-sidebar-foreground/45"
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm leading-5 font-medium",
                offline ? "text-sidebar-muted-foreground" : "text-sidebar-foreground",
              )}
            >
              {node.project.title}
            </span>
            {node.project.pinnedAt != null ? (
              <PinIcon
                size={11}
                data-pac-project-pinned=""
                className="shrink-0 text-sidebar-foreground/45"
              />
            ) : null}
            {props.device ? <DeviceBadge device={props.device} /> : null}
            {props.showComputer && !props.device && node.computer !== null ? (
              <ComputerBadge computer={node.computer} />
            ) : !node.expanded && node.threadCount > 0 ? (
              <span className="shrink-0 text-xs leading-4 text-sidebar-muted-foreground">
                {node.threadCount}
              </span>
            ) : null}
          </button>
          {props.onNewThreadInProject ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className={addClass}
                    aria-label={gt`New thread in ${{ project: node.project.title }}`}
                    onClick={() => props.onNewThreadInProject?.(node)}
                  />
                }
              >
                <PlusIcon size={14} />
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {gt`New thread in ${{ project: node.project.title }}`}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      )}
    </li>
  );
}

const DeviceScreen = lazy(() =>
  import("../remote").then((module) => ({ default: module.DeviceScreen })),
);

function RemoteDevicePreview({
  screen,
  onControl,
}: {
  screen: Extract<WorkspaceScreenTarget, { kind: "device" }>;
  onControl?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [playing, setPlaying] = useState(false);
  return (
    <div className="relative grid aspect-video w-full place-items-center overflow-hidden bg-sidebar-foreground/4">
      {playing && screen.slug ? (
        <Suspense fallback={<span>{gt`Connecting…`}</span>}>
          <DeviceScreen
            embedded
            thumbnail
            slug={screen.slug}
            panelDeviceId={screen.deviceId}
            environmentId={screen.environmentId}
            onClose={() => setPlaying(false)}
          />
        </Suspense>
      ) : (
        <button
          type="button"
          className="pac-sidebar-row text-sm hover:bg-sidebar-row-hover"
          onClick={() => setPlaying(true)}
        >
          {gt`View screen of ${{ device: screen.computer.label }}`}
        </button>
      )}
      <div className="absolute right-2 bottom-2">
        <ScreenPreviewActions
          onControl={
            onControl &&
            (() => {
              setPlaying(false);
              onControl();
            })
          }
          onStop={playing ? () => setPlaying(false) : undefined}
        />
      </div>
    </div>
  );
}

function ComputerGroup(props: {
  readonly work?: boolean;
  readonly computer: PacComputer;
  readonly screen?: WorkspaceScreenTarget | undefined;
  readonly projectCount: number;
  readonly preview?: ReactNode;
  readonly showPreview?: boolean;
  readonly children: ReactNode;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly onReconnect?: (() => void) | undefined;
}) {
  const gt = useGT();
  const connectionLabel = usePacConnectionLabel();
  const { computer } = props;
  const openScreen = useOpenWorkspaceScreen();
  const { screen } = props;
  const showPreview = props.showPreview ?? true;
  const onControl = showPreview && screen && openScreen ? () => openScreen(screen) : undefined;
  const preview = !showPreview ? undefined : computer.isLocal ? (
    <LocalScreenPreview
      compact
      deviceId={screen?.kind === "device" ? screen.deviceId : undefined}
      onControl={onControl}
    />
  ) : screen?.kind === "device" && screen.slug ? (
    <RemoteDevicePreview
      key={JSON.stringify([screen.environmentId, screen.deviceId])}
      screen={screen}
      onControl={onControl}
    />
  ) : (
    props.preview
  );
  const showReconnect = computer.phase === "check-failed" && props.onReconnect !== undefined;
  return (
    <li className="min-w-0 overflow-hidden rounded-pac-card border border-sidebar-border bg-sidebar-control-surface">
      <div data-pac-peek-section={`computer:${computer.id}`}>
        <div className="flex items-center">
          <button
            type="button"
            aria-expanded={!props.collapsed}
            className="pac-sidebar-row grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-y-1 py-2 text-left outline-none hover:bg-sidebar-foreground/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            onClick={props.onToggle}
          >
            <span className="relative grid size-6 shrink-0 place-items-center rounded-full bg-sidebar-control-surface text-sidebar-muted-foreground">
              <ComputerIcon machine={computer.machine} size={16} />
              <span className="absolute right-0 bottom-0 flex rounded-full bg-sidebar p-px">
                <PacConnectionDot phase={computer.phase} size="sm" />
              </span>
            </span>
            <span className="min-w-0 flex-1 truncate text-sm leading-5 font-medium text-sidebar-foreground">
              {computer.label}
            </span>
            {computer.isLocal ? (
              <span className="sr-only">
                <PacLocalTag />
              </span>
            ) : null}
            <span className="col-span-2 col-start-2 row-start-2 flex min-w-0 items-baseline gap-2 text-xs leading-4 text-sidebar-muted-foreground">
              <span aria-live="polite" className="min-w-0 wrap-anywhere">
                {connectionLabel(computer.phase)}
              </span>
              <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums">
                {props.work
                  ? gt`Workspaces · ${{ count: props.projectCount }}`
                  : gt`${plural({ count: props.projectCount }, { one: part`${{ count: props.projectCount }} project`, other: part`${{ count: props.projectCount }} projects` })}`}
              </span>
            </span>
            <ChevronIcon
              direction={props.collapsed ? "right" : "down"}
              size={12}
              className="col-start-3 row-start-1 shrink-0 text-sidebar-muted-foreground"
            />
          </button>
          {!preview && !props.collapsed && onControl && (
            <div className="mr-2">
              <ScreenPreviewActions onControl={onControl} />
            </div>
          )}
        </div>
        {!props.collapsed && preview && (
          <div className="relative mx-2 mb-2 overflow-hidden rounded-lg">
            {preview}
            {!computer.isLocal && screen?.kind !== "device" && onControl && (
              <div className="absolute right-2 bottom-2">
                <ScreenPreviewActions onControl={onControl} />
              </div>
            )}
          </div>
        )}
        {showReconnect ? (
          <div className="px-3 pb-2 ps-11">
            <button
              type="button"
              className="min-h-6 rounded-sm text-xs font-medium text-sidebar-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-50 pointer-coarse:min-h-11"
              onClick={props.onReconnect}
            >
              {gt`Check again`}
            </button>
          </div>
        ) : null}
      </div>
      {!props.collapsed && props.children && props.projectCount > 0 && (
        <ul
          aria-label={computer.label}
          className="pac-sidebar-list-gap flex min-w-0 flex-col border-t border-sidebar-border p-1"
        >
          {props.children}
        </ul>
      )}
    </li>
  );
}

export function PacWorkspacePanel<P extends PacSidebarProject, T extends PacSidebarThread>(
  props: PacWorkspacePanelProps<P, T>,
) {
  const gt = useGT();
  const { workActions } = props;
  const m = useMessages();
  const locale = useLocale();
  const [computerCardsEnabled] = useSidebarComputerCardsSetting();
  const compact = usePacCompact();
  const touch = usePaperTouch();
  const showComputerCards = (!props.spaceProject) && computerCardsEnabled;
  const projectSection = SECTION_PROJECTS;
  const preferredGrouping = usePacWorkspaceSidebarStore((store) => store.grouping);
  const grouping = props.spaceProject || props.workGroups ? "project" : preferredGrouping;
  const userKey = usePacWorkspaceSidebarStore((store) => store.userKey);
  const { legacyOrder, setLegacyOrder, workOrder, setWorkOrder, projectByThread, setAssignments } =
    useProjectOrganization(userKey);
  const projectOrder = props.workGroups || props.spaceProject ? workOrder : legacyOrder;
  const setProjectOrder = props.workGroups ? setWorkOrder : setLegacyOrder;
  const [draggingProjectKey, setDraggingProjectKey] = useState<string | null>(null);
  const [projectDropHint, setProjectDropHint] = useState<{ key: string; after: boolean } | null>(
    null,
  );
  const clearProjectDrag = () => {
    setDraggingProjectKey(null);
    setProjectDropHint(null);
  };
  const [moving, setMoving] = useState<ReturnType<typeof draggedRow>>(null);
  const pendingPins = useRef(new Set<string>());
  const sensor = useRef<SidebarPointerSensor | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release document pointer listeners if navigation unmounts the panel mid-drag.
  useEffect(() => () => sensor.current?.cancel(), []);
  const [hovered, setHovered] = useState<string | null>(null);
  const [peekSections, setPeekSections] = useState<readonly string[]>([]);
  const hoverStart = useRef<{ section: string; at: number } | null>(null);
  const clearTransfer = () => {
    setMoving(null);
    setHovered(null);
    setPeekSections([]);
    hoverStart.current = null;
  };
  const storedComputerIds = usePacWorkspaceSidebarStore((store) => store.selectedComputerIds);
  const collapsedProjectKeys = usePacWorkspaceSidebarStore((store) => store.collapsedProjectKeys);
  const collapsedSections = usePacWorkspaceSidebarStore((store) => store.collapsedSections);
  const setGrouping = usePacWorkspaceSidebarStore((store) => store.setGrouping);
  const toggleComputer = usePacWorkspaceSidebarStore((store) => store.toggleComputer);
  const selectSingleComputer = usePacWorkspaceSidebarStore((store) => store.selectSingleComputer);
  const resetComputers = usePacWorkspaceSidebarStore((store) => store.resetComputers);
  const setProjectCollapsed = usePacWorkspaceSidebarStore((store) => store.setProjectCollapsed);
  const setSectionCollapsed = usePacWorkspaceSidebarStore((store) => store.setSectionCollapsed);
  const todoThreadKeys = useThreadTodoStore((state) => state.todoThreadKeys);
  const selectedThreadKeys = useThreadSelectionStore((state) => state.selectedThreadKeys);
  const toggleThreadSelection = useThreadSelectionStore((state) => state.toggleThread);
  const rangeSelectThreadTo = useThreadSelectionStore((state) => state.rangeSelectTo);
  const clearThreadSelection = useThreadSelectionStore((state) => state.clearSelection);
  const { visibleCountByKey, setVisibleCountByKey, scrollRef, anchor } = useSidebarVisit(
    props.sidebarHistory,
    props.spaceProject ? "space" : props.projectsOnly ? "work" : "chats",
    props.activeThreadKey,
  );
  const [filterOpen, setFilterOpen] = useState(false);

  const rowHeight = useMediaQuery("(pointer: coarse)") ? 44 : 36;
  // Match the two-line compact header in pacWorkspaceFolder.css when estimating offscreen cards.
  const folderHeader = (48);
  const chatView = !props.projectsOnly && !props.spaceProject;
  const rows = props.listedThreads ?? props.threads;
  const chatHost = chatView ? props.appComputer?.environmentId : undefined;
  const listedThreads = chatHost
    ? rows.filter((thread) => thread.environmentId === chatHost)
    : rows;
  const chatModel = chatView
    ? buildPacChatModel({
        threads: listedThreads,
        visibleCount: visibleCountByKey[PAC_CHAT_SECTION_KEY] ?? PAC_THREADS_INITIAL_COUNT,
        activeThreadKey: props.activeThreadKey,
      })
    : null;
  const chatRows = useSidebarRows(
    (chatModel?.threads ?? []).map((thread) => {
      const key = pacThreadKey(thread);
      return {
        key,
        title: thread.title,
        active: key === props.activeThreadKey || key === props.renamingThreadKey,
        height: rowHeight,
      };
    }),
    anchor,
    4,
  );
  const syncTrees = !!props.workGroups || !!props.spaceProject;
  const treeLayouts = useWorkspaceTrees(userKey, syncTrees || moving ? props.projects : []);
  const workspaceInput = {
    ...(syncTrees || moving ? { treeLayouts } : {}),
    projects: props.projects,
    threads: listedThreads,
    computers: props.computers,
    computerIdByProjectKey: props.computerIdByProjectKey,
    scratchProjectKeys: props.scratchProjectKeys,
    grouping,
    selectedComputerIds:
      props.spaceProject || props.workGroups || (chatView && moving) ? null : storedComputerIds,
    pinnedPlacement: syncTrees ? ("first" as const) : ("separate" as const),
    collapsedProjectKeys,
    projectOrder,
    projectByThread,
    visibleCountByKey,
    activeThreadKey: props.activeThreadKey,
  };
  // Chats already sorted their sessions. Only a transfer needs the folders' own ordering.
  const workspaceModel = buildPacSidebarModel(
    chatView && !moving
      ? { ...workspaceInput, projects: showComputerCards ? props.projects : [], threads: [] }
      : workspaceInput,
  );
  const model = chatView ? null : workspaceModel;
  const appGroup = workspaceModel.computerGroups.find(
    (group) => group.computer.id === props.appComputer?.environmentId,
  );
  const appHostId = props.appComputer?.environmentId;
  const appProjectCount = appGroup?.projects.length ?? 0;
  const appSectionKey = `computer:${appHostId}`;
  const computerIds = props.computers.map((computer) => computer.id as string);
  const showMore = (key: string) =>
    setVisibleCountByKey((current) => ({ ...current, [key]: nextPacVisibleCount(current[key]) }));
  const showLess = (key: string) =>
    setVisibleCountByKey((current) => {
      if (current[key] === undefined) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  const isCollapsed = (section: string) =>
    !peekSections.includes(section) && collapsedSections[section] === true;
  const toggleSection = (section: string) =>
    setSectionCollapsed(section, collapsedSections[section] !== true);
  const toggleProject = (key: string, expanded: boolean) => setProjectCollapsed(key, expanded);
  const workLayout =
    props.workGroups && grouping === "project"
      ? workCategoryLayout(
          props.workGroups,
          workspaceModel.projects,
          isCollapsed,
          (node) => node.project.pinnedAt != null,
        )
      : null;
  const visibleOrderedThreadKeys = workLayout
    ? [
        ...workLayout.flatMap((section) =>
          section.collapsed
            ? []
            : section.items.flatMap((node) =>
                node.visibleGroups.flatMap((group) => [
                  pacThreadKey(group.root),
                  ...workspaceBranchRows(group).flatMap((row) => row.threads.map(pacThreadKey)),
                ]),
              ),
        ),
        ...(isCollapsed(SECTION_SCRATCH) ? [] : workspaceModel.scratch.threads.map(pacThreadKey)),
      ]
    : (chatModel?.orderedThreadKeys ?? workspaceModel.orderedThreadKeys);
  // Shortcuts and shift-selection must agree even when offscreen cards haven't mounted.
  useImperativeHandle(props.threadOrderRef, () => visibleOrderedThreadKeys);
  const listedThreadKeySet =
    selectedThreadKeys.size > 0 ? new Set(listedThreads.map(pacThreadKey)) : null;
  const activeSelectedThreadKeys = listedThreadKeySet
    ? Array.from(selectedThreadKeys).filter((key) => listedThreadKeySet.has(key))
    : [];
  const handleThreadSelect = (
    event: MouseEvent<HTMLButtonElement>,
    key: string,
    environmentId: string,
    threadId: string,
  ) => {
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      toggleThreadSelection(key, props.activeThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectThreadTo(key, visibleOrderedThreadKeys, props.activeThreadKey);
      return;
    }
    if (selectedThreadKeys.size > 0) {
      clearThreadSelection();
    }
    props.onOpenThread(environmentId, threadId);
  };
  const handleThreadMenu = (
    key: string,
    environmentId: string,
    threadId: string,
    position: { readonly x: number; readonly y: number },
    fork?: () => void,
  ) => {
    if (
      activeSelectedThreadKeys.length > 1 &&
      selectedThreadKeys.has(key) &&
      props.onMultiThreadMenu
    ) {
      props.onMultiThreadMenu(activeSelectedThreadKeys, position);
      return;
    }
    if (selectedThreadKeys.size > 0 && !selectedThreadKeys.has(key)) {
      clearThreadSelection();
    }

    props.onThreadMenu(environmentId, threadId, position, fork);
  };
  const reorderProject = (sourceKey: string, targetKey: string, after: boolean) => {
    if (sourceKey === targetKey) return;
    if (
      props.workGroups &&
      grouping === "project" &&
      workspaceModel.projects.find((item) => item.key === sourceKey)?.project.pinnedAt == null
    ) {
      const groups = props.workGroups;
      groups.assign(sourceKey, groups.idFor(targetKey));
    }
    setProjectOrder((current) => {
      const visibleKeys = workspaceModel.projects.map((item) => item.key);
      const merged = Array.from(new Set([...current, ...projectOrder, ...visibleKeys]));
      return moveRelative(merged, sourceKey, targetKey, after);
    });
  };
  const draggingNode =
    draggingProjectKey === null
      ? undefined
      : workspaceModel.projects.find((item) => item.key === draggingProjectKey);
  const projectReorderBindings = (
    node: PacProjectNode<P, T>,
    siblings: readonly PacProjectNode<P, T>[],
  ): ProjectReorderBindings => {
    const samePinGroup =
      draggingNode !== undefined &&
      Boolean(draggingNode.project.pinnedAt != null) === Boolean(node.project.pinnedAt != null);
    const accepts = samePinGroup && draggingProjectKey !== node.key;
    const afterCenter = (event: DragEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      return event.clientY >= rect.top + rect.height / 2;
    };
    const siblingIndex = siblings.findIndex((item) => item.key === node.key);
    return {
      cardProps: {
        "data-pac-project-order-item": node.key,
        "data-pac-project-dragging": draggingProjectKey === node.key ? "true" : undefined,
        "data-project-drop-edge":
          accepts && projectDropHint?.key === node.key
            ? projectDropHint.after
              ? "after"
              : "before"
            : undefined,
        onDragOver(event) {
          if (!accepts) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          const after = afterCenter(event);
          if (projectDropHint?.key !== node.key || projectDropHint.after !== after) {
            setProjectDropHint({ key: node.key, after });
          }
        },
        onDragLeave(event) {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }
          setProjectDropHint((current) => (current?.key === node.key ? null : current));
        },
        onDrop(event) {
          const sourceKey =
            draggingProjectKey ??
            (event.dataTransfer.getData("application/x-pac-project-order") || null);
          if (sourceKey === null || sourceKey === node.key) return;
          const sourceNode = workspaceModel.projects.find((item) => item.key === sourceKey);
          if (
            !sourceNode ||
            Boolean(sourceNode.project.pinnedAt != null) !== Boolean(node.project.pinnedAt != null)
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          reorderProject(sourceKey, node.key, afterCenter(event));
          clearProjectDrag();
        },
      },
      handleProps: {
        draggable: props.renamingProjectKey !== node.key,
        "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
        onDragStart(event) {
          event.stopPropagation();
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-pac-project-order", node.key);
          setDraggingProjectKey(node.key);
        },
        onDragEnd: clearProjectDrag,
        onKeyDown(event) {
          if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
          const offset = event.key === "ArrowUp" ? -1 : 1;
          const target = siblings[siblingIndex + offset];
          if (
            !target ||
            Boolean(target.project.pinnedAt != null) !== Boolean(node.project.pinnedAt != null)
          ) {
            return;
          }
          event.preventDefault();
          reorderProject(node.key, target.key, offset > 0);
        },
      },
    };
  };

  const threadRow = (thread: T, group: string, nested = false) => {
    const key = pacThreadKey(thread);
    const activityAt = resolveThreadActivityTimestamp(thread);
    const fork =
      canForkPacThread(thread) && props.onForkThread
        ? () => props.onForkThread?.(thread)
        : undefined;
    return (
      <PacThreadRow
        key={key}
        draggable={key !== props.renamingThreadKey}
        group={group}
        threadKey={key}
        environmentId={thread.environmentId}
        threadId={thread.id}
        title={thread.title}
        status={props.resolveStatus(thread)}
        todo={todoThreadKeys[key] === true}
        timeLabel={
          activityAt === null
            ? ""
            : pacRelativeTimeLabel(
                activityAt,
                toServerClock(thread.environmentId, props.nowMs),
                m,
                locale,
              )
        }
        active={key === props.activeThreadKey}
        selected={selectedThreadKeys.has(key)}
        nested={nested}
        renaming={key === props.renamingThreadKey}
        onOpen={props.onOpenThread}
        onSelect={(event, envId, tId) => handleThreadSelect(event, key, envId, tId)}
        onMenu={(envId, tId, position) => handleThreadMenu(key, envId, tId, position, fork)}
        onRenameCommit={props.onRenameCommit}
        onRenameCancel={props.onRenameCancel}
      />
    );
  };
  const draftRow = (nested: boolean) => (
    <li
      key="draft"
      draggable={Boolean(props.onMoveDraft)}
      data-pac-draft-key={props.draft?.key}
      data-pac-thread-group={props.draft?.projectKey ?? PAC_SCRATCH_SECTION_KEY}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-pac-draft", props.draft?.key ?? "");
      }}
      className={cn("pac-sidebar-row flex items-center bg-sidebar-row-active", nested && "ml-4")}
      aria-current="page"
    >
      <PacStatusDot status="idle" />
      <span className="min-w-0 flex-1 truncate text-sm leading-5.5 font-medium text-sidebar-foreground">
        {chatView ? (
          <T context="PAC sidebar: a conversation still being written">New chat</T>
        ) : (
          <T context="PAC sidebar: a thread that is still being written">New thread</T>
        )}
      </span>
      <span className="ml-1 min-w-6 shrink-0 text-right text-xs leading-4 text-sidebar-muted-foreground tabular-nums">
        {gt`just now`}
      </span>
    </li>
  );
  const renderFolderThreadRow = (
    thread: T,
    group: string,
    options: {
      readonly isBranch: boolean;
      readonly branchDepth?: number;
      readonly railActive: boolean;
      readonly onHoverChange?: ((hovered: boolean) => void) | undefined;
    },
  ) => {
    const key = pacThreadKey(thread);
    const activityAt = resolveThreadActivityTimestamp(thread);
    const envProviders = props.providerEntriesByEnvironment?.get(thread.environmentId);
    const providerEntries =
      envProviders === undefined
        ? undefined
        : resolvePacThreadProviderStack(thread)
            .map((instanceId) => envProviders.get(instanceId))
            .filter((entry): entry is SidebarProviderEntry => entry !== undefined);
    const fork =
      !options.isBranch && ((canForkPacThread(thread))) && props.onForkThread
        ? () => props.onForkThread?.(thread)
        : undefined;
    return (
      <PacThreadRow
        key={key}
        folderStyle
        pinned={Boolean(props.workGroups && thread.pinnedAt != null)}
        modelKinds={resolvePacThreadModelKinds(thread)}
        providerEntries={providerEntries}
        subagent={options.isBranch && thread.lineage?.relationshipToParent === "subagent"}
        isBranch={options.isBranch}
        branchDepth={options.branchDepth}
        railActive={options.railActive}
        draggable={key !== props.renamingThreadKey}
        group={group}
        threadKey={key}
        environmentId={thread.environmentId}
        threadId={thread.id}
        title={thread.title}
        status={props.resolveStatus(thread)}
        todo={todoThreadKeys[key] === true}
        timeLabel={
          activityAt === null
            ? ""
            : pacRelativeTimeLabel(
                activityAt,
                toServerClock(thread.environmentId, props.nowMs),
                m,
                locale,
              )
        }
        active={key === props.activeThreadKey}
        selected={selectedThreadKeys.has(key)}
        nested={false}
        renaming={key === props.renamingThreadKey}
        onOpen={props.onOpenThread}
        onSelect={(event, envId, tId) => handleThreadSelect(event, key, envId, tId)}
        onFork={fork}
        regeneratingTitle={thread.titleRegeneration != null}
        onRegenerateTitle={
          workActions?.canRefreshTitle(thread) ? () => workActions.refreshTitle(thread) : undefined
        }
        onHoverChange={options.onHoverChange}
        onMenu={(envId, tId, position) => handleThreadMenu(key, envId, tId, position, fork)}
        onRenameCommit={props.onRenameCommit}
        onRenameCancel={props.onRenameCancel}
      />
    );
  };
  /** Rows out of sight still count in the badge, so whatever hides them carries their mark. */
  const hiddenMark = (all: readonly T[], shown: readonly T[] = []) => {
    const visible = new Set(shown);
    return (
      <PacAttentionMark
        attention={mostUrgentAttention(
          all.map((thread) => {
            if (visible.has(thread) || thread.lineage?.relationshipToParent === "subagent") {
              return null;
            }
            const todo = todoThreadKeys[pacThreadKey(thread)] === true;
            return props.resolveAttention
              ? props.resolveAttention(thread, todo)
              : pacThreadAttention(props.resolveStatus(thread), todo);
          }),
        )}
      />
    );
  };
  const folderDraftRow = () => (
    <li
      key="draft"
      draggable={Boolean(props.onMoveDraft)}
      data-pac-folder-row=""
      data-pac-draft-key={props.draft?.key}
      data-pac-thread-group={props.draft?.projectKey ?? PAC_SCRATCH_SECTION_KEY}
      data-pac-rail-active="true"
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-pac-draft", props.draft?.key ?? "");
      }}
      aria-current="page"
    >
      <div data-pac-folder-row-btn="" data-pac-active="true">
        <PacModelIcon kind="generic" size={14} className="text-sidebar-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm leading-5.5 font-medium text-sidebar-foreground">
          <T context="PAC sidebar: a thread that is still being written">New thread</T>
        </span>
        <span className="ml-1 shrink-0 text-right text-xs leading-4 text-sidebar-muted-foreground tabular-nums">
          {gt`just now`}
        </span>
      </div>
    </li>
  );
  const startThreadInProject = props.onNewThreadInProject
    ? (node: PacProjectNode<P, T>) => {
        if (!node.expanded) setProjectCollapsed(node.key, false);
        props.onNewThreadInProject?.(node.project);
      }
    : undefined;
  const projectRows = (
    node: PacProjectNode<P, T>,
    showComputer: boolean,
    siblings: readonly PacProjectNode<P, T>[],
  ) => {
    const reorder = projectReorderBindings(node, siblings);
    if (props.projectsOnly) {
      return [
        <ProjectFolderCard
          key={node.key}
          node={node}
          dropProps={targetProps(node.key, hovered)}
          reorder={reorder}
          onNewThreadInProject={startThreadInProject}
          onForkThread={props.onForkThread}
          onNewQuickChatInProject={props.onNewQuickChatInProject}
          bots={props.workGroups ? props.workspaceBots : undefined}
          openComputer={
            (undefined)
          }
          device={props.deviceByProjectKey?.get(node.key)}
          showComputer={showComputer}
          renaming={props.renamingProjectKey === node.key}
          activeThreadKey={props.activeThreadKey}
          resolveStatus={props.resolveStatus}
          work={Boolean(props.workGroups)}
          onUnpin={
            node.project.pinnedAt != null && workActions?.canPinProject(node.project)
              ? () => workActions.unpinProject(node.project)
              : undefined
          }
          collapsedMark={node.expanded ? null : hiddenMark(node.allThreads)}
          draftNode={
            node.expanded && props.draft?.projectKey === node.key ? folderDraftRow() : null
          }
          history={
            node.expanded ? (
              <ProjectHistory
                key={`${node.key}:more`}
                compact
                project={node.project}
                listed={node.visibleGroups.map((entry) => entry.root)}
                visibleCount={visibleCountByKey[node.key] ?? PAC_THREADS_INITIAL_COUNT}
                hasMoreLocal={node.hiddenCount > 0}
                mark={hiddenMark(node.allThreads, node.threads)}
                onMore={() => showMore(node.key)}
                onLess={() => showLess(node.key)}
              />
            ) : null
          }
          renderThreadRow={(thread, options) => renderFolderThreadRow(thread, node.key, options)}
          onToggle={toggleProject}
          onMenu={props.onProjectMenu}
          onRenameCommit={props.onProjectRenameCommit}
          onRenameCancel={props.onProjectRenameCancel}
        />,
      ];
    }
    const projectRow = (
      <ProjectRow
        dropProps={targetProps(node.key, hovered)}
        reorder={reorder}
        key={node.key}
        node={node}
        onNewThreadInProject={startThreadInProject}
        device={props.deviceByProjectKey?.get(node.key)}
        showComputer={showComputer}
        renaming={props.renamingProjectKey === node.key}
        onToggle={toggleProject}
        onMenu={props.onProjectMenu}
        onRenameCommit={props.onProjectRenameCommit}
        onRenameCancel={props.onProjectRenameCancel}
      />
    );
    return [
      projectRow,
      node.expanded && props.draft?.projectKey === node.key ? draftRow(true) : null,
      ...node.threads.map((thread) => threadRow(thread, node.key, true)),
      node.expanded ? (
        <ProjectHistory
          key={`${node.key}:more`}
          project={node.project}
          listed={node.threads}
          visibleCount={visibleCountByKey[node.key] ?? PAC_THREADS_INITIAL_COUNT}
          hasMoreLocal={node.hiddenCount > 0}
          mark={hiddenMark(node.allThreads, node.threads)}
          onMore={() => showMore(node.key)}
          onLess={() => showLess(node.key)}
        />
      ) : null,
    ];
  };

  const destination = (element: Element) => {
    if (!moving) return null;
    const target = element.closest<HTMLElement>(threadDropSelector);
    const key = target?.dataset.pacDropGroup ?? target?.dataset.pacThreadGroup;
    if (!key || key === moving.group || key === PAC_CHAT_SECTION_KEY) return null;
    if (key === PAC_PINNED_SECTION_KEY)
      return props.onSetPinned && !moving.draft ? { key, project: undefined } : null;
    const project = workspaceModel.projects.find((node) => node.key === key);
    return project || key === PAC_SCRATCH_SECTION_KEY ? { key, project } : null;
  };

  const hoverAt = useStableCallback((element: Element, now: number) => {
    if (!moving) return false;
    const section = element.closest<HTMLElement>("[data-pac-peek-section]")?.dataset.pacPeekSection;
    if (section && isCollapsed(section)) {
      if (hoverStart.current?.section !== section) hoverStart.current = { section, at: now };
      else if (now - hoverStart.current.at >= 450)
        setPeekSections((previous) => [...previous, section]);
    } else hoverStart.current = null;
    const group = destination(element);
    setHovered(group?.key ?? null);
    return !!group;
  });

  const releaseAt = useStableCallback((list: HTMLElement, element: Element, y: number) => {
    const group = destination(element);
    if (moving && group) {
      const { key } = moving;
      if (pendingPins.current.has(key)) return false;
      const pin = group.key === PAC_PINNED_SECTION_KEY;
      const thread = props.threads.find((item) => pacThreadKey(item) === key);
      const place = (placedKey = key) => {
        if (usePacWorkspaceSidebarStore.getState().userKey !== userKey) return;
        if (!moving.draft && !pin)
          setAssignments((current) => ({ ...current, [placedKey]: group.key }));
        if (group.project) setProjectCollapsed(group.key, false);
        else setSectionCollapsed(pin ? SECTION_PINNED : SECTION_SCRATCH, false);
        const computer = group.project?.computer;
        if (computer) setSectionCollapsed(`computer:${computer.id}`, false);
        if (group.project && !props.workGroups) setSectionCollapsed(SECTION_PROJECTS, false);
        requestAnimationFrame(() => {
          const row = list.querySelector<HTMLElement>(
            `[data-pac-thread-group="${CSS.escape(group.key)}"][data-pac-thread-key="${CSS.escape(placedKey)}"]`,
          );
          if (!row) return;

          if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
          const dy = Math.max(-24, Math.min(24, y - row.getBoundingClientRect().top));
          row.animate(
            [
              { transform: `translateY(${dy}px)`, opacity: 0.65 },
              { transform: "none", opacity: 1 },
            ],
            { duration: 180, easing: "ease-out" },
          );
        });
      };
      const project = group.project?.project;
      const needsTransfer = project
        ? thread?.environmentId !== project.environmentId || thread?.projectId !== project.id
        : thread &&
          !props.scratchProjectKeys.has(
            pacProjectKey({ environmentId: thread.environmentId, id: thread.projectId }),
          );
      if (!pin && thread && needsTransfer && props.onMoveConversation) {
        pendingPins.current.add(key);
        void props
          .onMoveConversation(thread, project ?? null)
          .then((destination) => {
            if (destination) place(destination.key);
          })
          .finally(() => pendingPins.current.delete(key));
        return true;
      }
      if (!props.workGroups && thread && (thread.pinnedAt != null) !== pin) {
        if (!props.onSetPinned) return false;
        pendingPins.current.add(key);
        void props
          .onSetPinned(thread, pin)
          .then((success) => {
            if (success) place();
          })
          .finally(() => pendingPins.current.delete(key));
      } else {
        if (moving.draft) props.onMoveDraft?.(group.project?.project ?? null);
        place();
      }
      return true;
    }
    return false;
  });

  const scratchDraft = props.draft !== null && props.draft.projectKey === null;
  const showScratch =
    !props.spaceProject && model !== null && (model.scratch.total > 0 || scratchDraft);

  const newThreadLabel = gt({
    context: "PAC workspace sidebar button: start a conversation",
  })`New chat`;
  const nothingListed =
    model !== null &&
    model.pinned.length === 0 &&
    !showScratch &&
    model.projects.length === 0 &&
    props.draft === null;

  const hostComputer: PacComputer | null = props.appComputer
    ? {
        id: props.appComputer.environmentId,
        label: props.appComputer.label,
        isLocal: false,
        machine: appGroup?.computer.machine ?? "cloud",
        os: appGroup?.computer.os ?? null,
        phase:
          appGroup?.computer.phase ??
          (props.appComputer.status === "online" ? "connected" : "offline"),
      }
    : null;
  const appComputerCard =
    props.appComputer && hostComputer ? (
      <ComputerGroup
        work={Boolean(props.workGroups)}
        computer={hostComputer}
        screen={{ kind: "cloud", environmentId: hostComputer.id, computer: hostComputer }}
        showPreview={showComputerCards}
        projectCount={appProjectCount}
        collapsed={isCollapsed(appSectionKey)}
        onToggle={() => toggleSection(appSectionKey)}
        preview={
          showComputerCards ? (
            <>
              <LiveDesktopThumbnail
                key={props.appComputer.environmentId}
                computerKey={props.appComputer.environmentId}
                status={props.appComputer.status}
              />
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt`App computer` + " · " + props.appComputer.label}
                      onClick={props.appComputer.open}
                      className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                    />
                  }
                />
                <TooltipPopup>{gt`App computer` + " · " + props.appComputer.label}</TooltipPopup>
              </Tooltip>
              {props.appComputer.collapsePanel && (
                <button
                  type="button"
                  onClick={props.appComputer.collapsePanel}
                  aria-label={gt`Collapse right sidebar`}
                  className="absolute left-1/2 top-1/2 inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/25 bg-black/70 px-3 py-1.5 text-xs font-medium text-white shadow-sm backdrop-blur-md hover:bg-black/85 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                >
                  <span aria-hidden className="size-1.5 rounded-full bg-pac-ok" />
                  {gt`Right sidebar is open`}
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {!chatView &&
          grouping === "computer" &&
          !isCollapsed(appSectionKey) &&
          appGroup?.projects.flatMap((node) => projectRows(node, false, appGroup.projects))}
      </ComputerGroup>
    ) : null;

  if (props.spaceProject && model) {
    return (
      <SpaceSidebar
        scrollRef={scrollRef}
        anchor={anchor}
        selection={props.spaceProject}
        resolveStatus={props.resolveStatus}
        model={model}
        userKey={userKey}
        order={projectOrder}
        setOrder={setWorkOrder}
        isCollapsed={isCollapsed}
        setCollapsed={setSectionCollapsed}
        onCollapse={props.onCollapse}
        onNewProject={props.onNewProject}
      />
    );
  }
  const computerFilter = model && !props.workGroups && (
    <PacComputerFilter
      computers={props.computers}
      selectedComputerIds={model.selectedComputerIds}
      projectCountByComputer={model.projectCountByComputer}
      grouping={grouping}
      open={filterOpen}
      onOpenChange={setFilterOpen}
      onToggleComputer={(id) => toggleComputer(id, computerIds)}
      onReset={resetComputers}
      onGroupingChange={setGrouping}
    />
  );
  const computerDock =
    (model) &&
    props.projectsOnly &&
    !showComputerCards &&
    grouping === "project" &&
    props.computers.length > 0 &&
    (props.workGroups ? (
      <section className="mb-2">
        <SectionHeader
          label={gt`Computers`}
          collapsed={isCollapsed(SECTION_COMPUTERS)}
          onToggle={() => toggleSection(SECTION_COMPUTERS)}
        />
        {!isCollapsed(SECTION_COMPUTERS) && (
          <WorkComputerList
            computers={props.computers}
            projectCountByComputer={model.projectCountByComputer}
            actions={props.workComputerActions}
          />
        )}
      </section>
    ) : (
      <div className="mt-1 [&+ul]:mt-2">
        <PacComputerCircleDock
          computers={props.computers}
          selectedComputerIds={model.selectedComputerIds}
          projectCountByComputer={model.projectCountByComputer}
          onSelectSingle={selectSingleComputer}
          onReset={resetComputers}
        />
      </div>
    ));
  const newLabel = props.workGroups ? gt`New` : gt`New project`;
  const newButton = (
    <button
      type="button"
      aria-label={newLabel}
      className="flex size-8 shrink-0 items-center justify-center rounded-full text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
      onClick={props.workGroups ? undefined : () => props.onNewProject()}
    />
  );
  const newTrigger = (
    <Tooltip>
      <TooltipTrigger render={props.workGroups ? <MenuTrigger render={newButton} /> : newButton}>
        <FolderPlusIcon />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{newLabel}</TooltipPopup>
    </Tooltip>
  );
  const projectsCollapsed = !props.workGroups && isCollapsed(projectSection);

  return (
    <div
      data-pac-sidebar-surface=""
      className="flex h-full min-h-0 w-full flex-col bg-sidebar text-xs text-sidebar-foreground"
    >
      <header className="pac-sidebar-gutter flex shrink-0 flex-col">
        <PacSidebarToolbar
          title={
            chatView
              ? gt({ context: "PAC sidebar view: conversations" })`Explore`
              : props.workGroups && !touch
                ? gt`Workspaces`
                : (gt({ context: "PAC sidebar view: the workspace" })`Work`)
          }
          beforeSearch={
            (chatView ? (
              <ToolbarButton
                label={newThreadLabel}
                shortcut={props.newThreadShortcut}
                onClick={() => props.onNewThread()}
              >
                <PlusIcon />
              </ToolbarButton>
            ) : (
              props.workGroups && (
                <Menu>
                  {newTrigger}
                  <MenuPopup
                    side="bottom"
                    align="end"
                    sideOffset={6}
                    finalFocus={() => !props.workGroups?.isCreating()}
                  >
                    <MenuItem onClick={() => props.onNewProject()}>
                      <FolderPlusIcon size={16} />
                      <span>{gt`New workspace`}</span>
                    </MenuItem>
                    <MenuItem onClick={() => props.workGroups?.startCreating()}>
                      <ListPlusIcon className="size-4 text-muted-foreground" />
                      <span>{gt`New group`}</span>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              )
            ))
          }
          onSearch={(event) => {
            event.currentTarget.focus();
            openCommandPalette();
          }}
          onToggleSidebar={props.onCollapse}
        />
        {(props.projectsOnly) && props.onTasks ? (
          <button
            type="button"
            data-pac-tasks-link=""
            aria-current={props.tasksActive ? "page" : undefined}
            className="mb-2 flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus aria-[current=page]:bg-sidebar-row-active"
            onClick={props.onTasks}
          >
            <ListChecksIcon size={16} />
            {gt`Task overview`}
          </button>
        ) : null}
        {chatView && !touch && showComputerCards && appComputerCard ? (
          <ul className="pb-pac-sidebar-section">{appComputerCard}</ul>
        ) : null}
      </header>

      <div
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
          const element = event.target as Element;
          if (element.closest("input,button[aria-label]")) return;
          const source = draggedRow(element);
          if (!source) return;
          const { key } = source;
          const list = event.currentTarget;
          const thread = props.threads.find((item) => pacThreadKey(item) === key);
          let frame = 0;
          const track = (point: { x: number; y: number }) => {
            cancelAnimationFrame(frame);
            const hit = sidebarHit(list, point);
            if (!hit || !list.contains(hit)) {
              setHovered(null);
              hoverStart.current = null;
              return;
            }
            hoverAt(hit, performance.now());
            const scroller = hit.closest<HTMLElement>("[data-pac-drop-scroll]");
            let scrolled = false;
            if (scroller) {
              const bounds = scroller.getBoundingClientRect();
              const delta = point.y < bounds.top + 20 ? -6 : point.y > bounds.bottom - 20 ? 6 : 0;
              const before = scroller.scrollTop;
              if (delta) scroller.scrollTop += delta;
              scrolled = before !== scroller.scrollTop;
            }
            if (scrolled || hoverStart.current) frame = requestAnimationFrame(() => track(point));
          };
          sensor.current?.cancel();
          sensor.current = new SidebarPointerSensor({
            event: event.nativeEvent,
            active: key,
            options: {
              distance: 8,
              onAttach: () => {},
              onDrop(point) {
                const hit = sidebarHit(list, point);
                if (hit && list.contains(hit)) return releaseAt(list, hit, point.y);
                return (
                  !!thread &&
                  dropThreadContext(point, [
                    {
                      environmentId: thread.environmentId,
                      threadId: thread.id,
                      title: thread.title,
                    },
                  ])
                );
              },
              onFinish() {
                cancelAnimationFrame(frame);
                sensor.current = null;
                endThreadContextDrag();
                clearTransfer();
              },
            },
            onStart: () => flushSync(() => setMoving(source)),
            onMove(point) {
              track(point);
              if (thread) moveThreadContextDrag(point, { title: thread.title, count: 1 });
            },
            onPending: () => {},
            onAbort: () => {},
            onEnd: () => {},
            onCancel: () => {},
          });
        }}
        onDragStartCapture={(event) => {
          if (sensor.current) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onDragStart={(event) => {
          const source = draggedRow(event.target as Element);
          if (!source) return;
          if (!source.draft) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("application/x-pac-order", source.key);
          }
          setMoving(source);
        }}
        onDragEnd={clearTransfer}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            setHovered(null);
            hoverStart.current = null;
          }
        }}
        onDragOver={(event) => {
          if (!hoverAt(event.target as Element, event.timeStamp)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }}
        onDrop={(event) => {
          if (releaseAt(event.currentTarget, event.target as Element, event.clientY))
            event.preventDefault();
          clearTransfer();
        }}
        className="pac-thread-drop-area relative flex min-h-0 flex-1 flex-col"
      >
        <div
          ref={scrollRef}
          data-pac-drop-scroll=""
          className="flex min-h-0 flex-1 flex-col pac-sidebar-gutter overflow-x-hidden overflow-y-auto pb-3"
        >
          {chatModel !== null ? (
            <>
              <ul className="pac-sidebar-list-gap flex flex-col">
                {props.draft ? draftRow(false) : null}
                {chatModel.threads.map((thread) => {
                  const key = pacThreadKey(thread);
                  return (
                    <SidebarRowSlot
                      key={key}
                      row={chatRows.get(key)!}
                      chat
                      render={() => threadRow(thread, PAC_CHAT_SECTION_KEY)}
                    />
                  );
                })}
                {chatModel.hiddenCount > 0 ? (
                  <ShowMoreRow
                    nested={false}
                    mark={hiddenMark(chatModel.allThreads, chatModel.threads)}
                    onClick={() => showMore(PAC_CHAT_SECTION_KEY)}
                  />
                ) : null}
              </ul>
              {chatModel.total === 0 && !props.draft ? (
                <p className="px-3 py-6 text-center text-sm leading-5.5 text-sidebar-muted-foreground">
                  <T context="PAC chats view: no conversations yet">
                    No chats yet. Start one with the button above.
                  </T>
                </p>
              ) : null}
            </>
          ) : null}

          {model !== null ? (
            <>
              {props.workGroups ? null : (
                <SectionHeader
                  sectionKey={projectSection}
                  label={gt`Projects`}
                  collapsed={projectsCollapsed}
                  mark={hiddenMark(model.projects.flatMap((node) => node.allThreads))}
                  onToggle={() => toggleSection(projectSection)}
                >
                  <div className="flex items-center gap-1">
                    {computerFilter}
                    {newTrigger}
                  </div>
                </SectionHeader>
              )}
              {projectsCollapsed ? null : (
                <>
                  {computerDock}
                  {(showComputerCards || grouping === "computer") && (
                    <ul className="peer mt-pac-sidebar-controls flex flex-col gap-pac-sidebar-section empty:hidden">
                      {appComputerCard &&
                      appHostId !== undefined &&
                      (model.selectedComputerIds === null ||
                        model.selectedComputerIds.includes(appHostId))
                        ? appComputerCard
                        : null}
                      {showComputerCards &&
                        props.localPreviewLabel &&
                        model.selectedComputerIds === null &&
                        !props.computers.some((c) => c.isLocal && c.id !== appHostId) && (
                          <li className="overflow-hidden rounded-pac-card border border-sidebar-border bg-sidebar-control-surface">
                            <div className="pac-sidebar-row flex items-center gap-2 text-sm font-medium">
                              <ComputerIcon machine="desktop" size={16} />
                              <span className="truncate">{props.localPreviewLabel}</span>
                            </div>
                            <div className="mx-2 mb-2 overflow-hidden rounded-lg">
                              <LocalScreenPreview compact />
                            </div>
                          </li>
                        )}
                      {model.computerGroups.map((group) => {
                        if (
                          group === appGroup ||
                          (grouping === "project" &&
                            !group.computer.isLocal &&
                            group.computer.phase !== "connected" &&
                            !props.screenTargets?.has(group.computer.id))
                        )
                          return null;
                        const sectionKey = `computer:${group.computer.id}`;
                        const collapsed = isCollapsed(sectionKey);
                        const computer = group.computer;
                        const linkedTarget = props.screenTargets?.get(computer.id);
                        const cloud =
                          !linkedTarget && !computer.isLocal && computer.phase === "connected";
                        const target: WorkspaceScreenTarget | undefined =
                          linkedTarget ??
                          (cloud
                            ? { kind: "cloud", environmentId: computer.id, computer }
                            : undefined);
                        return (
                          <ComputerGroup
                            work={Boolean(props.workGroups)}
                            key={sectionKey}
                            computer={group.computer}
                            screen={target}
                            showPreview={showComputerCards}
                            preview={
                              showComputerCards && cloud && props.openAppComputer ? (
                                <>
                                  <LiveDesktopThumbnail computerKey={computer.id} status="online" />
                                  <button
                                    type="button"
                                    aria-label={gt`App computer` + " · " + computer.label}
                                    onClick={() => props.openAppComputer?.(computer.id)}
                                    className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                                  />
                                </>
                              ) : undefined
                            }
                            projectCount={group.projects.length}
                            collapsed={collapsed}
                            onToggle={() => toggleSection(sectionKey)}
                            onReconnect={props.deviceReconnectByGroup?.get(group.computer.id)}
                          >
                            {grouping === "computer" &&
                              !collapsed &&
                              group.projects.flatMap((node) =>
                                projectRows(node, false, group.projects),
                              )}
                          </ComputerGroup>
                        );
                      })}
                    </ul>
                  )}
                  {grouping === "project" && (model.projects.length > 0 || props.workGroups) && (
                    <ul
                      className={cn(
                        "flex flex-col",
                        !workLayout &&
                          (props.projectsOnly ? "gap-pac-sidebar-section" : "pac-sidebar-list-gap"),
                        showComputerCards
                          ? "mt-pac-sidebar-section peer-empty:mt-pac-sidebar-controls"
                          : !workLayout && "mt-pac-sidebar-controls",
                      )}
                    >
                      {props.workGroups && workLayout ? (
                        <WorkCategories
                          anchor={anchor}
                          state={props.workGroups}
                          layout={workLayout}
                          onNewWorkspace={props.onNewProject}
                          onToggleSection={toggleSection}
                          renderMark={(nodes) => hiddenMark(nodes.flatMap((n) => n.allThreads))}
                          estimateCard={(node) => ({
                            title: node.project.title,
                            // Only independent session groups add space to the estimated card height.
                            height:
                              folderHeader +
                              (node.expanded
                                ? 16 +
                                  node.visibleGroups.reduce(
                                    (height, group, index) =>
                                      height +
                                      (index ? 8 : 0) +
                                      (1 + workspaceBranchRows(group).length) * rowHeight,
                                    0,
                                  ) +
                                  (node.hiddenCount > 0 ? 36 : 0)
                                : 30),
                            active:
                              node.key === props.draft?.projectKey ||
                              node.key === props.renamingProjectKey ||
                              node.threads.some((thread) => {
                                const key = pacThreadKey(thread);
                                return (
                                  key === props.activeThreadKey || key === props.renamingThreadKey
                                );
                              }),
                          })}
                          renderCard={projectRows}
                          draggingKey={
                            draggingNode?.project.pinnedAt != null ? null : draggingProjectKey
                          }
                          onDropDone={clearProjectDrag}
                        />
                      ) : (
                        model.projects.flatMap((node) => projectRows(node, true, model.projects))
                      )}
                    </ul>
                  )}
                </>
              )}

              {model.hidden.projectCount > 0 && !projectsCollapsed ? (
                <div className="mt-pac-sidebar-controls flex min-h-11 shrink-0 items-center justify-between gap-2 rounded-lg border border-dashed border-sidebar-foreground/12 px-2 py-1.5">
                  <span className="text-xs leading-4 text-sidebar-muted-foreground">
                    {gt`${plural({ projectCount: model.hidden.projectCount }, { one: part`${{ projectCount: model.hidden.projectCount }} project`, other: part`${{ projectCount: model.hidden.projectCount }} projects` })} on ${plural({ computerCount: model.hidden.computerCount }, { one: part`${{ computerCount: model.hidden.computerCount }} computer`, other: part`${{ computerCount: model.hidden.computerCount }} computers` })} hidden`}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 text-xs leading-4 text-update-foreground underline decoration-1 underline-offset-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40"
                    onClick={resetComputers}
                  >
                    <T context="PAC sidebar: show the projects of every computer again">Show all</T>
                  </button>
                </div>
              ) : null}

              {!props.workGroups &&
              (model.pinned.length > 0 || (props.onSetPinned && listedThreads.length > 0)) ? (
                <>
                  <SectionHeader
                    dropProps={targetProps(PAC_PINNED_SECTION_KEY, hovered)}
                    label={gt({ context: "PAC sidebar section: pinned threads" })`Pinned`}
                    collapsed={isCollapsed(SECTION_PINNED)}
                    mark={hiddenMark(model.pinned)}
                    onToggle={() => toggleSection(SECTION_PINNED)}
                  />
                  {model.pinned.length === 0 || isCollapsed(SECTION_PINNED) ? null : (
                    <ul className="pac-sidebar-list-gap mt-1 flex flex-col">
                      {model.pinned.map((thread) => threadRow(thread, PAC_PINNED_SECTION_KEY))}
                    </ul>
                  )}
                </>
              ) : null}

              {showScratch ? (
                <>
                  <SectionHeader
                    dropProps={targetProps(PAC_SCRATCH_SECTION_KEY, hovered)}
                    label={gt({
                      context: "PAC sidebar section: threads without a project",
                    })`No project`}
                    collapsed={isCollapsed(SECTION_SCRATCH)}
                    mark={hiddenMark(model.scratch.allThreads)}
                    onToggle={() => toggleSection(SECTION_SCRATCH)}
                  />
                  {isCollapsed(SECTION_SCRATCH) ? null : (
                    <ul className="pac-sidebar-list-gap mt-1 flex flex-col">
                      {scratchDraft ? draftRow(false) : null}
                      {model.scratch.threads.map((thread) =>
                        threadRow(thread, PAC_SCRATCH_SECTION_KEY),
                      )}
                      {model.scratch.hiddenCount > 0 ? (
                        <ShowMoreRow
                          nested={false}
                          mark={hiddenMark(model.scratch.allThreads, model.scratch.threads)}
                          onClick={() => showMore(PAC_SCRATCH_SECTION_KEY)}
                        />
                      ) : null}
                    </ul>
                  )}
                </>
              ) : null}
            </>
          ) : null}

          {nothingListed && (!props.workGroups || !model?.hidden.projectCount) ? (
            <p className="px-3 py-6 text-center text-sm leading-5.5 text-sidebar-muted-foreground">
              {props.workGroups ? (
                gt`No workspaces yet`
              ) : props.projectsOnly ? (
                <T>No projects yet</T>
              ) : (
                <T>No threads yet. Start one with the button above.</T>
              )}
            </p>
          ) : null}
        </div>
        {(chatView || props.projectsOnly) && moving && (
          <div
            data-pac-drop-scroll=""
            className="absolute inset-x-2 bottom-1 z-10 max-h-[min(12rem,45%)] overflow-y-auto overscroll-contain rounded-lg border border-black/15 bg-sidebar p-1 dark:border-white/20"
          >
            {!props.workGroups && props.onSetPinned && !moving.draft && (
              <div
                {...targetProps(PAC_PINNED_SECTION_KEY, hovered)}
                className="pac-sidebar-row flex items-center"
              >
                {gt({ context: "PAC sidebar section: pinned threads" })`Pinned`}
              </div>
            )}
            <div
              {...targetProps(PAC_SCRATCH_SECTION_KEY, hovered)}
              className="pac-sidebar-row flex items-center"
            >
              {gt({ context: "PAC sidebar section: threads without a project" })`No project`}
            </div>
            {workspaceModel.projects.map((node) => (
              <div
                key={node.key}
                {...targetProps(node.key, hovered)}
                className="pac-sidebar-row flex items-center gap-2"
              >
                <FilesIcon size={14} />
                <span className="min-w-0 flex-1 truncate">{node.project.title}</span>
                {node.computer && <ComputerBadge computer={node.computer} />}
              </div>
            ))}
          </div>
        )}
      </div>

      {activeSelectedThreadKeys.length > 1 ? (
        <div
          data-pac-selection-bar=""
          className="flex shrink-0 items-center justify-between gap-2 border-t border-sidebar-border bg-sidebar-control-surface px-2.5 py-2"
        >
          <span className="truncate text-xs font-medium text-sidebar-foreground tabular-nums">
            {gt`${plural(
              { count: activeSelectedThreadKeys.length },
              {
                one: part`${{ count: activeSelectedThreadKeys.length }} selected`,
                other: part`${{ count: activeSelectedThreadKeys.length }} selected`,
              },
            )}`}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {props.onBulkArchiveThreads ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt`Archive selected threads`}
                      className="flex size-7 items-center justify-center rounded-md text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                      onClick={() => props.onBulkArchiveThreads?.(activeSelectedThreadKeys)}
                    />
                  }
                >
                  <ArchiveIcon size={14} />
                </TooltipTrigger>
                <TooltipPopup side="top">{gt`Archive selected`}</TooltipPopup>
              </Tooltip>
            ) : null}
            {props.onBulkDeleteThreads ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt`Delete selected threads`}
                      className="flex size-7 items-center justify-center rounded-md text-sidebar-muted-foreground outline-none hover:bg-destructive/12 hover:text-destructive focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                      onClick={() => props.onBulkDeleteThreads?.(activeSelectedThreadKeys)}
                    />
                  }
                >
                  <Trash2Icon size={14} />
                </TooltipTrigger>
                <TooltipPopup side="top">{gt`Delete selected`}</TooltipPopup>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Clear selection`}
                    className="flex size-7 items-center justify-center rounded-md text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                    onClick={clearThreadSelection}
                  />
                }
              >
                <XIcon size={14} />
              </TooltipTrigger>
              <TooltipPopup side="top">{gt`Clear selection`}</TooltipPopup>
            </Tooltip>
          </div>
        </div>
      ) : null}

      {props.quotaSummary ? (
        <div className="flex shrink-0 flex-col gap-1.5 border-t border-sidebar-foreground/6 p-2.5">
          {props.quotaSummary}
        </div>
      ) : null}
    </div>
  );
}
