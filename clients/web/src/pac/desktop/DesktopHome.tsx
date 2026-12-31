import { PAC_COMPACT_QUERY } from "../shell/pacPhone";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_COMPUTER_DESKTOP_ID,
  DESKTOP,
  SYSTEM,
  type DesktopAgenda,
  type DesktopWeather,
  type PacSystemInfo,
} from "@t3tools/pac-contracts";
import { Cpu, Gauge, HardDrive, MemoryStick, Monitor } from "lucide-react";
import { useGT, useLocale } from "gt-react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createStore } from "zustand";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { formatBytes } from "~/lib/formatBytes";
import { observeResize } from "~/lib/observeResize";
import { cn, isMacPlatform } from "~/lib/utils";
import { environmentPresentations } from "~/state/presentation";
import { useAtomValue } from "@effect/atom-react";

import { useActivity } from "../activity/activityFeed";
import type { PacApi } from "../api";
import { RenameInput } from "../files/RenameInput";
import {
  isManualIconOrder,
  type DesktopAppearance,
  type DesktopGridCell,
  type DesktopPosition,
  type DesktopSortCriterion,
  type IconSize,
} from "./appearance.logic";
import { updateAppearance } from "./appearanceStore";
import { DesktopHomeSearch, useWidgetLabels, widgetTitle } from "./DesktopHomeControls";
import { CareWidget } from "./CareWidget";
import { ConversationWorkWidget, DesktopBotsWidget } from "./DesktopActivityWidgets";
import { DesktopLayoutItem } from "./DesktopLayoutItem";
import { useDesktopWallpaperTone } from "./DesktopWallpaper";
import type { DesktopContextSubject } from "./DesktopMenus";
import {
  arrowDirections,
  widgetFootprint,
  computeDesktopCellMetrics,
  desktopPosition,
  findSpatialGridNeighbor,
  idleDesktopDrag,
  layoutOrthogonalDesktop,
  rectOverlaps,
  type DesktopDragPreview,
  type Direction,
  type ReservedZone,
} from "./desktopGrid";
import type { DesktopWidgetSnapshot } from "./desktopPreview";
import { DesktopWidgetsActive, useDesktopMinute, useDesktopWidget } from "./useDesktopWidget";
import { useLiveSystemInfo } from "./useLiveSystemInfo";
import {
  clockParts,
  compareDesktopEntries,
  PAC_APP_IDS,
  homeShortcuts,
  middleEllipsisName,
  systemMeters,
  type DesktopEntry,
} from "./desktop.logic";
import { useDesktopTheme } from "./useDesktopTheme";
import { DesktopGlyph, useEntryTitle } from "./glyphs";
import { useDesktopMarquee } from "./useDesktopMarquee";
import { agendaRows, usageSummary, weatherKind } from "./widgets.logic";

import {
  WEATHER_REFRESH_MS,
  AGENDA_REFRESH_MS,
  useWeatherWord,
  WeatherGlyph,
} from "./WidgetWeather";

const ICON_LAYOUT: Record<IconSize, { tile: string; glyph: number; artwork: number }> = {
  small: {
    tile: "size-11 rounded-lg",
    glyph: 18,
    artwork: 44,
  },
  medium: {
    tile: "size-15 rounded-pac-card",
    glyph: 22,
    artwork: 60,
  },
  large: {
    tile: "size-17 rounded-2xl",
    glyph: 28,
    artwork: 68,
  },
};

const GLASS_SURFACE = "pac-desktop-widget pac-desktop-widget-glass";

const surfaceClass = (style: DesktopAppearance["widgetStyle3D"]) =>
  style === "glass" ? GLASS_SURFACE : "pac-desktop-widget";

export interface DesktopBoardSnapshot {
  readonly metrics: ReturnType<typeof computeDesktopCellMetrics>;
  readonly cells: Readonly<Record<string, DesktopGridCell>>;
  readonly reservedZones: ReadonlyArray<ReservedZone>;
  readonly itemPositions: ReadonlyArray<{
    readonly id: string;
    readonly left: number;
    readonly top: number;
  }>;
  readonly entries: ReadonlyArray<DesktopEntry>;
}

function layoutHomeBoard(
  size: { width: number; height: number },
  appearance: DesktopAppearance,
  displayItems: readonly DesktopEntry[],
  widgetIds: string[],
  compactness: number,
  rowCompactness: number,
  placement: "auto" | "saved" | "visible",
  boardHeight: number,
) {
  const metrics = computeDesktopCellMetrics({
    boardWidth: size.width,
    boardHeight,
    compactness,
    rowCompactness,
    iconSize: appearance.iconSize,
    gridStep: appearance.gridStep,
    labelPosition: appearance.labelPosition,
    maxColumns: compactness < 1 ? 8 : Infinity,
  });

  const widgetSlots = Object.fromEntries(
    widgetIds.map((id) => {
      const footprint = widgetFootprint(metrics, id);
      return [id, footprint] as const;
    }),
  );
  const widgetWidth = (id: string) =>
    metrics.itemWidth + (widgetSlots[id]!.columns - 1) * metrics.pitchX;
  const widgetHeight = (id: string) =>
    metrics.itemHeight + (widgetSlots[id]!.rows - 1) * metrics.pitchY;
  // Widgets sit under the first full row of icons; the remaining icons wrap beside and below them.
  const split = isManualIconOrder(appearance.iconOrder)
    ? Math.min(metrics.cols, displayItems.length)
    : displayItems.length;
  const appIds = displayItems.map((entry) => entry.id);
  const roomX = Math.max(1, metrics.boardWidth - metrics.itemWidth);
  const roomY = Math.max(1, size.height - metrics.itemHeight);
  const scrolling = boardHeight > size.height;
  // Newly installed apps and widgets must leave room for icons placed off the grid.
  const freeIcons = new Map<string, ReservedZone>();
  const freeZones: ReservedZone[] = [];
  if (placement === "saved" && appearance.iconOrder === "none") {
    for (const id of appIds) {
      const pos = appearance.positions["icon:" + id];
      if (!pos) continue;
      const left = Math.round(pos.x * roomX);
      // Older layouts stored viewport ratios and collapsed every offscreen row onto y=1.
      // Repack those icons and any conflicts after a resize without overwriting the layout.
      if (scrolling && pos.row === undefined && pos.y === 1) continue;
      const top =
        scrolling && pos.row !== undefined
          ? Math.round(metrics.inset + pos.row * metrics.pitchY)
          : Math.round(pos.y * roomY);
      if (top > boardHeight + metrics.pitchY) continue;
      if (
        freeZones.some((box) => rectOverlaps(left, top, metrics.itemWidth, metrics.itemHeight, box))
      )
        continue;
      const zone = {
        left,
        top,
        right: left + metrics.itemWidth,
        bottom: top + metrics.itemHeight,
      };
      freeIcons.set(id, zone);
      freeZones.push(zone);
    }
  }
  const itemIds = [...appIds.slice(0, split), ...widgetIds, ...appIds.slice(split)];
  const gridLayout = layoutOrthogonalDesktop({
    itemIds: freeIcons.size ? itemIds.filter((id) => !freeIcons.has(id)) : itemIds,
    reservedZones: freeZones,
    widgetStartRow: Math.ceil(split / metrics.cols),
    metrics,
    savedCells: placement === "auto" ? {} : appearance.gridPositions,
    fitVisibleRows: placement === "visible",
    useSavedCells: appearance.iconOrder === "snap",
    footprints: widgetSlots,
  });
  const reservedZones = widgetIds.map((id) => {
    const { left, top } = gridLayout.pixels[id]!;
    return { left, top, right: left + widgetWidth(id), bottom: top + widgetHeight(id) };
  });

  const itemCoords = displayItems.map(({ id }) => {
    const { left, top } = freeIcons.get(id) ?? gridLayout.pixels[id]!;
    return { id, layoutKey: "icon:" + id, left, top };
  });

  const artwork = ICON_LAYOUT[appearance.iconSize].artwork;
  const captionHeight = appearance.showLabels ? 24 : 0;
  const visualBottom = Math.max(
    ...itemCoords.map(
      ({ top }) => top + 4 + artwork + (appearance.labelPosition === "bottom" ? captionHeight : 0),
    ),
    ...reservedZones.map((box) => box.bottom - metrics.itemHeight + 4 + artwork + captionHeight),
    0,
  );
  const contentHeight =
    Math.max(
      0,
      ...itemCoords.map(({ top }) => top + metrics.itemHeight),
      ...reservedZones.map((box) => box.bottom),
    ) + metrics.inset;
  return {
    metrics,
    gridLayout,
    widgetWidth,
    widgetHeight,
    reservedZones,
    itemCoords,
    contentHeight,
    visualBottom,
  };
}

function focusDesktopIcon(viewport: HTMLElement | null, id: string) {
  const button = viewport?.querySelector<HTMLElement>(
    `[data-pac-desktop-icon="${CSS.escape(id)}"]`,
  );
  if (!viewport || !button) return;
  button.focus({ preventScroll: true });
  // Only scroll the icon area. The search bar and any surrounding workspace stay put.
  const area = viewport.getBoundingClientRect();
  const rect = button.getBoundingClientRect();
  const scale = area.height / viewport.clientHeight || 1;
  if (rect.top < area.top) viewport.scrollTop -= Math.ceil((area.top - rect.top) / scale);
  else if (rect.bottom > area.bottom)
    viewport.scrollTop += Math.ceil((rect.bottom - area.bottom) / scale);
}

export function DesktopHome(props: {
  readonly highlightedWidget?: string | null;
  readonly searchScope?: import("./useDesktopSearch").DesktopSearchScope;
  readonly entries: ReadonlyArray<DesktopEntry>;
  readonly desktopFocused?: boolean;
  readonly webStart?: boolean;
  readonly onOpen?: (entry: DesktopEntry) => void;
  readonly renamingId?: string | null;
  readonly focusIcon?: { readonly id: string } | null;
  readonly onBeginRename?: (entry: DesktopEntry) => void;
  readonly onFinishRename?: (entry: DesktopEntry, value: string, keyboard: boolean) => void;
  readonly onGetInfo?: (entries: ReadonlyArray<DesktopEntry>) => void;
  readonly onToggleViewOptions?: () => void;
  readonly onSelectionChange?: (entries: ReadonlyArray<DesktopEntry>) => void;
  readonly onBoardSnapshot?: (snapshot: DesktopBoardSnapshot) => void;
  readonly onWarm?: (entry: DesktopEntry) => void;
  readonly api: PacApi | null;
  readonly computerOnline: boolean;
  readonly snapshot: boolean;
  readonly preview?: DesktopWidgetSnapshot;
  readonly layoutKey?: string;
  readonly environmentId: EnvironmentId | null;
  readonly appearance: DesktopAppearance;
  readonly onOpenSystem?: () => void;
  readonly onUndoArrange?: (() => void) | undefined;
  readonly onContextMenu?: ((subject: DesktopContextSubject) => void) | undefined;
}) {
  const { appearance, api } = props;
  const locale = useLocale();
  const entryTitle = useEntryTitle();
  const selection = useDesktopMarquee(Boolean(props.onOpen) && !props.snapshot);
  const viewport = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  // Measured before the first paint; icons render only once the real size is known.
  const [boardSize, setBoardSize] = useState<{
    width: number;
    height: number;
    availableHeight: number;
  } | null>(null);
  const typeahead = useRef<{ buffer: string; lastAt: number }>({ buffer: "", lastAt: 0 });

  const { focusIcon } = props;
  const restoreFocus = useEffectEvent((id: string) => {
    selection.select(id);
    focusDesktopIcon(viewport.current, id);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returning from a keyboard rename restores focus to the resulting icon.
  useLayoutEffect(() => {
    if (focusIcon) restoreFocus(focusIcon.id);
  }, [focusIcon]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the desktop board to compute the orthogonal cross-grid
  useLayoutEffect(() => {
    const area = viewport.current;
    const header = controls.current;
    const home = area?.parentElement;
    if (!area || !header || !home) return;
    const measure = () => {
      if (!area.clientWidth) return;
      const width = area.clientWidth;
      const height = area.clientHeight;
      const availableHeight = Math.max(0, home.clientHeight - header.offsetHeight);
      setBoardSize((previous) =>
        previous?.width === width &&
        previous.height === height &&
        previous.availableHeight === availableHeight
          ? previous
          : { width, height, availableHeight },
      );
    };
    measure();
    return observeResize([area, header, home], measure);
  }, []);

  const [previews] = useState(() => createStore<DesktopDragPreview>(() => idleDesktopDrag));
  const surface = surfaceClass(useDesktopTheme(appearance).widgetStyle);
  const tone = useDesktopWallpaperTone(appearance);

  const titleOf = (entry: DesktopEntry) =>
    appearance.iconNames["icon:" + entry.id] ?? entryTitle(entry.kind, entry.title);

  const hiddenWidgetSet = new Set(appearance.hiddenWidgets);
  const widgetLabels = useWidgetLabels();

  const rawEntries = homeShortcuts(props.entries, appearance);

  const displayItems = isManualIconOrder(appearance.iconOrder)
    ? rawEntries
    : rawEntries.toSorted((a, b) =>
        compareDesktopEntries(a, b, appearance.iconOrder as DesktopSortCriterion, titleOf, locale),
      );

  const order = displayItems.map((entry) => entry.id);
  const selected = new Set(order.filter((id) => selection.selected.has(id)));
  const selectedEntries = displayItems.filter((entry) => selected.has(entry.id));

  // The signature names the selection; the event reads the matching entries from this render.
  const reportSelection = useEffectEvent((_signature: string) => {
    props.onSelectionChange?.(selectedEntries);
  });
  const selectedSignature = [...selected].join("\0");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- informs the top macOS Menu Bar of the active desktop icon selection
  useEffect(() => {
    reportSelection(selectedSignature);
  }, [selectedSignature]);

  const measured = boardSize !== null;
  const size = boardSize ?? { width: 1200, height: 720, availableHeight: 720 };
  const widgetIds = appearance.showWidgets
    ? appearance.widgetIds.filter((id) => !hiddenWidgetSet.has(id))
    : [];

  // Size the grid before applying saved positions so moving one item never moves the header or its neighbors.
  let compactness = 0;
  let rowCompactness = Math.min(1, Math.max(0, (520 - size.availableHeight) / 240));
  const arrange = (placement: "auto" | "saved" | "visible" = "auto", height?: number) =>
    layoutHomeBoard(
      size,
      appearance,
      displayItems,
      widgetIds,
      compactness,
      rowCompactness,
      placement,
      height ?? size.height,
    );
  let layout = arrange();
  while (layout.contentHeight > size.availableHeight && compactness < 1) {
    compactness += 0.5;
    layout = arrange();
  }
  if (layout.contentHeight > size.availableHeight && rowCompactness < 1) {
    rowCompactness = 1;
    layout = arrange();
  }
  const headerSlack = Math.max(0, size.availableHeight - layout.contentHeight);
  // Size free placement from the entire packed board, independently of scrollTop
  // and saved positions. A tall board must not be squeezed into the visible rows.
  const overflows = layout.visualBottom > size.height;
  const packedHeight = overflows ? Math.max(size.height, layout.contentHeight) : size.height;
  if (Object.keys(appearance.gridPositions).length || Object.keys(appearance.positions).length) {
    const saved = arrange("saved", packedHeight);
    if (saved.visualBottom <= packedHeight || (overflows && appearance.iconOrder === "none")) {
      layout = saved;
    } else {
      const visible = arrange("visible");
      if (visible.contentHeight <= size.height || visible.contentHeight <= layout.contentHeight)
        layout = visible;
    }
  }
  const { gridLayout, widgetWidth, widgetHeight, reservedZones, itemCoords, contentHeight } =
    layout;
  const artwork = ICON_LAYOUT[appearance.iconSize].artwork;
  const fitsViewport = layout.visualBottom <= size.height;
  const iconsSectionHeight = fitsViewport
    ? size.height
    : Math.max(size.height, contentHeight, layout.visualBottom);
  const metrics = {
    ...layout.metrics,
    boardHeight: Math.max(layout.metrics.boardHeight, iconsSectionHeight),
  };

  const layoutComputer = props.layoutKey ?? props.environmentId;
  /** macOS keeps every icon where it is when one moves: the whole arrangement is saved at once. */
  const commitPlacement = (
    moved: Readonly<
      Record<
        string,
        { readonly cell: DesktopGridCell | null; readonly free: DesktopPosition | null }
      >
    >,
  ) => {
    if (props.snapshot || !layoutComputer) return;
    updateAppearance(layoutComputer, (current) => {
      if (dragMode === "snap" || Object.keys(moved).some((id) => id.startsWith("widget:"))) {
        const gridPositions: Record<string, DesktopGridCell> = { ...current.gridPositions };
        for (const [id, cell] of Object.entries(gridLayout.cells))
          gridPositions[id.startsWith("widget:") ? id : "icon:" + id] = cell;
        for (const [id, next] of Object.entries(moved))
          if (next.cell) gridPositions[id] = next.cell;
        return { ...current, gridPositions };
      }
      const positions: Record<string, DesktopPosition> = { ...current.positions };
      for (const coord of itemCoords) {
        positions[coord.layoutKey] = desktopPosition(metrics, coord.left, coord.top);
      }
      for (const [id, next] of Object.entries(moved)) if (next.free) positions[id] = next.free;
      return { ...current, positions };
    });
  };

  // The menu reads a ref, so publish the committed layout even when an app was
  // replaced without changing the icon count or the size of the board.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes current coordinates for Clean Up / Clean Up By.
  useLayoutEffect(() => {
    props.onBoardSnapshot?.({
      metrics,
      cells: gridLayout.cells,
      reservedZones,
      itemPositions: itemCoords.map((c) => ({ id: c.layoutKey, left: c.left, top: c.top })),
      entries: rawEntries,
    });
  });

  const openMenuAt = (clientX: number, clientY: number, element: Element | null) => {
    if (!props.onContextMenu) return;
    const point = { x: clientX, y: clientY };
    const widgetNode = element?.closest<HTMLElement>("[data-desktop-widget-id]");
    if (widgetNode) {
      selection.selectAll([]);
      props.onContextMenu({
        kind: "widget",
        point,
        widgetId: widgetNode.dataset.desktopWidgetId!,
      });
      return;
    }
    const layoutNode = element?.closest<HTMLElement>('[data-layout-item^="icon:"]');
    if (layoutNode) {
      const itemId = layoutNode.dataset.layoutItem!;
      const id = itemId.slice(5);
      const targetEntries = selected.has(id)
        ? selectedEntries
        : displayItems.filter((entry) => entry.id === id);
      if (!selected.has(id)) selection.select(id);
      props.onContextMenu({ kind: "items", point, itemId, entries: targetEntries });
      return;
    }
    selection.selectAll([]);
    props.onContextMenu({ kind: "blank", point });
  };

  const dragMode: "snap" | "none" | "locked" =
    appearance.iconOrder === "snap" ? "snap" : appearance.iconOrder === "none" ? "none" : "locked";

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (
      !event.currentTarget.contains(target) ||
      target.isContentEditable ||
      target.closest("input,textarea,select,[role=textbox]")
    )
      return;
    if (event.defaultPrevented || event.nativeEvent.isComposing || props.snapshot) return;
    const inWidget = Boolean(target.closest("[data-desktop-widget-id]"));
    if (inWidget) return;

    const mod = event.metaKey || event.ctrlKey;
    const keyLower = event.key.toLowerCase();

    // Spatial 2D arrow navigation (or Cmd+ArrowDown to open, matching macOS Finder!)
    if (mod && !event.altKey && !event.shiftKey && event.key === "ArrowDown") {
      if (selectedEntries.length > 0 && props.onOpen) {
        event.preventDefault();
        for (const entry of selectedEntries) props.onOpen(entry);
      }
      return;
    }

    if (!mod && !event.altKey && Object.hasOwn(arrowDirections, event.key)) {
      event.preventDefault();
      const currentAnchor = [...selected].at(-1) ?? null;
      const spatialNodes = itemCoords.map((c) => ({ id: c.id, left: c.left, top: c.top }));
      const nextId = findSpatialGridNeighbor(spatialNodes, currentAnchor, event.key as Direction);
      if (nextId) {
        selection.select(nextId, { toggle: event.shiftKey && !selected.has(nextId) }, order);
        focusDesktopIcon(viewport.current, nextId);
      }
      return;
    }

    // macOS Return / Enter (or F2): Rename selected single item!
    if (
      !mod &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "Enter" || event.key === "F2") &&
      selectedEntries.length === 1 &&
      props.onBeginRename
    ) {
      event.preventDefault();
      props.onBeginRename(selectedEntries[0]!);
      return;
    }

    if (mod) {
      // Cmd+O: Open
      if (keyLower === "o" && !event.shiftKey && !event.altKey && selectedEntries.length > 0) {
        event.preventDefault();
        for (const entry of selectedEntries) props.onOpen?.(entry);
        return;
      }
      // Cmd+A: Select All
      if (keyLower === "a" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        selection.selectAll(order);
        return;
      }
      // Cmd+I: Get Info
      if (keyLower === "i" && !event.shiftKey && !event.altKey && props.onGetInfo) {
        event.preventDefault();
        props.onGetInfo(selectedEntries);
        return;
      }
      // Cmd+J: Show View Options
      if (keyLower === "j" && !event.shiftKey && !event.altKey && props.onToggleViewOptions) {
        event.preventDefault();
        props.onToggleViewOptions();
        return;
      }
      // Cmd+Z: Undo Clean Up / arrangement
      if (keyLower === "z" && !event.shiftKey && !event.altKey && props.onUndoArrange) {
        event.preventDefault();
        event.stopPropagation();
        props.onUndoArrange();
        return;
      }
    }

    // ContextMenu / Shift+F10 keyboard trigger
    if (
      props.onContextMenu &&
      (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    ) {
      event.preventDefault();
      event.stopPropagation();
      const selectedId = selected.values().next().value;
      const item =
        target.closest("[data-layout-item]") ??
        (selectedId
          ? viewport.current?.querySelector(
              `[data-layout-item="${CSS.escape("icon:" + selectedId)}"]`,
            )
          : null);
      const anchor = item?.getBoundingClientRect();
      const viewportRect = event.currentTarget.getBoundingClientRect();
      openMenuAt(
        anchor ? anchor.left + 8 : viewportRect.left + 24,
        anchor ? anchor.bottom + 4 : viewportRect.top + 24,
        item ?? null,
      );
      return;
    }

    // macOS Finder Type-ahead selection (single printable character without modifiers)
    if (!mod && !event.altKey && event.key.length === 1 && event.key !== " ") {
      const stamp = event.timeStamp;
      const query =
        stamp - typeahead.current.lastAt < 750
          ? typeahead.current.buffer + event.key.toLowerCase()
          : event.key.toLowerCase();
      typeahead.current = { buffer: query, lastAt: stamp };
      const match = displayItems.find((entry) => titleOf(entry).toLowerCase().startsWith(query));
      if (match) {
        selection.select(match.id);
        focusDesktopIcon(viewport.current, match.id);
      }
    }
  }

  return (
    <div
      data-pac-desktop-home=""
      className="relative flex min-h-0 min-w-0 flex-1 flex-col [container-type:size]"
      style={{ "--pac-home-slack": headerSlack + "px" } as CSSProperties}
    >
      <div
        ref={controls}
        data-pac-home-controls=""
        className={cn(
          "relative z-10 shrink-0",
          props.webStart && !props.desktopFocused && "invisible",
        )}
      >
        <DesktopHomeSearch
          scope={props.searchScope}
          entries={props.entries}
          titleOf={titleOf}
          onOpen={props.snapshot ? undefined : props.onOpen}
          tone={tone}
          webStart={
            props.webStart
              ? {
                  api: props.desktopFocused ? api : null,
                  environmentId: props.environmentId,
                  online: props.computerOnline,
                  onOpenApps: () => {
                    const apps = props.entries.find((entry) => entry.kind === "app-center");
                    if (apps) props.onOpen?.(apps);
                  },
                }
              : undefined
          }
          scene={appearance.wallpaper.kind === "live" ? appearance.wallpaper.id : undefined}
        />
      </div>

      <div
        ref={viewport}
        className="@container relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none [scrollbar-gutter:stable_both-edges]"
        data-pac-image-labels={appearance.wallpaper.kind !== "color" || undefined}
        data-pac-desktop-focused={props.desktopFocused !== false ? "" : undefined}
        tabIndex={props.layoutKey ? -1 : undefined}
        onContextMenu={(event) => {
          if (!props.onContextMenu || (event.target as HTMLElement).closest("input")) return;
          event.preventDefault();
          openMenuAt(event.clientX, event.clientY, event.target as Element);
        }}
        onKeyDown={handleKeyDown}
      >
        <div
          {...selection.events}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          data-pac-layout-board=""
          className="relative flex min-h-full flex-col justify-between"
          style={{ minHeight: `${iconsSectionHeight}px` }}
        >
          {selection.box && (
            <div aria-hidden="true" data-pac-desktop-marquee="" style={selection.box} />
          )}

          <div
            role="list"
            className={cn("relative w-full shrink-0", fitsViewport && "overflow-clip")}
            style={{ height: `${iconsSectionHeight}px` }}
          >
            {(measured ? displayItems : []).map((entry, idx) => {
              const coord = itemCoords[idx]!;
              const title = titleOf(entry);
              return (
                <DesktopLayoutItem
                  key={coord.layoutKey}
                  id={coord.layoutKey}
                  left={coord.left}
                  top={coord.top}
                  width={metrics.itemWidth}
                  height={metrics.itemHeight}
                  dragMode={dragMode}
                  metrics={metrics}
                  reservedZones={reservedZones}
                  previews={previews}
                  onPlace={commitPlacement}
                  computerKey={
                    props.snapshot || dragMode === "locked"
                      ? null
                      : (props.layoutKey ?? props.environmentId)
                  }
                >
                  <DesktopIconButton
                    api={props.api}
                    title={title}
                    entry={entry}
                    selected={selected.has(entry.id)}
                    onlySelected={selected.size === 1 && selected.has(entry.id)}
                    onSelect={(modifiers) => selection.select(entry.id, modifiers, order)}
                    editing={props.renamingId === entry.id}
                    onBeginRename={props.onBeginRename}
                    onFinishRename={props.onFinishRename}
                    onOpen={props.onOpen}
                    size={appearance.iconSize}
                    textSize={appearance.textSize}
                    labelPosition={appearance.labelPosition}
                    showLabel={appearance.showLabels}
                    labelTone={tone}
                    {...(props.onWarm ? { onWarm: props.onWarm } : {})}
                  />
                </DesktopLayoutItem>
              );
            })}
            {measured &&
              widgetIds.map((id) => (
                <DesktopLayoutItem
                  key={id}
                  id={id}
                  left={gridLayout.pixels[id]!.left}
                  top={gridLayout.pixels[id]!.top}
                  width={widgetWidth(id)}
                  height={widgetHeight(id)}
                  metrics={metrics}
                  reservedZones={[]}
                  dragMode="snap"
                  previews={previews}
                  onPlace={commitPlacement}
                  computerKey={props.snapshot ? null : layoutComputer}
                >
                  <DesktopWidget
                    title={widgetTitle(id, widgetIds, widgetLabels)}
                    highlighted={props.highlightedWidget === id}
                    width={widgetWidth(id) - (metrics.itemWidth - artwork)}
                    height={widgetHeight(id) - metrics.itemHeight + artwork}
                    centered={appearance.labelPosition === "bottom"}
                    labelTone={tone}
                    showLabel={appearance.showLabels}
                    textSize={appearance.textSize}
                    id={id}
                    api={api}
                    surface={surface}
                    snapshot={props.snapshot}
                    preview={props.preview}
                    online={props.computerOnline}
                    entries={props.entries}
                    environmentId={props.environmentId}
                    onOpenSystem={props.onOpenSystem}
                  />
                </DesktopLayoutItem>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function DesktopWidget(props: {
  readonly title: string;
  readonly highlighted: boolean;
  readonly centered: boolean;
  readonly width: number;
  readonly height: number;
  readonly labelTone: string | undefined;
  readonly showLabel: boolean;
  readonly textSize: number;
  readonly id: string;
  readonly api: PacApi | null;
  readonly surface: string;
  readonly snapshot: boolean;
  readonly preview: DesktopWidgetSnapshot | undefined;
  readonly online: boolean;
  readonly entries: ReadonlyArray<DesktopEntry>;
  readonly environmentId: EnvironmentId | null;
  readonly onOpenSystem?: (() => void) | undefined;
}) {
  const kind = props.id.split(":")[1]!;
  const widgets: Record<string, React.ReactNode> = {
    clock: (
      <ClockWidget
        api={props.api}
        surface={props.surface}
        snapshot={props.snapshot}
        preview={props.preview}
      />
    ),
    work: <ConversationWorkWidget environmentId={props.environmentId} surface={props.surface} />,
    system: (
      <SystemWidget
        api={props.api}
        online={props.online}
        snapshot={props.snapshot}
        preview={props.preview}
        surface={props.surface}
        {...(props.onOpenSystem ? { onOpen: props.onOpenSystem } : {})}
      />
    ),
    care: (
      <CareWidget
        api={props.api}
        surface={props.surface}
        entries={props.entries}
        snapshot={props.snapshot}
        preview={props.preview}
      />
    ),
    bots: (
      <DesktopBotsWidget
        api={props.api}
        environmentId={props.environmentId}
        snapshot={props.snapshot}
        surface={props.surface}
      />
    ),
    usage: (
      <UsageWidget
        environmentId={props.environmentId}
        surface={props.surface}
        frozen={props.preview !== undefined || props.snapshot}
      />
    ),
  };
  return (
    <div
      data-desktop-widget-id={props.id}
      className={cn(
        "relative flex flex-col items-center gap-1.5 pt-1",
        props.centered && "mx-auto",
      )}
      style={{ width: props.width }}
    >
      <div
        data-pac-widget-face=""
        data-highlighted={props.highlighted || undefined}
        className="relative w-full"
        style={{ height: props.height }}
      >
        {widgets[kind]}
      </div>
      {props.showLabel && (
        <span
          data-pac-widget-caption=""
          data-pac-label-tone={props.labelTone ?? "auto"}
          className="max-w-full truncate text-center font-medium text-pac-fg"
          style={{ fontSize: props.textSize }}
        >
          {props.title}
        </span>
      )}
    </div>
  );
}

/** Read the rail's last sample without starting a poll, a desktop, or a screen stream. */
function ComputerIconPreview({ api, title }: { api: PacApi | null; title: string }) {
  const gt = useGT();
  const { report, failed } = useActivity(api, "items", false);
  const item = report?.items.find(
    (entry) => entry.kind === "desktop" && entry.target === DEFAULT_COMPUTER_DESKTOP_ID,
  );
  return (
    <span className="flex items-center gap-2">
      <DesktopGlyph kind="computer" appId={PAC_APP_IDS.computer} size={24} />
      <span className="min-w-0">
        <bdi className="block truncate font-medium">{title}</bdi>
        {report && !failed && (
          <span className="block tabular-nums opacity-80">
            {item?.starting ? gt`Starting…` : item ? gt`Running` : gt`Stopped`}
            {item?.memoryBytes !== undefined && ` · ${formatBytes(item.memoryBytes)}`}
          </span>
        )}
      </span>
    </span>
  );
}

const WARM_INTENT_MS = 90;

function DesktopIconButton(props: {
  readonly api: PacApi | null;
  readonly entry: DesktopEntry;
  readonly title: string;
  readonly selected: boolean;
  readonly onlySelected: boolean;
  readonly onSelect: (modifiers?: { toggle?: boolean; range?: boolean }) => void;
  readonly onOpen: ((entry: DesktopEntry) => void) | undefined;
  readonly editing: boolean;
  readonly onBeginRename: ((entry: DesktopEntry) => void) | undefined;
  readonly onFinishRename:
    | ((entry: DesktopEntry, value: string, keyboard: boolean) => void)
    | undefined;
  readonly size: IconSize;
  readonly textSize: number;
  readonly labelPosition: "bottom" | "right";
  readonly showLabel: boolean;
  readonly labelTone: "dark" | "light" | undefined;
  readonly onWarm?: (entry: DesktopEntry) => void;
}) {
  const { title, entry } = props;
  const layout = ICON_LAYOUT[props.size];
  const horizontal = props.labelPosition === "right";
  const wasSole = useRef(false);
  const renameTimer = useRef<number | undefined>(undefined);
  const cancelRename = () => window.clearTimeout(renameTimer.current);
  const warmTimer = useRef<number | null>(null);
  const cancelWarm = () => {
    if (warmTimer.current !== null) window.clearTimeout(warmTimer.current);
    warmTimer.current = null;
  };
  const warm = () => {
    cancelWarm();
    props.onWarm?.(entry);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pending pointer intent belongs to this mounted icon.
  useEffect(
    () => () => {
      window.clearTimeout(warmTimer.current ?? undefined);
      window.clearTimeout(renameTimer.current);
    },
    [],
  );

  const displayLabel = props.selected ? title : middleEllipsisName(title, horizontal ? 20 : 24);
  const button = (
    <button
      type="button"
      aria-pressed={props.selected}
      data-pac-desktop-icon={props.entry.id}
      aria-label={title}
      className={cn(
        "group flex w-fit max-w-full items-center gap-1.5 pt-1 outline-none",
        horizontal ? "flex-row text-left" : "mx-auto flex-col text-center",
        props.editing && "m-0 w-fit shrink-0 pt-0",
      )}
      onClick={(event) => {
        if (!props.onOpen || props.editing || event.shiftKey || event.metaKey || event.ctrlKey)
          return;
        if (!props.onlySelected) props.onSelect();
        // Authentic macOS Desktop: single-click always selects, double-click opens.
        // A phone opens on a single tap, like its home screen.
        const tapOpens = window.matchMedia(PAC_COMPACT_QUERY).matches;
        if (tapOpens || event.detail === 0 || event.detail >= 2) {
          cancelRename();
          props.onOpen(entry);
        } else if (wasSole.current && event.detail === 1 && props.onBeginRename) {
          const button = event.currentTarget;
          renameTimer.current = window.setTimeout(() => {
            if (
              document.activeElement === button &&
              button.getAttribute("aria-pressed") === "true"
            ) {
              props.onBeginRename?.(entry);
            }
          }, 550);
        }
      }}
      onKeyDown={(event) => {
        cancelRename();
        if (!["Meta", "Control", "Shift", "Alt"].includes(event.key))
          delete event.currentTarget.dataset.pointerFocus;
      }}
      onPointerEnter={() => {
        cancelWarm();
        warmTimer.current = window.setTimeout(warm, WARM_INTENT_MS);
      }}
      onPointerLeave={cancelWarm}
      onBlur={(event) => {
        cancelRename();
        delete event.currentTarget.dataset.pointerFocus;
      }}
      onContextMenu={cancelRename}
      onPointerDown={(event) => {
        cancelRename();
        if (!props.onOpen || event.button !== 0 || !event.isPrimary) return;
        if (event.ctrlKey && isMacPlatform(navigator.platform)) return;
        event.currentTarget.dataset.pointerFocus = "";
        event.currentTarget.focus({ preventScroll: true });
        wasSole.current = props.onlySelected;
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
          props.onSelect({ toggle: event.metaKey || event.ctrlKey, range: event.shiftKey });
        } else if (!props.selected) props.onSelect();
        warm();
      }}
      onFocus={warm}
    >
      <span
        data-pac-desktop-launcher=""
        className={cn("flex shrink-0 items-center justify-center border text-pac-fg", layout.tile)}
      >
        <DesktopGlyph
          kind={entry.kind}
          appId={entry.id}
          icon={entry.icon}
          size={layout.glyph}
          artworkSize={layout.artwork}
        />
      </span>
      {props.showLabel && !props.editing ? (
        <span
          className={cn(
            "flex min-w-0 max-w-full flex-col",
            horizontal ? "items-start" : "items-center",
          )}
        >
          <span
            data-pac-label-tone={props.labelTone ?? "auto"}
            style={{ fontSize: `${props.textSize}px` } as CSSProperties}
            className="inline-flex max-w-full shrink-0 items-center gap-1 font-medium text-pac-fg"
          >
            <span data-pac-desktop-name="">{displayLabel}</span>
          </span>
        </span>
      ) : null}
    </button>
  );

  return (
    <div
      className={cn(
        "relative",
        props.editing && "flex items-center gap-1.5 pt-1",
        props.editing && !horizontal && "flex-col",
      )}
      onFocusCapture={(event) => {
        if (!props.onlySelected && event.target instanceof HTMLInputElement) props.onSelect();
      }}
    >
      {entry.kind === "computer" && props.onWarm ? (
        <SharedTooltipTrigger
          render={button}
          label={<ComputerIconPreview api={props.api} title={title} />}
        />
      ) : (
        button
      )}
      {props.editing && (
        <RenameInput
          name={title}
          keepExtension={false}
          className={cn(
            "pointer-events-auto z-10 h-5 w-full select-text border-pac-fg/30 bg-pac-card text-pac-fg caret-current selection:bg-pac-fg/25 selection:text-pac-fg",
            horizontal ? "text-start" : "flex-none text-center",
          )}
          style={{ fontSize: props.textSize }}
          onDone={(name, keyboard) => props.onFinishRename?.(entry, name, keyboard)}
        />
      )}
    </div>
  );
}

function ClockWidget(props: {
  readonly api: PacApi | null;
  readonly surface: string;
  readonly snapshot: boolean;
  readonly preview: DesktopWidgetSnapshot | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const now = useDesktopMinute(!!props.preview || props.snapshot);
  const parts = clockParts(now, locale);
  const weatherReading = useDesktopWidget<DesktopWeather>(
    props.api,
    DESKTOP.weather,
    props.snapshot ? null : WEATHER_REFRESH_MS,
  );
  const agendaReading = useDesktopWidget<DesktopAgenda>(
    props.api,
    DESKTOP.agenda,
    props.snapshot ? null : AGENDA_REFRESH_MS,
  );
  const weather = props.preview?.weather ?? weatherReading.value;
  const agenda = props.preview?.agenda ?? agendaReading.value;
  const weatherWord = useWeatherWord();
  const rows = agenda ? agendaRows(agenda.items, now) : [];
  const kind = weather && weatherKind(weather.weatherCode);
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(now);
  return (
    <section
      data-pac-widget="clock"
      className={cn("flex flex-col justify-center gap-2 border", props.surface)}
    >
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
        <time dateTime={parts.date} className="truncate text-xs font-medium">
          {parts.weekday} · {date}
        </time>
        <p
          data-pac-clock-time=""
          className="font-medium leading-none tracking-tighter tabular-nums"
        >
          {parts.time}
        </p>
        {weather && kind && (
          <div className="flex items-center gap-1.5 text-xs">
            <WeatherGlyph kind={kind} />
            <p className="flex min-w-0 items-center gap-1" data-pac-widget="weather">
              {weather.city && <span className="truncate">{weather.city} · </span>}
              <span className="shrink-0">
                {weatherWord(kind)} {weather.temperatureC}°
              </span>
            </p>
          </div>
        )}
      </div>
      {rows.length > 0 && (
        <div className="max-h-[38%] space-y-2 overflow-y-auto" data-pac-widget="agenda">
          <p className="sr-only">{gt({ context: "agenda" })`Up next`}</p>
          {rows.map((row) => (
            <div
              key={row.id}
              className="flex min-w-0 flex-col rounded-xs border-s-2 border-pac-running-blue ps-2"
            >
              <span className="text-xs leading-4 tabular-nums text-muted-foreground">
                {row.allDay ? gt`All day` : row.time}
              </span>
              <span className="truncate text-pac-sm leading-5 font-medium">{row.title}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * 本月用量: the tightest monthly (else weekly) limit of the Harness accounts signed in on this
 * computer, and the days until it resets. Hidden when no provider reports such a limit.
 */
function UsageWidget(props: {
  readonly environmentId: EnvironmentId | null;
  readonly surface: string;
  readonly frozen: boolean;
}) {
  const gt = useGT();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const providers =
    props.environmentId === null
      ? []
      : (presentations.get(props.environmentId)?.serverConfig?.providers ?? []);
  const now = useDesktopMinute(props.frozen);
  const current = usageSummary(providers, now.getTime());
  const [initial] = useState(() => current);
  const summary = props.frozen ? initial : current;
  if (summary === null)
    return (
      <section
        data-pac-widget="usage"
        className={cn("flex items-center rounded-2xl border px-3", props.surface)}
      >
        <Gauge aria-hidden size={20} className="shrink-0 text-pac-focus" />
        <p className="text-xs text-muted-foreground">{gt`Usage unavailable`}</p>
      </section>
    );
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  return (
    <section
      data-pac-widget="usage"
      className={cn("flex items-center rounded-2xl border px-3", props.surface)}
    >
      <span className="sr-only">
        {summary.kind === "monthly" ? gt`Usage this month` : gt`Usage this week`}
      </span>
      <div className="flex items-center gap-2.5">
        <svg aria-hidden width="32" height="32" viewBox="0 0 68 68" className="shrink-0 -rotate-90">
          <circle
            cx="34"
            cy="34"
            r={radius}
            fill="none"
            stroke="var(--pac-desktop-divider)"
            strokeWidth="7"
          />
          <circle
            cx="34"
            cy="34"
            r={radius}
            fill="none"
            stroke="var(--color-pac-running-blue)"
            className="text-foreground"
            strokeWidth="7"
            strokeLinecap={summary.percent ? "round" : "butt"}
            strokeDasharray={`${(circumference * summary.percent) / 100} ${circumference}`}
          />
        </svg>
        <div className="min-w-0">
          <p className="text-xl leading-5 font-medium tabular-nums text-foreground">
            {summary.percent}%
          </p>
          {summary.daysLeft !== null ? (
            <p className="text-xs text-muted-foreground">
              {gt`${{ days: summary.daysLeft }} days left`}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function SystemWidget(props: {
  readonly api: PacApi | null;
  readonly online: boolean;
  readonly snapshot: boolean;
  readonly preview: DesktopWidgetSnapshot | undefined;
  readonly surface: string;
  readonly onOpen?: () => void;
}) {
  const gt = useGT();
  const active = useContext(DesktopWidgetsActive);
  const live = useLiveSystemInfo(active && props.online && !props.snapshot ? props.api : null);
  const snapshot = useDesktopWidget<PacSystemInfo>(
    props.snapshot ? props.api : null,
    SYSTEM.info,
    null,
  );
  const info = props.preview?.system ?? (props.snapshot ? snapshot.value : live);
  const meters = info
    ? systemMeters(info)
    : (["cpu", "memory", "disk"] as const).map((key) => ({ key, percent: null }));
  const labels = {
    cpu: "CPU",
    memory: gt({ context: "RAM use" })`Memory`,
    disk: gt({ context: "disk use" })`Disk`,
  } as const;
  const icons = { cpu: Cpu, memory: MemoryStick, disk: HardDrive };
  return (
    <button
      type="button"
      data-pac-widget="system"
      aria-label={gt`Work computer`}
      onClick={props.onOpen}
      className={cn(
        "flex flex-col gap-2 border text-left transition-colors hover:border-foreground/25 focus-visible:outline-2 focus-visible:outline-ring",
        props.surface,
      )}
    >
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <Monitor aria-hidden size={16} />
        <span className="truncate">{props.online ? gt`Online` : gt`Offline`}</span>
        <span
          aria-hidden
          className={cn(
            "ms-auto size-2 shrink-0 rounded-full",
            props.online ? "bg-pac-ok" : "bg-muted-foreground",
          )}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-evenly">
        {meters.map(({ key, percent }) => {
          const Icon = icons[key];
          return (
            <div key={key} className="flex flex-col gap-1" data-pac-resource={key}>
              <div className="flex items-center gap-1.5 text-xs">
                <Icon aria-hidden size={14} className="shrink-0 text-(--meter-color)" />
                <span className="truncate">{labels[key]}</span>
                <span className="ms-auto font-medium tabular-nums">
                  {percent === null ? "–" : `${percent}%`}
                </span>
              </div>
              <div data-pac-meter-track="" className="h-1.5 rounded-full bg-foreground/10">
                <div
                  className="h-full rounded-full bg-(--meter-color)"
                  style={{ width: `${percent ?? 0}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </button>
  );
}
