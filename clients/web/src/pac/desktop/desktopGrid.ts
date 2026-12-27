import {
  DEFAULT_APPEARANCE,
  type DesktopGridCell,
  type DesktopGridStep,
  type DesktopLabelPosition,
  type DesktopPosition,
  type IconSize,
} from "./appearance.logic";

const INSET = 20;

export const arrowDirections = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
} as const;
export type Direction = keyof typeof arrowDirections;

export interface DesktopCellMetrics {
  readonly inset: number;
  readonly insetX: number;
  readonly itemWidth: number;
  readonly itemHeight: number;
  readonly pitchX: number;
  readonly pitchY: number;
  readonly cols: number;
  readonly rows: number;
  readonly boardWidth: number;
  readonly boardHeight: number;
}

const ITEM_BOX: Record<
  DesktopLabelPosition,
  Record<IconSize, { readonly width: number; readonly height: number }>
> = {
  bottom: {
    small: { width: 88, height: 88 },
    medium: { width: 104, height: 104 },
    large: { width: 120, height: 120 },
  },
  right: {
    small: { width: 148, height: 54 },
    medium: { width: 168, height: 66 },
    large: { width: 192, height: 78 },
  },
};

export function computeDesktopCellMetrics(input: {
  readonly boardWidth: number;
  readonly boardHeight: number;
  readonly iconSize: IconSize;
  readonly gridStep: DesktopGridStep;
  readonly labelPosition?: DesktopLabelPosition;
  readonly showItemInfo?: boolean;
  readonly compactness?: number;
  readonly rowCompactness?: number;
  readonly maxColumns?: number;
}): DesktopCellMetrics {
  const base = ITEM_BOX[input.labelPosition ?? "bottom"][input.iconSize];
  const compactness = input.compactness ?? 0;
  const rowCompactness = input.rowCompactness ?? compactness;
  const inset = Math.round(INSET - rowCompactness * 14);
  const gap = Math.round(input.gridStep * (1 - compactness));
  const usableW = Math.max(1, input.boardWidth - INSET * (1 - compactness) * 2);
  const itemWidth = Math.min(usableW, base.width - compactness * 16);
  const trimHeight = input.labelPosition === "right" ? 0 : Math.round(16 * rowCompactness);
  const itemHeight = base.height - trimHeight + (input.showItemInfo ? 14 : 0);
  const pitchX = itemWidth + gap;
  const rowGap = Math.round(input.gridStep * (1 - rowCompactness));
  const pitchY = itemHeight + rowGap;
  const usableH = Math.max(itemHeight, input.boardHeight - inset * 2);
  const cols = Math.max(
    1,
    Math.min(input.maxColumns ?? Infinity, Math.floor((usableW + gap) / pitchX)),
  );
  const rows = Math.max(1, Math.floor((usableH + rowGap) / pitchY));
  return {
    inset,
    insetX: Math.max(0, Math.round((input.boardWidth - itemWidth - (cols - 1) * pitchX) / 2)),
    itemWidth,
    itemHeight,
    pitchX,
    pitchY,
    cols,
    rows,
    boardWidth: input.boardWidth,
    boardHeight: Math.max(itemHeight + inset * 2, input.boardHeight),
  };
}

/**
 * Pixel origin `{ left, top }` for an orthogonal cell `(col, row)`.
 * `col = 0` is the rightmost column (macOS top-right origin), `row = 0` is the top row.
 */
export function cellPixelOrigin(
  metrics: DesktopCellMetrics,
  cell: DesktopGridCell,
): { readonly left: number; readonly top: number } {
  const clampedCol = Math.max(0, Math.min(metrics.cols - 1, cell.col));
  const left = metrics.insetX + (metrics.cols - 1 - clampedCol) * metrics.pitchX;
  const top = metrics.inset + Math.max(0, cell.row) * metrics.pitchY;
  return { left, top };
}

/** Converts a pixel top-left coordinate into the nearest orthogonal `(col, row)` cell. */
export function pixelToNearestCell(
  metrics: DesktopCellMetrics,
  left: number,
  top: number,
): DesktopGridCell {
  const rightOrigin = metrics.insetX + (metrics.cols - 1) * metrics.pitchX;
  const rawCol = Math.round((rightOrigin - left) / metrics.pitchX);
  const rawRow = Math.round((top - metrics.inset) / metrics.pitchY);
  return {
    col: Math.max(0, Math.min(metrics.cols - 1, rawCol)),
    row: Math.max(0, rawRow),
  };
}

const cellKey = (col: number, row: number) => `${col},${row}`;

type Footprint = { readonly columns: number; readonly rows: number };
const singleCell: Footprint = { columns: 1, rows: 1 };

export function widgetFootprint(metrics: DesktopCellMetrics, id: string): Footprint {
  return {
    columns: Math.min(2, metrics.cols),
    rows: ["work", "usage"].includes(id.split(":")[1]!) ? 1 : 2,
  };
}

function fits(cell: DesktopGridCell, span: Footprint, occupied: ReadonlySet<string>) {
  if (cell.col + 1 < span.columns) return false;
  for (let row = cell.row; row < cell.row + span.rows; row++) {
    for (let col = cell.col; col > cell.col - span.columns; col--) {
      if (occupied.has(cellKey(col, row))) return false;
    }
  }
  return true;
}

function occupy(cell: DesktopGridCell, span: Footprint, occupied: Set<string>) {
  for (let row = cell.row; row < cell.row + span.rows; row++) {
    for (let col = cell.col; col > cell.col - span.columns; col--) occupied.add(cellKey(col, row));
  }
}

export function rectOverlaps(
  left: number,
  top: number,
  width: number,
  height: number,
  other: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
): boolean {
  return (
    left < other.right &&
    left + width > other.left &&
    top < other.bottom &&
    top + height > other.top
  );
}

export interface ReservedZone {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Keep every row in the same coordinate space when dragging, saving or cleaning up. */
export function desktopPosition(
  metrics: DesktopCellMetrics,
  left: number,
  top: number,
): DesktopPosition {
  return {
    x: Math.min(1, Math.max(0, left / Math.max(1, metrics.boardWidth - metrics.itemWidth))),
    y: Math.min(1, Math.max(0, top / Math.max(1, metrics.boardHeight - metrics.itemHeight))),
    row: Math.max(0, (top - metrics.inset) / metrics.pitchY),
  };
}

function isCellReserved(
  metrics: DesktopCellMetrics,
  cell: DesktopGridCell,
  zones: ReadonlyArray<ReservedZone>,
  span: Footprint = singleCell,
): boolean {
  if (zones.length === 0) return false;
  const { left, top } = cellPixelOrigin(metrics, cell);
  const width = metrics.itemWidth + (span.columns - 1) * metrics.pitchX;
  const height = metrics.itemHeight + (span.rows - 1) * metrics.pitchY;
  return zones.some((zone) => rectOverlaps(left, top, width, height, zone));
}

/**
 * Finds the nearest unoccupied, unreserved orthogonal cell to `(targetLeft, targetTop)`.
 * Guarantees every item lands on a crisp cross-grid intersection without ever overlapping.
 */
export function findNearestFreeCell(
  metrics: DesktopCellMetrics,
  targetLeft: number,
  targetTop: number,
  occupied: ReadonlySet<string>,
  zones: ReadonlyArray<ReservedZone> = [],
  span: Footprint = singleCell,
): DesktopGridCell {
  const maxRows = Math.max(
    metrics.rows,
    Math.ceil(Math.max(0, targetTop) / metrics.pitchY) + 2,
    ...zones.map((zone) => Math.ceil(zone.bottom / metrics.pitchY) + 2),
    occupied.size + 2,
  );
  let best: DesktopGridCell = { col: 0, row: 0 };
  let bestDist = Infinity;

  for (let row = 0; row < maxRows; row++) {
    for (let col = 0; col < metrics.cols; col++) {
      const candidate = { col, row };
      if (!fits(candidate, span, occupied)) continue;
      if (isCellReserved(metrics, candidate, zones, span)) continue;
      const pos = cellPixelOrigin(metrics, candidate);
      const dist = (pos.left - targetLeft) ** 2 + (pos.top - targetTop) ** 2;
      if (
        dist < bestDist ||
        (dist === bestDist && (row < best.row || (row === best.row && col < best.col)))
      ) {
        best = candidate;
        bestDist = dist;
      }
    }
    if (
      bestDist < Infinity &&
      (metrics.inset + (row + 1) * metrics.pitchY - targetTop) ** 2 > bestDist
    ) {
      break;
    }
  }
  return best;
}

/** Preserve saved cells first, then pack new items from left to right. */
export function layoutOrthogonalDesktop(input: {
  readonly itemIds: ReadonlyArray<string>;
  readonly metrics: DesktopCellMetrics;
  readonly savedCells: Readonly<Record<string, DesktopGridCell>>;
  readonly useSavedCells: boolean;
  readonly fitVisibleRows?: boolean;
  readonly footprints?: Readonly<Record<string, Footprint>>;
  readonly widgetStartRow?: number;
  readonly reservedZones?: ReadonlyArray<ReservedZone>;
}): {
  readonly cells: Record<string, DesktopGridCell>;
  readonly pixels: Record<string, { readonly left: number; readonly top: number }>;
  readonly minHeight: number;
} {
  const { itemIds, metrics, savedCells, useSavedCells } = input;
  const zones = input.reservedZones ?? [];
  const occupied = new Set<string>();
  const cells: Record<string, DesktopGridCell> = {};
  const pixels: Record<string, { left: number; top: number }> = {};
  let maxBottom = 0;

  const commit = (id: string, cell: DesktopGridCell) => {
    const span = input.footprints?.[id] ?? singleCell;
    occupy(cell, span, occupied);
    cells[id] = cell;
    const origin = cellPixelOrigin(metrics, cell);
    pixels[id] = origin;
    maxBottom = Math.max(
      maxBottom,
      origin.top + (span.rows - 1) * metrics.pitchY + metrics.itemHeight + metrics.inset,
    );
  };

  for (const id of itemIds) {
    const widget = input.footprints?.[id];
    if (!useSavedCells && !widget) continue;
    const saved = widget ? savedCells[id] : (savedCells["icon:" + id] ?? savedCells[id]);
    if (!saved) continue;
    const span = widget ?? singleCell;
    const cell = {
      col: Math.min(metrics.cols - 1, saved.col),
      row: Math.min(
        saved.row,
        input.fitVisibleRows
          ? Math.max(0, metrics.rows - span.rows)
          : Math.max(metrics.rows, itemIds.length * 4) + 8,
      ),
    };
    if (
      input.fitVisibleRows &&
      (saved.col >= metrics.cols ||
        cell.row + span.rows > metrics.rows ||
        !fits(cell, span, occupied))
    )
      continue;
    if (fits(cell, span, occupied) && !isCellReserved(metrics, cell, zones, span)) {
      commit(id, cell);
    } else {
      const desired = cellPixelOrigin(metrics, cell);
      commit(id, findNearestFreeCell(metrics, desired.left, desired.top, occupied, zones, span));
    }
  }

  const cursors = new Map<string, number>();
  for (const id of itemIds) {
    if (cells[id]) continue;
    const span = input.footprints?.[id] ?? singleCell;
    const shape = cellKey(span.columns, span.rows);
    let cursor =
      cursors.get(shape) ??
      (input.footprints?.[id] ? (input.widgetStartRow ?? 0) * metrics.cols : 0);
    while (true) {
      const cell = {
        col: metrics.cols - 1 - (cursor % metrics.cols),
        row: Math.floor(cursor / metrics.cols),
      };
      cursor++;
      if (fits(cell, span, occupied) && !isCellReserved(metrics, cell, zones, span)) {
        commit(id, cell);
        cursors.set(shape, cursor);
        break;
      }
    }
  }

  return { cells, pixels, minHeight: maxBottom };
}

/**
 * Clean Up (整理): takes items at arbitrary free pixel coordinates and snaps each to its nearest
 * unoccupied orthogonal cross-grid cell, processing items closest to a cell center first.
 */
export function cleanUpToOrthogonalGrid(input: {
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly left: number;
    readonly top: number;
  }>;
  readonly metrics: DesktopCellMetrics;
  readonly reservedZones?: ReadonlyArray<ReservedZone>;
}): {
  readonly gridPositions: Record<string, DesktopGridCell>;
  readonly positions: Record<string, DesktopPosition>;
} {
  const zones = input.reservedZones ?? [];
  const occupied = new Set<string>();
  const gridPositions: Record<string, DesktopGridCell> = {};
  const positions: Record<string, DesktopPosition> = {};

  const ordered = [...input.items].toSorted((a, b) => {
    const ca = cellPixelOrigin(input.metrics, pixelToNearestCell(input.metrics, a.left, a.top));
    const cb = cellPixelOrigin(input.metrics, pixelToNearestCell(input.metrics, b.left, b.top));
    const da = (ca.left - a.left) ** 2 + (ca.top - a.top) ** 2;
    const db = (cb.left - b.left) ** 2 + (cb.top - b.top) ** 2;
    return da - db;
  });

  for (const item of ordered) {
    const cell = findNearestFreeCell(input.metrics, item.left, item.top, occupied, zones);
    occupied.add(cellKey(cell.col, cell.row));
    gridPositions[item.id] = cell;
    const origin = cellPixelOrigin(input.metrics, cell);
    positions[item.id] = desktopPosition(input.metrics, origin.left, origin.top);
  }
  return { gridPositions, positions };
}

/**
 * 2D spatial arrow-key navigation on the desktop grid: picks the closest visible neighbor in the
 * requested direction cone, preferring items in the same column (`↑/↓`) or same row (`←/→`).
 */
export function findSpatialGridNeighbor(
  items: ReadonlyArray<{ readonly id: string; readonly left: number; readonly top: number }>,
  currentId: string | null,
  direction: Direction,
): string | null {
  if (items.length === 0) return null;
  const current = currentId ? items.find((item) => item.id === currentId) : undefined;
  if (!current) return items[0]!.id;
  const [dx, dy] = arrowDirections[direction];
  let bestId: string | null = null;
  let bestScore = Infinity;

  for (const candidate of items) {
    if (candidate.id === current.id) continue;
    const vx = candidate.left - current.left;
    const vy = candidate.top - current.top;
    const forward = vx * dx + vy * dy;
    if (forward <= 4) continue;
    const lateral = Math.abs(vx * dy - vy * dx);
    // Heavily penalize lateral drift so ↑/↓ stays in column and ←/→ stays in row whenever possible.
    const score = forward + lateral * 3.5;
    if (score < bestScore) {
      bestScore = score;
      bestId = candidate.id;
    }
  }
  return bestId ?? current.id;
}

type Placements = Record<
  string,
  {
    movingLeft: number;
    movingTop: number;
    snapLeft: number | null;
    snapTop: number | null;
    snapCell: DesktopGridCell | null;
    freePos: DesktopPosition | null;
    width: number;
    height: number;
  }
>;

export interface DesktopDragPreview {
  readonly items: Placements;
  readonly folder: string | null;
  readonly stackCategory: string | null;
}

export const idleDesktopDrag: DesktopDragPreview = {
  items: {},
  folder: null,
  stackCategory: null,
};

/** Measure in board coordinates once, before any member of the selection moves. */
export function measureDesktopDrag(
  item: HTMLElement,
  metrics: DesktopCellMetrics,
  reservedZones: ReadonlyArray<ReservedZone> = [],
) {
  const board = item.closest<HTMLElement>("[data-pac-layout-board]")!;
  const bounds = board.getBoundingClientRect();
  const scaleX = bounds.width / (board.offsetWidth || 1) || 1;
  const scaleY = bounds.height / (board.offsetHeight || 1) || 1;
  const selectedIcon = '[data-pac-desktop-icon][aria-pressed="true"]';
  const group = Boolean(item.querySelector(selectedIcon));
  const members: Array<{
    id: string;
    left: number;
    top: number;
    width: number;
    height: number;
    cell: DesktopGridCell;
  }> = [];
  const occupiedCells = new Set<string>();
  const folders: Array<{ path: string; rect: DOMRect }> = [];

  for (const element of board.querySelectorAll<HTMLElement>(
    "[data-layout-item], [data-desktop-stack]",
  )) {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const left = (box.left - bounds.left) / scaleX;
    const top = (box.top - bounds.top) / scaleY;
    const width = box.width / scaleX;
    const height = box.height / scaleY;
    const cell = pixelToNearestCell(metrics, left, top);
    if (element === item || (group && element.querySelector(selectedIcon))) {
      members.push({
        id: element.dataset.layoutItem!,
        left,
        top,
        width,
        height,
        cell,
      });
    } else {
      occupy(
        cell,
        element.dataset.layoutItem?.startsWith("widget:")
          ? widgetFootprint(metrics, element.dataset.layoutItem)
          : singleCell,
        occupiedCells,
      );
      const folder = element.querySelector<HTMLElement>("[data-desktop-folder]");
      if (folder) {
        const hit = folder.getBoundingClientRect();
        folders.push({
          path: folder.dataset.desktopFolder!,
          rect: new DOMRect(
            (hit.left - bounds.left) / scaleX,
            (hit.top - bounds.top) / scaleY,
            hit.width / scaleX,
            hit.height / scaleY,
          ),
        });
      }
    }
  }

  const anchor = members.find((m) => m.id === item.dataset.layoutItem) ?? members[0];
  return {
    board,
    origin: bounds,
    scaleX,
    scaleY,
    metrics,
    reservedZones,
    members,
    anchor,
    occupiedCells,
    folders,
  };
}

export function desktopDragPreview(
  drag: ReturnType<typeof measureDesktopDrag>,
  dxClient: number,
  dyClient: number,
  options: {
    readonly mode: "snap" | "none" | "locked";
    readonly pointer?: { readonly x: number; readonly y: number };
    readonly windowFolder?: string;
  },
): DesktopDragPreview {
  const { board, members, anchor, metrics, occupiedCells, reservedZones } = drag;
  if (!members.length || !anchor) return idleDesktopDrag;
  const bounds = board.getBoundingClientRect();
  const scaleX = bounds.width / (board.offsetWidth || 1) || 1;
  const scaleY = bounds.height / (board.offsetHeight || 1) || 1;
  const dx = (dxClient + drag.origin.left - bounds.left) / scaleX;
  const dy = (dyClient + drag.origin.top - bounds.top) / scaleY;

  const pointer = options.pointer;
  const localPointer = pointer && {
    x: (pointer.x - bounds.left) / scaleX,
    y: (pointer.y - bounds.top) / scaleY,
  };

  const folder =
    options.windowFolder ??
    (localPointer &&
      drag.folders.find(
        ({ rect }) =>
          localPointer.x >= rect.left &&
          localPointer.x < rect.right &&
          localPointer.y >= rect.top &&
          localPointer.y < rect.bottom,
      )?.path);

  const result: Placements = {};
  if (folder !== undefined || options.mode === "locked") {
    for (const member of members) {
      result[member.id] = {
        movingLeft: member.left + dx,
        movingTop: member.top + dy,
        snapLeft: null,
        snapTop: null,
        snapCell: null,
        freePos: null,
        width: member.width,
        height: member.height,
      };
    }
    return {
      items: result,
      folder: folder ?? null,
      stackCategory: null,
    };
  }

  if (options.mode === "none") {
    for (const member of members) {
      const clampedLeft = Math.max(
        metrics.inset,
        Math.min(metrics.boardWidth - metrics.inset - member.width, member.left + dx),
      );
      const clampedTop = Math.max(
        metrics.inset,
        Math.min(
          Math.max(metrics.boardHeight - metrics.inset - member.height, metrics.inset),
          member.top + dy,
        ),
      );
      result[member.id] = {
        movingLeft: member.left + dx,
        movingTop: member.top + dy,
        snapLeft: null,
        snapTop: null,
        snapCell: null,
        freePos: desktopPosition(metrics, clampedLeft, clampedTop),
        width: member.width,
        height: member.height,
      };
    }
    return { items: result, folder: null, stackCategory: null };
  }

  // `mode === "snap"`: snap anchor and all selected members to nearest free orthogonal cross-grid cells!
  const taken = new Set(occupiedCells);
  const anchorTargetLeft = anchor.left + dx;
  const anchorTargetTop = anchor.top + dy;
  const anchorSnap = findNearestFreeCell(
    metrics,
    anchorTargetLeft,
    anchorTargetTop,
    taken,
    reservedZones,
    anchor.id.startsWith("widget:") ? widgetFootprint(metrics, anchor.id) : singleCell,
  );
  const deltaCol = anchorSnap.col - anchor.cell.col;
  const deltaRow = anchorSnap.row - anchor.cell.row;

  // Assign anchor first, then peers preserving relative `(Δcol, Δrow)` formation when free, else nearest free cell.
  const orderedMembers = [anchor, ...members.filter((m) => m !== anchor)];
  for (const member of orderedMembers) {
    let targetCell: DesktopGridCell;
    if (member === anchor) {
      targetCell = anchorSnap;
    } else {
      const preferred = {
        col: Math.max(0, Math.min(metrics.cols - 1, member.cell.col + deltaCol)),
        row: Math.max(0, member.cell.row + deltaRow),
      };
      if (
        !taken.has(cellKey(preferred.col, preferred.row)) &&
        !isCellReserved(metrics, preferred, reservedZones)
      ) {
        targetCell = preferred;
      } else {
        targetCell = findNearestFreeCell(
          metrics,
          member.left + dx,
          member.top + dy,
          taken,
          reservedZones,
        );
      }
    }
    taken.add(cellKey(targetCell.col, targetCell.row));
    const snapOrigin = cellPixelOrigin(metrics, targetCell);
    result[member.id] = {
      movingLeft: member.left + dx,
      movingTop: member.top + dy,
      snapLeft: snapOrigin.left,
      snapTop: snapOrigin.top,
      snapCell: targetCell,
      freePos: null,
      width: member.width,
      height: member.height,
    };
  }

  return { items: result, folder: null, stackCategory: null };
}

/* Legacy exports preserved for unit tests that validate low-level board boundary fitting. */
function axisStops(room: number, inset: number, step: number) {
  const stops = [0];
  for (let offset = inset; offset < room; offset += step) stops.push(offset);
  if (room > 0) stops.push(room);
  return stops;
}

function occupiedBoxes(board: HTMLElement, item: HTMLElement) {
  return Array.from(board.querySelectorAll<HTMLElement>("[data-layout-item]"))
    .filter((other) => other !== item)
    .map((other) => other.getBoundingClientRect())
    .filter((other) => other.width > 0 && other.height > 0);
}

function overlaps(left: number, top: number, box: DOMRect, other: DOMRect) {
  return (
    left < other.right &&
    left + box.width > other.left &&
    top < other.bottom &&
    top + box.height > other.top
  );
}

export function snapDesktopItem(
  item: HTMLElement,
  requested: DesktopPosition | Direction,
  gridStep: DesktopGridStep = DEFAULT_APPEARANCE.gridStep,
): DesktopPosition | null {
  const board = item.closest<HTMLElement>("[data-pac-layout-board]")!;
  const bounds = board.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  const scale = bounds.width / (board.offsetWidth || 1) || 1;
  return nearestDesktopPosition(
    bounds,
    box,
    occupiedBoxes(board, item),
    requested,
    gridStep,
    scale,
  );
}

export function fitDesktopIcons(
  board: HTMLElement,
  saved: Readonly<Record<string, DesktopPosition>>,
  gridStep: DesktopGridStep,
): Record<string, DesktopPosition> {
  const result: Record<string, DesktopPosition> = {};
  if (Object.keys(saved).length === 0) return result;
  const bounds = board.getBoundingClientRect();
  const items = [...board.querySelectorAll<HTMLElement>("[data-layout-item]")]
    .map((node) => {
      const id = node.dataset.layoutItem!;
      const automatic = id.startsWith("icon:") && !saved[id];
      const box = (automatic ? node.parentElement! : node).getBoundingClientRect();
      return { id, automatic, box };
    })
    .filter(({ box }) => box.width > 0 && box.height > 0);
  const occupied = items.filter((item) => !item.automatic).map((item) => item.box);
  const displaced = items.filter(
    ({ automatic, box }) =>
      automatic && occupied.some((other) => overlaps(box.left, box.top, box, other)),
  );
  if (!displaced.length) return result;
  const displacedIds = new Set(displaced.map((item) => item.id));
  occupied.push(
    ...items.filter((item) => item.automatic && !displacedIds.has(item.id)).map((item) => item.box),
  );
  const scale = bounds.width / (board.offsetWidth || 1) || 1;
  for (const { id, box } of displaced) {
    const roomX = bounds.width - box.width;
    const roomY = bounds.height - box.height;
    const home = {
      x: (box.left - bounds.left) / (roomX || 1),
      y: (box.top - bounds.top) / (roomY || 1),
    };
    const next = nearestDesktopPosition(bounds, box, occupied, home, gridStep, scale);
    if (!next) continue;
    result[id] = next;
    occupied.push(
      new DOMRect(bounds.left + next.x * roomX, bounds.top + next.y * roomY, box.width, box.height),
    );
  }
  return result;
}

function nearestDesktopPosition(
  bounds: DOMRect,
  box: DOMRect,
  occupied: readonly DOMRect[],
  requested: DesktopPosition | Direction,
  gridStep: DesktopGridStep,
  scale: number,
): DesktopPosition | null {
  if (!box.width || !box.height || box.width > bounds.width || box.height > bounds.height)
    return null;
  const roomX = bounds.width - box.width;
  const roomY = bounds.height - box.height;
  let best: { x: number; y: number } | null = null;
  let distance = Infinity;
  const step = gridStep * scale;
  const inset = 24 * scale;
  const currentX = box.left - bounds.left;
  const currentY = box.top - bounds.top;
  const [dx, dy] = typeof requested === "string" ? arrowDirections[requested] : [0, 0];
  const requestedX = typeof requested === "string" ? currentX + dx * step : requested.x * roomX;
  const requestedY = typeof requested === "string" ? currentY + dy * step : requested.y * roomY;
  const nearestFirst = (stops: number[], target: number) =>
    stops.sort((a, b) => Math.abs(a - target) - Math.abs(b - target));
  const columns = nearestFirst(axisStops(roomX, inset, step), requestedX);
  const rows = nearestFirst(axisStops(roomY, inset, step), requestedY);
  for (const y of rows) {
    const vertical = (y - requestedY) ** 2;
    if (vertical > distance) break;
    for (const x of columns) {
      const squared = (x - requestedX) ** 2 + vertical;
      if (squared > distance) break;
      if (typeof requested === "string" && (x - currentX) * dx + (y - currentY) * dy < 1) continue;
      if (squared === distance && best && (y > best.y || (y === best.y && x >= best.x))) continue;
      if (occupied.some((other) => overlaps(bounds.left + x, bounds.top + y, box, other))) continue;
      best = { x, y };
      distance = squared;
    }
  }
  return best && { x: best.x / (roomX || 1), y: best.y / (roomY || 1) };
}
