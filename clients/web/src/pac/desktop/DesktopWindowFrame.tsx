import { useGT } from "gt-react";
import {
  BotIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  Minimize2Icon,
  MinusIcon,
  Share2Icon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { useRef, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { ViewCapture } from "../touch/ViewCapture";
import { usePacCompact } from "../shell/pacPhone";
import { PhoneWindowNavigation } from "../touch/PhoneWindowNavigation";
import { createPortal } from "react-dom";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import type { ConnectionReadout } from "./desktop.logic";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";

import type { AppWindowOptions } from "./appWindows";
import {
  desktopSlotArea,
  type DesktopWindowPlacement,
  type WindowArrangement,
} from "./desktopPlacement";
import { DesktopWindowLayoutMenu, windowControlClass } from "./DesktopWindowLayoutMenu";
import { resizeHandles, useDesktopWindowGesture } from "./useDesktopWindowGesture";

import { DesktopMotionLayout, useDesktopDismiss, useDockFlight } from "./DesktopMotion";

function attachWindowControls(node: HTMLDivElement | null) {
  if (!node) return;
  const scroll = (event: WheelEvent) => {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.deltaX ||
      !event.deltaY ||
      node.scrollWidth <= node.clientWidth
    )
      return;
    const before = node.scrollLeft;
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? node.clientWidth
          : 1;
    const direction = getComputedStyle(node).direction === "rtl" ? -1 : 1;
    node.scrollLeft += direction * event.deltaY * unit;
    if (node.scrollLeft !== before) event.preventDefault();
  };
  node.addEventListener("wheel", scroll, { passive: false });
  return () => node.removeEventListener("wheel", scroll);
}

export function DesktopWindowFrame(props: {
  layoutKey: string;
  dockTarget: { computer: string; window: string };
  touchStatus?: {
    readonly label: string | null;
    readonly readout: ConnectionReadout;
    readonly ownsNavigation?: boolean;
  };
  minimized: boolean;
  title: string;
  visible: boolean;
  focused: boolean;
  directAppTouch?: boolean;
  depth: number;
  cascade: number;
  split: number;
  placement: DesktopWindowPlacement;
  visibleCount: number;
  onArrange: (arrangement: WindowArrangement) => void;
  onPlacement: (placement: DesktopWindowPlacement) => void;
  onFocus: () => void;
  onClose: () => void;
  inTab: boolean;
  /** Opens or jumps to an Agent collaboration thread bound to this App/Space (⌘J). */
  onCollaborate?: (() => void) | undefined;
  /** Opens the external CLI MCP connection dialog for this computer. */
  onConnectCli?: (() => void) | undefined;
  onPopOut?: ((options?: AppWindowOptions) => void) | undefined;
  onShare?: (window: HTMLElement | null) => void;
  onMinimize: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const frame = useRef<HTMLElement>(null);
  const phone = usePacCompact();
  const gesture = useDesktopWindowGesture(
    props.layoutKey,
    props.onPlacement,
    props.onPopOut ? (bounds) => props.onPopOut?.({ bounds }) : undefined,
  );
  const flyToDock = useDockFlight();
  const dismiss = useDesktopDismiss();
  const floating = !props.inTab && (props.placement === null || gesture.detached);
  const toggleMaximized = () =>
    props.onPlacement(props.placement === "maximized" ? null : "maximized");
  const minimizeWindow = () => {
    dismiss(frame.current, props.onMinimize, "minimize", () =>
      flyToDock(frame.current, props.dockTarget),
    );
  };
  const closeWindow = () => dismiss(frame.current, props.onClose);
  const openTitlebarContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    void api.contextMenu
      .show(
        [
          ...(props.onCollaborate
            ? [{ id: "collaborate" as const, label: gt`Collaborate with Agent` }]
            : []),
          ...(props.onConnectCli
            ? [{ id: "connect-cli" as const, label: gt`Connect external CLI` }]
            : []),
          ...(props.onPopOut
            ? [{ id: "pop-out" as const, label: gt`Pop out to separate window` }]
            : []),
          {
            id: "maximize" as const,
            label: props.placement === "maximized" ? gt`Restore panel size` : gt`Fill desktop`,
          },
          { id: "minimize" as const, label: gt`Minimize window` },
          { id: "close" as const, label: gt`Close` },
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((action) => {
        if (action === "collaborate") props.onCollaborate?.();
        else if (action === "connect-cli") props.onConnectCli?.();
        else if (action === "pop-out") props.onPopOut?.();
        else if (action === "maximize") toggleMaximized();
        else if (action === "minimize") minimizeWindow();
        else if (action === "close") closeWindow();
      });
  };
  const requestFullscreen = props.onPopOut
    ? () => props.onPopOut?.({ fullscreen: true })
    : !window.desktopBridge && document.fullscreenEnabled
      ? () => void frame.current?.requestFullscreen().catch(() => undefined)
      : undefined;
  return (
    <DesktopMotionLayout
      target={frame}
      minimized={props.minimized}
      restoreFromDock={
        props.visible && props.focused && !props.inTab
          ? () => flyToDock(frame.current, props.dockTarget, "reverse")
          : undefined
      }
      placement={
        gesture.dragging
          ? "drag"
          : props.inTab
            ? "tab"
            : (props.placement ?? gesture.style?.left ?? "floating")
      }
    >
      <section
        ref={frame}
        role="dialog"
        aria-label={props.title}
        hidden={!props.visible}
        onPointerDownCapture={props.onFocus}
        onFocusCapture={props.onFocus}
        data-tile={props.placement === "maximized" ? undefined : (props.placement ?? undefined)}
        data-pac-window={props.inTab ? "tab" : floating ? "floating" : "attached"}
        data-focused={props.focused || undefined}
        data-window-dragging={gesture.dragging || undefined}
        data-tearing-off={gesture.tearingOff || undefined}
        data-space-window-id={props.dockTarget.window}
        className="absolute z-10 flex flex-col overflow-hidden"
        style={{
          zIndex: 10 + props.depth,
          // Clear the live offset during commit, after DesktopMotionLayout measures the drop.
          translate: gesture.dragging ? "0px" : undefined,
          willChange: gesture.dragging ? "translate" : undefined,
          ...(props.inTab
            ? { inset: 0 }
            : props.placement && !gesture.detached
              ? desktopSlotArea(props.placement, props.split)
              : (gesture.style ?? {
                  width: "min(1100px, 86%)",
                  height: "84%",
                  left: `clamp(0px, calc(50% - min(550px, 43%) + ${props.cascade * 22}px), max(14%, 100% - 1100px))`,
                  top: `clamp(0px, calc(5% + ${props.cascade * 26}px), 16%)`,
                })),
        }}
      >
        {phone && !props.inTab && !props.touchStatus?.ownsNavigation ? (
          <header data-pac-phone-window-bar="">
            <button
              type="button"
              data-pac-phone-circle=""
              onClick={minimizeWindow}
              aria-label={gt({ context: "PAC phone tab: the app desktop" })`Desktop`}
            >
              <ChevronLeftIcon aria-hidden size={23} />
            </button>
            <div className="min-w-0 flex-1 text-center">
              <h1 className="truncate text-base font-semibold">{props.title}</h1>
              {props.touchStatus && (
                <p className="truncate text-xs text-(--pac-touch-quiet)">
                  {props.touchStatus.label}
                  {props.touchStatus.readout.tone !== "online" &&
                    " · " +
                      (props.touchStatus.readout.tone === "connecting"
                        ? gt`Connecting…`
                        : gt`Offline`)}
                </p>
              )}
            </div>
            <ViewCapture />
            <Menu>
              <MenuTrigger
                render={<button type="button" data-pac-phone-circle="" aria-label={gt`More`} />}
              >
                <EllipsisIcon size={22} />
              </MenuTrigger>
              <MenuPopup align="end">
                {props.touchStatus?.readout.tone === "online" &&
                  props.touchStatus.readout.latencyMs !== null && (
                    <div className="px-3 py-2 text-sm text-(--pac-touch-quiet)">
                      {gt`Connected`} · {props.touchStatus.readout.latencyMs} ms
                    </div>
                  )}
                {props.onCollaborate && (
                  <MenuItem onClick={props.onCollaborate}>
                    <BotIcon />
                    {gt`Collaborate with Agent`}
                  </MenuItem>
                )}
                {props.onConnectCli && (
                  <MenuItem onClick={props.onConnectCli}>
                    <TerminalIcon />
                    {gt`Connect external CLI`}
                  </MenuItem>
                )}
                {props.onShare && (
                  <MenuItem onClick={() => props.onShare?.(frame.current)}>
                    <Share2Icon />
                    {gt`Share to Space`}
                  </MenuItem>
                )}
                <MenuItem onClick={closeWindow}>
                  <XIcon />
                  {gt`Close ${{ name: props.title }}`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </header>
        ) : null}
        <div
          hidden={props.inTab || phone}
          data-pac-window-titlebar=""
          className="flex h-11 shrink-0 cursor-move touch-none items-center select-none"
          onContextMenu={openTitlebarContextMenu}
          onDoubleClick={(event) => {
            const target = event.target as Element;
            if (
              event.currentTarget.contains(target) &&
              document.fullscreenElement !== frame.current &&
              !target.closest("[data-window-controls]")
            ) {
              toggleMaximized();
            }
          }}
          onPointerDown={(event) => {
            const target = event.target as Element;
            if (
              event.currentTarget.contains(target) &&
              !props.inTab &&
              document.fullscreenElement !== frame.current &&
              !target.closest("[data-window-controls]")
            ) {
              gesture.start(event, "move", !floating);
            }
          }}
          {...gesture.events}
        >
          <div className="min-w-11 flex-1 truncate text-pac-sm/4.5 font-semibold">
            {props.title}
          </div>
          <div
            ref={attachWindowControls}
            data-window-controls=""
            className="flex min-w-0 touch-pan-x items-center overflow-x-auto [scrollbar-width:none]"
          >
            <div data-pac-window-layout-actions="" className="flex shrink-0 items-center gap-0.5">
              {props.onCollaborate && (
                <WindowControl
                  label={gt`Collaborate with Agent (⌘J)`}
                  onClick={props.onCollaborate}
                >
                  <BotIcon size={15} />
                </WindowControl>
              )}
              {props.onConnectCli && (
                <WindowControl label={gt`Connect external CLI`} onClick={props.onConnectCli}>
                  <TerminalIcon size={15} />
                </WindowControl>
              )}
              {props.onShare && (
                <WindowControl
                  label={gt`Share to Space`}
                  onClick={() => props.onShare?.(frame.current)}
                >
                  <Share2Icon size={16} />
                </WindowControl>
              )}
              {props.onPopOut && (
                <WindowControl
                  label={gt`Pop out to separate window`}
                  onClick={() => props.onPopOut?.()}
                >
                  <ExternalLinkIcon size={15} />
                </WindowControl>
              )}
            </div>
            <div data-pac-window-traffic="" className="flex shrink-0 items-center">
              <WindowControl label={gt`Minimize window`} tone="minimize" onClick={minimizeWindow}>
                <MinusIcon size={14} />
              </WindowControl>
              <DesktopWindowLayoutMenu
                placement={props.placement}
                visibleCount={props.visibleCount}
                onPlace={props.onPlacement}
                onArrange={props.onArrange}
                onCenter={() => gesture.center(frame.current)}
                onFullscreen={requestFullscreen}
              />
              <span data-pac-window-fullscreen-exit="">
                <WindowControl
                  label={gt`Exit full screen`}
                  onClick={() => void document.exitFullscreen?.()}
                >
                  <Minimize2Icon size={14} />
                </WindowControl>
              </span>
              <WindowControl
                label={gt`Close ${{ name: props.title }}`}
                tone="close"
                onClick={closeWindow}
              >
                <XIcon size={14} />
              </WindowControl>
            </div>
          </div>
        </div>
        <div className="group/window-body relative flex min-h-0 flex-1 flex-col">
          {phone && !props.inTab ? (
            <PhoneWindowNavigation.Provider value={{ back: minimizeWindow, close: closeWindow }}>
              {props.children}
            </PhoneWindowNavigation.Provider>
          ) : (
            props.children
          )}
          {!props.focused && !props.directAppTouch && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 group-has-[iframe]/window-body:pointer-events-auto"
            />
          )}
          {gesture.tearingOff ? (
            <div
              role="status"
              data-pac-window-tearoff=""
              className="pointer-events-none absolute inset-x-0 top-3 z-40 flex justify-center px-3"
            >
              <span className="inline-flex items-center gap-1.5 rounded-full border border-pac-focus/40 bg-pac-card/95 px-3 py-1.5 text-xs font-medium text-pac-fg shadow-md backdrop-blur-md">
                <ExternalLinkIcon size={13} aria-hidden />
                {gt`Release to pop out to separate window`}
              </span>
            </div>
          ) : null}
        </div>
        {gesture.preview && props.visible
          ? createPortal(
              <div
                aria-hidden
                data-pac-window-snap-preview={gesture.preview.slot}
                className="pointer-events-none absolute z-60 p-1"
                style={desktopSlotArea(gesture.preview.slot, props.split)}
              >
                <div className="size-full rounded-2xl border-2 border-pac-focus bg-pac-focus/8" />
              </div>,
              gesture.preview.area,
            )
          : null}
        {floating &&
          !phone &&
          (Object.keys(resizeHandles) as Array<keyof typeof resizeHandles>).map((edge) => (
            <div
              key={edge}
              aria-hidden="true"
              data-window-resize={edge}
              className={`absolute z-10 touch-none select-none ${resizeHandles[edge]}`}
              onPointerDown={(event) => gesture.start(event, edge)}
              {...gesture.events}
            />
          ))}
      </section>
    </DesktopMotionLayout>
  );
}

function WindowControl(props: {
  label: string;
  onClick: () => void;
  tone?: "close" | "minimize";
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            data-pac-window-action={props.tone}
            data-pac-window-control=""
            className={windowControlClass}
            onClick={props.onClick}
          >
            {props.children}
          </button>
        }
      />
      <TooltipPopup side="bottom">{props.label}</TooltipPopup>
    </Tooltip>
  );
}
