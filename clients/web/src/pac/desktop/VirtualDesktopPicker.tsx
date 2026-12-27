import { trackScopedSubmission } from "../submissionAnalytics";
import { DESKTOP, desktopChatThreadId, type DesktopSpace } from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MessageSquareIcon, PanelsTopLeftIcon, PinIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { toastManager } from "~/components/ui/toast";
import { useDesktopOrder, useDesktopLabel } from "./useDesktopOrder";
import { DesktopIcon } from "../shell/icons";
import { ThemedRailIcon } from "../themes/ThemeIconImage";
import { useOrderedDrag } from "../useOrderedDrag";
import { CleanupConfirmation } from "./CleanupConfirmation";
import { DesktopOverviewActions } from "./DesktopOverviewActions";
import { usePoppedOutAppWindows } from "./appWindows";
import { dockItems, useDockPins } from "./dockPins";
import { DockAppIcon } from "./glyphs";
import { use, useEffect, useEffectEvent, useImperativeHandle, useState } from "react";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Kbd, KbdGroup } from "~/components/ui/kbd";
import { isEditableFocused } from "~/lib/editableFocus";
import { isMacPlatform } from "~/lib/utils";
import type { PacApi } from "../api";
import { pacPagePath } from "../pages.logic";
import { PacRailButton } from "../shell/PacRailButton";
import { countSpaceTasks, type SpaceTaskStatus } from "./desktop.logic";
import { SpaceIndicator } from "./SpaceIndicator";
import { useSpaceTasks } from "./useSpaceTasks";
import { useAppComputerDesktop } from "../shell/useAppComputerDesktop";
import { usePacApiFor } from "../usePacApi";
import { captureSpaceWindow } from "./windowPreview";
import { DesktopMonitorPreview } from "./DesktopMonitorPreview";
import { DesktopPickerActions } from "./DesktopSessions";
import { DesktopWallpaper } from "./DesktopWallpaper";
import { readDesktopAppearance } from "./appearanceStore";
import { transitionDesktopOverview, visibleDesktopSurface } from "./virtualDesktopTransition";
import {
  activeSpaceOf,
  createDesktopSpace,
  desktopAppearanceKey,
  desktopCacheOf,
  desktopWindowIdentity,
  removeDesktopSpace,
  tabsForSpace,
  type DesktopCache,
  selectDesktopSpace,
  uploadSpacePreview,
  userActiveSpaceOf,
  useDesktopCache,
  useDesktopSync,
} from "./desktopStore";

/** Fetches a Space's server-generated JPEG/PNG preview thumbnail with PacApi auth. */
function useSpacePreviewUrl(
  api: PacApi | null,
  spaceId: string,
  previewRev: number | undefined,
): string | null {
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null);
  const requestKey = api && previewRev ? `${spaceId}:${previewRev}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads an authenticated server thumbnail blob when overview is open or previewRev advances
  useEffect(() => {
    if (!requestKey || !api || !previewRev) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    void api
      .download(DESKTOP.spacePreview(spaceId), {
        query: { rev: previewRev },
        signal: controller.signal,
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ key: requestKey, url: objectUrl });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(null);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, spaceId, previewRev, requestKey]);
  return requestKey && loaded?.key === requestKey ? loaded.url : null;
}

function SpaceTaskLabel({ status }: { readonly status: SpaceTaskStatus }) {
  const gt = useGT();
  if (status === "idle") return null;
  const labels = {
    running: gt`Running`,
    "waiting-input": gt`Needs attention`,
    takeover: gt`You are in control`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    interrupted: gt`Interrupted`,
    cancelled: gt`Cancelled`,
  };
  return <span data-pac-space-task={status}>{labels[status]}</span>;
}

function SpaceCard(props: {
  status: SpaceTaskStatus;
  api: PacApi | null;
  computer: NonNullable<ReturnType<typeof useAppComputerDesktop>["computer"]>;
  space: DesktopSpace;
  spaces: DesktopSpace[];
  cache: DesktopCache;
  active: boolean;
  poppedOut: ReturnType<typeof usePoppedOutAppWindows>;
  localFrame: { url: string; signature: string } | undefined;
  overview: boolean;
  onEnter: (space: DesktopSpace) => void;
  onJumpToChat: (space: DesktopSpace) => void;
  drag: ReturnType<typeof useOrderedDrag>["bind"];
  move: (source: string, target: DesktopSpace, after: boolean) => void;
  onError: (error: unknown) => void;
}) {
  const gt = useGT();
  const { space, computer, status, cache, overview } = props;
  const key = computer.environmentId;
  const agent = space.agent;
  const label = useDesktopLabel();
  const title = label(space);
  const live = status === "running" || status === "takeover" || status === "waiting-input";
  const rev = space.previewRev ?? agent?.previewRev;
  const tabs = tabsForSpace(cache, space);
  const localFrame =
    props.localFrame && props.localFrame.signature === frameSignature(space, tabs)
      ? props.localFrame.url
      : undefined;
  const activeFrame = props.active && !live ? localFrame : undefined;
  const remoteFrame = useSpacePreviewUrl(activeFrame ? null : props.api, space.spaceId, rev);
  const previewSrc = activeFrame ?? remoteFrame ?? (live || rev ? undefined : localFrame);
  const { pins } = useDockPins(key, space.spaceId);
  const { items } = dockItems(pins, tabs, cache.apps, key, props.poppedOut);
  const media = previewSrc ? (
    <img src={previewSrc} alt="" draggable={false} className="size-full object-cover" />
  ) : overview ? (
    <DesktopMonitorPreview
      thumbnail
      desktopNumber={space.number}
      computerKey={key}
      status={computer.status}
    />
  ) : (
    <DesktopWallpaper appearance={readDesktopAppearance(desktopAppearanceKey(key, space.number))} />
  );
  const drag = props.drag(String(space.pinned), space.spaceId, (source, after) =>
    props.move(source, space, after),
  );
  return (
    <DesktopOverviewActions
      api={props.api}
      computer={key}
      space={space}
      spaces={props.spaces}
      tabs={tabs}
      cache={cache}
      overview={overview}
      active={props.active}
      onOrder={(target, after) => props.move(space.spaceId, target, after)}
      onError={props.onError}
    >
      {!overview ? (
        <>
          <button
            type="button"
            data-pac-switch-desktop={space.spaceId}
            {...drag}
            aria-label={title}
            aria-pressed={props.active}
            onClick={() => props.onEnter(space)}
            className="absolute inset-0 z-10 cursor-pointer rounded-lg outline-none data-[drop-edge=before]:border-t-2 data-[drop-edge=after]:border-b-2 data-[drop-edge]:border-pac-focus focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          />
          <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-md bg-pac-base">
            {media}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 text-sm font-medium">
              {space.pinned && <PinIcon size={12} className="shrink-0 text-pac-muted" />}
              <span className="truncate">{title}</span>
            </div>
            <div className="my-1 flex h-4 items-center gap-1.5 truncate text-xs text-pac-muted">
              <SpaceTaskLabel status={status} />
              <span className="truncate">
                {agent?.agentLabel || `${gt`Open windows`} · ${tabs.length}`}
              </span>
            </div>
            <div
              aria-hidden
              data-pac-space-dock=""
              className="flex h-4 items-center gap-2 overflow-hidden text-pac-muted"
            >
              {items.slice(0, 6).map(({ entry, window }) => (
                <DockAppIcon
                  key={window?.id ?? desktopWindowIdentity(entry)}
                  appId={entry.appId}
                  apps={cache.apps}
                  size={16}
                />
              ))}
              {items.length > 6 && <span className="text-xs">+{items.length - 6}</span>}
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="relative">
            <div
              data-pac-desktop-preview-number={space.number}
              data-pac-space-frame={props.active ? "active" : "idle"}
              className="pointer-events-none relative aspect-video overflow-hidden rounded-pac-card"
            >
              <div
                data-pac-space-media=""
                className="relative isolate size-full overflow-hidden rounded-[inherit]"
              >
                {media}
              </div>
            </div>
            <button
              type="button"
              data-pac-space-hit=""
              aria-label={title}
              aria-pressed={props.active}
              {...drag}
              onClick={() => props.onEnter(space)}
              className="absolute inset-x-0 top-0 aspect-video cursor-pointer rounded-pac-card outline-none data-[drop-edge=before]:border-l-4 data-[drop-edge=after]:border-r-4 data-[drop-edge]:border-pac-focus"
            />
            {(desktopChatThreadId(space) || agent?.botId || space.boundBotId) && (
              <button
                type="button"
                aria-label={gt`Jump to chat`}
                onClick={() => props.onJumpToChat(space)}
                className="absolute top-2 right-2 grid size-8 cursor-pointer place-items-center rounded-full border border-pac-action/30 bg-pac-card/88 text-pac-fg backdrop-blur-md hover:bg-pac-card"
              >
                <MessageSquareIcon size={14} />
              </button>
            )}
          </div>
          {status !== "idle" && (
            <div className="flex items-center gap-2 pt-2 text-xs text-pac-muted">
              <SpaceTaskLabel status={status} />
              <span className="truncate">{agent?.taskTitle || agent?.agentLabel}</span>
            </div>
          )}
        </>
      )}
    </DesktopOverviewActions>
  );
}

function frameSignature(space: DesktopSpace, tabs: ReturnType<typeof tabsForSpace>) {
  return JSON.stringify([
    space.updatedAt,
    space.taskId,
    space.agent?.generation,
    tabs.map((tab) => [tab.id, tab.target]),
  ]);
}

interface PickerProps {
  active: boolean;
  onNavigate: () => void;
  onWarm: () => void;
}

export function VirtualDesktopPicker(props: PickerProps) {
  const desktop = useAppComputerDesktop();
  return <ComputerPicker key={desktop.computer?.environmentId} {...props} desktop={desktop} />;
}

function ComputerPicker({
  desktop,
  active,
  onWarm,
  onNavigate,
}: PickerProps & {
  desktop: ReturnType<typeof useAppComputerDesktop>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const computer = desktop.computer;
  const key = computer?.environmentId ?? null;
  const api = usePacApiFor(key);
  const online = computer?.status === "online";
  useDesktopSync(online ? api : null, key, { stateOnly: true });
  const cache = useDesktopCache(key);
  const poppedOut = usePoppedOutAppWindows(key);
  const { spaces, move } = useDesktopOrder(key, cache);
  const activeSpace = userActiveSpaceOf(cache);
  const currentNumber = activeSpace?.number ?? 1;
  const [open, setOpen] = useState(false);
  const { bind: drag } = useOrderedDrag(open);
  const [switching, setSwitching] = useState(false);
  const taskStatus = useSpaceTasks(
    online && (open || switching || spaces.some((space) => space.agent)) ? key : null,
  );
  const states = spaces.map((space) => (online ? taskStatus(space) : "idle"));
  const { running, waiting, takeover, total } = countSpaceTasks(states);
  const [frames, setFrames] = useState(() => new Map<string, { url: string; signature: string }>());
  const summary = [
    running > 0 && gt`${{ count: running }} running`,
    waiting > 0 && gt`${{ count: waiting }} waiting`,
    takeover > 0 && `${gt`You are in control`} (${takeover})`,
  ]
    .filter(Boolean)
    .join(" · ");
  const label = useDesktopLabel();
  const title = gt`Desktop overview`;
  const switchLabel = gt`Switch desktops`;
  const newLabel = gt`New desktop`;
  const desktopTitle = gt({ context: "PAC section name: the app desktop" })`Desktop`;
  const currentTitle = activeSpace ? label(activeSpace, spaces.length > 1) : desktopTitle;
  const visible = active || desktop.visible;
  const onError = (error: unknown) => {
    const code = typeof error === "object" && error && "code" in error ? error.code : undefined;
    toastManager.add({
      id: `desktop-update-${key}-${String(code)}`,
      type: "error",
      title:
        code === "migration_unsupported"
          ? gt`Update ACO to move windows safely.`
          : code === "window_conflict"
            ? gt`This window is already open on the destination desktop.`
            : code === "space_busy"
              ? gt`An Agent is using this desktop.`
              : gt`Could not update desktop`,
    });
  };
  const [clearing, setClearing] = useState(false);
  const planClear = () => {
    if (!activeSpace || activeSpace.agent) return null;
    const occupied = new Set(tabsForSpace(cache, activeSpace).map(desktopWindowIdentity));
    const sources = spaces
      .filter((space) => space.spaceId !== activeSpace.spaceId && !space.agent)
      .map((space) => {
        const duplicates = tabsForSpace(cache, space).filter((tab) => {
          const identity = desktopWindowIdentity(tab);
          if (occupied.has(identity)) return true;
          occupied.add(identity);
          return false;
        });
        return { space, duplicates };
      });
    return { destination: activeSpace, sources };
  };
  const [pending, setPending] = useState<ReturnType<typeof planClear>>(null);
  const clearOthers = async (plan = planClear(), confirmed = false) => {
    if (clearing || !key || !activeSpace || !online) return;
    if (!plan || activeSpace.agent || !plan.sources.length) {
      onError({ code: "space_busy" });
      return;
    }
    if (!confirmed) {
      setPending(plan);
      return;
    }
    const destination = plan.destination.spaceId;
    const reported = new Set<string>();
    setClearing(true);
    let unexpectedError: unknown;
    let hasUnexpectedError = false;
    try {
      // Each migration changes the destination's windows. Check the next one
      // against the updated cache and never include desktops created mid-batch.
      for (const { space, duplicates } of plan.sources) {
        if (activeSpaceOf(desktopCacheOf(key))?.spaceId !== destination) break;
        try {
          await removeDesktopSpace(api, key, space.spaceId, destination, duplicates);
        } catch (error) {
          const code =
            typeof error === "object" && error && "code" in error ? error.code : undefined;
          if (code !== "space_busy" && code !== "window_conflict") {
            onError(error);
            break;
          }
          if (!reported.has(code)) onError(error);
          reported.add(code);
        }
      }
    } catch (error) {
      unexpectedError = error;
      hasUnexpectedError = true;
    }
    setPending(null);
    setClearing(false);
    if (hasUnexpectedError) throw unexpectedError;
  };
  const hasDuplicates = pending?.sources.some(({ duplicates }) => duplicates.length);
  const clearButton = spaces.length > 1 && online && activeSpace && (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            disabled={clearing}
            onClick={() => void clearOthers()}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-pac-muted outline-none hover:bg-pac-action/5 hover:text-pac-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:cursor-wait"
          >
            <Trash2Icon aria-hidden size={14} />
            {clearing ? gt`Working…` : gt`Delete other desktops`}
          </button>
        }
      />
      <TooltipPopup>
        {activeSpace.agent
          ? gt`An Agent is using this desktop.`
          : `${gt`Move all windows to`} ${label(activeSpace)}`}
      </TooltipPopup>
    </Tooltip>
  );
  const capture = async () => {
    if (!key || !visible || !activeSpace || activeSpace.agent) return;
    const signature = frameSignature(activeSpace, tabsForSpace(cache, activeSpace));
    const frame = await captureSpaceWindow(visibleDesktopSurface(key));
    const latest = desktopCacheOf(key);
    const current = activeSpaceOf(latest);
    if (
      frame &&
      current &&
      current.spaceId === activeSpace.spaceId &&
      signature === frameSignature(current, tabsForSpace(latest, current))
    ) {
      setFrames((previous) => {
        const next = new Map(previous);
        for (const id of next.keys())
          if (!spaces.some((space) => space.spaceId === id)) next.delete(id);
        return next.set(activeSpace.spaceId, { url: frame, signature });
      });
      void uploadSpacePreview(api, activeSpace.spaceId, frame);
    }
  };
  const showOverview = () => {
    if (!switching) void capture();
    setSwitching(false);
    transitionDesktopOverview(key, currentNumber, true, () => setOpen(true));
  };
  const dismiss = () => transitionDesktopOverview(key, currentNumber, false, () => setOpen(false));
  const enterSpace = (space?: DesktopSpace) => {
    if (!key) return;
    const activate = () => {
      setSwitching(false);
      setOpen(false);
      if (!space)
        void trackScopedSubmission(
          key,
          "desktop_space_create",
          () => createDesktopSpace(api, key, { activate: true }),
          Boolean,
        ).catch(onError);
      else if (space.spaceId !== activeSpace?.spaceId)
        void trackScopedSubmission(
          key,
          "desktop_space_switch",
          () => selectDesktopSpace(api, key, space.spaceId),
          () => activeSpaceOf(desktopCacheOf(key))?.spaceId === space.spaceId,
        ).catch(onError);
    };
    if (open) transitionDesktopOverview(key, space?.number ?? 0, false, activate);
    else void activate();
  };
  const picker = use(DesktopPickerActions);
  useImperativeHandle(picker, () => (id, action) => {
    if (id !== key || !desktop.visible) return;
    if (action === "create") enterSpace();
    else showOverview();
  });
  const jumpToChat = (space: DesktopSpace) => {
    const botId = space.agent?.botId ?? space.boundBotId;
    const threadId = desktopChatThreadId(space);
    setOpen(false);
    if (botId) void navigate({ to: pacPagePath("bots", botId) });
    else if (key && threadId)
      void navigate({ to: "/$environmentId/$threadId", params: { environmentId: key, threadId } });
  };
  const cycle = useEffectEvent((event: KeyboardEvent) => {
    if (
      (!open && !visible) ||
      !key ||
      !event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.isComposing ||
      event.defaultPrevented ||
      isEditableFocused(event.target) ||
      document.querySelector('[aria-modal="true"]:not([data-pac-virtual-desktops])')
    )
      return;
    if (event.code === "ArrowUp" && !open) {
      event.preventDefault();
      if (!event.repeat) showOverview();
      return;
    }
    if (event.code !== "KeyS" || spaces.length < 2) return;
    event.preventDefault();
    if (event.repeat) return;
    const currentIndex = spaces.findIndex((space) => space.spaceId === activeSpace?.spaceId);
    const next = spaces[(Math.max(0, currentIndex) + 1) % spaces.length];
    if (next) enterSpace(next);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for desktop shortcuts while the surface or overview is visible
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => cycle(event);
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);

  const cards = (overview: boolean) =>
    computer &&
    spaces.map((space, index) => (
      <SpaceCard
        key={space.spaceId}
        api={api}
        computer={computer}
        space={space}
        spaces={spaces}
        cache={cache}
        active={space.spaceId === activeSpace?.spaceId}
        status={states[index] ?? "idle"}
        poppedOut={poppedOut}
        localFrame={frames.get(space.spaceId)}
        overview={overview}
        onEnter={enterSpace}
        onJumpToChat={jumpToChat}
        drag={drag}
        move={move}
        onError={onError}
      />
    ));
  const icon =
    total > 0 ? (
      <SpaceIndicator value={total} running={running > 0} waiting={waiting} />
    ) : (
      <>
        <ThemedRailIcon slot="desktop" size={22}>
          <DesktopIcon size={22} viewBox="-0.5 -0.5 25 25" />
        </ThemedRailIcon>
        {spaces.length > 1 && (
          <span
            aria-hidden
            data-pac-desktop-count=""
            className="absolute right-1 bottom-1 min-w-4 rounded-md bg-pac-action px-0.5 text-center text-3xs leading-4 font-semibold text-pac-ink tabular-nums"
          >
            {spaces.length}
          </span>
        )}
      </>
    );
  const modifier = isMacPlatform(navigator.platform) ? "⌥" : "Alt";
  const actionClass =
    "flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-sm hover:bg-pac-action/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus";
  return (
    <>
      {!active || !key ? (
        <PacRailButton
          label={currentTitle}
          tooltip={[currentTitle, summary].filter(Boolean).join(" · ")}
          icon={icon}
          active={false}
          onWarm={onWarm}
          onClick={() => {
            if (
              key &&
              activeSpace &&
              cache.state?.activeSpaceId &&
              cache.state.activeSpaceId !== activeSpace.spaceId
            ) {
              void selectDesktopSpace(online ? api : null, key, activeSpace.spaceId).catch(onError);
            }
            if (desktop.panelThread) void desktop.openPage(desktop.panelThread.environmentId);
            else onNavigate();
          }}
        />
      ) : (
        <Tooltip>
          <Popover
            open={switching}
            onOpenChange={(next) => {
              if (next) void capture();
              setSwitching(next);
            }}
          >
            <PopoverTrigger
              render={
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={switchLabel}
                      aria-current="page"
                      className="relative flex size-11 shrink-0 items-center justify-center rounded-lg text-sidebar-foreground outline-none aria-[current=page]:bg-sidebar-row-active data-popup-open:bg-sidebar-row-active hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-foreground"
                    />
                  }
                />
              }
            >
              {icon}
            </PopoverTrigger>
            <TooltipPopup side="right">
              {[switchLabel, currentTitle, summary].filter(Boolean).join(" · ")}
            </TooltipPopup>
            <PopoverPopup
              side="right"
              sideOffset={14}
              padding="none"
              width="auto"
              className="w-[21rem] max-w-[calc(100vw-6rem)]"
              data-pac-desktop-switcher=""
              aria-label={switchLabel}
            >
              <div className="p-1.5">
                <div className="flex items-center justify-between px-2 py-1.5 text-xs font-medium">
                  {switchLabel}
                  {clearButton}
                </div>
                <div inert={clearing} className="max-h-[min(55vh,32rem)] overflow-y-auto">
                  {switching && cards(false)}
                </div>
                <div className="mt-1 border-t border-pac-action/10 pt-1">
                  <button type="button" className={actionClass} onClick={() => enterSpace()}>
                    <PlusIcon size={16} />
                    {newLabel}
                  </button>
                  <button type="button" className={actionClass} onClick={showOverview}>
                    <PanelsTopLeftIcon size={16} />
                    {title}
                    <span aria-hidden className="ml-auto text-xs text-pac-muted">
                      {modifier} ↑
                    </span>
                  </button>
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        </Tooltip>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) dismiss();
        }}
      >
        <DialogPopup
          data-pac-virtual-desktops=""
          aria-label={title}
          variant="fullscreen"
          bottomStickOnMobile={false}
        >
          <header className="flex h-15 shrink-0 items-center justify-center gap-3">
            <DialogTitle>{title}</DialogTitle>
            {clearButton}
            {summary && <span className="text-xs text-pac-muted">{summary}</span>}
          </header>
          <div
            inert={clearing}
            data-pac-desktop-overview=""
            className="grid min-h-0 grid-cols-1 content-start items-start gap-x-5 gap-y-6 overflow-y-auto px-5 pt-2 pb-6 min-[480px]:grid-cols-2 md:grid-cols-3 md:px-8 lg:grid-cols-4 xl:gap-x-6"
          >
            {open && cards(true)}
            <button
              type="button"
              data-pac-desktop-preview-number={0}
              aria-label={newLabel}
              onClick={() => enterSpace()}
              className="grid aspect-video w-full cursor-pointer place-items-center rounded-pac-card border border-dashed border-pac-action/20 bg-pac-card/45 text-pac-muted outline-none transition-colors hover:border-pac-action/35 hover:bg-pac-card hover:text-pac-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            >
              <PlusIcon aria-hidden size={28} strokeWidth={1.75} />
            </button>
          </div>
          {spaces.length > 1 && (
            <div className="pointer-events-none mt-auto flex shrink-0 items-center justify-center pb-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-pac-action/14 bg-pac-card/90 px-4 py-2 text-xs text-pac-muted backdrop-blur-md">
                <KbdGroup>
                  <Kbd variant="outline">{modifier}</Kbd>
                  <Kbd variant="outline">S</Kbd>
                </KbdGroup>
                <span>{switchLabel}</span>
              </div>
            </div>
          )}
        </DialogPopup>
      </Dialog>
      {pending && (
        <CleanupConfirmation
          title={hasDuplicates ? gt`Close duplicate windows?` : gt`Delete other desktops?`}
          action={gt`Move and delete`}
          busy={clearing}
          onCancel={() => setPending(null)}
          onConfirm={() => void clearOthers(pending, true)}
          description={
            <>
              <span className="block max-h-36 overflow-y-auto break-words">
                {pending.sources.map(({ space }) => label(space)).join(" · ")}
              </span>
              <span className="mt-2 block font-medium">
                {gt`Move all windows to`} {label(pending.destination)}
              </span>
              {hasDuplicates && (
                <span className="mt-2 block max-h-48 overflow-y-auto">
                  {gt`The listed windows will close. Unsaved changes may be lost. Other windows will move to the selected desktop.`}
                  {pending.sources.flatMap(({ space, duplicates }) =>
                    duplicates.map((tab) => (
                      <span key={tab.id} className="block break-words">
                        {label(space)} · {tab.title || tab.appId}
                      </span>
                    )),
                  )}
                </span>
              )}
            </>
          }
        />
      )}
    </>
  );
}
