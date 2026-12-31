import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { isThreadRoutePathname } from "~/threadRoutes";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";

import { readProjects, useProject, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { initialSpaceProject, spaceProjects } from "../space/projectSpace";
import { pacProjectKey } from "./workspaceSidebar.logic";
import { SpaceNavigation } from "../space/SpaceNavigation";
import { WorkCardWarmup } from "./WorkCardWarmup";
import { WorkspaceLayoutSync } from "./WorkspaceLayoutSync.tsx";
import { WorkProjectSidebar } from "./WorkProjectSidebar";
import { PAC_ICON_RAIL_WIDTH_PX } from "@t3tools/pac-bridge";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { type ComponentProps, type CSSProperties, useEffect, useState } from "react";

import { Sidebar, SidebarRail, useSidebar } from "../../components/ui/sidebar";
import { isAppModalPage } from "../../components/sidebar/mainAppLocation";
import type { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  shownLocation,
  PAC_FULLSCREEN_PAGES,
  pacPageOfPath,
  pacPagePath,
  pacRailDestination,
  type PacRailDestination,
} from "../pages.logic";
import {
  PAC_SPACE_COLLABORATION_ENABLED,
  PAC_SPACE_NAME,
  usePacSpaceEnabled,
} from "../spaceFeature";
import { useChatNavigation } from "./chatNavigation";
import { openWorkFromRail } from "../workspace/workLanding";
import { matchesPacWorkspace, usePacWorkspaceId } from "../workspaceScope";

import { usePacWarmup } from "../warmup";
import { PacIconRail } from "./PacIconRail";

import { PacQuotaSummary } from "./PacQuotaSummary";
import { PacWorkspaceSidebar } from "./PacWorkspaceSidebar";
import { usePacSystemAlerts } from "./usePacSystemAlerts";
import { NotchSource } from "../notch/NotchSource";
import { useNotchSetting } from "../notch/notchPreference";
import { BotFrameWarmup } from "../bots/BotFrameWarmup";
import { PacBotSidebar } from "../bots/PacBotSidebar";
import { PhoneBackButton } from "./PhoneNavigation";
import { usePacComputer } from "../usePacApi";

import { isPacPhoneDevice, usePacCompact } from "./pacPhone";


import { isLibrarySection } from "../touch/navigation";


import { markWindowRest } from "./windowRest";

export { PAC_ICON_RAIL_WIDTH_PX };
export const PAC_WORKSPACE_SIDEBAR_WIDTH_PX = 304;
export const PAC_WORKSPACE_SIDEBAR_MIN_WIDTH_PX = 264;
export const PAC_WORKSPACE_SIDEBAR_WIDTH_STORAGE_KEY = "pac_workspace_sidebar_width";

/**
 * Layout variables the PAC left side needs on the sidebar provider: the resizable workspace
 * sidebar width, and the collapsed-sidebar toggle measured from the content edge, since the rail
 * already covers the macOS window buttons.
 */
export function pacShellProviderStyle(
  windowControlsInset: string | null,
  sidebarWidth = PAC_WORKSPACE_SIDEBAR_WIDTH_PX,
): CSSProperties {
  return {
    "--pac-icon-rail-width": `${PAC_ICON_RAIL_WIDTH_PX}px`,
    "--sidebar-width": `${sidebarWidth}px`,
    ...(windowControlsInset === null
      ? {}
      : {
          "--workspace-controls-left": `max(0.75rem, calc(${windowControlsInset} - ${PAC_ICON_RAIL_WIDTH_PX}px))`,
        }),
  } as CSSProperties;
}

/**
 * The PAC left side: the icon rail, then the workspace sidebar, which collapses on its own. PAC
 * pages (src/pac/pages.tsx) bring their own column, so there only the rail shows; full-screen
 * pages hide the rail too.
 */
export interface PacShellProps {
  readonly sidebarProps: ReturnType<typeof workspaceAreaProps>;
  readonly windowControlsInset: boolean;
  readonly resizable?: ComponentProps<typeof Sidebar>["resizable"];
  readonly onResetSidebarWidth?: () => void;
}

export function PacShell(props: PacShellProps) {
  const gt = useGT();
  const pathname = useRouterState({ select: (state) => shownLocation(state).pathname });
  const page = pacPageOfPath(pathname);
  const compact = usePacCompact();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks <html> for windowRest.css while nobody is looking at this window
  useEffect(markWindowRest, []);
  if (page !== null && (page.id === "app" || page.id === "remote")) {
    return null;
  }
  return <PacMainShell {...props} pathname={pathname} page={page} />;
}

/** Remain reachable when archiving replaces the thread with a fresh draft. The notice
 * store owns dismissal, grouping and announcements, including on a computer switch. */


function PacMainShell(
  props: PacShellProps & {
    readonly pathname: string;
    readonly page: ReturnType<typeof pacPageOfPath>;
  },
) {
  const gt = useGT();
  const spaceEnabled = usePacSpaceEnabled();
  const { isMobile, open, openMobile, setOpen, setOpenMobile, setMobileSheetMounted } =
    useSidebar();
  const router = useRouter();
  const { pathname, page } = props;
  const compact = usePacCompact();

  const duo = null;
  const phoneDock = false;
  const devices = false;
  const library = false;
  usePacSystemAlerts();
  const [notchEnabled] = useNotchSetting();
  const warm = usePacWarmup(phoneDock);
  const { computer } = usePacComputer();
  const selectedId = computer?.environmentId;
  const inWorkspace = page === null && !isAppModalPage(pathname);
  const paths = useChatNavigation();
  const workspaceId = usePacWorkspaceId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep one live detail reader across phone list navigation within this workspace.

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the open phone tab available to a replacement WebKit process.

  const { shownTarget } = useShownThreadRouteTarget();
  const thread = useQuietThreadShell(shownTarget?.kind === "server" ? shownTarget.threadRef : null);
  const draft = useComposerDraftStore((store) =>
    shownTarget?.kind === "draft" ? store.getDraftSession(shownTarget.draftId) : null,
  );
  const session = draft ?? thread;
  const project = useProject(
    session ? scopeProjectRef(session.environmentId, session.projectId) : null,
  );
  const configs = useServerConfigs();
  const projectThread =
    inWorkspace &&
    project !== null &&
    !isScratchProject(project, configs.get(project.environmentId)?.scratchWorkspaceRoot);
  const rawDestination = projectThread ? "bots" : pacRailDestination(pathname);
  const routeActive: PacRailDestination =
    rawDestination === "space" && !spaceEnabled ? "workspace" : rawDestination;
  // A phone keeps the tab the user picked (对话 or 工作区): the 对话 tab opens a session, and when
  // no scratch folder is offered that session lands in a project, which would otherwise swap the
  // 对话 list for the 工作区 one. Picking 文件 or 桌面 forgets it, so a session opened from there
  // shows under the tab it belongs to.
  const [phoneListTab, setPhoneListTab] = useState<"workspace" | "bots" | null>(null);
  const active: PacRailDestination =
    isMobile && phoneListTab !== null && (routeActive === "workspace" || routeActive === "bots")
      ? phoneListTab
      : routeActive;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remember the resolved thread, not a temporary landing or an unresolved session.
  useEffect(() => {
    // Back can show a thread from another computer without changing the selected computer.
    if (inWorkspace && project && selectedId && project.environmentId !== selectedId) return;
    const matchesThread =
      shownTarget?.kind === "server"
        ? isThreadRoutePathname(pathname, shownTarget.threadRef)
        : shownTarget?.kind === "draft" &&
          pathname === "/draft/" + encodeURIComponent(shownTarget.draftId);

    if (projectThread && matchesThread && shownTarget) paths.rememberWork(shownTarget);
    else if (inWorkspace && project && matchesThread) paths.rememberChat(pathname);
  }, [
    selectedId,
    inWorkspace,
    pathname,
    paths,
    project,
    projectThread,
    shownTarget,
    phoneDock,
    router,
  ]);
  const navigate = (destination: PacRailDestination) => {
    if (destination === "space" && !spaceEnabled) return;
    if (isMobile) {
      setPhoneListTab(destination === "workspace" || destination === "bots" ? destination : null);
    }
    if (destination === "workspace" || destination === "bots" || destination === "space") {
      if (isMobile) setOpenMobile(true);
      else if (!open) setOpen(true);
      if (active === destination && router.latestLocation.pathname === pathname) return;
    } else if (destination === "assistants" && !isMobile) {
      if (!open) setOpen(true);
      if (active === destination && router.latestLocation.pathname === pathname) return;
    } else if (isMobile) {
      // On a phone the Chats and Work lists are full-screen: another tab replaces them.
      setOpenMobile(false);
    }
    if (destination === "bots") {
      if (workspaceId && workspaceId === selectedId && matchesPacWorkspace(workspaceId)) {
        const navigation = openWorkFromRail(router, workspaceId, configs, paths.work);
        if (navigation) return navigation;
      }
      return router.navigate({ to: "/pac/$", params: { _splat: "bots/work" } });
    }
    if (destination === "space") {
      // Navigate in one commit when the desktop already knows which project Space will open.
      const project =
        (!PAC_SPACE_COLLABORATION_ENABLED) && computer?.status === "online"
          ? initialSpaceProject(
              spaceProjects(readProjects(), configs, computer.environmentId),
              computer.environmentId,
            )
          : undefined;
      return router.navigate({
        to: "/pac/$",
        params: { _splat: "space" },
        search: project ? { spaceProject: pacProjectKey(project) } : {},
      });
    }
    if (destination === "workspace") return router.navigate({ href: paths.plain });
    if (destination === "assistants") {
      warm(destination, "navigate");
      return router.navigate({ href: paths.multi });
    }
    if (destination === "memory" || destination === "computers" || destination === "docs")
      warm(destination, "navigate");
    return router.navigate({ to: pacPagePath(destination) });
  };
  // On a desktop PAC's own sidebar lists the Bots. A narrow window leaves that to the Bot page.
  const botChats = !isMobile && active === "assistants";
  const showSidebar =
    page === null || active === "bots" || botChats || (spaceEnabled && active === "space");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a list sheet unmounted mid-close never reports it closed; the next page's own sheet needs the shared state reset
  useEffect(() => {
    if (!isMobile || showSidebar) return;
    setOpenMobile(false);
    setMobileSheetMounted(false);
  }, [isMobile, showSidebar, setOpenMobile, setMobileSheetMounted]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- on a phone a page's drawer (Files' places) closes once a place is picked
  useEffect(() => {
    // Runs on every new path: each one is a place picked in the drawer.
    if (isMobile && !showSidebar && pathname.length > 0) setOpenMobile(false);
  }, [isMobile, pathname, showSidebar, setOpenMobile]);
  // iOS navigation on a phone: a session is pushed over its list, and the left-edge swipe goes
  // back one screen (to the list, out of a folder or an app, or to where a page was opened from).
  // Space has its own back bar to the desktop (PhonePageBackBar), not the session's back button.
  // The touch root waits for the desktop route. It has no conversation to pop.
  const sessionStack =
    isMobile &&
    showSidebar &&
    active !== "space";

  const backToList = () => {

    setOpenMobile(true);
  };


  const backLabel =
    active === "bots"
      ? gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`
      : active === "space"
        ? PAC_SPACE_NAME
        : (gt({ context: "PAC phone tab: conversations" })`Explore`);
  if (page !== null && PAC_FULLSCREEN_PAGES.has(page.id)) {
    return null;
  }
  const section =
    page?.id === "desktop" && isLibrarySection(page.subpath)
      ? page.subpath
      : page?.id === "files"
        ? "files"
        : page?.id === "bots" && active !== "bots"
          ? "assistants"
          : // The router changes location just before the matched thread is
            // available. Keep the same list mounted through that intermediate frame.
            (sessionStack
              ? (active === "bots" ? "work" : "chats")
              : null);
  const back =
    sessionStack && !openMobile ? (
      <PhoneBackButton
        library={false}
        label={
          ((section === "chats"
                ? gt({ context: "PAC phone tab: conversations" })`Explore`
                : backLabel))
        }
        onBack={backToList}
      />
    ) : null;
  return (
    <>

      {notchEnabled && window.desktopBridge?.pac?.notch && <NotchSource key={selectedId} />}
      {back}
      <PacIconRail
          windowControlsInset={props.windowControlsInset}
          active={active}
          onNavigate={navigate}
          onWarm={warm}
          quota={isMobile ? null : <PacQuotaSummary placement="rail" />}
        />
      {selectedId && !isPacPhoneDevice() && <WorkspaceLayoutSync environmentId={selectedId} />}
      {selectedId && <WorkCardWarmup environmentId={selectedId} project={project} />}
      <BotFrameWarmup phone={compact} enabled={!isMobile || compact} />
      {showSidebar && (true) && (
        <div className="relative z-10 h-dvh light:bg-sidebar [clip-path:inset(0)] [contain:layout] [&_[data-slot=sidebar-container]]:border-sidebar-foreground/6">
          <Sidebar
            side="left"
            collapsible="offcanvas"
            data-app-sidebar=""
            {...props.sidebarProps}
            role="navigation"
            aria-label={spaceEnabled && active === "space" ? PAC_SPACE_NAME : gt`Threads`}
            {...(props.resizable !== undefined ? { resizable: props.resizable } : {})}
          >
            {/* On a phone a session tapped in the list opens full screen, even the one already open. */}
            <div
              className="contents"
              onClickCapture={(event) => {
                if (
                  isMobile &&
                  (event.target as Element).closest(
                    "[data-pac-thread-id] button[data-pac-folder-row-btn]",
                  )
                ) {
                  setOpenMobile(false);
                }
              }}
            >
              {spaceEnabled && active === "space" ? (
                <SpaceNavigation
                  onNavigate={() => {
                    if (isMobile) setOpenMobile(false);
                  }}
                />
              ) : botChats ? (
                <PacBotSidebar />
              ) : active === "bots" ? (
                <WorkProjectSidebar />
              ) : (
                <PacWorkspaceSidebar />
              )}
            </div>
            <SidebarRail
              data-pac-workspace-resize=""
              className="right-0! w-[9px] translate-x-0! after:right-0 after:left-auto!"
              onDoubleClick={props.onResetSidebarWidth}
            />
          </Sidebar>
        </div>
      )}
    </>
  );
}
