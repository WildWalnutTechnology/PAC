import { useRouterState } from "@tanstack/react-router";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { shownLocation, PAC_FULLSCREEN_PAGES, pacPageOfPath } from "../pages.logic";
import { useGT } from "gt-react";
import { ExternalLinkIcon, MonitorPlayIcon, XIcon } from "lucide-react";
import {
  createContext,
  lazy,
  Suspense,
  use,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Button } from "~/components/ui/button";
import { Sheet, SheetPopup } from "~/components/ui/sheet";
import { useSidebar } from "~/components/ui/sidebar";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { canPopOutPacAppSurface, popOutPacAppSurface } from "../workspace/panelPopOut";
import { DEVICE_CONTROL_SURFACE } from "../workspace/panelSurfaces";
import { PacRightPanel } from "../PacPageFrame";
import { PacLoaderBlock } from "../cache/PacLoading";
import { PacNavigationBadges } from "./PacNavigationBadges";
import { PacConnectionDot, usePacConnectionLabel } from "./PacComputerFilter";
import { ComputerIcon } from "./icons";
import type { PacComputer } from "./workspaceSidebar.logic";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";
import {
  closeWorkspaceScreen,
  pinWorkspaceScreen,
  usePinnedWorkspaceScreen,
} from "./workspaceScreenStore";

export type WorkspaceScreenTarget = {
  readonly environmentId: EnvironmentId;
  readonly computer: PacComputer;
} & (
  | { readonly kind: "cloud"; readonly threadRef?: ScopedThreadRef }
  | {
      readonly kind: "device";
      readonly deviceId: string;
      readonly slug?: string;
      readonly threadRef?: ScopedThreadRef;
    }
);

const OpenScreen = createContext<((target: WorkspaceScreenTarget) => void) | null>(null);
export function useOpenWorkspaceScreen() {
  return use(OpenScreen);
}

const Viewer = lazy(() => import("./WorkspaceScreenViewer"));

export function WorkspaceComputerCard({ target }: { target: WorkspaceScreenTarget }) {
  const gt = useGT();
  const label = usePacConnectionLabel();
  const open = use(OpenScreen);
  const { computer } = target;
  const action = gt`View screen of ${{ device: computer.label }}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-pac-current-computer=""
            aria-label={action}
            aria-description={label(computer.phase)}
            onClick={() => open?.(target)}
            className="flex min-h-12 w-full items-center gap-2.5 rounded-xl border border-sidebar-border bg-sidebar-control-surface px-3 py-2 text-left text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          />
        }
      >
        <span className="relative grid size-7 shrink-0 place-items-center text-sidebar-muted-foreground">
          <ComputerIcon machine={computer.machine} size={21} />
          <span className="absolute right-0 bottom-0 rounded-full bg-sidebar-control-surface p-0.5">
            <PacConnectionDot phase={computer.phase} size="sm" />
          </span>
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium leading-5">{computer.label}</span>
          <span className="truncate text-xs leading-4 text-sidebar-muted-foreground">
            {label(computer.phase)}
          </span>
        </span>
        <MonitorPlayIcon
          aria-hidden="true"
          size={17}
          strokeWidth={1.6}
          className="shrink-0 text-sidebar-muted-foreground"
        />
      </TooltipTrigger>
      <TooltipPopup>{action}</TooltipPopup>
    </Tooltip>
  );
}

/** The target belongs to this window and remains pinned when the workspace changes. */
export function WorkspaceScreenLayout({ children }: { children: ReactNode }) {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebar();
  const userKey = usePacWorkspaceSidebarStore((s) => s.userKey);
  const pinned = usePinnedWorkspaceScreen<WorkspaceScreenTarget>();
  const mode = useRouterState({
    select: (state) => {
      const { pathname } = shownLocation(state);
      const page = pacPageOfPath(pathname)?.id;
      if (page === "desktop") return "desktop";
      return page && PAC_FULLSCREEN_PAGES.has(page) ? "fullscreen" : "workspace";
    },
  });
  const target = mode === "desktop" ? null : pinned;
  const close = closeWorkspaceScreen;
  const open = (next: WorkspaceScreenTarget) => {
    if (isMobile) setOpenMobile(false);
    if (next.kind === "device" && next.threadRef) {
      closeWorkspaceScreen();
      useRightPanelStore.getState().openPacApp(next.threadRef, {
        appId: DEVICE_CONTROL_SURFACE,
        target: next.deviceId,
        title: next.computer.label,
      });
    } else pinWorkspaceScreen({ userKey, target: next });
  };
  const title = target ? gt`View screen of ${{ device: target.computer.label }}` : "";
  const popOutSurface =
    target === null
      ? null
      : target.kind === "device"
        ? {
            appId: DEVICE_CONTROL_SURFACE,
            target: target.slug ?? target.deviceId,
            title: target.computer.label,
          }
        : {
            appId: PAC_APP_IDS.computer,
            title: gt`Agent computer`,
          };
  const canPopOut =
    !isMobile &&
    target !== null &&
    popOutSurface !== null &&
    canPopOutPacAppSurface(target.environmentId, popOutSurface.appId, popOutSurface.target);
  const popOut = (event?: { readonly timeStamp: number }) => {
    if (!target || !popOutSurface) return;
    void popOutPacAppSurface(
      target.environmentId,
      event
        ? { ...popOutSurface, clickedAt: performance.timeOrigin + event.timeStamp }
        : popOutSurface,
      undefined,
      target.kind === "cloud" ? (target.threadRef ?? null) : null,
    ).then((opened) => {
      if (opened) close();
    });
  };
  const openHeaderContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    if (!canPopOut) return;
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    void api.contextMenu
      .show(
        [{ id: "pop-out" as const, label: gt`Pop out to separate window` }],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((action) => {
        if (action === "pop-out") popOut();
      });
  };
  const content = target && (
    <>
      <header
        onContextMenu={openHeaderContextMenu}
        className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-3"
      >
        <Button
          aria-label={gt({ context: "button, closes the panel" })`Close`}
          variant="ghost"
          size="icon-sm"
          onClick={close}
        >
          <XIcon />
        </Button>
        <MonitorPlayIcon size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
        <span className="flex-1 truncate text-sm font-medium">{target.computer.label}</span>
        {canPopOut ? (
          <Button
            aria-label={gt`Pop out to separate window`}
            title={gt`Pop out to separate window`}
            variant="ghost"
            size="icon-sm"
            onClick={popOut}
          >
            <ExternalLinkIcon />
          </Button>
        ) : null}
      </header>
      <Suspense
        fallback={<PacLoaderBlock page className="h-full flex-1 items-center bg-pac-base" />}
      >
        <Viewer
          key={JSON.stringify([
            target.environmentId,
            target.kind,
            target.kind === "device"
              ? target.deviceId
              : target.kind === "cloud"
                ? target.threadRef?.threadId
                : null,
          ])}
          target={target}
          onClose={close}
        />
      </Suspense>
    </>
  );
  return (
    <OpenScreen value={open}>
      {mode === "fullscreen" ? children : <PacNavigationBadges>{children}</PacNavigationBadges>}
      {target &&
        (isMobile ? (
          <Sheet
            open
            onOpenChange={(value) => {
              if (!value) close();
            }}
          >
            <SheetPopup
              side="right"
              aria-label={title}
              showCloseButton={false}
              className="flex w-full max-w-full flex-col"
            >
              {content}
            </SheetPopup>
          </Sheet>
        ) : (
          <PacRightPanel
            ariaLabel={title}
            defaultWidth={440}
            minWidth={300}
            resizeKey="pac_workspace_screen_width"
          >
            {content}
          </PacRightPanel>
        ))}
    </OpenScreen>
  );
}
