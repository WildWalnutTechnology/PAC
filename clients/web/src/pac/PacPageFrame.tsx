import { SYSTEM, type PacSystemInfo } from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PanelLeftOpenIcon } from "lucide-react";
import { createContext, type CSSProperties, type ReactNode, use, useState } from "react";

import { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
import { THREAD_MAIN_CONTENT_MIN_WIDTH } from "~/components/threadSidebarWidth";
import { Button } from "~/components/ui/button";
import { Sidebar, useSidebar } from "~/components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "~/hooks/useLocalStorage";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { useResizeDrag } from "~/hooks/useResizeDrag";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { PAC_NAVIGATION_REUSE_MS, pacCacheKey, usePacBusy, usePacCached } from "./cache/pacCache";
import { PacLinkContext, PacLinkNote, PacLoader, PacSyncBar } from "./cache/PacLoading";
import { PacSidebarToolbar } from "./shell/PacSidebarToolbar";
import { PhonePageBackBar } from "./shell/PhoneNavigation";
import { usePacComputer, usePacResource } from "./usePacApi";
import "./pacMotion.css";

/**
 * The area beside the icon rail on a PAC page: the page's own column (optional), then its
 * content filling the rest. The rail itself stays in the shell. While the computer is read or
 * connected to, a light runs along the top edge; what the page already has stays on screen.
 */
const PacRightPanelHostContext = createContext<HTMLElement | null>(null);

/**
 * Where content deep inside a PAC page (a settings row, say) portals a `PacRightPanel` so it docks
 * on the page's right edge like the Bots / Files detail panels. Null outside a `PacPageFrame`.
 */
export function usePacRightPanelHost(): HTMLElement | null {
  return use(PacRightPanelHostContext);
}

export function PacPageFrame(props: {
  readonly column?: ReactNode;
  readonly nativeCaption?: "always" | "wide";
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { computer } = usePacComputer();
  const [rightHost, setRightHost] = useState<HTMLElement | null>(null);
  const busy = usePacBusy();
  const status = computer?.status ?? "online";
  // What the computer last said about itself is what every page under the gate was saved with.
  const saved = usePacCached<PacSystemInfo>(
    computer === null || status === "online"
      ? null
      : pacCacheKey(computer.environmentId, SYSTEM_READ),
  );
  return (
    <div
      data-pac-page=""
      className={cn("flex h-dvh min-w-0 flex-1 bg-background text-foreground", props.className)}
    >
      {props.column}
      <div data-pac-page-content="" className="relative flex min-w-0 flex-1 flex-col">
        {props.nativeCaption && (
          <div
            aria-hidden
            className={cn(
              "pac-native-caption-space",
              props.nativeCaption === "wide" && "pac-native-caption-wide",
            )}
          />
        )}
        <PhonePageBackBar />
        <PacSyncBar active={busy || status === "connecting"} />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
          <PacRightPanelHostContext value={rightHost}>{props.children}</PacRightPanelHostContext>
        </main>
        {computer !== null && status !== "online" ? (
          <PacLinkNote status={status} computerLabel={computer.label} savedAt={saved?.at ?? null} />
        ) : null}
      </div>
      <div ref={setRightHost} data-pac-right-panel-host="" className="contents" />
    </div>
  );
}

/** The cache's name for `GET /pac/system` without a query. */
const SYSTEM_READ = `GET ${SYSTEM.info}|{}`;

/** Narrowest a page column can be dragged to. */
export const PAC_PAGE_COLUMN_MIN_WIDTH = 220;
/** The icon rail beside every page column (same as the shell's rail). */
const RAIL_WIDTH = 64;

function readColumnWidth(storageKey: string | undefined, fallback: number): number {
  if (storageKey === undefined) return fallback;
  try {
    return getLocalStorageItem(storageKey, Schema.Finite) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Widest the column may get while the page content keeps its minimum width. */
function maxColumnWidth(minWidth: number): number {
  return Math.max(minWidth, window.innerWidth - RAIL_WIDTH - THREAD_MAIN_CONTENT_MIN_WIDTH);
}

function PacPageColumnToolbar(props: {
  readonly title: ReactNode;
  readonly label: string;
  readonly onSearch?: (() => void) | undefined;
}) {
  const { toggleSidebar } = useSidebar();
  return (
    <div className="pac-sidebar-gutter shrink-0">
      <PacSidebarToolbar
        title={props.title}
        onSearch={props.onSearch}
        searchLabel={props.label}
        onToggleSidebar={toggleSidebar}
      />
    </div>
  );
}

function nearestSnap(value: number, snaps: readonly number[]): number {
  let best = snaps[0]!;
  let bestDist = Math.abs(value - best);
  for (const snap of snaps) {
    const dist = Math.abs(value - snap);
    if (dist < bestDist) {
      best = snap;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * The design's left column (280px, sidebar colours); a page passes its own width when it differs.
 * With `resizeKey` the right edge can be dragged like the workspace sidebar's, the width is kept
 * under that key, and a double click on the edge restores the default.
 */
export function PacPageColumn(props: {
  readonly className?: string;
  readonly title: ReactNode;
  readonly width?: number;
  readonly minWidth?: number;
  readonly snapWidths?: readonly number[];
  readonly onWidthChange?: (width: number) => void;
  readonly resizeKey?: string;
  readonly toolbarSearch?: { readonly label: string; readonly onSearch?: (() => void) | undefined };
  readonly mobileFinalFocus?: (() => HTMLElement | true) | undefined;
  readonly actions?: ReactNode;
  readonly railActions?: (expand: () => void) => ReactNode;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const snaps = props.snapWidths?.length ? props.snapWidths : undefined;
  const minWidth = snaps ? snaps[0]! : (props.minWidth ?? PAC_PAGE_COLUMN_MIN_WIDTH);
  const defaultWidth = Math.max(props.width ?? 280, minWidth);
  const [width, setWidth] = useState(() => {
    const initial = readColumnWidth(props.resizeKey, defaultWidth);
    return snaps ? nearestSnap(initial, snaps) : initial;
  });
  const resize = useResizeDrag<HTMLButtonElement>((event) => {
    const column = event.currentTarget.closest<HTMLElement>("[data-pac-page-column]");
    if (props.resizeKey === undefined || column === null) return null;
    const storageKey = props.resizeKey;
    const offcanvas = column.closest<HTMLElement>("[data-pac-collapsible-column]");
    const widthTarget = offcanvas ?? column;
    const widthProperty = offcanvas ? "--pac-column-drag-width" : "width";
    const transitionTargets = offcanvas
      ? offcanvas.querySelectorAll<HTMLElement>(
          '[data-slot="sidebar-gap"], [data-slot="sidebar-container"]',
        )
      : [column];
    const maxW = snaps
      ? Math.min(snaps[snaps.length - 1]!, maxColumnWidth(minWidth))
      : maxColumnWidth(minWidth);
    const bounds = { min: minWidth, max: Math.max(minWidth, maxW) };
    transitionTargets.forEach((target) => target.style.setProperty("transition-duration", "0ms"));
    return {
      width: column.getBoundingClientRect().width,
      edge: "right",
      bounds,
      resize(next) {
        // Pure CSS-var width update during drag: 0 mid-drag React re-renders so the sidebar frame never jitters.
        widthTarget.style.setProperty(widthProperty, `${next}px`);
        return next;
      },
      finish(final) {
        const settled = snaps ? nearestSnap(final, snaps) : final;
        transitionTargets.forEach((target) => {
          target.style.removeProperty("transition-duration");
          target.style.setProperty("transition-timing-function", "cubic-bezier(0.22, 1, 0.36, 1)");
        });
        widthTarget.style.removeProperty(widthProperty);
        setWidth(settled);
        props.onWidthChange?.(settled);
        try {
          setLocalStorageItem(storageKey, settled, Schema.Finite);
        } catch (error) {
          console.error("Could not persist page column width.", error);
        }
      },
      cleanup() {
        widthTarget.style.removeProperty(widthProperty);
        transitionTargets.forEach((target) => target.style.removeProperty("transition-duration"));
      },
    };
  });
  // Kept once: a new ref callback would run the old one's cleanup and end a live drag.
  const [handleRef] = useState(() => resize.ref);
  const resetWidth = () => {
    if (props.resizeKey === undefined) return;
    try {
      removeLocalStorageItem(props.resizeKey);
    } catch (error) {
      console.error("Could not clear page column width.", error);
    }
    setWidth(defaultWidth);
    props.onWidthChange?.(defaultWidth);
  };
  const shownWidth =
    props.resizeKey === undefined
      ? defaultWidth
      : snaps
        ? nearestSnap(
            Math.max(
              minWidth,
              Math.min(width, typeof window === "undefined" ? width : maxColumnWidth(minWidth)),
            ),
            snaps,
          )
        : Math.max(
            minWidth,
            Math.min(width, typeof window === "undefined" ? width : maxColumnWidth(minWidth)),
          );
  const isRail = shownWidth <= 100;
  const column = (
    <aside
      data-pac-page-column=""
      data-pac-sidebar-surface={props.toolbarSearch ? "" : undefined}
      className={cn(
        "relative flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground",
        !props.toolbarSearch && "h-dvh shrink-0 border-r border-sidebar-foreground/6",
        props.className,
      )}
      style={props.toolbarSearch ? undefined : { width: shownWidth }}
    >
      {props.toolbarSearch ? (
        isRail ? (
          <div className="flex shrink-0 flex-col items-center gap-1.5 border-b border-sidebar-border px-2 pb-2.5">
            <div className="pac-sidebar-titlebar flex w-full items-center justify-center">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm-pill"
                      variant="ghost-muted"
                      aria-label={gt`Expand sidebar`}
                      onClick={resetWidth}
                    >
                      <PanelLeftOpenIcon className="size-4" aria-hidden />
                    </Button>
                  }
                />
                <TooltipPopup side="right">{gt`Expand sidebar`}</TooltipPopup>
              </Tooltip>
            </div>
            {props.railActions ? props.railActions(resetWidth) : null}
          </div>
        ) : (
          <>
            <PacPageColumnToolbar title={props.title} {...props.toolbarSearch} />
            {props.actions && (
              <div className="pac-sidebar-gutter flex shrink-0 justify-end">{props.actions}</div>
            )}
          </>
        )
      ) : (
        <header className="pac-sidebar-titlebar flex shrink-0 items-center justify-between px-5">
          <h1 className="text-base font-semibold">{props.title}</h1>
          {props.actions}
        </header>
      )}
      <div
        className={cn("min-h-0 flex-1 overflow-y-auto", isRail ? "px-1.5" : "pac-sidebar-gutter")}
      >
        {props.children}
      </div>
      {props.resizeKey === undefined ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                tabIndex={-1}
                aria-label={gt`Resize Sidebar`}
                data-pac-column-resize=""
                className={cn(
                  "absolute inset-y-0 -right-2 z-20 w-4 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] hover:after:bg-sidebar-border",
                  props.toolbarSearch && "hidden md:block",
                )}
                ref={handleRef}
                onPointerDown={resize.onPointerDown}
                onPointerMove={resize.onPointerMove}
                onPointerUp={resize.onPointerUp}
                onPointerCancel={resize.onPointerCancel}
                onLostPointerCapture={resize.onLostPointerCapture}
                onDoubleClick={resetWidth}
              />
            }
          />
          <TooltipPopup side="right">{gt`Drag to resize sidebar`}</TooltipPopup>
        </Tooltip>
      )}
    </aside>
  );
  if (!props.toolbarSearch) return column;
  return (
    <div
      data-pac-collapsible-column=""
      className="relative z-10 h-dvh shrink-0 [clip-path:inset(0)] [contain:layout] [&_[data-slot=sidebar-container]]:border-sidebar-foreground/6"
      style={
        { "--sidebar-width": `var(--pac-column-drag-width, ${shownWidth}px)` } as CSSProperties
      }
    >
      <Sidebar
        aria-label={typeof props.title === "string" ? props.title : undefined}
        mobileFinalFocus={props.mobileFinalFocus}
      >
        {column}
      </Sidebar>
    </div>
  );
}

/** Narrowest a PAC right-hand detail panel can be dragged to. */
export const PAC_RIGHT_PANEL_MIN_WIDTH = 240;

function resolveRightPanelMaxWidth(
  minWidth: number,
  rowWidth: number | undefined,
  contentMinWidth = THREAD_MAIN_CONTENT_MIN_WIDTH,
): number {
  const available =
    rowWidth !== undefined && rowWidth > 0
      ? Math.floor(rowWidth) - contentMinWidth
      : window.innerWidth - RAIL_WIDTH - PAC_PAGE_COLUMN_MIN_WIDTH - contentMinWidth;
  return Math.max(minWidth, available);
}

/**
 * Resizable right-hand detail sidebar for PAC pages (Bots, Files). Its left edge drags like the
 * workspace sidebars, width persists under `resizeKey`, and a double click restores `defaultWidth`.
 */
export function PacRightPanel(props: {
  readonly ariaLabel: string;
  readonly defaultWidth: number;
  readonly minWidth?: number;
  readonly contentMinWidth?: number;
  /** A responsive host already observing this row can share its measurement. */
  readonly rowWidth?: number;
  readonly resizeKey: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const minWidth = props.minWidth ?? PAC_RIGHT_PANEL_MIN_WIDTH;
  const [measuredMax, setMaxWidth] = useState(() =>
    typeof window === "undefined"
      ? Math.max(minWidth, props.defaultWidth)
      : resolveRightPanelMaxWidth(minWidth, undefined, props.contentMinWidth),
  );
  const maxWidth =
    props.rowWidth === undefined
      ? measuredMax
      : resolveRightPanelMaxWidth(minWidth, props.rowWidth, props.contentMinWidth);
  const { width, setWidth, resetWidth, handlers } = useResizableWidth({
    storageKey: props.resizeKey,
    defaultWidth: props.defaultWidth,
    minWidth,
    maxWidth,
    edge: "left",
  });
  const attachPanel = (host: HTMLElement | null) => {
    let row = host?.parentElement;
    // A panel portaled into the page's host sits in a `display: contents` box; measure its row.
    if (row && getComputedStyle(row).display === "contents") row = row.parentElement;
    if (!row) return;
    const measure = () => {
      setMaxWidth(resolveRightPanelMaxWidth(minWidth, row.clientWidth, props.contentMinWidth));
    };
    measure();
    return observeResize(row, measure);
  };
  return (
    <aside
      ref={props.rowWidth === undefined ? attachPanel : undefined}
      aria-label={props.ariaLabel}
      data-pac-right-panel=""
      className={cn(
        "relative flex min-h-0 shrink-0 flex-col border-l border-border bg-background",
        props.className,
      )}
      style={
        {
          [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
          width: `var(${RESIZABLE_WIDTH_PROPERTY})`,
        } as CSSProperties
      }
    >
      <RightPanelResizeHandle
        handlers={handlers}
        label={gt`Resize Sidebar`}
        tooltip={gt`Drag to resize sidebar`}
        onDoubleClick={resetWidth}
        tabIndex={0}
        aria-valuenow={width}
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          setWidth(width + (event.key === "ArrowLeft" ? 16 : -16));
        }}
        className="z-20"
        data-pac-right-panel-resize=""
      />
      {props.children}
    </aside>
  );
}

/** Centered state inside a page's content area. */
export function PacPageMessage(props: {
  readonly title?: ReactNode;
  readonly detail?: ReactNode;
  readonly busy?: boolean;
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center",
        props.className,
      )}
    >
      {props.busy ? <PacLoader /> : null}
      {props.title ? <p className="text-sm font-medium">{props.title}</p> : null}
      {props.detail ? (
        <p className="max-w-sm text-sm text-muted-foreground">{props.detail}</p>
      ) : null}
      {props.action}
    </div>
  );
}

/**
 * `/pac/system` of the current computer, with the states every page shares: no computer, not
 * connected, loading, failed. `children` renders once the computer answered, or at once from what
 * it answered last time: the page then shows its saved content while the connection comes up.
 */
export function PacComputerGate(props: {
  readonly children: (system: PacSystemInfo) => ReactNode;
  /** The page's own outline, shown while a connected computer has not answered yet. */
  readonly placeholder?: ReactNode;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const system = usePacResource<PacSystemInfo>(SYSTEM.info, { reuseMs: PAC_NAVIGATION_REUSE_MS });
  if (computer === null) {
    return (
      <PacPageMessage
        title={gt`No computer yet`}
        detail={gt`Computers you add to your account show up here.`}
      />
    );
  }
  if (system.data) {
    return <PacLinkContext value={computer.status}>{props.children(system.data)}</PacLinkContext>;
  }
  if (system.error) {
    return (
      <PacPageMessage
        title={gt`${{ name: computer.label }} did not answer`}
        detail={system.error.message}
        action={
          <Button variant="outline" size="compact" className="mt-2" onClick={system.reload}>
            <T>Try again</T>
          </Button>
        }
      />
    );
  }
  if (computer.status === "offline") {
    return (
      <PacPageMessage
        title={gt`${{ name: computer.label }} is offline`}
        detail={gt`Connect to it from the workspace to see this page.`}
      />
    );
  }
  if (computer.status === "connecting") {
    return <PacPageMessage busy title={gt`Connecting to ${{ name: computer.label }}…`} />;
  }
  return props.placeholder ?? <PacPageMessage busy title={gt`Loading…`} />;
}

/** One line naming the computer a page shows: its host name and system. */
export function PacComputerLine(props: { readonly system: PacSystemInfo }) {
  return (
    <p className="text-sm text-muted-foreground">
      <span className="font-medium text-foreground">{props.system.hostname}</span>
      {" · "}
      {props.system.os.name}
    </p>
  );
}
