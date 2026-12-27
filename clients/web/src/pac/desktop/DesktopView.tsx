import { appUsage } from "../analytics";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { appDraftText, appendAppDraft } from "./appHandoff";
import { isPacWeb } from "../product";
import { PacPhoneDesktopHeader } from "../shell/PacPhoneDesktopHeader";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { TouchHome } from "../touch/TouchHome";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  DESKTOP,
  desktopChatThreadId,
  PAC_APP_MENTION_KIND,
  pacAppMentionId,
} from "@t3tools/pac-contracts";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useDocumentVisible } from "../useDocumentVisible";
import { isEditableFocused } from "~/lib/editableFocus";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "~/composerDraftStore";
import type { DesktopPresentation } from "./DesktopSessions";
import { useCreateAppWorkspace } from "../create/useCreateAppWorkspace";
import { toastManager } from "~/components/ui/toast";
import { APP_DESKTOP_SURFACE } from "../workspace/panelSurfaces";
import { rememberWorkspaceItem } from "../workspace/workspaceItems";
import { desktopPanelTitle, isPanelAppTab } from "../workspace/pacThreadApps.logic";
import { useRightPanelStore } from "~/rightPanelStore";
import { runOp } from "../files/fileActions";
import { ConfirmDialog } from "../files/FileDialogs";
import {
  type AppWindowOptions,
  canPopOutAppWindows,
  closeAppAndDesktopWindow,
  dockBackAppWindow,
  focusPoppedOutWindowIfOpen,
  popOutDesktopWindow,
  usePoppedOutAppWindows,
} from "./appWindows";
import { canPopOutDesktopApp, findPoppedOutAppWindow } from "./appWindows.logic";
import { useFileMoves } from "../files/useFileMoves";
import { launchDesktopApp, openAppCenter } from "./openDesktopApp";
import { pacPagePath } from "../pages.logic";
import { selectPacComputer } from "../usePacApi";

import { isPacApiError, type PacApi } from "../api";
import { PacCardSkeleton } from "../PacSkeletons";
import { FileSurfaceFailure } from "~/components/files/fileSurfaceChrome";
import {
  agentWallpaper,
  type DesktopAppearance,
  type DesktopPosition,
  type DesktopSortCriterion,
} from "./appearance.logic";
import {
  canUndoArrangement,
  commitDesktopArrangement,
  hideDesktopWidget,
  undoDesktopArrangement,
  useDesktopAppearance,
  useWallpaperRotation,
  updateAppearance,
} from "./appearanceStore";
import { AppearancePanel } from "./AppearancePanel";
import { warmAppOpen, warmComputer } from "./appWarmup";
import { AppWindow, WindowCover } from "./AppWindow";
import { registerLiveDesktop } from "./liveDesktopSource";
import { useDesktopDragEscape } from "./useDesktopDragEscape";
import { useDesktopTheme } from "./useDesktopTheme";
import { useDockPins } from "./dockPins";
import { DesktopDock } from "./DesktopDock";
import { WINDOW_SLOTS } from "./desktopPlacement";
import { DesktopWindowFrame } from "./DesktopWindowFrame";
import {
  buildDesktopIcons,
  CREATE_APP_ICON_ID,
  DESKTOP_TAB,
  isSingleWindowApp,
  IOS_EDITOR_APP_IDS,
  PAC_APP_IDS,
  type ConnectionReadout,
  type DesktopEntry,
  type DesktopTab,
} from "./desktop.logic";
import { DesktopHome, type DesktopBoardSnapshot } from "./DesktopHome";
import { DesktopWidgetsActive } from "./useDesktopWidget";
import { DesktopContextMenu, type DesktopContextSubject } from "./DesktopMenus";
import { DesktopMenuBar } from "./DesktopMenuBar";
import { DesktopViewOptionsPopover } from "./DesktopViewOptionsPopover";
import { DesktopGetInfoDialog, type DesktopInfoSubject } from "./DesktopFileDialogs";
import { cleanUpToOrthogonalGrid, desktopPosition, layoutOrthogonalDesktop } from "./desktopGrid";
import { compareDesktopEntries } from "./desktop.logic";
import {
  activateDesktopTab,
  activeSpaceOf,
  panelTaskSpace,
  desktopAppearanceKey,
  currentDesktopTabs,
  desktopTabsOf,
  arrangeDesktopWindows,
  closeDesktopWindow,
  desktopWindowIdentity as identity,
  placeDesktopWindow,
  clampDesktopSplit,
  minimizeDesktopWindow,
  reportSpaceLiveContext,
  showDesktop,
  updateDesktop,
  useDesktopCache,
  useDesktopSync,
  useDesktopWindowSlots,
} from "./desktopStore";
import { DesktopAgentOverlay } from "./DesktopAgentOverlay";
import { ExternalMcpDialog } from "./ExternalMcpDialog";
import { useEntryTitle } from "./glyphs";
import {
  ComputerWindow,
  CreateAppWindow,
  DesktopFilesWindow,
  NetworkWindow,
  RemoteBrowserWindow,
  SystemInfoWindow,
  TerminalWindow,
  warmNativeWindow,
} from "./NativeWindows";
import { DesktopWallpaper, useDesktopWallpaperTone } from "./DesktopWallpaper";
import { useDesktopDismiss } from "./DesktopMotion";
import "./pacDesktop.css";

function AgentWallpaperSync({
  api,
  appearance,
  stored,
}: {
  api: PacApi;
  appearance: DesktopAppearance;
  stored: string | undefined;
}) {
  const wallpaper = agentWallpaper(appearance, useRenderedAppearance());
  // ACO shares this setting across viewers. Never write back in response to another viewer's event.
  const sync = useEffectEvent((client: PacApi, next: string) => {
    if (stored === next) return;
    if (stored && !/^pac:(?:[a-z]+|#[0-9a-f]{6}):(light|dark):([1-5]?\d|60)$/.test(stored)) return;
    void client.put(DESKTOP.state, { wallpaper: next }).catch(() => undefined);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish the foreground desktop's wallpaper after quick appearance changes settle.
  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => sync(api, wallpaper), 150);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [api, wallpaper]);
  return null;
}

/** Once mounted, keep the same live window when its desktop changes presentation. */
function RetainedContent({
  ready,
  fallback = null,
  children,
}: {
  ready: boolean;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(ready);
  if (ready && !opened) setOpened(true);
  return ready || opened ? children : fallback;
}

export function DesktopView(
  props: DesktopPresentation & {
    readonly api: PacApi | null;
    /** The verified HTTP client can read the phone meters while RPC receives its first frame. */
    readonly connectingApi?: PacApi | null;
    readonly snapshot?: boolean;
    readonly embedded?: boolean;
    readonly miniature?: boolean;
    /** No slot is displaying this session. Keep its windows alive without streaming previews. */
    readonly parked?: boolean;
    /** Which computer's desktop: the cache key and the connection's environment. */
    readonly computerKey: string;
    readonly environmentId: EnvironmentId | null;
    readonly computerLabel: string | null;
    readonly readout: ConnectionReadout;
    /** AIOS: the standalone app (a native entry, not a desktop window). */
    readonly onOpenMemory: () => void;
  },
) {
  const gt = useGT();
  const locale = useLocale();
  const router = useRouter();
  const { openScratchProject } = useScratchProject();
  const openThread = useNewThreadHandler();
  const entryTitle = useEntryTitle();
  const { api, computerKey: key } = props;
  const creator = useCreateAppWorkspace(props.environmentId);
  const desktopRoot = useRef<HTMLDivElement>(null);
  const boardSnapshot = useRef<DesktopBoardSnapshot | null>(null);
  const sourceRef = (node: HTMLDivElement | null) => {
    desktopRoot.current = node;
    if (node && !props.miniature) return registerLiveDesktop(node, key, props.embedded === true);
  };
  const cache = useDesktopCache(key);
  const documentVisible = useDocumentVisible();
  const displayed = !props.parked && documentVisible;
  const { retry, reloadApps } = useDesktopSync(api, key, {
    snapshot: props.snapshot ?? false,
    pausePolling: !displayed,
  });
  const online = api !== null;
  const interactive = !props.snapshot && !props.miniature && !props.parked;
  const homePending = online && (cache.state === undefined || cache.apps === undefined);
  const homeError =
    (cache.state === undefined && cache.stateError) ||
    (cache.apps === undefined && cache.appsError);
  const entries = buildDesktopIcons({ icons: cache.state?.icons, apps: cache.apps });
  const moves = useFileMoves(api, undefined, props.environmentId);
  const tabs = desktopTabsOf(cache);
  const windowSlots = useDesktopWindowSlots(key, api, cache, tabs, props.snapshot ?? false);
  const currentTabs = currentDesktopTabs(cache, tabs);
  const activeSpace = activeSpaceOf(cache);
  const dock = useDockPins(key, activeSpace?.spaceId);
  const layoutKey = desktopAppearanceKey(key, activeSpace?.number ?? cache.desktops?.current);
  const compact = usePacCompact();
  const touch = usePaperTouch();
  const [fullDesktop, setFullDesktop] = useState(false);
  // Parking a phone page sets both preview flags. Keep its home mounted and inert so
  // a visit to another tab doesn't build the desktop UI and discard live widgets.
  const phone = typeof window !== "undefined" && window.__pacFormFactor === "phone";
  const touchSurface =
    touch &&
    ((!props.embedded && !props.miniature) || (phone && props.parked === true)) &&
    !props.snapshot &&
    !!props.environmentId;
  const paper = touchSurface && !fullDesktop;
  const paperHome = paper && cache.stack.length === 0;
  const poppedOutWindows = usePoppedOutAppWindows(props.snapshot ? null : key);
  const canPopOutBridge = canPopOutAppWindows();
  const isTabPoppedOut = (tab: DesktopTab) =>
    !props.snapshot &&
    findPoppedOutAppWindow(poppedOutWindows, key, tab.appId, tab.target, cache.apps) !== undefined;
  const canPopOutTab = (tab: DesktopTab) =>
    !compact &&
    !props.miniature &&
    !props.snapshot &&
    canPopOutBridge &&
    canPopOutDesktopApp(tab.appId, cache.apps);
  // Compact windows fill the screen. Restoring every covered editor and
  // browser at once competes with the front window on the same SSH tunnel.
  const singleWindow = compact && !props.embedded && !props.miniature && !props.snapshot;
  const frontWindow = singleWindow
    ? cache.stack.findLast((id) =>
        currentTabs.some((tab) => identity(tab) === id && !isTabPoppedOut(tab)),
      )
    : undefined;
  const active = cache.active;
  const browserLaunch = cache.browserLaunch;
  // The next render keeps the browser session but cannot replay the gesture after a desk switch.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acknowledge a local launch only in the interactive desktop
  useEffect(() => {
    if (!interactive || !browserLaunch?.pending) return;
    updateDesktop(key, (current) =>
      current.browserLaunch === browserLaunch
        ? { ...current, browserLaunch: { ...browserLaunch, pending: false } }
        : current,
    );
  }, [browserLaunch, interactive, key]);
  const tiles = cache.tiles;
  const split = cache.split;
  const dividerDrag = useRef<{
    pointer: number;
    startX: number;
    startSplit: number;
    area: HTMLElement;
    preview: (value: number) => void;
    cancel: () => void;
  } | null>(null);
  const dividerEscape = useDesktopDragEscape();
  // A remote window close can remove the separator before the pointer is released.
  const attachDivider = useStableCallback(() => () => dividerDrag.current?.cancel());
  const stopDividerDrag = useStableCallback(() => {
    const drag = dividerDrag.current;
    if (!drag) return;
    drag.preview(split);
    dividerDrag.current = null;
    dividerEscape.finish();
  });
  function draggedSplit(pointer: number, x: number) {
    const drag = dividerDrag.current;
    if (!drag || drag.pointer !== pointer) return null;
    const width = drag.area.getBoundingClientRect().width;
    if (!width) return null;
    return clampDesktopSplit(drag.startSplit + (100 * (x - drag.startX)) / width);
  }
  const adjustSplit = (value: number) =>
    updateDesktop(key, (current) => ({ ...current, split: clampDesktopSplit(value) }));
  const tiled = (side: "left" | "right") => {
    const id = tiles[side];
    return id && cache.stack.includes(id)
      ? currentTabs.find((tab) => identity(tab) === id && !isTabPoppedOut(tab))
      : undefined;
  };
  const left = tiled("left");
  const right = tiled("right");
  const splitActive = active !== DESKTOP_TAB && (active === left?.id || active === right?.id);
  const appearance = useDesktopAppearance(layoutKey);
  const canUndo = canUndoArrangement(appearance, layoutKey);
  const undoArrangement = canUndo ? () => undoDesktopArrangement(layoutKey) : undefined;
  const desktopTheme = useDesktopTheme(appearance);
  const wallpaperTone = useDesktopWallpaperTone(appearance);
  const dismissPanel = useDesktopDismiss();
  const [panelOpen, setPanelOpen] = useState(false);
  const [highlightedWidget, setHighlightedWidget] = useState<string | null>(null);
  const closePanel = () =>
    dismissPanel(
      desktopRoot.current?.querySelector("[data-pac-appearance-panel]") ?? null,
      () => setPanelOpen(false),
      "panel",
    );
  const [menu, setMenu] = useState<DesktopContextSubject | null>(null);
  const [viewOptionsOpen, setViewOptionsOpen] = useState(false);
  const [info, setInfo] = useState<DesktopInfoSubject | null>(null);
  const [editing, setEditing] = useState<{ computer: string; id: string } | null>(null);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [selection, setSelection] = useState<ReadonlyArray<DesktopEntry>>([]);
  const [focusIcon, setFocusIcon] = useState<{ computer: string; id: string } | null>(null);
  const [externalMcpAppTitle, setExternalMcpAppTitle] = useState<string | null>(null);
  const openPanel = () => {
    setMenu(null);
    setViewOptionsOpen(false);
    setPanelOpen(true);
  };

  const titleOf = (entry: DesktopEntry) =>
    appearance.iconNames["icon:" + entry.id] ?? entryTitle(entry.kind, entry.title);

  const showInAppCenter = (appId: string | null) => openAppCenter(router, props, appId);
  const removeWidget = (id: string) =>
    hideDesktopWidget(layoutKey, id, boardSnapshot.current?.cells);
  const open = (appId: string, title: string, target?: string) => {
    if (appId === PAC_APP_IDS.appCenter) return showInAppCenter(null);
    void launchDesktopApp(
      {
        api,
        key,
        onCreateApp: creator.start,
        onOpenMemory: props.onOpenMemory,
        preferMaximized: paperHome && !compact,
      },
      appId,
      title,
      cache.apps,
      target,
    ).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Could not open ${{ name: title }}`,
        description: isPacApiError(error) ? error.message : String(error),
      }),
    );
  };
  const showFileError = (title: string, cause: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description: cause instanceof Error ? cause.message : String(cause),
    });
  const openEntry = (entry: DesktopEntry) => open(entry.id, entryTitle(entry.kind, entry.title));
  const openEntries = (targets: readonly DesktopEntry[]) => targets.forEach(openEntry);
  const beginRename = (entry: DesktopEntry) => setEditing({ computer: layoutKey, id: entry.id });
  function finishRename(entry: DesktopEntry, value: string, keyboard: boolean) {
    setEditing(null);
    const name = value.trim();
    const itemId = "icon:" + entry.id;
    if (keyboard) setFocusIcon({ computer: layoutKey, id: entry.id });
    if (!name) return;
    const original = entryTitle(entry.kind, entry.title);
    if (name === (appearance.iconNames[itemId] ?? original)) return;
    updateAppearance(layoutKey, (current) => {
      const iconNames = { ...current.iconNames };
      if (name === original) delete iconNames[itemId];
      else iconNames[itemId] = name;
      return { ...current, iconNames };
    });
  }

  const cleanUp = () => {
    const snap = boardSnapshot.current;
    if (!snap) return;
    const result = cleanUpToOrthogonalGrid({
      items: snap.itemPositions.filter((item) => item.id.startsWith("icon:")),
      metrics: snap.metrics,
      reservedZones: snap.reservedZones,
    });
    commitDesktopArrangement(layoutKey, (current) => ({
      positions: result.positions,
      gridPositions: { ...current.gridPositions, ...result.gridPositions },
    }));
  };

  const cleanUpBy = (criterion: DesktopSortCriterion) => {
    const snap = boardSnapshot.current;
    if (!snap) return;
    const sorted = snap.entries.toSorted((a, b) =>
      compareDesktopEntries(a, b, criterion, titleOf, locale),
    );
    const layout = layoutOrthogonalDesktop({
      itemIds: sorted.map((entry) => entry.id),
      metrics: snap.metrics,
      savedCells: {},
      useSavedCells: false,
      reservedZones: snap.reservedZones,
    });
    const gridPositions: Record<string, { col: number; row: number }> = {};
    const positions: Record<string, DesktopPosition> = {};
    for (const [id, cell] of Object.entries(layout.cells)) gridPositions["icon:" + id] = cell;
    for (const [id, px] of Object.entries(layout.pixels)) {
      positions["icon:" + id] = desktopPosition(snap.metrics, px.left, px.top);
    }
    commitDesktopArrangement(layoutKey, (current) => ({
      positions,
      gridPositions: { ...current.gridPositions, ...gridPositions },
    }));
  };

  const restoreItemPosition = (itemId: string) =>
    updateAppearance(layoutKey, (current) => {
      const positions = { ...current.positions };
      const gridPositions = { ...current.gridPositions };
      delete positions[itemId];
      delete gridPositions[itemId];
      return { ...current, positions, gridPositions };
    });

  const openTrash = () => {
    if (props.environmentId) selectPacComputer(props.environmentId);
    void router.navigate({ to: pacPagePath("files", ":trash") });
  };
  const emptyTrash = api
    ? () => {
        setConfirmEmptyTrash(false);
        void runOp(api, { op: "emptyTrash" }).catch((error: unknown) =>
          showFileError(gt`Could not empty the Trash`, error),
        );
      }
    : undefined;

  const openRequestedCenter = useEffectEvent(() => showInAppCenter(null));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a shortcut or app link can request App Center before the live desktop mounts.
  useEffect(() => {
    if (interactive && cache.appCenterRequested) openRequestedCenter();
  }, [interactive, cache.appCenterRequested]);

  const togglePinApp = (appId: string, title: string) => {
    const pin = dock.pins.find((candidate) => candidate.appId === appId && !candidate.target);
    if (pin) dock.remove(identity(pin));
    else dock.add({ appId, title });
  };

  const getEntriesInfo = (targets: ReadonlyArray<DesktopEntry>) => {
    if (targets.length === 0) {
      setInfo({
        kind: "desktop",
        computerLabel: props.computerLabel,
        widgetCount: appearance.showWidgets
          ? appearance.widgetIds.filter((id) => !appearance.hiddenWidgets.includes(id)).length
          : 0,
        shortcutCount: entries.length,
      });
      return;
    }
    setInfo({
      kind: "entries",
      computerLabel: props.computerLabel,
      entries: targets,
      titles: targets.map(titleOf),
    });
  };

  const popOut = (
    appId: string,
    title: string,
    target?: string,
    windowId?: string,
    options?: AppWindowOptions,
  ) => {
    void popOutDesktopWindow({
      api,
      environmentId: key,
      appId,
      title,
      target,
      apps: cache.apps,
      windowId,
      ...options,
    }).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Could not open ${{ name: title }}`,
        description: isPacApiError(error) ? error.message : String(error),
      }),
    );
  };
  const windowTitle = (tab: DesktopTab) =>
    tab.kind === "app" || ((tab.kind === "computer" || tab.kind === "files") && tab.target)
      ? tab.title
      : entryTitle(tab.kind, null);
  const agentWindowId = props.appTab?.agentWindowId;
  const matchesAppTab = (tab: DesktopTab) =>
    (!agentWindowId || tab.id === agentWindowId) &&
    !!props.appTab &&
    identity(tab) === identity(props.appTab);
  const rawSelectedApp = props.appTab ? identity(props.appTab) : null;
  const selectedApp =
    rawSelectedApp !== null && tabs.some((tab) => matchesAppTab(tab) && isTabPoppedOut(tab))
      ? null
      : rawSelectedApp;
  const controlSpace = !props.appTab
    ? activeSpace
    : selectedApp && tabs.some(matchesAppTab)
      ? panelTaskSpace(cache, props.appTab, props.thread?.threadId)
      : undefined;
  const wallpaperCovered =
    !!selectedApp ||
    splitActive ||
    cache.stack.some((id) => compact || cache.maximized.includes(id));
  useWallpaperRotation(
    interactive && !wallpaperCovered && !panelOpen ? layoutKey : null,
    appearance,
  );
  const desktopSurfacePanel = {
    appId: APP_DESKTOP_SURFACE,
    title: desktopPanelTitle(activeSpace?.number),
  };

  const collaborateWithAgent = (input: {
    appId: string;
    title: string;
    target?: string | undefined;
    prompt?: string | undefined;
  }) => {
    appUsage(props.environmentId, input.appId).action("app_collaboration_requested");
    // Handing an app to the chat shows that app directly in the panel, not the whole desktop.
    // A desktop tab already in the panel stays as it is.
    const desktopPanel =
      isPanelAppTab(input.appId) && !(props.embedded && !props.appTab)
        ? {
            appId: input.appId,
            title: input.title,
            ...(input.target === undefined ? {} : { target: input.target }),
          }
        : desktopSurfacePanel;
    if (props.thread) {
      if (input.prompt) {
        useComposerDraftStore
          .getState()
          .setPrompt(
            props.thread,
            appendAppDraft(readComposerDraftPrompt(props.thread), input.prompt),
          );
      }
      useRightPanelStore.getState().openPacApp(props.thread, desktopPanel);
      return;
    }
    const botId = activeSpace?.agent?.botId ?? activeSpace?.boundBotId;
    if (botId) {
      // The Bot's conversation lives in the computer's Bot app, which keeps its own drafts.
      if (props.environmentId) selectPacComputer(props.environmentId);
      void router.navigate({ to: pacPagePath("bots", botId) });
      return;
    }
    const boundThreadId = desktopChatThreadId(activeSpace);
    if (props.environmentId && boundThreadId) {
      const ref = { environmentId: props.environmentId, threadId: ThreadId.make(boundThreadId) };
      useRightPanelStore.getState().openPacApp(ref, desktopPanel);
      if (input.prompt) {
        useComposerDraftStore
          .getState()
          .setPrompt(ref, appendAppDraft(readComposerDraftPrompt(ref), input.prompt));
      }
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: props.environmentId, threadId: boundThreadId },
      });
      return;
    }
    const contextId = pacAppMentionId(input.appId);
    const mention = contextId
      ? formatInlineContextReference({
          kind: PAC_APP_MENTION_KIND,
          contextId,
          label: input.title,
        })
      : "";
    // Never pick an arbitrary project draft for data handed off by an app.
    if (props.environmentId && input.prompt) {
      const environmentId = props.environmentId;
      const prompt = [mention, input.prompt].filter(Boolean).join(" ");
      void openScratchProject(environmentId)
        .then(async (project) => {
          if (!project || project.environmentId !== environmentId) return;
          const draft = await openThread(scopeProjectRef(environmentId, project.id), { prompt });
          if (!draft) return;
          const existing = readComposerDraftPrompt(draft.draftId);
          useComposerDraftStore
            .getState()
            .setPrompt(draft.draftId, appendAppDraft(existing, prompt));
          useRightPanelStore
            .getState()
            .openPacApp({ environmentId, threadId: draft.threadId }, desktopPanel);
        })
        .catch((error: unknown) => toastManager.add({ type: "error", title: String(error) }));
      return;
    }
    const draftStore = useComposerDraftStore.getState();
    const draftPair = props.environmentId
      ? Object.entries(draftStore.draftThreadsByThreadKey).find(
          ([, entry]) => entry.environmentId === props.environmentId && !entry.promotedTo,
        )
      : undefined;
    if (draftPair && (mention || input.prompt)) {
      const [draftKey, draftEntry] = draftPair;
      const draftId = DraftId.make(draftKey);
      const existing = readComposerDraftPrompt(draftId) ?? "";
      const prefix = [mention, input.prompt].filter(Boolean).join(" ");
      const next =
        mention && existing.includes(contextId ?? "")
          ? existing
          : existing.trim().length > 0
            ? `${prefix} ${existing}`
            : `${prefix} `;
      draftStore.setPrompt(draftId, next);
      useRightPanelStore
        .getState()
        .openPacApp(
          { environmentId: draftEntry.environmentId, threadId: draftEntry.threadId },
          desktopPanel,
        );
    }
    if (props.environmentId) selectPacComputer(props.environmentId);
    void router.navigate({ to: "/" });
  };

  const onCollaborateShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !interactive ||
      props.embedded ||
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      event.shiftKey ||
      event.code !== "KeyJ" ||
      event.isComposing ||
      event.defaultPrevented ||
      isEditableFocused(event.target)
    )
      return;
    const focusedTab = currentTabs.find((tab) => tab.id === active) ?? currentTabs.at(-1);
    if (!focusedTab) return;
    event.preventDefault();
    collaborateWithAgent({
      appId: focusedTab.appId,
      title: windowTitle(focusedTab),
      target: focusedTab.target,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers ⌘J / Ctrl+J shortcut to summon Agent collaboration on the active desktop window
  useEffect(() => {
    if (!interactive || props.embedded) return;
    const keydown = (event: KeyboardEvent) => onCollaborateShortcut(event);
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [interactive, props.embedded]);
  const close = (tab: DesktopTab) => {
    void closeDesktopWindow({ api, key, windowId: tab.id }).catch(() => undefined);
  };
  const activeTab = active === DESKTOP_TAB ? undefined : tabs.find((tab) => tab.id === active);
  const activeVisible =
    activeTab && !isTabPoppedOut(activeTab) && cache.stack.includes(identity(activeTab));
  const showingComputer = selectedApp
    ? currentTabs.some((tab) => tab.kind === "computer" && identity(tab) === selectedApp)
    : (activeVisible && activeTab.kind === "computer") ||
      (splitActive && (left?.kind === "computer" || right?.kind === "computer"));
  const toggleViewOptions = () => {
    setMenu(null);
    setPanelOpen(false);
    setViewOptionsOpen((value) => !value);
  };
  const pinnedAppIds = new Set(dock.pins.filter((pin) => !pin.target).map((pin) => pin.appId));

  return (
    <div
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col bg-background ${props.embedded ? "h-full" : "h-dvh"}`}
      ref={sourceRef}
      onPointerDownCapture={(event) => {
        const target = event.target as Element;
        if (panelOpen && !target.closest("[data-pac-appearance-panel]")) closePanel();
        if (
          viewOptionsOpen &&
          !target.closest("[data-pac-view-options], [data-pac-desktop-menubar]")
        )
          setViewOptionsOpen(false);
      }}
      onKeyDown={(event) => {
        if (!interactive || event.defaultPrevented || event.nativeEvent.isComposing) return;
        const target = event.target as HTMLElement;
        if (target.closest("input,textarea,select,[contenteditable=true],iframe")) return;
        if (event.key === "F11" && !event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          showDesktop(key);
          return;
        }
        if (
          (event.metaKey || event.ctrlKey) &&
          !event.shiftKey &&
          !event.altKey &&
          event.key.toLowerCase() === "m" &&
          activeTab &&
          activeVisible
        ) {
          event.preventDefault();
          minimizeDesktopWindow(key, activeTab.id);
        }
      }}
      data-pac-desktop=""
      data-pac-touch-surface={
        paperHome && !selectedApp && !props.parked ? wallpaperTone : undefined
      }
      data-pac-live-desktop={
        appearance.wallpaper.kind === "live" ? appearance.wallpaper.id : undefined
      }
      data-pac-desktop-embedded={props.embedded || props.miniature ? "" : undefined}
      {...desktopTheme.surfaceProps}
    >
      {interactive && showingComputer && api && cache.state && (
        <AgentWallpaperSync api={api} appearance={appearance} stored={cache.state.wallpaper} />
      )}
      <div
        hidden={!!selectedApp}
        aria-hidden
        data-pac-page-wallpaper={props.embedded ? undefined : ""}
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <DesktopWallpaper
          computerKey={layoutKey}
          appearance={appearance}
          surface={!interactive || paper ? "still" : props.embedded ? "embedded" : "desktop"}
          suspended={wallpaperCovered}
        />
      </div>
      {touchSurface && fullDesktop && !selectedApp && !cache.stack.length && (
        <PacPhoneDesktopHeader onReturn={() => setFullDesktop(false)} />
      )}
      {!compact && !paperHome && !props.embedded && !props.miniature && selectedApp === null ? (
        interactive ? (
          <DesktopMenuBar
            computerLabel={props.computerLabel}
            readout={props.readout}
            activeTitle={activeTab && activeVisible ? windowTitle(activeTab) : null}
            appearance={appearance}
            selectionCount={selection.length}
            windows={currentTabs.map((tab) => {
              const poppedOut = isTabPoppedOut(tab);
              return {
                tab,
                title: windowTitle(tab),
                canPopOut: !poppedOut && canPopOutTab(tab),
                poppedOut,
              };
            })}
            activeWindowId={activeTab?.id ?? null}
            canUndo={canUndo}
            onAbout={() => open(PAC_APP_IDS.system, entryTitle("system", null))}
            onPersonalize={openPanel}
            onOpenSelection={() => openEntries(selection)}
            onGetInfo={() => getEntriesInfo(selection)}
            onSelectAll={() =>
              desktopRoot.current
                ?.querySelector<HTMLElement>("[data-pac-layout-board]")
                ?.parentElement?.dispatchEvent(
                  new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true }),
                )
            }
            onUndo={() => undoArrangement?.()}
            onIconOrder={(iconOrder) =>
              updateAppearance(layoutKey, (current) => ({ ...current, iconOrder }))
            }
            onCleanUp={cleanUp}
            onShowViewOptions={toggleViewOptions}
            onPopOutWindow={
              activeTab && activeVisible && canPopOutTab(activeTab)
                ? () =>
                    popOut(activeTab.appId, windowTitle(activeTab), activeTab.target, activeTab.id)
                : undefined
            }
            onPopOutTab={(tab) => popOut(tab.appId, windowTitle(tab), tab.target, tab.id)}
            onFocusPoppedOutTab={(tab) => {
              void focusPoppedOutWindowIfOpen({
                api,
                environmentId: key,
                appId: tab.appId,
                title: windowTitle(tab),
                target: tab.target,
                apps: cache.apps,
              }).catch(() => undefined);
            }}
            onMinimize={
              activeTab && activeVisible
                ? () => minimizeDesktopWindow(key, activeTab.id)
                : undefined
            }
            onZoom={
              activeTab && activeVisible
                ? () => {
                    const id = identity(activeTab);
                    placeDesktopWindow(key, id, cache.maximized.includes(id) ? null : "maximized");
                  }
                : undefined
            }
            onCloseWindow={activeTab && activeVisible ? () => close(activeTab) : undefined}
            onShowDesktop={() => showDesktop(key)}
            onFocusWindow={(id) => activateDesktopTab(key, id)}
          />
        ) : (
          <div aria-hidden className="pac-native-caption-space" />
        )
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className={selectedApp ? "hidden" : "contents"}>
          {homePending && !(phone && paper && !homeError) ? (
            homeError ? (
              <FileSurfaceFailure message={homeError} onRetry={retry} />
            ) : (
              <PacCardSkeleton compact />
            )
          ) : (
            <DesktopWidgetsActive value={!!props.snapshot || (displayed && !wallpaperCovered)}>
              {paper && props.environmentId ? (
                <TouchHome
                  key={layoutKey}
                  environmentId={props.environmentId}
                  name={props.computerLabel ?? gt`Computers`}
                  readout={props.readout}
                  tone={wallpaperTone}
                  active={displayed && paperHome && !wallpaperCovered}
                  installedApps={cache.apps}
                  entries={entries}
                  api={api}
                  connectingApi={
                    phone && displayed && paperHome ? (props.connectingApi ?? null) : null
                  }
                  windows={currentTabs}
                  onSelectWindow={(id) => activateDesktopTab(key, id)}
                  onCloseWindow={close}
                  onOpen={openEntry}
                  onSystem={() => open(PAC_APP_IDS.system, entryTitle("system", null))}
                  onCloud={() => open(PAC_APP_IDS.computer, entryTitle("computer", null))}
                  onNetwork={() => open(PAC_APP_IDS.network, entryTitle("network", null))}
                  onAppDetails={showInAppCenter}
                  onOpenFile={(path, title) => open(PAC_APP_IDS.files, title, path)}
                  onDesktop={() => setFullDesktop(true)}
                  onAppearance={() => {
                    if (!compact) setFullDesktop(true);
                    openPanel();
                  }}
                />
              ) : (
                <DesktopHome
                  key={layoutKey}
                  highlightedWidget={panelOpen ? highlightedWidget : null}
                  layoutKey={layoutKey}
                  searchScope={{
                    api,
                    environmentId: props.environmentId,
                    computerLabel: props.computerLabel,
                    windows: currentTabs.map((tab) => ({
                      id: tab.id,
                      title: windowTitle(tab),
                      open: () =>
                        isTabPoppedOut(tab)
                          ? open(tab.appId, windowTitle(tab), tab.target)
                          : activateDesktopTab(key, tab.id),
                    })),
                    openFile: (path, title) => open(PAC_APP_IDS.files, title, path),
                  }}
                  entries={entries}
                  desktopFocused={!activeVisible}
                  webStart={isPacWeb() && interactive && !props.embedded}
                  renamingId={editing?.computer === layoutKey ? editing.id : null}
                  focusIcon={focusIcon?.computer === layoutKey ? focusIcon : null}
                  {...(interactive && {
                    onBeginRename: beginRename,
                    onFinishRename: finishRename,
                    onGetInfo: getEntriesInfo,
                    onToggleViewOptions: toggleViewOptions,
                    onSelectionChange: setSelection,
                    onBoardSnapshot: (snap: DesktopBoardSnapshot) => {
                      boardSnapshot.current = snap;
                    },
                    onWarm: (entry: DesktopEntry) => {
                      warmNativeWindow(entry.kind);
                      if (entry.kind === "app") {
                        if (
                          windowSlots.some(
                            ({ tab, parked }) =>
                              tab.appId === entry.id &&
                              (parked || currentTabs.includes(tab)) &&
                              (!tab.target || isSingleWindowApp(cache.apps, entry.id)),
                          )
                        )
                          return;
                        warmAppOpen(
                          api,
                          cache.apps?.find((app) => app.id === entry.id),
                        );
                      } else if (entry.kind === "computer") warmComputer(api);
                    },
                  })}
                  onOpen={openEntry}
                  api={api}
                  snapshot={props.snapshot ?? false}
                  computerOnline={online}
                  environmentId={props.environmentId}
                  appearance={appearance}
                  onOpenSystem={() => open(PAC_APP_IDS.system, entryTitle("system", null))}
                  onContextMenu={interactive ? setMenu : undefined}
                  onUndoArrange={undoArrangement}
                />
              )}
            </DesktopWidgetsActive>
          )}
          <DesktopContextMenu
            subject={interactive ? menu : null}
            appearance={appearance}
            pinnedAppIds={pinnedAppIds}
            onClose={() => setMenu(null)}
            onGetDesktopInfo={() => getEntriesInfo([])}
            onDesktopSettings={openPanel}
            onIconOrder={(iconOrder) =>
              updateAppearance(layoutKey, (current) => ({ ...current, iconOrder }))
            }
            onCleanUp={cleanUp}
            onCleanUpBy={cleanUpBy}
            onUndoArrange={undoArrangement}
            onShowViewOptions={toggleViewOptions}
            onOpenEntries={openEntries}
            onGetEntriesInfo={getEntriesInfo}
            onRenameSingle={beginRename}
            onTogglePinApp={togglePinApp}
            onShowInAppCenter={showInAppCenter}
            onRestoreItemPosition={restoreItemPosition}
            onRemoveWidget={removeWidget}
            onToggleWidgetsVisible={() =>
              updateAppearance(layoutKey, (current) => ({
                ...current,
                showWidgets: !current.showWidgets,
              }))
            }
          />
          {!selectedApp && panelOpen ? (
            <AppearancePanel
              key={`appearance:${layoutKey}`}
              depth={12 + cache.stack.length}
              computerKey={layoutKey}
              computerLabel={props.computerLabel}
              appearance={appearance}
              onHighlightWidget={setHighlightedWidget}
              onRemoveWidget={removeWidget}
              onClose={closePanel}
            />
          ) : null}
          {!selectedApp && viewOptionsOpen ? (
            <DesktopViewOptionsPopover
              depth={12 + cache.stack.length}
              computerKey={layoutKey}
              appearance={appearance}
              onClose={() => setViewOptionsOpen(false)}
            />
          ) : null}
        </div>
        {!selectedApp && splitActive && left && right && (
          <div
            key={JSON.stringify([left.id, right.id])}
            ref={attachDivider}
            role="separator"
            aria-label={gt`Resize panel`}
            aria-orientation="vertical"
            aria-valuenow={split}
            aria-valuemin={25}
            aria-valuemax={75}
            tabIndex={0}
            className="absolute top-0 bottom-0 z-30 w-2 -translate-x-1/2 cursor-col-resize touch-none hover:bg-foreground/20 focus-visible:bg-foreground/25"
            style={{ left: split + "%", zIndex: 11 + cache.stack.length }}
            onDoubleClick={() => adjustSplit(50)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                adjustSplit(split + (e.key === "ArrowLeft" ? -5 : 5));
              }
            }}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0 || dividerDrag.current) return;
              const divider = e.currentTarget;
              const area = divider.parentElement;
              if (!area) return;
              // Preview only these siblings. An inherited style on the desktop would
              // invalidate every icon and app descendant on each pointer move.
              const tile = (side: "left" | "right") =>
                area.querySelector<HTMLElement>(
                  `:scope > [data-pac-window="attached"][data-tile="${side}"]:not([hidden])`,
                );
              const first = tile("left");
              const second = tile("right");
              if (!first || !second) return;
              const preview = (value: number) => {
                first.style.width = value + "%";
                second.style.left = value + "%";
                second.style.width = 100 - value + "%";
                divider.style.left = value + "%";
                divider.setAttribute("aria-valuenow", String(value));
              };
              const pointer = e.pointerId;
              divider.setPointerCapture(pointer);
              const cancel = () => {
                if (divider.hasPointerCapture(pointer)) divider.releasePointerCapture(pointer);
                stopDividerDrag();
              };
              dividerDrag.current = {
                pointer,
                area,
                startX: e.clientX,
                startSplit: split,
                preview,
                cancel,
              };
              dividerEscape.listen(cancel);
            }}
            onPointerMove={(e) => {
              const value = draggedSplit(e.pointerId, e.clientX);
              if (value !== null) dividerDrag.current?.preview(value);
            }}
            onPointerUp={(e) => {
              const value = draggedSplit(e.pointerId, e.clientX);
              if (value === null) return;
              stopDividerDrag();
              adjustSplit(value);
            }}
            onLostPointerCapture={(e) => {
              if (dividerDrag.current?.pointer === e.pointerId) stopDividerDrag();
            }}
            onPointerCancel={(e) => {
              if (dividerDrag.current?.pointer === e.pointerId) stopDividerDrag();
            }}
          >
            {touchSurface && !compact && <span aria-hidden="true" data-pac-touch-divider="" />}
          </div>
        )}
        {props.appTab && !tabs.some(matchesAppTab) && (
          <div className="absolute inset-0 z-10 grid place-items-center bg-background">
            {homePending ? (
              <PacCardSkeleton compact />
            ) : (
              <button
                className="rounded bg-muted px-3 py-2"
                onClick={() =>
                  props.appTab && open(props.appTab.appId, props.appTab.title, props.appTab.target)
                }
              >
                {gt`Show ${{ name: props.appTab.title }}`}
              </button>
            )}
          </div>
        )}
        {windowSlots.map(({ tab, index, windowKey, parked }) => {
          const detached =
            !props.snapshot &&
            findPoppedOutAppWindow(poppedOutWindows, key, tab.appId, tab.target, cache.apps);
          if (detached && (parked || !detached.live)) return null;
          const id = identity(tab);
          const placement = cache.maximized.includes(id)
            ? "maximized"
            : (WINDOW_SLOTS.find((slot) => tiles[slot] === id) ?? null);
          const depth = cache.stack.indexOf(id);
          const inTab = !parked && selectedApp === id && matchesAppTab(tab);
          const visible =
            !props.parked &&
            !parked &&
            !detached &&
            (selectedApp
              ? inTab
              : depth >= 0 && currentTabs.includes(tab) && (!singleWindow || id === frontWindow));

          // Non-overlapping editors can handle the first tap while notifying the
          // window manager. Keep the focus shield over floating and external apps.
          const directAppTouch =
            touchSurface &&
            !compact &&
            interactive &&
            visible &&
            !selectedApp &&
            placement !== null &&
            placement !== "maximized" &&
            tab.kind === "app" &&
            IOS_EDITOR_APP_IDS.has(tab.appId);

          if (props.snapshot && !visible && tab.kind !== "files") return null;
          const content = () => {
            switch (tab.kind) {
              case "computer":
                return (
                  <ComputerWindow
                    observeOnly={props.miniature === true}
                    previewOnly={props.miniature === true}
                    key={`${key}\u0000${windowKey}`}
                    api={api}
                    environmentId={props.environmentId}
                    visible={visible}
                    {...(tab.target === undefined
                      ? {}
                      : { desktopId: tab.target, title: tab.title })}
                  />
                );
              case "browser": {
                const launch =
                  !tab.target && browserLaunch?.windowKey === windowKey ? browserLaunch : undefined;
                return (
                  <RemoteBrowserWindow
                    observeOnly={!interactive}
                    active={inTab || active === tab.id}
                    launch={launch?.sequence}
                    freshLaunch={launch?.pending ?? false}
                    key={windowKey}
                    environmentId={props.environmentId}
                    online={online}
                    visible={visible}
                    {...(tab.target === undefined ? {} : { target: tab.target })}
                  />
                );
              }
              case "dev-browser":
                return (
                  <RemoteBrowserWindow
                    dev
                    observeOnly={!interactive}
                    key={windowKey}
                    environmentId={props.environmentId}
                    online={online}
                    visible={visible}
                  />
                );
              case "terminal":
                return (
                  <TerminalWindow
                    observeOnly={props.miniature === true}
                    key={`${key}\u0000${windowKey}`}
                    environmentId={props.environmentId}
                    hostThread={props.thread}
                    showDevBrowser={() => {
                      const appId = PAC_APP_IDS.devBrowser;
                      const title = entryTitle("dev-browser", null);
                      if (props.appTab && props.thread) {
                        useRightPanelStore.getState().openPacApp(props.thread, { appId, title });
                      } else {
                        open(appId, title);
                      }
                    }}
                    online={online}
                    visible={visible}
                  />
                );
              case "app":
                return (
                  <RetainedContent
                    ready={
                      !props.miniature ||
                      cache.apps?.some((app) => app.id === tab.appId && app.state === "running") ===
                        true
                    }
                    fallback={<WindowCover title={tab.title} />}
                  >
                    <AppWindow
                      key={windowKey}
                      api={api}
                      appId={tab.appId}
                      title={tab.title}
                      icon={cache.apps?.find((app) => app.id === tab.appId)?.icon}
                      visible={visible || !!detached}
                      onTouchActivate={
                        directAppTouch && active !== tab.id
                          ? () => activateDesktopTab(key, tab.id)
                          : undefined
                      }
                      parked={parked}
                      {...(!props.snapshot
                        ? {
                            desktop: {
                              environmentId: key,
                              active: visible && interactive,
                              detached: !!detached,
                              onAgent: () =>
                                collaborateWithAgent({
                                  appId: tab.appId,
                                  title: windowTitle(tab),
                                  target: tab.target,
                                }),
                            },
                          }
                        : {})}
                      windowId={tab.id}
                      {...(tab.target === undefined ? {} : { target: tab.target })}
                      onContextChange={
                        activeSpace && (visible || detached) && interactive
                          ? (ctx) => {
                              if (
                                visible &&
                                inTab &&
                                props.thread?.environmentId === key &&
                                props.appTab?.appId === ctx.appId
                              )
                                rememberWorkspaceItem(props.thread, ctx);
                              void reportSpaceLiveContext(
                                api,
                                tab.spaceId ?? activeSpace.spaceId,
                                ctx,
                              );
                            }
                          : undefined
                      }
                      onAskAgent={(req) =>
                        (visible || !!detached) &&
                        interactive &&
                        collaborateWithAgent({
                          appId: req.appId,
                          title: req.title ?? tab.title,
                          target: req.target ?? tab.target,
                          prompt: appDraftText(
                            props.thread && !req.prompt?.trim()
                              ? {
                                  ...req,
                                  prompt: gt`Please help me with what I have open in ${{ app: req.title ?? tab.title }}:`,
                                }
                              : req,
                          ),
                        })
                      }
                      onRequestExternalMcp={
                        (visible || detached) && interactive
                          ? () => setExternalMcpAppTitle(tab.title)
                          : undefined
                      }
                    />
                  </RetainedContent>
                );
              case "network":
                return (
                  <RetainedContent ready={visible && interactive}>
                    <NetworkWindow
                      key={windowKey}
                      api={api}
                      readout={props.readout}
                      visible={visible && interactive}
                    />
                  </RetainedContent>
                );
              case "system":
                return (
                  <RetainedContent ready={visible}>
                    <SystemInfoWindow
                      environmentId={props.environmentId}
                      key={windowKey}
                      api={api}
                      computerLabel={props.computerLabel}
                      readout={props.readout}
                      apps={cache.apps ?? []}
                      entries={entries}
                      visible={visible}
                      onOpenApp={open}
                    />
                  </RetainedContent>
                );
              case "files":
                return (
                  <RetainedContent ready={visible}>
                    <DesktopFilesWindow target={tab.target} visible={visible} />
                  </RetainedContent>
                );
              case "create-app":
                return (
                  <RetainedContent ready={visible}>
                    <CreateAppWindow
                      api={api}
                      apps={cache.apps ?? []}
                      onChanged={reloadApps}
                      onOpenApp={(nextApp) => open(nextApp.id, nextApp.title)}
                      onCreateWithAgent={(idea) => {
                        appUsage(key).action("app_create_requested");
                        const trimmed = idea.trim();
                        const prompt = trimmed ? `/create-app ${trimmed}` : "/create-app ";
                        collaborateWithAgent({
                          appId: CREATE_APP_ICON_ID,
                          title: entryTitle("create-app", null),
                          prompt,
                        });
                      }}
                      onIterateWithAgent={(nextApp) => {
                        appUsage(key, nextApp.id).action("app_edit_requested");
                        collaborateWithAgent({
                          appId: nextApp.id,
                          title: nextApp.title,
                          prompt: gt`Help me continue working on my custom app ${{ title: nextApp.title }} (${{ id: nextApp.id }}):`,
                        });
                      }}
                    />
                  </RetainedContent>
                );
              case "memory":
              case "app-center":
                return null;
            }
          };
          return (
            <DesktopWindowFrame
              directAppTouch={directAppTouch}
              key={JSON.stringify([key, windowKey])}
              layoutKey={JSON.stringify([key, windowKey])}
              dockTarget={{ computer: key, window: tab.id }}
              touchStatus={{
                label: props.computerLabel,
                readout: props.readout,

                ownsNavigation: ["network", "system", "create-app", "terminal"].includes(tab.kind),
              }}
              minimized={interactive && !selectedApp && depth < 0 && currentTabs.includes(tab)}
              visible={visible}
              onClose={() => close(tab)}
              placement={placement}
              visibleCount={cache.stack.length}
              onArrange={(arrangement) => arrangeDesktopWindows(key, id, arrangement)}
              split={split}
              depth={depth}
              cascade={index % 5}
              inTab={inTab}
              {...(interactive
                ? {
                    onCollaborate: () =>
                      collaborateWithAgent({
                        appId: tab.appId,
                        title: windowTitle(tab),
                        target: tab.target,
                      }),
                    ...(tab.kind === "app"
                      ? { onConnectCli: () => setExternalMcpAppTitle(windowTitle(tab)) }
                      : {}),
                  }
                : {})}
              {...(canPopOutTab(tab)
                ? {
                    onPopOut: (options) =>
                      popOut(tab.appId, windowTitle(tab), tab.target, tab.id, options),
                  }
                : {})}
              focused={inTab || active === tab.id}
              onFocus={() => {
                if (!inTab && active !== tab.id) activateDesktopTab(key, tab.id);
              }}
              onPlacement={(next) => {
                placeDesktopWindow(key, id, next);
                activateDesktopTab(key, tab.id);
              }}
              onMinimize={() => minimizeDesktopWindow(key, tab.id)}
              title={windowTitle(tab)}
            >
              <RetainedContent
                ready={
                  !parked &&
                  (!!detached ||
                    visible ||
                    (tab.kind !== "app" && !singleWindow && !props.miniature && !props.parked))
                }
              >
                {content()}
              </RetainedContent>
            </DesktopWindowFrame>
          );
        })}
      </div>
      {interactive && online && controlSpace && (
        <DesktopAgentOverlay
          key={JSON.stringify([key, controlSpace.spaceId])}
          api={api}
          computerKey={key}
          environmentId={props.environmentId}
          space={controlSpace}
        />
      )}
      {!selectedApp && !paperHome && (
        <DesktopDock
          computerKey={key}
          spaceId={activeSpace?.spaceId}
          windows={currentTabs}
          visibleWindows={cache.stack}
          poppedOutWindows={poppedOutWindows}
          apps={cache.apps}
          active={active}
          onLaunch={open}
          onSelect={(id) => activateDesktopTab(key, id)}
          {...(interactive && {
            trash: {
              api,
              onOpen: openTrash,
              onEmpty: emptyTrash && (() => setConfirmEmptyTrash(true)),
              onDropFiles: api ? (dropped) => void moves.trash(dropped) : undefined,
            },
          })}
          {...(canPopOutBridge && !props.snapshot && !props.miniature
            ? {
                onPopOut: popOut,
                onFocusPopOut: (appId: string, title: string, target?: string) => {
                  void focusPoppedOutWindowIfOpen({
                    api,
                    environmentId: key,
                    appId,
                    title,
                    target,
                    apps: cache.apps,
                  }).catch(() => undefined);
                },
                onDockBack: (appId: string, target?: string) => {
                  void dockBackAppWindow({
                    environmentId: key,
                    appId,
                    ...(target !== undefined ? { target } : {}),
                  }).catch(() => undefined);
                },
              }
            : {})}
          onCloseWindow={(appId, target, windowId) => {
            void closeAppAndDesktopWindow({
              api,
              environmentId: key,
              appId,
              target,
              windowId,
            }).catch(() => undefined);
          }}
        />
      )}
      <ExternalMcpDialog
        api={api}
        open={interactive && externalMcpAppTitle !== null}
        appTitle={externalMcpAppTitle ?? undefined}
        onClose={() => setExternalMcpAppTitle(null)}
      />
      {interactive && info && <DesktopGetInfoDialog subject={info} onClose={() => setInfo(null)} />}
      {interactive && confirmEmptyTrash && emptyTrash && (
        <ConfirmDialog
          title={gt`Are you sure you want to permanently erase the items in the Trash?`}
          detail={gt`You can’t undo this action.`}
          confirm={gt`Empty Trash`}
          onClose={() => setConfirmEmptyTrash(false)}
          onConfirm={emptyTrash}
        />
      )}
    </div>
  );
}
