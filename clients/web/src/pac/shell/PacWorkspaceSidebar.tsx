import { appUsage } from "../analytics";
import type { useWorkCategories } from "./WorkCategories";
import { useMoveConversation } from "./useMoveConversation";
import {
  localDeviceIdentity,
  findLocalLinkedDevice,
  isMobileConnection,
} from "../workspace/computerLink.logic";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope, AuthTerminalReadScope, CommandId, EnvironmentId, ThreadId, type ContextMenuItem, type ContextMenuSource, type EditorId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  remoteActionUsesScreen,
  type PacLinkedDevice,
  type PacRemoteWindowAction,
} from "@t3tools/pac-contracts";
import { useLocation, useRouter, type AnyRouter } from "@tanstack/react-router";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { use, useRef, useState } from "react";

import { isCommandPaletteOpen, openCommandPalette } from "../../commandPaletteBus";
import { canShareWithGuestAtom } from "../../components/chat/guestShareAvailability";
import { titleRegenerationToast } from "../../components/threadTitleRegenerationToast";
import {
  canMarkLatestRunUnread,
  type ThreadActionMenuId,
} from "../../components/threadActionMenu.logic";
import { sidebarProviderEntriesAtom } from "../../components/Sidebar";
import { resolveAdjacentThreadId, threadShortcutContext } from "../../components/Sidebar.logic";
import { useSidebar } from "../../components/ui/sidebar";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { moveDraftToProject } from "../../lib/moveDraftToProject";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useClientSettings } from "../../hooks/useSettings";
import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useThreadActionMenu } from "../../hooks/useThreadActionMenu";
import { m } from "../../i18n/messages";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../../keybindings";
import { startNewThreadFromContext } from "../../lib/chatThreadActions";
import { releaseProjectDraftUploads } from "../../lib/composerDraftUploads";
import { readLocalApi } from "../../localApi";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { buildPhysicalToLogicalProjectKeyMap } from "../../sidebarProjectGrouping";
import {
  readThreadShell,
  readThreadShells,
  waitForProjectRemoval,
  waitForThreadShell,
} from "../../state/entities";
import { newThreadId, randomUUID } from "~/lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  useEnvironmentMachines,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { projectEnvironment } from "../../state/projects";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { resolveThreadRouteRef } from "../../threadRoutes";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../../threadSelectionStore";
import { buildPacMultiSelectMenuItems, runSelectedThreadAction } from "./pacMultiSelectMenu.logic";
import type { SidebarThreadSummary } from "../../types";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { selectPacComputer, usePacApisFor } from "../usePacApi";
import {
  WorkspaceBotDialog,
  WorkspaceLeadDialog,
  type WorkspaceBotTarget,
} from "../bots/WorkspaceBotDialog";
import { useBotAppNewBot } from "../bots/botAppNewBot";
import { WORK_TASKS_SUBPATH, isBotWorkPath, pacPageOfPath, pacPagePath } from "../pages.logic";
import {
  openWorkspaceBot as showWorkspaceBot,
  openWorkspaceSpace,
} from "../workspace/openWorkspaceConversation";
import { usePacWorkspaceId } from "../workspaceScope";
import { captureThreadWorkspace } from "../workspace/threadUndo";
import { addWorkspaceToast } from "../workspace/workspaceToast";
import type { WorkspaceScreenTarget } from "./WorkspaceScreen";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";
import { useChatNavigation } from "./chatNavigation";
import { usePacCompact } from "./pacPhone";

import { PhoneDrawerContext } from "../touch/navigation";
import { navigateToThread } from "../touch/phoneThreadVisit";
import { findPacLinkedPlace } from "../workspace/computerLink.logic";
import { ProjectAddDeviceDialog } from "../workspace/ProjectAddDeviceDialog";
import {
  forgetPacLinkedProject,
  usePacComputerLink,
  usePacComputerLinks,
} from "../workspace/useComputerLink";
import { savedPacEnvironments } from "../account/PacAccountHost";
import { usePacSnapshot } from "../account/pacAccountStore";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { prepareRemoteScreen } from "../connection/remoteScreenDirect";
import { useOpenRemoteScreen } from "../remote/openRemoteScreen";
import { bridgeComputerFor } from "../settings/data.logic";
import { useAppComputerDesktop } from "./useAppComputerDesktop";
import { usePacSidebarThreads } from "./usePacSidebarThreads";
import {
  PacWorkspacePanel,
  type PacDraftRow,
  type PacProjectDevice,
  type SpaceProjectSelection,
} from "./PacWorkspacePanel";
import { deviceGroupPhase, useSidebarDeviceChecks } from "./useSidebarDeviceChecks";
import {
  buildWorkComputerActionItems,
  resolveWorkComputerCapabilities,
  type WorkComputerActionId,
} from "./workComputerActions.logic";
import {
  buildPacProjectMenuItems,
  PAC_EDITOR_LABEL_BY_ID,
  resolvePacProjectPaths,
} from "./projectContextMenu.logic";
import { pacShortcutLabel } from "./relativeTime.logic";
import {
  pacProjectKey,
  pacThreadKey,
  resolvePacThreadAttention,
  resolvePacThreadStatus,
  type PacComputer,
} from "./workspaceSidebar.logic";

function toThreadRef(environmentId: string, threadId: string): ScopedThreadRef {
  return scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId));
}

/**
 * Shortcuts the workspace sidebar owns while it is mounted: previous/next/jump-to thread, as
 * upstream's sidebar has them, and New thread, which in PAC starts without a project.
 */
function registerPacSidebarCommands(
  router: AnyRouter,
  threadOrder: () => readonly string[],
  startNewThread: () => void,
): () => void {
  const unregisterNewThread = registerCommands({
    "chat.new": (event) => {
      event.preventDefault();
      event.stopPropagation();
      startNewThread();
    },
  });
  const onWindowKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
      return;
    }
    if (event.key === "Escape" && useThreadSelectionStore.getState().hasSelection()) {
      event.preventDefault();
      event.stopPropagation();
      useThreadSelectionStore.getState().clearSelection();
      return;
    }
    const routeThreadRef = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    const command = resolveShortcutCommand(
      event,
      appAtomRegistry.get(primaryServerKeybindingsAtom),
      {
        platform: navigator.platform,
        context: threadShortcutContext(routeThreadRef),
      },
    );
    const direction = threadTraversalDirectionFromCommand(command);
    const jumpIndex = threadJumpIndexFromCommand(command ?? "");
    if (direction === null && jumpIndex === null) return;
    const keys = threadOrder();
    const targetKey =
      direction === null
        ? (keys[jumpIndex ?? -1] ?? null)
        : resolveAdjacentThreadId({
            threadIds: keys,
            currentThreadId: routeThreadRef === null ? null : scopedThreadKey(routeThreadRef),
            direction,
          });
    const target = targetKey === null ? null : parseScopedThreadKey(targetKey);
    if (target === null) return;
    event.preventDefault();
    event.stopPropagation();
    void navigateToThread(router, target);
  };
  window.addEventListener("keydown", onWindowKeyDown);
  return () => {
    unregisterNewThread();
    window.removeEventListener("keydown", onWindowKeyDown);
  };
}

interface ThreadMenuRequest {
  readonly fork?: (() => void) | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly position: { readonly x: number; readonly y: number };
  readonly nonce: number;
}

/**
 * One host for upstream's thread menu (rename, pin, archive, delete, mark unread, ...), so rows
 * stay cheap. Mounted fresh per request; the menu opens as it mounts.
 */
function ThreadMenuHost(props: {
  readonly request: ThreadMenuRequest;
  readonly onStartRename: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { threadRef, position, fork } = props.request;
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(threadRef.environmentId));
  const { openMenu, readMenu } = useThreadActionMenu({
    threadRef,
    projectCwd: null,
    onStartRename: () => props.onStartRename(threadRef),
    canShareWithGuest,
  });
  const opened = useRef(false);
  const [openOnMount] = useState(() => (node: HTMLSpanElement | null) => {
    // Strict mode attaches the ref twice; the menu opens once.
    if (node === null || opened.current) return;
    opened.current = true;
    const canFork = () =>
      readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
    if (!fork || !canFork()) return openMenu(position);
    const api = readLocalApi();
    const menu = readMenu();
    if (!api || !menu) return openMenu(position);
    const items: ContextMenuItem<ThreadActionMenuId | "work-fork">[] = [
      {
        id: "work-fork",
        label: (gt({ context: "PAC sidebar: fork a session" })`Fork session`),
        icon: "git-branch",
      },
      ...menu.items,
    ];
    const inWorkspace = captureThreadWorkspace();
    void (async () => {
      const clicked = await settlePromise(() => api.contextMenu.show(items, position));
      if (clicked._tag === "Failure" || clicked.value === null || !inWorkspace(threadRef)) return;
      if (clicked.value === "work-fork") {
        if (canFork()) fork();
        return;
      }
      await menu.run(clicked.value);
    })();
  });
  return <span ref={openOnMount} hidden />;
}

function LoadComputerLinks({ id }: { readonly id: EnvironmentId }) {
  usePacComputerLink(id, PAC_NAVIGATION_REUSE_MS);
  return null;
}

export function PacWorkspaceSidebar({
  projectsOnly = false,
  spaceProject,
  workGroups,
  panel,
}: {
  readonly projectsOnly?: boolean;
  readonly panel?: typeof PacWorkspacePanel<EnvironmentProject, SidebarThreadSummary>;
  readonly spaceProject?: SpaceProjectSelection<EnvironmentProject>;
  /** The Work list: workspaces sorted into the person's groups. */
  readonly workGroups?: ReturnType<typeof useWorkCategories>;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const router = useRouter();
  const compact = usePacCompact();
  const Panel =
    panel ??
    ((PacWorkspacePanel<EnvironmentProject, SidebarThreadSummary>));
  const { isMobile, setOpenMobile, toggleSidebar } = useSidebar();
  const closeDrawer = use(PhoneDrawerContext)?.close;
  const tasksActive = useLocation({
    select: ({ pathname }) => pacPageOfPath(pathname)?.subpath === WORK_TASKS_SUBPATH,
  });
  const openBotId = useLocation({
    select: ({ pathname }) => {
      const page = pacPageOfPath(pathname);
      return page?.id === "bots" && !isBotWorkPath(page.subpath)
        ? page.subpath.split("/")[0]
        : undefined;
    },
  });
  const [botTarget, setBotTarget] = useState<WorkspaceBotTarget | null>(null);
  const [leadTarget, setLeadTarget] = useState<WorkspaceBotTarget | null>(null);
  const appNewBot = useBotAppNewBot();
  const openWorkspaceBot = (project: EnvironmentProject, botId: string) => {
    if (isMobile) setOpenMobile(false);
    void showWorkspaceBot(router, project.environmentId, project.id, botId);
  };
  const workspaceBots = workGroups && {
    selectedBotId: openBotId,
    onOpen: openWorkspaceBot,
    canManage: (project: EnvironmentProject) =>
      readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope),
    onLead: (project: EnvironmentProject) => {
      if (
        !project.workspaceRoot ||
        !readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope)
      )
        return;
      setLeadTarget({
        environmentId: project.environmentId,
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      });
    },
    onCreate: (project: EnvironmentProject) => {
      if (!project.workspaceRoot) return;
      const target = {
        environmentId: project.environmentId,
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      };
      // The BOTS page's own New bot; PAC's form where that page has no roster.
      if (!appNewBot?.(target)) setBotTarget(target);
    },
  };
  const {
    projects,
    serverConfigs,
    workspaceProjects,
    workspaceThreads,
    scratchProjectKeys,
    withVisit,
  } = usePacSidebarThreads(projectsOnly);
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const machineById = useEnvironmentMachines();
  const nowMinute = useNowMinute();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enteredId = usePacWorkspaceId();
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  const draftSession = useComposerDraftStore((store) => {
    const draft = routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null;
    return enteredId === null || draft?.environmentId === enteredId ? draft : null;
  });
  const newThreadContext = useHandleNewThread();
  const scratch = useScratchProject();
  const navigation = useChatNavigation();
  const moveConversation = useMoveConversation();
  const { archiveThread, deleteThread, settleThread, pinThread, unpinThread, markThreadUnread } =
    useThreadActions();
  const confirmThreadArchive = useClientSettings((settings) => settings.confirmThreadArchive);
  const confirmThreadDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, {
    reportFailure: false,
  });
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, {
    reportFailure: false,
  });
  const forkSideChat = useAtomCommand(threadEnvironment.forkSideChat, {
    reportFailure: false,
  });
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{
    path: string;
    inWorkspace: () => boolean;
  }>({
    onCopy: ({ path, inWorkspace }) => {
      if (!inWorkspace()) return;
      addWorkspaceToast(
        stackedThreadToast({
          type: "success",
          title: gt`Copied`,
          description: path,
        }),
      );
    },
    onError: (error, { inWorkspace }) => {
      if (!inWorkspace()) return;
      addWorkspaceToast(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const [renamingThreadKey, setRenamingThreadKey] = useState<string | null>(null);
  const [renamingProjectKey, setRenamingProjectKey] = useState<string | null>(null);
  const [addingDeviceKey, setAddingDeviceKey] = useState<string | null>(null);
  const addingDeviceProject = addingDeviceKey
    ? workspaceProjects.find((project) => pacProjectKey(project) === addingDeviceKey)
    : undefined;
  const [menuRequest, setMenuRequest] = useState<ThreadMenuRequest | null>(null);
  const [bridgedDraft, setBridgedDraft] = useState<{
    readonly draft: PacDraftRow;
    readonly promotedKey: string | null;
  } | null>(null);

  const computers: PacComputer[] = environments.map((environment) => ({
    id: environment.environmentId,
    label: environment.label,
    isLocal: enteredId === null && environment.environmentId === primaryEnvironmentId,
    phase: environment.connection.phase,
    machine: machineById.get(environment.environmentId) ?? "server",
    os: environment.serverConfig?.environment.platform.os ?? null,
  }));
  const panelThreads = spaceProject
    ? workspaceThreads
    : workspaceThreads.filter((thread) => {
        const projectKey = pacProjectKey({
          environmentId: thread.environmentId,
          id: thread.projectId,
        });
        return projectsOnly
          ? !scratchProjectKeys.has(projectKey)
          : scratchProjectKeys.has(projectKey);
      });

  const activeThread =
    routeTarget?.kind === "server" &&
    (enteredId === null || routeTarget.threadRef.environmentId === enteredId)
      ? routeTarget.threadRef
      : null;
  const activeThreadKey = activeThread && scopedThreadKey(activeThread);
  const inPanel = (ref: ScopedThreadRef) =>
    panelThreads.some(
      (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
    );
  const draftProjectKey =
    draftSession === null
      ? null
      : pacProjectKey({ environmentId: draftSession.environmentId, id: draftSession.projectId });
  const draft: PacDraftRow | null = (() => {
    if (routeTarget?.kind === "draft" && draftProjectKey !== null) {
      const promotedKey = draftSession?.promotedTo
        ? scopedThreadKey(draftSession.promotedTo)
        : null;
      if (draftSession?.promotedTo && inPanel(draftSession.promotedTo)) {
        if (bridgedDraft !== null) setBridgedDraft(null);
        return null;
      }
      const nextDraft: PacDraftRow = {
        key: routeTarget.draftId,
        projectKey: scratchProjectKeys.has(draftProjectKey) ? null : draftProjectKey,
      };
      if (
        bridgedDraft?.draft.key !== nextDraft.key ||
        bridgedDraft.draft.projectKey !== nextDraft.projectKey ||
        bridgedDraft.promotedKey !== promotedKey
      ) {
        setBridgedDraft({ draft: nextDraft, promotedKey });
      }
      return nextDraft;
    }
    if (routeTarget?.kind === "server" && activeThreadKey !== null) {
      if (inPanel(routeTarget.threadRef)) {
        if (bridgedDraft !== null) setBridgedDraft(null);
        return null;
      }
      if (
        bridgedDraft !== null &&
        (bridgedDraft.promotedKey === null || bridgedDraft.promotedKey === activeThreadKey)
      ) {
        return bridgedDraft.draft;
      }
    }
    if (bridgedDraft !== null) setBridgedDraft(null);
    return null;
  })();
  const currentEnvironmentId =
    enteredId ?? activeThread?.environmentId ?? draftSession?.environmentId ?? primaryEnvironmentId;
  const currentComputer =
    computers.find((computer) => computer.id === currentEnvironmentId) ??
    computers.find((computer) => computer.isLocal) ??
    null;

  // The active computer also supplies the device picker.
  const deviceLink = usePacComputerLink(currentComputer?.id ?? null, PAC_NAVIGATION_REUSE_MS);
  const localDeviceSlug = deviceLink.devices.find((device) => device.isLocal)?.slug;
  const links = usePacComputerLinks();
  const snapshot = usePacSnapshot();
  const localNode = snapshot?.deviceNode ?? null;
  const localHostname = localNode?.hostname;
  const linkedProjects = projects.flatMap((project) => {
    const place = findPacLinkedPlace(links[project.environmentId], project.workspaceRoot);
    return place && !isMobileConnection(place.device) ? [{ project, place }] : [];
  });
  // Device cards follow the account inventory, including devices without a project yet.
  const linkedDevices = computers.flatMap(({ id }) =>
    (links[id]?.devices ?? [])
      .filter((device) => !isMobileConnection(device))
      .map((device) => ({ environmentId: id, device })),
  );
  const linkedById = new Map(linkedDevices.map(({ device }) => [device.id, device]));
  const self = findLocalLinkedDevice([...linkedById.values()], localDeviceIdentity(localNode));
  const linkedHosts = new Set(linkedDevices.map(({ environmentId }) => environmentId));
  const availableHosts = usePacApisFor(
    computers
      .filter((computer) => computer.phase === "connected" && linkedHosts.has(computer.id))
      .map((computer) => computer.id),
  );
  const deviceChecks = useSidebarDeviceChecks(availableHosts);
  const deviceByProjectKey = new Map<string, PacProjectDevice>();
  const deviceComputers = new Map<
    string,
    PacComputer & { phase: ReturnType<typeof deviceGroupPhase> }
  >();
  const desktop = useAppComputerDesktop();
  const openRemoteScreen = useOpenRemoteScreen();
  const screenTargets = new Map<string, WorkspaceScreenTarget>();
  const linkedEntryByGroup = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly device: PacLinkedDevice }
  >();
  const hostsByDeviceGroup = new Map<string, Set<EnvironmentId>>();
  const computerIdByProjectKey = new Map<string, string>();
  for (const { environmentId, device } of linkedDevices) {
    const groupId = EnvironmentId.make("device:" + device.id);
    const hosts = hostsByDeviceGroup.get(groupId) ?? new Set<EnvironmentId>();
    hosts.add(environmentId);
    hostsByDeviceGroup.set(groupId, hosts);
    const phase = deviceGroupPhase(
      deviceChecks.phase(environmentId, device.id),
      deviceComputers.get(groupId)?.phase,
    );
    deviceComputers.set(groupId, {
      id: groupId,
      label: device.name,
      isLocal: device.id === self?.id,
      phase,
      machine: "desktop",
      os: device.os,
    });
    const computer = deviceComputers.get(groupId)!;
    const previous = screenTargets.get(groupId);
    // Prefer an SSH-verified host, then the current conversation's host if both can reach it.
    const rank = (id: EnvironmentId) =>
      (deviceChecks.phase(id, device.id) === "connected" ? 4 : 0) +
      (availableHosts.has(id) ? 2 : 0) +
      (desktop.panelThread?.environmentId === id ? 1 : 0);
    if (!previous || rank(environmentId) > rank(previous.environmentId)) {
      screenTargets.set(groupId, {
        environmentId,
        computer,
        kind: "device",
        deviceId: device.id,
        slug: device.slug,
        ...(desktop.panelThread?.environmentId === environmentId
          ? { threadRef: desktop.panelThread }
          : {}),
      });
      linkedEntryByGroup.set(groupId, {
        environmentId,
        device: deviceChecks.device(environmentId, device.id) ?? device,
      });
    }
  }
  for (const { project, place } of linkedProjects) {
    computerIdByProjectKey.set(
      pacProjectKey(project),
      EnvironmentId.make("device:" + place.device.id),
    );
    deviceByProjectKey.set(pacProjectKey(project), {
      name: place.device.name,
      isLocal: place.device.id === self?.id,
      cloudName:
        computers.find((computer) => computer.id === project.environmentId)?.label ??
        links[project.environmentId]?.cloudName ??
        "",
    });
  }

  const appComputer = desktop.computer && {
    ...desktop.computer,
    collapsePanel: desktop.collapsePanel,
    open: () => {
      if (isMobile) setOpenMobile(false);
      desktop.open();
    },
  };

  const resolveStatus = (thread: SidebarThreadSummary) => resolvePacThreadStatus(withVisit(thread));
  const resolveAttention = (thread: SidebarThreadSummary, todo: boolean) =>
    resolvePacThreadAttention(withVisit(thread), todo);

  const startNewThread = useStableCallback(() => {
    closeDrawer?.();
    if (isMobile) setOpenMobile(false);
    if (enteredId !== null && scratch.scratchWorkspaceRootFor(enteredId) === null) {
      // The index handles older runtimes with a project on this same computer.
      void router.navigate({ to: "/", search: {} });
      return;
    }
    const environmentId = enteredId ?? scratch.scratchEnvironmentId(null);
    if (environmentId !== null) {
      void scratch.startScratchThread(environmentId);
      return;
    }
    const inWorkspace = captureThreadWorkspace();
    void startNewThreadFromContext({
      activeDraftThread: newThreadContext.activeDraftThread,
      activeThread: newThreadContext.activeThread ?? undefined,
      defaultProjectRef: newThreadContext.defaultProjectRef,
      handleNewThread: newThreadContext.handleNewThread,
    }).then((started) => {
      if (!started && inWorkspace()) openCommandPalette({ open: "new-thread-in" });
    });
  });
  const threadOrder = useRef<readonly string[]>(null);
  // Created once, so re-renders never re-register the shortcuts.
  const [commandsRef] = useState(
    () => (node: HTMLDivElement | null) =>
      node === null
        ? undefined
        : registerPacSidebarCommands(router, () => threadOrder.current ?? [], startNewThread),
  );

  const openThread = (environmentId: string, threadId: string) => {
    closeDrawer?.();
    if (isMobile) setOpenMobile(false);
    void navigateToThread(router, toThreadRef(environmentId, threadId));
  };
  const openThreadMenu = (
    environmentId: string,
    threadId: string,
    position: { readonly x: number; readonly y: number },
    fork?: () => void,
  ) => {
    setMenuRequest((current) => ({
      fork,
      threadRef: toThreadRef(environmentId, threadId),
      position,
      nonce: (current?.nonce ?? 0) + 1,
    }));
  };

  const canPinProject = (project: EnvironmentProject) =>
    serverConfigs.get(project.environmentId)?.environment.capabilities.projectOrganization ===
      true && readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);

  const canRefreshTitle = (thread: SidebarThreadSummary) =>
    serverConfigs.get(thread.environmentId)?.environment.capabilities.sessionTitleRegeneration ===
      true && readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);

  const refreshTitle = async (thread: SidebarThreadSummary) => {
    const inWorkspace = captureThreadWorkspace();
    if (!inWorkspace(thread) || thread.titleRegeneration || !canRefreshTitle(thread)) return;
    const result = await regenerateTitle({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, sessionOnly: true },
    });
    if (!inWorkspace(thread)) return;
    const toast = titleRegenerationToast([result], resolveMessage);
    if (toast) addWorkspaceToast(toast);
  };

  const setProjectPinned = async (
    project: Pick<EnvironmentProject, "environmentId" | "id">,
    pin: boolean,
  ) => {
    const inWorkspace = captureThreadWorkspace();
    if (!inWorkspace(project)) return;
    const result = await updateProject({
      environmentId: project.environmentId,
      input: { projectId: project.id, pinned: pin },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result) && inWorkspace(project)) {
      addWorkspaceToast(
        stackedThreadToast({
          type: "error",
          title: pin ? gt`Failed to pin project` : gt`Failed to unpin project`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
        }),
      );
    }
  };

  const openProjectMenu = (
    project: EnvironmentProject,
    position: { readonly x: number; readonly y: number },
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const canOperate = readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);
    const canOrganize =
      serverConfigs.get(project.environmentId)?.environment.capabilities.projectOrganization ===
      true;
    const linkedPlace = findPacLinkedPlace(links[project.environmentId], project.workspaceRoot);
    const { copyPath, localOpenPath } = resolvePacProjectPaths({
      project,
      primaryEnvironmentId,
      linkedPlace:
        linkedPlace === null
          ? null
          : { remotePath: linkedPlace.remotePath, deviceSlug: linkedPlace.device.slug },
      localDeviceSlug,
    });
    const canOperatePrimary =
      primaryEnvironmentId !== null &&
      readEnvironmentScope(primaryEnvironmentId, AuthOrchestrationOperateScope);
    const primaryEditors =
      localOpenPath !== null && canOperatePrimary && primaryEnvironmentId !== null
        ? (serverConfigs.get(primaryEnvironmentId)?.availableEditors ?? [])
        : [];
    const menuItems = buildPacProjectMenuItems(
      {
        canOperate,
        canOrganize,
        groups: workGroups?.categories,
        groupId: workGroups?.idFor(pacProjectKey(project)),
        work: workGroups !== undefined,
        isPinned: project.pinnedAt != null,
        canRevealInFileManager: primaryEditors.includes("file-manager"),
        editorIds: primaryEditors,
        platform: navigator.platform,
      },
      resolveMessage,
    );
    void (async () => {
      const inWorkspace = captureThreadWorkspace();
      const clicked = await settlePromise(() => api.contextMenu.show(menuItems, position, "mouse"));
      if (clicked._tag === "Failure" || clicked.value === null || !inWorkspace(project)) return;
      const reportFailure = (result: AtomCommandResult<unknown, unknown>, title: string) => {
        if (result._tag !== "Failure" || isAtomCommandInterrupted(result) || !inWorkspace(project))
          return;
        addWorkspaceToast(
          stackedThreadToast({
            type: "error",
            title,
            description:
              thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
          }),
        );
      };
      const action = clicked.value;
      if (
        workGroups &&
        (action === "new-group" || action === "ungroup" || action.startsWith("group:"))
      ) {
        const key = pacProjectKey(project);
        if (action === "new-group") workGroups.startCreating(key);
        else workGroups.assign(key, action === "ungroup" ? "" : action.slice("group:".length));
        return;
      }
      if (action.startsWith("editor:")) {
        if (localOpenPath === null || primaryEnvironmentId === null) return;
        const editor = action.slice("editor:".length) as EditorId;
        const result = await openInEditor({
          environmentId: primaryEnvironmentId,
          input: { cwd: localOpenPath, editor },
        });
        reportFailure(
          result,
          gt`Could not open in ${{ editor: PAC_EDITOR_LABEL_BY_ID.get(editor) ?? editor }}`,
        );
        return;
      }

      switch (action) {
        case "new-thread":
          if (isMobile) setOpenMobile(false);
          void newThreadContext.handleNewThread(scopeProjectRef(project.environmentId, project.id));
          return;
        case "rename":
          setRenamingProjectKey(pacProjectKey(project));
          return;
        case "pin":
        case "unpin":
          await setProjectPinned(project, action === "pin");
          return;
        case "copy-path":
          copyPathToClipboard(copyPath, { path: copyPath, inWorkspace });
          return;
        case "reveal-in-file-manager": {
          if (localOpenPath === null || primaryEnvironmentId === null) return;
          const result = await openInEditor({
            environmentId: primaryEnvironmentId,
            input: { cwd: localOpenPath, editor: "file-manager" },
          });
          reportFailure(result, gt`Unable to reveal file`);
          return;
        }
        case "add-device":
          if (
            !workGroups ||
            !readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope)
          )
            return;
          if (isMobile) setOpenMobile(false);
          setAddingDeviceKey(pacProjectKey(project));
          return;
        case "project-settings": {
          const logicalProjectKeyByPhysicalKey = buildPhysicalToLogicalProjectKeyMap({
            projects,
            settings: projectGroupingSettings,
            primaryEnvironmentId,
          });
          const projectKey =
            logicalProjectKeyByPhysicalKey.get(derivePhysicalProjectKey(project)) ??
            deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
          if (isMobile) setOpenMobile(false);
          void router.navigate({
            to: "/projects/$projectKey",
            params: { projectKey },
          });
          return;
        }
        case "archive": {
          const result = await updateProject({
            environmentId: project.environmentId,
            input: { projectId: project.id, archived: true },
          });
          reportFailure(result, gt`Failed to archive project`);
          return;
        }
        case "remove": {
          const allThreads = readThreadShells();
          const environmentLabel =
            computers.find((computer) => computer.id === project.environmentId)?.label ?? null;
          const member = {
            id: project.id,
            environmentId: project.environmentId,
            title: project.title,
            workspaceRoot: copyPath,
            environmentLabel,
          };
          const unloadedThreadCount = readUnloadedThreadCount([member], allThreads);
          const { projectThreads, confirmationMessage } = planProjectRemoval(
            {
              members: [member],
              groupMemberCount: 1,
              hasOtherMembers: false,
              displayName: project.title,
              threads: allThreads,
              unloadedThreadCount,
            },
            resolveMessage,
          );
          let message = confirmationMessage;

          const confirmed = await settlePromise(() =>
            api.dialogs.confirm(message, { variant: "destructive" }),
          );
          if (confirmed._tag === "Failure" || !confirmed.value || !inWorkspace(project)) return;
          const result = await deleteProject({
            environmentId: project.environmentId,
            input: { projectId: project.id, force: true },
          });
          if (result._tag === "Failure") {
            if (!isAtomCommandInterrupted(result) && inWorkspace(project)) {
              addWorkspaceToast(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to remove "${{ title: project.title }}"`,
                  description:
                    thrownErrorMessage(squashAtomCommandFailure(result), m) ??
                    gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          const projectRef = scopeProjectRef(project.environmentId, project.id);
          await waitForProjectRemoval(projectRef);
          void forgetPacLinkedProject(project.environmentId, project.workspaceRoot);
          releaseProjectDraftUploads(
            projectRef,
            projectThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
          );
          const draftStore = useComposerDraftStore.getState();
          const projectDraftThread = draftStore.getDraftThreadByProjectRef(projectRef);
          if (projectDraftThread) {
            draftStore.clearDraftThread(projectDraftThread.draftId);
          }
          draftStore.clearProjectDraftThreadId(projectRef);
          return;
        }
      }
    })();
  };
  const commitProjectRename = (project: EnvironmentProject, title: string) => {
    setRenamingProjectKey(null);
    const trimmed = title.trim();
    if (trimmed.length === 0 || trimmed === project.title) return;
    const inWorkspace = captureThreadWorkspace();
    if (!inWorkspace(project)) return;
    void updateProject({
      environmentId: project.environmentId,
      input: { projectId: project.id, title: trimmed },
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result) || !inWorkspace()) return;
      addWorkspaceToast(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to rename project`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
        }),
      );
    });
  };
  const commitRename = (environmentId: string, threadId: string, title: string) => {
    setRenamingThreadKey(null);
    const threadRef = toThreadRef(environmentId, threadId);
    const trimmed = title.trim();
    if (trimmed.length === 0 || trimmed === readThreadShell(threadRef)?.title) return;
    const inWorkspace = captureThreadWorkspace();
    if (!inWorkspace(threadRef)) return;
    void updateThreadMetadata({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, title: trimmed },
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result) || !inWorkspace()) return;
      addWorkspaceToast(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to rename thread`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
        }),
      );
    });
  };

  const parsedNow = Date.parse(`${nowMinute}:00Z`);
  const resolveSelectedThreads = (threadKeys: readonly string[]) => {
    const seen = new Set<string>();
    const resolved: SidebarThreadSummary[] = [];
    for (const key of threadKeys) {
      if (seen.has(key)) continue;
      seen.add(key);
      const ref = parseScopedThreadKey(key);
      if (ref === null || (enteredId !== null && ref.environmentId !== enteredId)) continue;
      const shell = readThreadShell(ref);
      if (shell !== null && shell.archivedAt == null) {
        resolved.push(shell);
      }
    }
    return resolved;
  };

  const runBulkArchive = async (threadKeys: readonly string[]) => {
    const inWorkspace = captureThreadWorkspace();
    const api = readLocalApi();
    const selected = resolveSelectedThreads(threadKeys);
    const archivable = selected.filter(
      (thread) =>
        threadRuntimeCanArchive(thread.runtime) &&
        readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
    if (archivable.length === 0) {
      addWorkspaceToast(
        stackedThreadToast({
          type: "info",
          title: gt`No selected threads can be archived`,
          description: gt`Running threads cannot be archived until they finish.`,
        }),
      );
      return;
    }
    if (confirmThreadArchive && api) {
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(
          m(
            msg`Archive ${plural(
              { count: archivable.length },
              {
                one: part`${{ count: archivable.length }} thread`,
                other: part`${{ count: archivable.length }} threads`,
              },
            )}?`,
          ),
        ),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    // Archive non-active threads first so navigation happens at most once.
    const ordered = [...archivable].sort(
      (left, right) =>
        Number(pacThreadKey(left) === activeThreadKey) -
        Number(pacThreadKey(right) === activeThreadKey),
    );
    const archivedKeys: string[] = [];
    let failedCount = 0;
    for (const thread of ordered) {
      if (!inWorkspace(thread)) return;
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      const result = await archiveThread(ref);
      if (!inWorkspace(thread)) return;
      if (result._tag === "Success") {
        archivedKeys.push(pacThreadKey(thread));
      } else if (!isAtomCommandInterrupted(result)) {
        failedCount += 1;
      }
    }
    if (archivedKeys.length > 0) {
      useThreadSelectionStore.getState().removeFromSelection(archivedKeys);
    }
    if (failedCount > 0) {
      addWorkspaceToast(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to archive some threads`,
          description: gt`${plural(
            { count: failedCount },
            {
              one: part`${{ count: failedCount }} thread could not be archived.`,
              other: part`${{ count: failedCount }} threads could not be archived.`,
            },
          )}`,
        }),
      );
    }
  };

  const runBulkDelete = async (threadKeys: readonly string[]) => {
    const inWorkspace = captureThreadWorkspace();
    const api = readLocalApi();
    const selected = resolveSelectedThreads(threadKeys).filter((thread) =>
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
    if (selected.length === 0) return;
    if (confirmThreadDelete && api) {
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(
          [
            m(
              msg`Delete ${plural(
                { count: selected.length },
                {
                  one: part`${{ count: selected.length }} thread`,
                  other: part`${{ count: selected.length }} threads`,
                },
              )}?`,
            ),
            m(msg("This permanently clears conversation history for these threads.")),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    const deletedKeys = new Set<string>();
    let failedCount = 0;
    for (const thread of selected) {
      if (!inWorkspace(thread)) return;
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      const result = await deleteThread(ref);
      if (!inWorkspace(thread)) return;
      if (result._tag === "Success" || readThreadShell(ref) === null) {
        deletedKeys.add(pacThreadKey(thread));
      } else if (!isAtomCommandInterrupted(result)) {
        failedCount += 1;
      }
    }
    const toDeselect = getThreadKeysToDeselectAfterDelete(threadKeys, deletedKeys, (key) => {
      const ref = parseScopedThreadKey(key);
      return ref !== null && readThreadShell(ref) !== null;
    });
    if (toDeselect.length > 0) {
      useThreadSelectionStore.getState().removeFromSelection(toDeselect);
    }
    if (failedCount > 0) {
      addWorkspaceToast(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to delete some threads`,
          description: gt`${plural(
            { count: failedCount },
            {
              one: part`${{ count: failedCount }} thread could not be deleted.`,
              other: part`${{ count: failedCount }} threads could not be deleted.`,
            },
          )}`,
        }),
      );
    }
  };

  const openMultiThreadMenu = (
    threadKeys: readonly string[],
    position: { readonly x: number; readonly y: number },
  ) => {
    void (async () => {
      const inWorkspace = captureThreadWorkspace();
      const api = readLocalApi();
      if (!api) return;
      const selected = resolveSelectedThreads(threadKeys);
      if (selected.length === 0) {
        useThreadSelectionStore.getState().clearSelection();
        return;
      }
      if (selected.length === 1) {
        const single = selected[0]!;
        openThreadMenu(single.environmentId, single.id, position);
        return;
      }
      const canOperate = (thread: SidebarThreadSummary) =>
        readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
      const caps = (thread: SidebarThreadSummary) =>
        serverConfigs.get(thread.environmentId)?.environment.capabilities;
      const pinnable = selected.filter(
        (t) => t.pinnedAt == null && canOperate(t) && caps(t)?.threadPinning !== false,
      );
      const unpinnable = selected.filter(
        (t) => t.pinnedAt != null && canOperate(t) && caps(t)?.threadPinning !== false,
      );
      const settleable = selected.filter(
        (t) => t.settledAt == null && canOperate(t) && caps(t)?.threadSettlement !== false,
      );
      const regenerable = selected.filter((t) => !t.titleRegeneration && canRefreshTitle(t));
      const markUnreadTargets = selected.filter(
        (t) => threadRuntimeCanArchive(t.runtime) && canMarkLatestRunUnread(t.latestRun),
      );
      const archivable = selected.filter(
        (t) => threadRuntimeCanArchive(t.runtime) && canOperate(t),
      );
      const deletable = selected.filter(canOperate);

      const items = buildPacMultiSelectMenuItems(
        {
          totalCount: selected.length,
          pinnableCount: pinnable.length,
          unpinnableCount: unpinnable.length,
          settleableCount: settleable.length,
          regenerableCount: regenerable.length,
          markUnreadCount: markUnreadTargets.length,
          archivableCount: archivable.length,
          deletableCount: deletable.length,
        },
        resolveMessage,
      );
      const clicked = await settlePromise(() => api.contextMenu.show(items, position, "mouse"));
      if (clicked._tag === "Failure" || clicked.value === null || !inWorkspace()) return;
      switch (clicked.value) {
        case "pin":
          return runSelectedThreadAction(pinnable, inWorkspace, pinThread);
        case "unpin":
          return runSelectedThreadAction(unpinnable, inWorkspace, unpinThread);
        case "settle":
          return runSelectedThreadAction(settleable, inWorkspace, settleThread);
        case "regenerate-title":
          return runSelectedThreadAction(regenerable, inWorkspace, ({ environmentId, threadId }) =>
            regenerateTitle({ environmentId, input: { threadId, sessionOnly: true } }),
          );
        case "mark-unread":
          return runSelectedThreadAction(markUnreadTargets, inWorkspace, markThreadUnread);
        case "archive":
          await runBulkArchive(threadKeys);
          return;
        case "delete":
          await runBulkDelete(threadKeys);
          return;
      }
    })();
  };

  const deviceReconnectByGroup = new Map(
    [...hostsByDeviceGroup].flatMap(([groupId, hosts]) =>
      [...hosts].some((id) => availableHosts.has(id))
        ? [[groupId, () => deviceChecks.retry(hosts)] as const]
        : [],
    ),
  );

  const resolveComputerCapabilities = (computer: PacComputer) => {
    const entry = linkedEntryByGroup.get(computer.id);
    if (entry) {
      const canOpenTerminal =
        readEnvironmentScope(entry.environmentId, AuthOrchestrationOperateScope) &&
        readEnvironmentScope(entry.environmentId, AuthTerminalReadScope) &&
        readEnvironmentScope(entry.environmentId, AuthTerminalOperateScope);
      return resolveWorkComputerCapabilities({
        computer,
        linkedDevice: { device: entry.device, canOpenTerminal },
        canReconnect: deviceReconnectByGroup.has(computer.id),
        canManageDevices: true,
      });
    }
    return resolveWorkComputerCapabilities({
      computer,
      linkedDevice: null,
      canOpenDesktop: true,
      canManageDevices: true,
    });
  };

  const runComputerAction = (
    computer: PacComputer,
    action: WorkComputerActionId,
    event?: { readonly timeStamp: number },
  ) => {
    switch (action) {
      case "remote-control":
      case "view-only":
      case "transfer-files":
      case "remote-terminal": {
        const entry = linkedEntryByGroup.get(computer.id);
        if (!entry) return;
        const remoteAction: PacRemoteWindowAction =
          action === "remote-control"
            ? "control"
            : action === "view-only"
              ? "view"
              : action === "transfer-files"
                ? "files"
                : "terminal";
        if (remoteActionUsesScreen(remoteAction)) {
          const bridgeComputerId = snapshot
            ? (bridgeComputerFor(
                entry.environmentId,
                savedPacEnvironments(environments),
                snapshot.computers,
              )?.id ?? null)
            : null;
          prepareRemoteScreen(bridgeComputerId, entry.device.id);
        }
        const canPrepare =
          deviceChecks.canPrepareScreen(entry.environmentId) ||
          links[entry.environmentId]?.canPrepareScreen === true;
        const probeApi = canPrepare ? (availableHosts.get(entry.environmentId) ?? null) : null;
        openRemoteScreen(
          {
            environmentId: entry.environmentId,
            deviceId: entry.device.id,
            slug: entry.device.slug,
            name: entry.device.name,
            ...(remoteAction === "control" ? {} : { action: remoteAction }),
            ...(event ? { clickedAt: performance.timeOrigin + event.timeStamp } : {}),
          },
          probeApi,
        );
        if (isMobile) setOpenMobile(false);
        return;
      }
      case "open-desktop":
        if (isMobile) setOpenMobile(false);
        desktop.open(computer.id);
        return;
      case "check-again":
        deviceReconnectByGroup.get(computer.id)?.();
        return;
      case "manage-devices": {
        const targetEnvId = linkedEntryByGroup.get(computer.id)?.environmentId ?? computer.id;
        if (enteredId === null || enteredId === targetEnvId) selectPacComputer(targetEnvId);
        if (isMobile) setOpenMobile(false);
        void router.navigate({ to: pacPagePath("computers") });
        return;
      }
    }
  };

  const openComputerMenu = (
    computer: PacComputer,
    position: { readonly x: number; readonly y: number },
    source: ContextMenuSource,
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const items = buildWorkComputerActionItems(
      resolveComputerCapabilities(computer),
      resolveMessage,
    );
    if (items.length === 0) return;
    void (async () => {
      const clicked = await settlePromise(() => api.contextMenu.show(items, position, source));
      if (clicked._tag === "Failure" || clicked.value === null) return;
      runComputerAction(computer, clicked.value);
    })();
  };

  return (
    <div
      ref={spaceProject ? undefined : commandsRef}
      className="flex h-full min-h-0 w-full flex-col"
      data-pac-workspace-sidebar=""
    >
      {computers
        .filter((computer) => computer.id !== currentComputer?.id && computer.phase === "connected")
        .map((computer) => (
          <LoadComputerLinks key={computer.id} id={computer.id} />
        ))}
      {leadTarget && (
        <WorkspaceLeadDialog
          key={JSON.stringify([leadTarget.environmentId, leadTarget.projectId])}
          target={leadTarget}
          onClose={() => setLeadTarget(null)}
          onCreated={(bot, source) => {
            setLeadTarget(null);
            if (isMobile) setOpenMobile(false);
            const { environmentId, projectId } = leadTarget;
            if (source === "new") void openWorkspaceSpace(router, environmentId, projectId);
            else void showWorkspaceBot(router, environmentId, projectId, bot.botId, true);
          }}
        />
      )}
      {botTarget && (
        <WorkspaceBotDialog
          target={botTarget}
          onClose={() => setBotTarget(null)}
          onCreated={(bot) => {
            const project = workspaceProjects.find(
              (entry) =>
                entry.environmentId === botTarget.environmentId && entry.id === botTarget.projectId,
            );
            if (project) openWorkspaceBot(project, bot.botId);
          }}
        />
      )}
      <Panel
        key={navigation.scope}
        sidebarHistory={navigation.sidebars}
        threadOrderRef={threadOrder}
        projectsOnly={projectsOnly}
        tasksActive={tasksActive}
        onTasks={() => {
          if (isMobile) setOpenMobile(false);
          void router.navigate({ to: "/pac/$", params: { _splat: "bots/" + WORK_TASKS_SUBPATH } });
        }}
        spaceProject={
          spaceProject && {
            ...spaceProject,
            onPin: setProjectPinned,
            canPin: canPinProject,
          }
        }
        workGroups={workGroups}
        workActions={
          workGroups && !compact
            ? {
                canPinProject,
                unpinProject: (project) => setProjectPinned(project, false),
                canRefreshTitle,
                refreshTitle,
              }
            : undefined
        }
        workspaceBots={workspaceBots || undefined}
        localPreviewLabel={
          window.desktopBridge
            ? (localHostname ??
              gt({ context: "PAC tag on the computer this App runs on" })`This computer`)
            : undefined
        }
        openAppComputer={(id) => {
          if (isMobile) setOpenMobile(false);
          desktop.open(id);
        }}
        appComputer={appComputer}
        screenTargets={screenTargets}
        projects={workspaceProjects}
        threads={workspaceThreads}
        listedThreads={panelThreads}
        computers={[...computers, ...deviceComputers.values()]}
        providerEntriesByEnvironment={providerEntriesByEnvironment}
        computerIdByProjectKey={computerIdByProjectKey}
        deviceReconnectByGroup={deviceReconnectByGroup}
        workComputerActions={{
          getCapabilities: resolveComputerCapabilities,
          onAction: runComputerAction,
          onContextMenu: openComputerMenu,
        }}
        scratchProjectKeys={scratchProjectKeys}
        deviceByProjectKey={deviceByProjectKey}
        onSetPinned={async (thread, pinned) => {
          const inWorkspace = captureThreadWorkspace();
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          const title = pinned
            ? resolveMessage(msg("Failed to pin thread"))
            : resolveMessage(msg("Failed to unpin thread"));
          try {
            const result = await (pinned ? pinThread(ref) : unpinThread(ref));
            if (!inWorkspace(thread)) return false;
            if (result._tag === "Success") return true;
            if (!isAtomCommandInterrupted(result)) {
              addWorkspaceToast({
                type: "error",
                title,
                description:
                  thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
              });
            }
          } catch (error) {
            if (!inWorkspace(thread)) return false;
            addWorkspaceToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            });
          }
          return false;
        }}
        onMoveConversation={(thread, target) => {
          const inWorkspace = captureThreadWorkspace();
          const progress = addWorkspaceToast({
            title: gt`Moving conversation`,
            description: thread.title,
            timeout: 0,
          });
          const transfer = async () => {
            const project = target ?? (await scratch.openScratchProject(thread.environmentId));
            if (!inWorkspace(thread)) return null;
            if (!project) throw new Error(gt`Could not open unassigned project`);
            if (
              !serverConfigs.get(project.environmentId)?.pacConversationTransfer ||
              !serverConfigs.get(thread.environmentId)?.pacConversationTransfer
            ) {
              throw new Error(
                gt`Connect both computers to ACO versions that support moving conversations.`,
              );
            }
            if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) {
              throw new Error(gt`This connection cannot move the source conversation.`);
            }
            const { threadId } = await moveConversation(thread, project);
            if (!inWorkspace(thread)) return null;
            const ref = scopeThreadRef(project.environmentId, threadId);
            await navigateToThread(router, ref);
            if (!inWorkspace(thread)) return null;
            return { key: scopedThreadKey(ref) };
          };
          return transfer()
            .catch((error: unknown) => {
              if (!inWorkspace(thread)) return null;
              addWorkspaceToast({
                type: "error",
                title: gt`Could not move conversation`,
                description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
              });
              return null;
            })
            .finally(() => toastManager.close(progress));
        }}
        onMoveDraft={async (target) => {
          if (routeTarget?.kind !== "draft" || !draftSession) return;
          const inWorkspace = captureThreadWorkspace();
          const project = target ?? (await scratch.openScratchProject(draftSession.environmentId));
          if (!inWorkspace(draftSession)) return;
          if (project && !moveDraftToProject(routeTarget.draftId, project)) {
            await newThreadContext.handleNewThread(
              scopeProjectRef(project.environmentId, project.id),
            );
          }
        }}
        onNewThreadInProject={(project) => {
          closeDrawer?.();
          if (isMobile) setOpenMobile(false);
          void newThreadContext.handleNewThread(scopeProjectRef(project.environmentId, project.id));
        }}
        onNewQuickChatInProject={(project) => {
          const inWorkspace = captureThreadWorkspace();
          if (isMobile) setOpenMobile(false);
          const supportsSideChat =
            serverConfigs.get(project.environmentId)?.environment.capabilities.sideChats === true;
          const activeInProject =
            routeTarget?.kind === "server"
              ? workspaceThreads.find(
                  (entry) =>
                    entry.environmentId === project.environmentId &&
                    entry.projectId === project.id &&
                    scopedThreadKey(routeTarget.threadRef) === pacThreadKey(entry) &&
                    entry.latestRun !== null,
                )
              : undefined;
          const latestInProject =
            activeInProject ??
            workspaceThreads
              .filter(
                (entry) =>
                  entry.environmentId === project.environmentId &&
                  entry.projectId === project.id &&
                  entry.latestRun !== null,
              )
              .toSorted(
                (left, right) =>
                  (Date.parse(right.updatedAt ?? right.createdAt) || 0) -
                  (Date.parse(left.updatedAt ?? left.createdAt) || 0),
              )[0];
          if (supportsSideChat && latestInProject) {
            const parentRef = scopeThreadRef(latestInProject.environmentId, latestInProject.id);
            const targetThreadId = newThreadId();
            const targetRef = scopeThreadRef(latestInProject.environmentId, targetThreadId);
            void (async () => {
              const result = await forkSideChat({
                environmentId: latestInProject.environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  sourceThreadId: latestInProject.id,
                  targetThreadId,
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- stored on the server as the thread title, shared by every viewer
                  title: "Side chat",
                },
              });
              if (!inWorkspace(project)) return;
              const ready = result._tag === "Success" && (await waitForThreadShell(targetRef));
              if (!inWorkspace(project)) return;
              if (ready) {
                if (activeThreadKey !== pacThreadKey(latestInProject)) {
                  await navigateToThread(router, parentRef);
                  if (!inWorkspace(project)) return;
                }
                useRightPanelStore.getState().openThread(parentRef, targetThreadId);
                return;
              }
              const scratchProject = await scratch.openScratchProject(project.environmentId);
              if (!inWorkspace(project)) return;
              if (scratchProject) {
                await newThreadContext.handleNewThread(
                  scopeProjectRef(scratchProject.environmentId, scratchProject.id),
                );
              }
            })();
            return;
          }
          void (async () => {
            const scratchProject = await scratch.openScratchProject(project.environmentId);
            if (!inWorkspace(project)) return;
            if (scratchProject) {
              await newThreadContext.handleNewThread(
                scopeProjectRef(scratchProject.environmentId, scratchProject.id),
              );
            } else {
              await startNewThread();
            }
          })();
        }}
        onForkThread={(thread) => {
          if (isMobile) setOpenMobile(false);
          const runId = thread.latestRun?.runId;
          if (!runId) {
            void newThreadContext.handleNewThread(
              scopeProjectRef(thread.environmentId, thread.projectId),
            );
            return;
          }
          const targetThreadId = newThreadId();
          const targetThreadRef = scopeThreadRef(thread.environmentId, targetThreadId);
          void (async () => {
            const inWorkspace = captureThreadWorkspace();
            appUsage(thread.environmentId).action("chat_fork_requested");
            const result = await forkThreadFromRun({
              environmentId: thread.environmentId,
              input: {
                sourceThreadId: thread.id,
                targetThreadId,
                runId,
                title: m(msg`${{ title: thread.title }} fork`),
              },
            });
            if (!inWorkspace(thread)) return;
            if (result._tag === "Failure") {
              if (!isAtomCommandInterrupted(result)) {
                addWorkspaceToast(
                  stackedThreadToast({
                    type: "error",
                    title: gt`Failed to fork session`,
                    description:
                      thrownErrorMessage(squashAtomCommandFailure(result), m) ??
                      gt`An error occurred.`,
                  }),
                );
              }
              return;
            }
            const ready = await waitForThreadShell(targetThreadRef);
            if (!inWorkspace(thread)) return;
            if (!ready) {
              addWorkspaceToast(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to fork session`,
                  description: gt`The fork was created, but did not reach this client yet.`,
                }),
              );
              return;
            }
            await navigateToThread(router, targetThreadRef);
          })();
        }}
        activeThreadKey={activeThreadKey}
        draft={draft}
        newThreadShortcut={pacShortcutLabel(shortcutLabelForCommand(keybindings, "chat.new"))}
        nowMs={Number.isNaN(parsedNow) ? 0 : parsedNow + 60_000}
        renamingThreadKey={renamingThreadKey}
        renamingProjectKey={renamingProjectKey}
        resolveStatus={resolveStatus}
        resolveAttention={resolveAttention}
        onNewThread={startNewThread}
        onNewProject={(target, onSpaceCreated) => {
          const { open } = usePacNewProjectDialog.getState();
          if (spaceProject)
            return open({
              onSpaceProject: (project) => {
                if (target?.kind === "pinned") void setProjectPinned(project, true);
                onSpaceCreated?.(pacProjectKey(project));
                spaceProject.onSelect(project);
              },
            });
          if (!workGroups) return open();
          if (!target) return open({ workspace: true });
          open({
            workspace: true,
            onWorkspaceCreated: async (project) => {
              if (target.kind === "custom") {
                workGroups.assign(pacProjectKey(project), target.id);
                return;
              }
              if (target.kind === "pinned") await setProjectPinned(project, true);
              usePacWorkspaceSidebarStore.getState().setSectionCollapsed(target.id, false);
            },
          });
        }}
        onCollapse={toggleSidebar}
        onOpenThread={openThread}
        onThreadMenu={openThreadMenu}
        onMultiThreadMenu={openMultiThreadMenu}
        onBulkArchiveThreads={(keys) => {
          void runBulkArchive(keys);
        }}
        onBulkDeleteThreads={(keys) => {
          void runBulkDelete(keys);
        }}
        onRenameCommit={commitRename}
        onRenameCancel={() => setRenamingThreadKey(null)}
        onProjectMenu={openProjectMenu}
        onProjectRenameCommit={commitProjectRename}
        onProjectRenameCancel={() => setRenamingProjectKey(null)}
      />
      {menuRequest === null ? null : (
        <ThreadMenuHost
          key={menuRequest.nonce}
          request={menuRequest}
          onStartRename={(threadRef) => setRenamingThreadKey(scopedThreadKey(threadRef))}
        />
      )}
      {addingDeviceProject && (
        <ProjectAddDeviceDialog
          key={addingDeviceKey}
          project={addingDeviceProject}
          onClose={() => setAddingDeviceKey(null)}
        />
      )}
    </div>
  );
}
