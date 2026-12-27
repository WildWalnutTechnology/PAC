import { DownloadManager } from "./DownloadManager";
import { ViewCapture } from "../touch/ViewCapture";
import { TouchDock } from "../touch/TouchDock";
import type { DockSection } from "../touch/TouchIcon";
import { VirtualDesktopPicker } from "../desktop/VirtualDesktopPicker";
import { useDesktopAppearanceKey } from "../desktop/desktopStore";
import { DesktopWallpaper } from "../desktop/DesktopWallpaper";
import { useDesktopAppearance } from "../desktop/appearanceStore";
import { PacDesktopShortcuts } from "~/pac/desktop/DesktopShortcuts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  type ReactNode,
  startTransition,
  use,
  useOptimistic,
  useState,
  useRef,
  useSyncExternalStore,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { cn } from "~/lib/utils";

import { PacUpdatesRail } from "../updates/PacUpdatesRail";
import type { PacRailDestination } from "../pages.logic";
import { PAC_SPACE_NAME, usePacSpaceEnabled } from "../spaceFeature";
import { usePacComputer } from "../usePacApi";
import { ThemedRailIcon } from "../themes/ThemeIconImage";
import { PacSettingsButton } from "./PacSettingsButton";
import { PacBadgeCounts } from "./PacNavigationBadges";
import { beginRailVisit } from "./chatNavigation";
import { PacRailButton } from "./PacRailButton";
import { PacStatusLogo } from "./PacStatusLogo";
import "../pacMotion.css";
import {
  ApplicationsIcon,
  BotsRailIcon,
  ExploreRailIcon,
  FilesIcon,
  SpaceRailIcon,
  WorkspaceRailIcon,
} from "./icons";

function DesktopRailWallpaper() {
  const { computer } = usePacComputer();
  const key = useDesktopAppearanceKey(computer?.environmentId ?? null);
  const appearance = useDesktopAppearance(key);
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden bg-background">
      <div className="relative h-full w-screen">
        <DesktopWallpaper appearance={appearance} surface="rail" />
      </div>
    </div>
  );
}

/** Primary navigation, pinned shortcuts and settings. */
interface RailProps {
  /** Leaves room for the macOS window buttons, which sit over the rail's top. */
  readonly windowControlsInset: boolean;
  readonly active: PacRailDestination;
  readonly quota: ReactNode;
  /** Defined on iPad. null means an app or secondary page is in front of the four sections. */
  readonly sideDock?: DockSection | null | undefined;
  readonly onNavigate: (destination: PacRailDestination) => void | Promise<void>;
  readonly onWarm?: (destination: PacRailDestination) => void;
}

// Let the compositor start the highlight slide before laying out a whole new page.
// Start on press so a normal click has usually paid this frame by the time it lands.
function pressPaint() {
  return new Promise<void>((resolve) => {
    const fallback = window.setTimeout(resolve, 50);
    requestAnimationFrame(() => {
      window.clearTimeout(fallback);
      window.setTimeout(resolve, 0);
    });
  });
}

function PrimaryRail(props: Pick<RailProps, "active" | "onNavigate" | "onWarm" | "sideDock">) {
  const gt = useGT();
  const router = useRouter();
  const navigate = useStableCallback(props.onNavigate);
  const lastPress = useRef<Promise<void> | null>(null);
  const spaceEnabled = usePacSpaceEnabled();
  const { chats, bots, work } = use(PacBadgeCounts);
  const entries = [
    {
      destination: "workspace",
      slot: "chats",
      Icon: ExploreRailIcon,
      label: gt({ context: "PAC sidebar view: conversations" })`Explore`,
    },
    { destination: "assistants", slot: "bots", Icon: BotsRailIcon, label: gt`BOTS` },
    {
      destination: "bots",
      slot: "work",
      Icon: WorkspaceRailIcon,
      label: gt({ context: "PAC sidebar view: the workspace" })`Work`,
    },
    { destination: "space", slot: "space", Icon: SpaceRailIcon, label: PAC_SPACE_NAME },
    {
      destination: "files",
      slot: "files",
      Icon: FilesIcon,
      label: gt({ context: "PAC section name" })`Files`,
    },
    { destination: "create", slot: "create", Icon: ApplicationsIcon, label: gt`Applications` },
  ] as const;
  const visibleEntries = entries.filter(
    ({ destination }) =>
      (spaceEnabled || destination !== "space") &&
      (props.sideDock === undefined || destination === "space" || destination === "create"),
  );
  const current = props.active;
  const [pending, highlight] = useOptimistic(current);
  const [pressed, setPressed] = useState<PacRailDestination | null>(null);
  const highlighted = pressed ?? pending;
  const index = visibleEntries.findIndex(({ destination }) => destination === highlighted);
  return (
    <div
      data-pac-primary-rail=""
      className="relative flex w-full flex-col items-center gap-1"
      onMouseDown={(event) => {
        // Moving focus within the rail can force layout of the outgoing page
        // before click. Editors outside the rail still get their native blur.
        if (
          event.button === 0 &&
          event.currentTarget.contains(document.activeElement) &&
          event.target instanceof Element &&
          event.target.closest("button")
        )
          event.preventDefault();
      }}
    >
      {index >= 0 && (
        <span
          aria-hidden
          data-pac-rail-highlight=""
          className="pointer-events-none absolute top-0 size-11 rounded-lg bg-sidebar-row-active"
          style={{ transform: `translateY(calc((100% + var(--spacing)) * ${index}))` }}
        />
      )}
      {visibleEntries.map(({ destination, slot, Icon, label }) => (
        <PacRailButton
          key={destination}
          label={label}
          icon={
            <ThemedRailIcon slot={slot} size={24}>
              <Icon size={24} />
            </ThemedRailIcon>
          }
          active={current === destination}
          badge={slot === "chats" ? chats : slot === "bots" ? bots : slot === "work" ? work : 0}
          highlighted={highlighted === destination}
          onPressChange={(down) => {
            if (down) lastPress.current = pressPaint();
            setPressed((previous) =>
              down ? destination : previous === destination ? null : previous,
            );
          }}
          onClick={(event) => {
            const button = event.currentTarget;
            const from = router.latestLocation;
            const currentVisit = beginRailVisit(router);
            const paint = event.detail ? lastPress.current : null;
            const focused = document.activeElement;
            startTransition(async () => {
              highlight(destination);
              await paint;
              if (!currentVisit() || !button.isConnected || router.latestLocation !== from) return;
              if (
                paint &&
                focused !== button &&
                focused === document.activeElement &&
                button.closest("[data-pac-primary-rail]")?.contains(focused)
              )
                button.focus({ preventScroll: true });
              await navigate(destination);
            });
          }}
          onWarm={() => props.onWarm?.(destination)}
        />
      ))}
    </div>
  );
}

export function PacIconRail(props: RailProps) {
  const gt = useGT();
  const showDesktopWallpaper = props.active === "desktop" && props.sideDock === undefined;
  const activity = useSyncExternalStore(
    subscribeDocumentActivity,
    getDocumentActivity,
    getDocumentActivity,
  );
  const { focused, visible } = activity;
  return (
    <nav
      aria-label={gt`Pac sections`}
      data-pac-icon-rail=""
      data-pac-desktop-rail={props.active === "desktop" ? "" : undefined}
      className={cn(
        "relative z-20 hidden h-dvh w-(--pac-icon-rail-width) shrink-0 p-2 text-sidebar-foreground light:bg-sidebar md:flex",
        props.active === "docs" && "bg-sidebar",
      )}
    >
      {showDesktopWallpaper && <DesktopRailWallpaper />}
      <div
        data-pac-rail-panel=""
        data-window-controls={
          props.windowControlsInset ? (focused && visible ? "active" : "inactive") : undefined
        }
        className={cn(
          "flex min-h-0 w-full flex-col rounded-2xl border border-sidebar-border bg-sidebar-control-surface light:border-sidebar-foreground/16 px-3.5 pb-2",
          showDesktopWallpaper
            ? "relative bg-sidebar-control-surface/65 backdrop-blur-lg"
            : "light:bg-sidebar",
          props.windowControlsInset ? "pt-9" : "pt-3",
        )}
      >
        <div
          data-pac-native-titlebar=""
          className="mb-2 flex justify-center border-b border-sidebar-border pb-1"
        >
          <PacStatusLogo />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto [scrollbar-width:none] [&>*]:self-center">
          {props.sideDock !== undefined && (
            <TouchDock side={props.sideDock} counts={use(PacBadgeCounts)} />
          )}
          <PrimaryRail {...props} />
          <div className="mt-3 flex w-full flex-col items-center gap-1 border-t border-sidebar-border py-3">
            <VirtualDesktopPicker
              active={showDesktopWallpaper}
              onNavigate={() => void props.onNavigate("desktop")}
              onWarm={() => props.onWarm?.("desktop")}
            />
            <PacDesktopShortcuts onOpenMemory={() => void props.onNavigate("memory")} />
          </div>
        </div>
        {/* Pending updates of the cloud system, this App and the apps, with one-click update; sits just above the quota divider. */}
        <ViewCapture placement="rail" />
        <PacUpdatesRail />
        {props.quota && <DownloadManager />}
        <div className="mt-2 flex shrink-0 flex-col items-center gap-1 border-t border-sidebar-border pt-2">
          {props.quota}
          <PacSettingsButton
            settingsActive={props.active === "settings"}
            onOpenSettings={() => props.onNavigate("settings")}
          />
        </div>
      </div>
    </nav>
  );
}
