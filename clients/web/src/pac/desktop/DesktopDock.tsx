import { appWindowTitle } from "../appNames";
import type { PacOpenAppWindow } from "@t3tools/pac-bridge";
import type { InstalledApp, PacActivityItem } from "@t3tools/pac-contracts";
import type { ReactNode } from "react";
import { useGT } from "gt-react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { behindWindow } from "../activity/activity.logic";
import type { AppView } from "./appWindows";
import { canPopOutDesktopApp, findPoppedOutAppWindow } from "./appWindows.logic";
import { entryKindOf, PAC_APP_IDS, type DesktopTab } from "./desktop.logic";
import { DockAppIcon, useEntryTitle } from "./glyphs";

import { desktopWindowIdentity } from "./desktopStore";

import { ensureLocalApi } from "~/localApi";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { dockItems, useDockPins } from "./dockPins";
import { useOrderedDrag } from "../useOrderedDrag";
import type { FileEntry } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { dropTarget, useDragStore } from "../files/dragMove";
import "./desktopMotion.css";

export function DesktopDock(props: {
  windows: readonly DesktopTab[];
  computerKey: string;
  spaceId?: string | undefined;
  visibleWindows: readonly string[];
  poppedOutWindows?: readonly PacOpenAppWindow[] | undefined;
  apps?: readonly InstalledApp[] | undefined;
  /** What runs on the computer, also without a window. */
  items?: readonly PacActivityItem[] | undefined;
  rail?: boolean;
  children?: ReactNode;
  active?: string | undefined;
  onLaunch?: (appId: string, title: string, target?: string) => void;
  onSelect?: (windowId: string) => void;
  /** macOS Trash at the end of the Dock: opens the trash and takes dropped files. */
  trash?: {
    readonly api: PacApi | null;
    readonly onOpen: () => void;
    readonly onEmpty: (() => void) | undefined;
    readonly onDropFiles: ((entries: ReadonlyArray<FileEntry>) => void) | undefined;
  };
  onPopOut?:
    | ((appId: string, title: string, target?: string, windowId?: string) => void)
    | undefined;
  onFocusPopOut?: ((appId: string, title: string, target?: string) => void) | undefined;
  onDockBack?: ((appId: string, target?: string) => void) | undefined;
  /** Closes the window and ends what runs behind it. */
  onClose?: ((view: AppView, title: string) => void) | undefined;
}) {
  const gt = useGT();
  const titleOf = useEntryTitle();
  const { pins, add, remove, move, storageKey } = useDockPins(props.computerKey, props.spaceId);
  const { bind: drag } = useOrderedDrag(!props.rail);
  const { items, visiblePins } = dockItems(
    pins,
    props.windows,
    props.apps,
    props.computerKey,
    props.poppedOutWindows,
  );
  return (
    <nav
      aria-label={gt`Dock`}
      data-pac-dock-computer={props.computerKey}
      data-pac-dock={props.rail ? "rail" : "desktop"}
      className={
        props.rail
          ? "flex w-full flex-col items-center gap-1 [&>[data-running]+button:not([data-group-start])]:mt-1"
          : "relative z-30 mx-auto mt-2 mb-3 flex w-fit max-w-[calc(100%-1rem)] shrink-0 items-center gap-1 overflow-x-auto rounded-2xl border border-input bg-popover p-1.5 shadow-lg dark:shadow-none"
      }
    >
      {items.map(({ entry, window }, index) => {
        const { appId } = entry;
        const id = desktopWindowIdentity(entry);
        const fixed = index < visiblePins.length;
        const kind = entryKindOf(appId);
        const target = window?.target ?? entry.target;
        const poppedOut = props.poppedOutWindows
          ? findPoppedOutAppWindow(
              props.poppedOutWindows,
              props.computerKey,
              appId,
              target,
              props.apps,
            )
          : undefined;
        const label = target
          ? (poppedOut?.title ?? window?.title ?? entry.title)
          : titleOf(kind, poppedOut?.title ?? window?.title ?? entry.title);
        const title = target ? label : appWindowTitle(appId, label);
        const active = !poppedOut && window !== undefined && props.active === window.id;
        const minimized =
          !poppedOut &&
          window !== undefined &&
          !props.visibleWindows.includes(desktopWindowIdentity(window));
        const behind = behindWindow({ appId, target });
        const running =
          window !== undefined ||
          poppedOut !== undefined ||
          (behind !== undefined && props.items?.some(behind) === true);
        const canPopOut =
          !poppedOut && props.onPopOut !== undefined && canPopOutDesktopApp(appId, props.apps);
        return (
          <Tooltip key={fixed ? id : (window?.id ?? `popout:${id}`)}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Show ${{ name: title }}`}
                  {...drag(
                    storageKey,
                    id,
                    (source, after) => {
                      const item = items.find(
                        ({ entry }) => desktopWindowIdentity(entry) === source,
                      );
                      if (item) move(item.entry, id, after);
                    },
                    fixed,
                  )}
                  onKeyDown={openContextMenuFromKeyboard}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    void ensureLocalApi()
                      .contextMenu.show(
                        [
                          ...(poppedOut && props.onFocusPopOut
                            ? [{ id: "focus-popout" as const, label: gt`Show separate window` }]
                            : []),
                          ...(poppedOut && props.onDockBack
                            ? [{ id: "dock-back" as const, label: gt`Return to main window` }]
                            : []),
                          ...(canPopOut
                            ? [{ id: "pop-out" as const, label: gt`Pop out to separate window` }]
                            : []),
                          { id: "pin" as const, label: fixed ? gt`Unpin` : gt`Pin` },
                          ...(fixed && index > 0
                            ? [
                                {
                                  id: "earlier" as const,
                                  label: props.rail ? gt`Move up` : gt`Move left`,
                                },
                              ]
                            : []),
                          ...(fixed && index + 1 < visiblePins.length
                            ? [
                                {
                                  id: "later" as const,
                                  label: props.rail ? gt`Move down` : gt`Move right`,
                                },
                              ]
                            : []),
                          ...(running && props.onClose
                            ? [{ id: "close" as const, label: gt`Close` }]
                            : []),
                        ],
                        { x: event.clientX, y: event.clientY },
                        contextMenuSourceOf(event),
                      )
                      .then((action) => {
                        if (action === "focus-popout" && poppedOut) {
                          props.onFocusPopOut?.(appId, title, poppedOut.target ?? target);
                        } else if (action === "dock-back" && poppedOut) {
                          props.onDockBack?.(appId, poppedOut.target ?? target);
                        } else if (action === "pop-out") {
                          props.onPopOut?.(appId, title, target, window?.id);
                        } else if (action === "close") {
                          props.onClose?.(
                            { appId, target: poppedOut?.target ?? target, windowId: window?.id },
                            title,
                          );
                        } else if (action === "pin") {
                          if (fixed) remove(id);
                          else add(entry);
                        }
                        const neighbor =
                          action === "earlier"
                            ? visiblePins[index - 1]
                            : action === "later"
                              ? visiblePins[index + 1]
                              : undefined;
                        if (neighbor)
                          move(entry, desktopWindowIdentity(neighbor), action === "later");
                      });
                  }}
                  aria-current={active || undefined}
                  data-pac-dock-window={window?.id}
                  data-pac-minimized={minimized || undefined}
                  data-pac-popped-out={poppedOut ? "" : undefined}
                  data-group-start={
                    (visiblePins.length > 0 && index === visiblePins.length) || undefined
                  }
                  data-running={running ? "" : undefined}
                  className={cn(
                    "relative grid size-10 shrink-0 place-items-center rounded-lg text-pac-fg hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:size-11",
                    props.rail
                      ? "data-[drop-edge=before]:border-t-2 data-[drop-edge=after]:border-b-2"
                      : "data-[drop-edge=before]:border-l-2 data-[drop-edge=after]:border-r-2",
                    "cursor-grab border-pac-focus active:cursor-grabbing",
                    active && "bg-foreground/10",
                    props.rail && "size-11 rounded-lg",
                    visiblePins.length > 0 &&
                      index === visiblePins.length &&
                      (props.rail ? "mt-2" : "ms-2"),
                  )}
                  onClick={() => {
                    if (appId === PAC_APP_IDS.browser && !target && props.onLaunch) {
                      props.onLaunch(appId, title);
                      return;
                    }
                    if (poppedOut && props.onFocusPopOut) {
                      props.onFocusPopOut(appId, title, poppedOut.target ?? target);
                      return;
                    }
                    if (window) props.onSelect?.(window.id);
                    else props.onLaunch?.(appId, title, entry.target);
                  }}
                />
              }
            >
              <span data-pac-dock-tile="" className="relative grid place-items-center">
                <DockAppIcon appId={appId} apps={props.apps} size={28} />
                {minimized && (
                  <svg
                    aria-hidden="true"
                    data-pac-dock-stroke=""
                    className="pointer-events-none absolute inset-0 size-full overflow-visible"
                  >
                    <rect width="100%" height="100%" fill="none" />
                  </svg>
                )}
              </span>
              {running && (
                <span aria-hidden className="absolute bottom-0.5 size-1 rounded-full bg-current" />
              )}
            </TooltipTrigger>
            <TooltipPopup side={props.rail ? "right" : "top"}>{title}</TooltipPopup>
          </Tooltip>
        );
      })}
      {props.children}
      {props.trash ? <DockTrash rail={props.rail === true} {...props.trash} /> : null}
    </nav>
  );
}

function DockTrash(props: {
  readonly rail: boolean;
  readonly api: PacApi | null;
  readonly onOpen: () => void;
  readonly onEmpty: (() => void) | undefined;
  readonly onDropFiles: ((entries: ReadonlyArray<FileEntry>) => void) | undefined;
}) {
  const gt = useGT();
  const key = "dock:trash";
  const over = useDragStore((state) => state.over === key);
  const drop = dropTarget(
    props.api,
    key,
    () => props.onDropFiles !== undefined,
    (entries) => props.onDropFiles?.(entries),
  );
  const label = gt({ context: "macOS Trash in the Dock" })`Trash`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-pac-dock-trash=""
            {...drop}
            onKeyDown={openContextMenuFromKeyboard}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void ensureLocalApi()
                .contextMenu.show(
                  [
                    { id: "open", label: gt({ context: "verb, opens the Trash" })`Open` },
                    ...(props.onEmpty ? [{ id: "empty", label: gt`Empty Trash…` }] : []),
                  ],
                  { x: event.clientX, y: event.clientY },
                  contextMenuSourceOf(event),
                )
                .then((action) => {
                  if (action === "open") props.onOpen();
                  if (action === "empty") props.onEmpty?.();
                });
            }}
            onClick={props.onOpen}
            data-pac-trash-drop-target={over || undefined}
            className={cn(
              "relative grid size-10 shrink-0 place-items-center rounded-lg text-pac-fg hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:size-11",
              "data-[pac-trash-drop-target]:bg-foreground/12",
              props.rail ? "size-11" : "ms-2",
            )}
          />
        }
      >
        <DockAppIcon appId="pac.trash" apps={undefined} size={28} />
      </TooltipTrigger>
      <TooltipPopup side={props.rail ? "right" : "top"}>{label}</TooltipPopup>
    </Tooltip>
  );
}
