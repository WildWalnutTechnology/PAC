import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { RenameInput } from "./RenameInput";
import { usePacApi } from "../usePacApi";
import { FileFormatIcon, FileGridPalette } from "./FileFormatIcon";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { FileFolderIcon } from "./FileFolderIcon";
import { PhoneFileArt } from "./PhoneFileArt";
import { FolderContentsIcon } from "./FolderContentsIcon";
/** The listing in its two looks (list, grid) and the 回收站 table. */
import type { FileEntry, FileRoot } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  ClockIcon,
  EllipsisIcon,
  Loader2Icon,
  RotateCcwIcon,
} from "lucide-react";
import {
  Activity,
  createContext,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useItemMenuGesture } from "../touch/useItemMenuGesture";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import type { PacApiError } from "../api";
import { PacFileRowsSkeleton, PacSkeleton } from "../PacSkeletons";
import { beginDrag, dropTarget, endDrag, useDragStore } from "./dragMove";
import { useLocationLabel, useFileParentLabel } from "./labels";
import {
  fileDisplayName,
  isAppShortcut,
  daysAgo,
  daysLeft,
  type FileSort,
  formatSize,
  isAgentSource,
  moveBlocked,
  parentPath,
  type Selection,
  type SortKey,
} from "./files.logic";
import {
  FileGridName,
  FileTagDot,
  FilePreviewArt,
  KindIcon,
  SourceText,
  useDayStampFormatter,
  AgentMark,
} from "./parts";

type Modifiers = { readonly toggle?: boolean; readonly range?: boolean };

/** A file on its way up, shown where it will land. */
interface UploadingRow {
  readonly path: string;
  readonly name: string;
  readonly folder: boolean;
  readonly size: number;
  readonly loaded: number;
}

interface ListProps {
  readonly entries: ReadonlyArray<FileEntry>;
  readonly uploading: ReadonlyArray<UploadingRow>;
  readonly selection: Selection;
  readonly selecting?: boolean;
  readonly now: number;
  readonly loading: boolean;
  readonly error: PacApiError | null;
  readonly empty: ReactNode;
  readonly onSelect: (entry: FileEntry, modifiers: Modifiers) => void;
  readonly onOpen: (entry: FileEntry) => void;
  readonly onMenu: (entry: FileEntry, point: { readonly x: number; readonly y: number }) => void;
  readonly onClear: () => void;
  readonly onRetry: () => void;
  /** What a drag that starts on this entry carries: it alone, or the whole selection. */
  readonly dragged: (entry: FileEntry) => ReadonlyArray<FileEntry>;
  /** Dropped on a folder of the listing. */
  readonly onMoveInto: (entries: ReadonlyArray<FileEntry>, folder: FileEntry) => void;
  /** Files from the device dropped on a folder of the listing. */
  readonly onUploadInto: (transfer: DataTransfer, folder: FileEntry) => void;
  /** The pointer rests on a folder: its listing can be read ahead. */
  readonly onHoverFolder: (entry: FileEntry) => void;
}

const modifiersOf = (event: MouseEvent) => ({
  toggle: event.metaKey || event.ctrlKey,
  range: event.shiftKey,
});

export const FileWindowVisible = createContext<boolean | null>(null);

function ListState(props: {
  readonly loading: boolean;
  readonly error: PacApiError | null;
  readonly skeleton: ReactNode;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}) {
  if (props.error) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-16 text-center text-sm text-muted-foreground">
        <p>{props.error.message}</p>
        <button
          type="button"
          onClick={props.onRetry}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-xs text-foreground hover:bg-foreground/5"
        >
          <RotateCcwIcon size={12} />
          <T>Try again</T>
        </button>
      </div>
    );
  }
  if (props.loading) return props.skeleton;
  // Measuring a hidden grid treats every row as zero height, mounting the
  // whole folder. Pause just the rows, keeping navigation and file watches live.
  const visible = use(FileWindowVisible);
  if (visible === null) return props.children;
  return <Activity mode={visible ? "visible" : "hidden"}>{props.children}</Activity>;
}

/** What every entry of the listing does with the pointer: select, open, menu, drag, drop. */
function useEntryHandlers(props: ListProps) {
  const compact = usePacCompact();
  const touch = usePaperTouch();
  const { bind, cancelHold, pointerType } = useItemMenuGesture("data-path", props.onMenu);
  const api = usePacApi();
  const dragging = useDragStore((state) => state.dragging);
  const over = useDragStore((state) => state.over);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (entry: FileEntry, draggable: boolean) => {
    const isFolder = entry.type === "dir";
    const key = `entry:${entry.path}`;
    return {
      dropping: over === key,
      lifted: dragging?.some((other) => other.path === entry.path) === true,
      handlers: {
        draggable: draggable && !props.selecting,
        "data-pac-file-drop-directory": isFolder ? entry.path : undefined,
        ...bind(entry, draggable),
        onClick: (event: MouseEvent) => {
          if (props.selecting) {
            props.onSelect(entry, { toggle: true });
            return;
          }
          const modifiers = modifiersOf(event);
          props.onSelect(entry, modifiers);
          const tap = pointerType.current === "touch" || pointerType.current === "pen";
          if (draggable && (compact || (touch && tap)) && !modifiers.toggle && !modifiers.range) {
            props.onOpen(entry);
          }
        },
        onDoubleClick: () => {
          if (draggable && !compact && (!touch || pointerType.current === "mouse"))
            props.onOpen(entry);
        },
        onDragStart: (event: DragEvent) => {
          cancelHold();
          beginDrag(event, props.dragged(entry), api);
        },
        onDragEnd: endDrag,
        ...(isFolder
          ? {
              ...dropTarget(
                api,
                key,
                (entries) => moveBlocked(entries, entry.path) === null,
                (entries) => props.onMoveInto(entries, entry),
                (transfer) => props.onUploadInto(transfer, entry),
              ),
              onMouseEnter: () => {
                hover.current = setTimeout(() => props.onHoverFolder(entry), 120);
              },
              onMouseLeave: () => {
                if (hover.current !== null) clearTimeout(hover.current);
              },
            }
          : {}),
      },
    };
  };
}

const percentOf = (row: UploadingRow) =>
  row.size === 0 ? 0 : Math.min(100, Math.floor((row.loaded / row.size) * 100));

function SortHeader(props: {
  readonly column: SortKey;
  readonly sort: FileSort | null;
  readonly onSort: (key: SortKey) => void;
  readonly className: string;
  readonly alignEnd?: boolean;
  readonly children: ReactNode;
}) {
  const active = props.sort?.key === props.column;
  const Arrow = props.sort?.descending ? ArrowDownIcon : ArrowUpIcon;
  return (
    <span
      role="columnheader"
      aria-sort={active ? (props.sort?.descending ? "descending" : "ascending") : "none"}
      className={props.className}
    >
      <button
        type="button"
        onClick={() => props.onSort(props.column)}
        className={cn(
          "-mx-1 inline-flex h-6 items-center gap-1 rounded px-1 hover:bg-foreground/5 hover:text-foreground",
          active ? "text-foreground" : "",
          props.alignEnd ? "flex-row-reverse" : "",
        )}
      >
        {props.children}
        {active ? <Arrow aria-hidden size={11} /> : null}
      </button>
    </span>
  );
}

function useFileWindow(
  props: ListProps & { readonly renaming: string | null },
  leadingItems = 0,
  columns = 1,
) {
  const windowed = props.entries.length + leadingItems > 60;
  const list = useRef<LegendListRef>(null);
  const host = useRef<HTMLDivElement>(null);
  const nativeOffset = useRef(0);
  const visible = use(FileWindowVisible);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moving the desktop between slots resets DOM scroll. LegendList already tracks its offset, smaller folders scroll the host directly.
  useLayoutEffect(() => {
    if (visible !== true) return;
    const viewport = windowed ? list.current?.getScrollableNode() : host.current;
    if (!viewport) return;
    const top = list.current?.getState().scroll ?? nativeOffset.current;
    if (top > 0) viewport.scrollTop = top;
    if (windowed) return;
    const remember = () => {
      nativeOffset.current = viewport.scrollTop;
    };
    viewport.addEventListener("scroll", remember, { passive: true });
    return () => viewport.removeEventListener("scroll", remember);
  }, [visible, windowed]);
  const target =
    props.renaming ?? (props.selection.paths.size === 1 ? props.selection.anchor : null);
  const index = windowed && target ? props.entries.findIndex((entry) => entry.path === target) : -1;
  const targetIndex = index >= 0 ? Math.floor((index + leadingItems) / columns) : -1;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keyboard selection and file reveals can point outside the mounted rows.
  useEffect(() => {
    if (targetIndex >= 0)
      void list.current?.scrollIndexIntoView({ index: targetIndex, animated: false });
  }, [targetIndex]);
  const options = windowed
    ? {
        ref: list,
        initialScrollIndex: Math.max(0, targetIndex),
        ...(props.renaming && targetIndex >= 0 ? { alwaysRender: { indices: [targetIndex] } } : {}),
      }
    : null;
  return { host, windowed: options };
}

export function FileList(
  props: ListProps & {
    readonly renaming: string | null;
    readonly onRename: (entry: FileEntry, name: string) => void;
    readonly sort: FileSort | null;
    readonly onSort: (key: SortKey) => void;
  },
) {
  const gt = useGT();
  const phone = usePacCompact();
  const formatDay = useDayStampFormatter(props.now, phone);
  const entryProps = useEntryHandlers(props);
  const touch = usePaperTouch();
  const parentLabel = useFileParentLabel();
  const renderRow = (entry: FileEntry, index: number) => {
    const stamp = formatDay(entry.mtime);
    const selected = props.selection.paths.has(entry.path);
    const renaming = props.renaming === entry.path;
    const { dropping, lifted, handlers } = entryProps(entry, !renaming);
    return (
      <div
        key={entry.path}
        role="row"
        aria-rowindex={index + 2}
        aria-selected={selected}
        data-path={entry.path}
        {...handlers}
        className={cn(
          "flex h-11 cursor-default items-center gap-3 rounded-md px-3 text-sm select-none @max-[449px]/files:h-15 @max-[449px]/files:rounded-none @max-[449px]/files:border-b @max-[449px]/files:border-foreground/6 @max-[449px]/files:text-base",
          touch ? "min-h-12" : "@min-[600px]/files:h-9",
          dropping
            ? "bg-info/15 ring-2 ring-info/70 ring-inset"
            : selected
              ? "bg-foreground/10"
              : "hover:bg-foreground/4",
          lifted ? "opacity-45" : "",
        )}
      >
        <span role="gridcell" className="flex min-w-0 flex-1 items-center gap-2.5">
          {phone ? (
            <span data-pac-files-thumbnail="">
              <PhoneFileArt entry={entry} />
            </span>
          ) : touch && entry.type === "file" && !isAppShortcut(entry) ? (
            <span className="grid w-8 shrink-0 place-items-center" data-pac-touch-format="">
              <FileFormatIcon entry={entry} size={31} />
            </span>
          ) : (
            <KindIcon entry={entry} />
          )}
          {renaming ? (
            <RenameInput
              name={fileDisplayName(entry)}
              keepExtension={entry.type !== "dir" && !isAppShortcut(entry)}
              onDone={(name) => props.onRename(entry, name)}
            />
          ) : (
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{fileDisplayName(entry)}</span>
              {/* A phone shows the details under the name, as iOS Files does. */}
              <span className="hidden truncate text-xs text-muted-foreground tabular-nums @max-[449px]/files:block">
                {[
                  touch && !phone && parentLabel(entry.path),
                  stamp,
                  entry.type === "file" && formatSize(entry.size),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          )}
        </span>
        <span role="gridcell" className="hidden w-[150px] shrink-0 text-xs @min-[600px]/files:flex">
          <SourceText source={entry.type === "dir" ? undefined : entry.source} />
        </span>
        <span
          role="gridcell"
          className="w-[96px] shrink-0 text-xs text-muted-foreground @max-[449px]/files:hidden"
        >
          {stamp}
        </span>
        <span
          role="gridcell"
          className="w-[64px] shrink-0 text-right text-xs text-muted-foreground tabular-nums @max-[449px]/files:hidden"
        >
          {entry.type === "dir" ? "–" : formatSize(entry.size)}
        </span>
        {phone && entry.tags?.[0] && <FileTagDot name={entry.tags[0]} />}
        {props.selecting ? (
          <FileSelectionMark selected={selected} />
        ) : entry.type === "dir" ? (
          <ChevronRightIcon
            aria-hidden
            size={18}
            className="hidden shrink-0 text-muted-foreground/60 @max-[449px]/files:block"
          />
        ) : null}
      </div>
    );
  };
  const uploads = props.uploading.map((row) => (
    <div
      key={`uploading:${row.path}`}
      aria-label={gt`Uploading ${{ name: row.name }}`}
      className="relative flex h-9 items-center gap-3 overflow-hidden rounded-md px-3 text-sm text-muted-foreground"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        {row.folder ? (
          <FileFolderIcon size={16} className="shrink-0" />
        ) : (
          <KindIcon entry={{ name: row.name, type: "file" }} />
        )}
        <span className="truncate">{row.name}</span>
      </span>
      <span className="w-[150px] shrink-0 text-xs max-[599px]:w-auto">
        {gt`Uploading… ${{ percent: percentOf(row) }}%`}
      </span>
      <span className="w-[96px] shrink-0 text-xs" />
      <span className="w-[64px] shrink-0 text-right text-xs tabular-nums">
        {formatSize(row.size)}
      </span>
      <span
        aria-hidden
        className="absolute bottom-0 left-3 h-0.5 rounded-full bg-info transition-[width]"
        style={{ width: `calc((100% - 1.5rem) * ${percentOf(row) / 100})` }}
      />
    </div>
  ));
  const { host, windowed } = useFileWindow(props);
  return (
    <div
      data-pac-files-list={phone ? "" : undefined}
      className="flex min-h-0 flex-1 flex-col px-3"
      role="grid"
      aria-multiselectable
      aria-rowcount={props.entries.length + 1}
    >
      <div
        role="row"
        className="flex h-8 shrink-0 items-center gap-3 border-b border-border px-3 text-xs text-muted-foreground @max-[449px]/files:hidden"
      >
        <SortHeader
          column="name"
          sort={props.sort}
          onSort={props.onSort}
          className="min-w-0 flex-1"
        >
          <T>Name</T>
        </SortHeader>
        <span role="columnheader" className="hidden w-[150px] shrink-0 @min-[600px]/files:block">
          <T>Source</T>
        </span>
        <SortHeader
          column="mtime"
          sort={props.sort}
          onSort={props.onSort}
          className="w-[96px] shrink-0"
        >
          <T>Modified</T>
        </SortHeader>
        <SortHeader
          column="size"
          sort={props.sort}
          onSort={props.onSort}
          className="flex w-[64px] shrink-0 justify-end"
          alignEnd
        >
          <T>Size</T>
        </SortHeader>
      </div>
      <div
        ref={host}
        role="rowgroup"
        tabIndex={phone && !windowed ? 0 : undefined}
        className={cn("min-h-0 flex-1", windowed ? "overflow-hidden" : "overflow-y-auto pt-1 pb-6")}
        onClick={(event) => {
          if (
            event.target === event.currentTarget ||
            (windowed && !(event.target as Element).closest("[data-path]"))
          )
            props.onClear();
        }}
      >
        <ListState
          loading={props.loading}
          error={props.error}
          skeleton={<PacFileRowsSkeleton />}
          onRetry={props.onRetry}
        >
          {windowed ? (
            <LegendList<FileEntry>
              role="rowgroup"
              tabIndex={phone ? 0 : undefined}
              {...windowed}
              data={props.entries}
              keyExtractor={(entry) => entry.path}
              renderItem={({ item, index }) => renderRow(item, index)}
              extraData={renderRow}
              ListHeaderComponent={uploads.length ? <>{uploads}</> : null}
              estimatedItemSize={phone ? 70 : touch ? 48 : 36}
              drawDistance={180}
              recycleItems={false}
              style={{ paddingTop: 4, paddingBottom: 24 }}
              className="h-full min-h-0 overflow-x-hidden"
            />
          ) : (
            <>
              {uploads}
              {props.entries.length ? props.entries.map(renderRow) : !uploads.length && props.empty}
            </>
          )}
        </ListState>
      </div>
    </div>
  );
}

export const GRID_CLASS =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,104px),1fr))] gap-x-4 gap-y-5";

// Match GRID_CLASS when the virtual list owns each row separately.
const GRID_ITEM_MIN_WIDTH = 104;
const GRID_COLUMN_GAP = 16;

export const GRID_ITEM_CLASS =
  "flex min-w-0 cursor-default flex-col items-center gap-2 rounded-lg p-1 text-center select-none aria-selected:[&_[data-file-grid-icon]]:bg-foreground/12 aria-selected:[&_[data-file-grid-name]]:bg-pac-file-selection aria-selected:[&_[data-file-grid-name]]:text-white";

function FileSelectionMark({ selected }: { readonly selected: boolean }) {
  return selected ? (
    <CircleCheckIcon aria-hidden size={22} className="shrink-0 fill-foreground text-background" />
  ) : (
    <CircleIcon aria-hidden size={22} className="shrink-0 text-muted-foreground/60" />
  );
}

export function GridSkeleton() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading`}
      data-pac-skeleton-group=""
      className={cn(GRID_CLASS, "text-foreground")}
    >
      {Array.from({ length: 10 }, (_, index) => (
        <div
          key={index}
          className="flex flex-col items-center gap-2 p-1"
          style={{ opacity: 1 - index / 14 }}
        >
          <div className="grid h-20 w-full place-items-center">
            <PacSkeleton
              index={index}
              className="h-12 w-[60px] max-w-full"
              style={{ borderRadius: 8 }}
            />
          </div>
          <PacSkeleton index={index} className="my-1 h-3 w-3/5" />
        </div>
      ))}
    </div>
  );
}

function columnsForWidth(width: number, phone: boolean) {
  if (phone && width < 500) return 3;
  return Math.max(
    1,
    Math.floor((width + GRID_COLUMN_GAP) / (GRID_ITEM_MIN_WIDTH + GRID_COLUMN_GAP)),
  );
}

/** Keep the accessible rows in sync with the visual columns for small folders too. */
export function FileGridRows<T>({
  items,
  renderItem,
  label,
  list = false,
  multiple = false,
  measureFirst = false,
}: {
  readonly items: readonly T[];
  readonly renderItem: (item: T, column: number) => ReactNode;
  readonly label: string;
  readonly list?: boolean;
  readonly multiple?: boolean;
  /** Device previews and explicit reveals need their cells in the parent's first effect. */
  readonly measureFirst?: boolean;
}) {
  const phone = usePacCompact();
  // Measure the empty grid first. Guessing a column count moves previews to
  // different row parents after layout, remounting their icons and observers.
  const [widthColumns, setWidthColumns] = useState(measureFirst ? 0 : phone ? 3 : 1);
  const columns = list ? 1 : widthColumns;
  const rowCount = columns ? Math.ceil(items.length / columns) : 0;
  const grid = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- group cells before paint, or when a hidden panel first has a width.
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element || list) return;
    const resize = (width: number) => {
      if (width > 0) setWidthColumns(columnsForWidth(width, phone));
    };
    resize(element.clientWidth);
    return observeResize(element, ([entry]) => {
      if (entry) resize(entry.contentRect.width);
    });
  }, [list, phone]);
  return (
    <div
      role="grid"
      aria-label={label}
      aria-multiselectable={multiple || undefined}
      ref={grid}
      className={cn("flex flex-col", !list && "gap-y-5")}
    >
      {Array.from({ length: rowCount }, (_, index) => {
        const start = index * columns;
        return (
          <div
            key={start}
            role="row"
            className="grid gap-x-4"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {items.slice(start, start + columns).map(renderItem)}
          </div>
        );
      })}
    </div>
  );
}

export function FileGrid(
  props: ListProps & {
    readonly scope: string | null;
    readonly fileCount: number;
    readonly renaming: string | null;
    readonly onRename: (entry: FileEntry, name: string) => void;
  },
) {
  const gt = useGT();
  const entryProps = useEntryHandlers(props);
  const phone = usePacCompact();
  const formatDay = useDayStampFormatter(props.now, phone);

  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const columns = viewport ? columnsForWidth(viewport.width, phone) : 0;
  // Give the virtual list real dimensions on its first render. A parent that
  // starts hidden can only be measured when it becomes visible.
  const measure = (node: HTMLDivElement | null) => {
    if (!node) return;
    const { width, height } = node.getBoundingClientRect();
    if (width > 0 && height > 0) {
      setViewport({ width, height });
      return;
    }
    return observeResize(node, ([entry]) => {
      const rect = entry?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setViewport({ width: rect.width, height: rect.height });
      }
    });
  };
  const api = usePacApi();
  const { host, windowed } = useFileWindow(props, props.uploading.length, columns || 1);
  const items = props.uploading.length ? [...props.uploading, ...props.entries] : props.entries;
  const renderUpload = (row: UploadingRow) => (
    <div
      key={`uploading:${row.path}`}
      role="gridcell"
      aria-label={gt`Uploading ${{ name: row.name }}`}
      className="flex min-w-0 flex-col items-center gap-2 p-1 text-center text-muted-foreground"
    >
      <div className="relative grid size-20 max-w-full place-items-center">
        <span className="text-sm tabular-nums">{`${percentOf(row)}%`}</span>
        <span
          aria-hidden
          className="absolute inset-x-2 bottom-3 h-0.5 overflow-hidden rounded-full bg-info/15"
        >
          <span
            className="block h-full bg-info transition-[width]"
            style={{ width: `${percentOf(row)}%` }}
          />
        </span>
      </div>
      <div className="flex w-full min-w-0 flex-col gap-0.5 text-sm">
        <SharedTooltipTrigger render={<span className="truncate" />} label={row.name}>
          {row.name}
        </SharedTooltipTrigger>
        <span className="text-xs">{gt`Uploading… ${{ percent: percentOf(row) }}%`}</span>
      </div>
    </div>
  );
  const renderEntry = (entry: FileEntry, index: number) => {
    const selected = props.selection.paths.has(entry.path);
    const renaming = props.renaming === entry.path;
    const { dropping, lifted, handlers } = entryProps(entry, !renaming);
    const renameInput = renaming ? (
      <RenameInput
        name={fileDisplayName(entry)}
        keepExtension={entry.type !== "dir" && !isAppShortcut(entry)}
        className="w-full flex-none text-center"
        onDone={(name) => props.onRename(entry, name)}
      />
    ) : undefined;
    return (
      <div
        key={entry.path}
        role="gridcell"
        aria-colindex={windowed ? index + 1 : undefined}
        aria-selected={selected}
        data-path={entry.path}
        {...handlers}
        className={cn(
          GRID_ITEM_CLASS,
          props.selecting && "relative aria-selected:[&_[data-file-grid-icon]]:bg-foreground/5",
          dropping && "bg-info/15 ring-2 ring-info",
          lifted ? "opacity-45" : "",
        )}
      >
        {entry.type === "dir" ? (
          <FolderContentsIcon
            entry={entry}
            scope={props.scope}
            onVisible={props.onHoverFolder}
            nameSlot={renameInput}
          />
        ) : phone ? (
          <>
            <div data-file-grid-icon="">
              <PhoneFileArt entry={entry} large />
            </div>
            {renameInput ?? <FileGridName name={fileDisplayName(entry)} />}
            <span data-pac-files-caption="">{formatDay(entry.mtime)}</span>
          </>
        ) : (
          <>
            <div
              data-file-grid-icon=""
              className="flex h-24 w-28 max-w-full items-center justify-center rounded-lg"
            >
              <div className="flex size-20 max-w-full items-center justify-center overflow-hidden rounded-sm">
                <FilePreviewArt api={api} entry={entry} size={256} variant="grid" />
              </div>
            </div>
            {renameInput ?? <FileGridName name={fileDisplayName(entry)} />}
          </>
        )}
        {props.selecting && (
          <span className="absolute top-1 right-1 rounded-full bg-background">
            <FileSelectionMark selected={selected} />
          </span>
        )}
      </div>
    );
  };
  // Measure whole CSS rows. A two-line name or folder count determines the height
  // of its own row, without a separate observer and placeholder for every icon.
  const rows =
    windowed && columns > 0
      ? Array.from({ length: Math.ceil(items.length / columns) }, (_, index) => index * columns)
      : [];
  const renderRow = ({ item: start, index }: { item: number; index: number }) => (
    <div
      role="row"
      aria-rowindex={index + 1}
      className="grid gap-x-4 pb-5"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {items
        .slice(start, start + columns)
        .map((entry, column) =>
          "type" in entry ? renderEntry(entry, column) : renderUpload(entry),
        )}
    </div>
  );
  return (
    <div
      ref={host}
      tabIndex={phone && !windowed ? 0 : undefined}
      data-pac-files-grid={phone ? "" : undefined}
      className={cn(
        "min-h-0 flex-1 px-6 @max-[449px]/files:px-4",
        windowed ? "overflow-hidden" : "overflow-y-auto pt-1 pb-6",
      )}
      onClick={(event) => {
        if (
          event.target === event.currentTarget ||
          (windowed && !(event.target as Element).closest("[data-path]"))
        )
          props.onClear();
      }}
    >
      <ListState
        loading={props.loading}
        error={props.error}
        skeleton={<GridSkeleton />}
        onRetry={props.onRetry}
      >
        {items.length === 0 ? (
          props.empty
        ) : windowed && !viewport ? (
          <div className="h-full" ref={measure} />
        ) : (
          <FileGridPalette count={props.fileCount}>
            {windowed && viewport ? (
              <LegendList<number>
                tabIndex={phone ? 0 : undefined}
                aria-label={gt`Files`}
                {...windowed}
                role="grid"
                aria-multiselectable
                aria-colcount={columns || undefined}
                aria-rowcount={rows.length}
                data={rows}
                keyExtractor={(start) => String(start)}
                renderItem={renderRow}
                extraData={renderRow}
                showImmediately
                estimatedListSize={viewport}
                onLayout={({ nativeEvent }) => {
                  const { width, height } = nativeEvent.layout;
                  if (width > 0 && height > 0 && columnsForWidth(width, phone) !== columns)
                    setViewport({ width, height });
                }}
                estimatedItemSize={phone ? 185 : 174}
                drawDistance={160}
                maintainScrollAtEnd={{ animated: false, on: { itemLayout: true } }}
                maintainScrollAtEndThreshold={0.01}
                recycleItems={false}
                style={{ paddingTop: 4, paddingBottom: 4 }}
                className="h-full min-h-0 overflow-x-hidden"
              />
            ) : (
              <FileGridRows<FileEntry | UploadingRow>
                items={items}
                multiple
                measureFirst={!props.selection.paths.size && !props.renaming}
                label={gt`Files`}
                renderItem={(entry, column) =>
                  "type" in entry ? renderEntry(entry, column) : renderUpload(entry)
                }
              />
            )}
          </FileGridPalette>
        )}
      </ListState>
    </div>
  );
}

export interface TrashPurgeProgress {
  readonly mode: "empty" | "single";
  readonly total: number;
  readonly completed: number;
  readonly currentId: string | null;
  readonly currentName: string | null;
  readonly purgedIds: ReadonlySet<string>;
}

/** 回收站: 删除者, 原位置, 删除时间, 保留 (剩 N 天), with 恢复 / 永久删除 on hover. */
export function TrashTable(props: {
  readonly entries: ReadonlyArray<FileEntry>;
  readonly total: ReadonlyArray<FileEntry>;
  readonly loading: boolean;
  readonly error: PacApiError | null;
  readonly roots: ReadonlyArray<FileRoot>;
  readonly now: number;
  readonly purgeProgress?: TrashPurgeProgress | null;
  readonly onRetry: () => void;
  readonly onRestore: (entry: FileEntry) => void;
  readonly onPurge: (entry: FileEntry) => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const formatDay = useDayStampFormatter(props.now);
  const where = useLocationLabel(props.roots);
  const bytes = props.total.reduce((sum, entry) => sum + entry.size, 0);
  const purge = props.purgeProgress ?? null;
  const purgePercent =
    purge && purge.total > 0 ? Math.min(100, Math.round((purge.completed / purge.total) * 100)) : 0;
  const deletedAt = (iso: string) => {
    const days = daysAgo(iso, props.now);
    return days <= 1 ? formatDay(iso) : gt`${{ count: days }} days ago`;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 pt-3">
      {purge ? (
        <div
          aria-live="polite"
          className="mx-0 mb-2 flex shrink-0 flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/6 px-3 py-2.5 text-xs transition-colors duration-200 ease-out"
        >
          <div className="flex items-center gap-2.5">
            <Loader2Icon
              aria-hidden
              size={14}
              className="shrink-0 animate-spin text-destructive-foreground"
            />
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
              {purge.mode === "empty" ? (
                purge.currentName ? (
                  gt`Emptying the Trash… · ${{ name: purge.currentName }}`
                ) : (
                  <T>Emptying the Trash…</T>
                )
              ) : (
                gt`Deleting “${{ name: purge.currentName ?? "" }}” forever…`
              )}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {`${purge.completed} / ${purge.total} · ${purgePercent}%`}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={gt`Emptying the Trash`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={purgePercent}
            className="h-1.5 w-full overflow-hidden rounded-full bg-destructive/15"
          >
            <div
              className={cn(
                "h-full rounded-full bg-destructive transition-[width] duration-200 ease-out",
                purge.completed < purge.total ? "animate-pulse" : "",
              )}
              style={{ width: `${Math.max(purgePercent, 6)}%` }}
            />
          </div>
        </div>
      ) : phone ? (
        <p className="mb-5 px-2 text-sm text-muted-foreground">{gt`Items are permanently deleted after 30 days.`}</p>
      ) : (
        <div className="mx-0 mb-2 flex h-10 shrink-0 items-center gap-2.5 rounded-lg border border-border px-3 text-xs text-muted-foreground @max-[759px]/files:grid @max-[759px]/files:h-auto @max-[759px]/files:grid-cols-[auto_1fr] @max-[759px]/files:gap-y-1 @max-[759px]/files:py-2">
          <ClockIcon aria-hidden size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate @max-[759px]/files:whitespace-normal">
            <T>
              Items stay in the Trash for 30 days, then they are deleted for good. Files an agent
              deletes land here first too, and you can restore them any time.
            </T>
          </span>
          <span className="shrink-0 tabular-nums @max-[759px]/files:col-start-2">
            {gt`${{ count: props.total.length }} items • ${{ size: formatSize(bytes) }} in total`}
          </span>
        </div>
      )}
      <div className="flex h-8 shrink-0 items-center gap-3 border-b border-border px-3 text-xs text-muted-foreground @max-[759px]/files:hidden">
        <span className="min-w-0 flex-1">
          <T>Name</T>
        </span>
        <span className="w-[160px] shrink-0">
          <T>Deleted by</T>
        </span>
        <span className="w-[170px] shrink-0">
          <T>Original location</T>
        </span>
        <span className="w-[110px] shrink-0">
          <T>Deleted</T>
        </span>
        <span className="w-[140px] shrink-0 text-right">
          <T>Kept</T>
        </span>
      </div>
      <div tabIndex={phone ? 0 : undefined} className="min-h-0 flex-1 overflow-y-auto pt-1 pb-6">
        <ListState
          loading={props.loading}
          error={props.error}
          skeleton={<PacFileRowsSkeleton />}
          onRetry={props.onRetry}
        >
          {props.entries.length === 0 ? (
            <p className="px-6 py-16 text-center text-sm text-muted-foreground">
              <T>The Trash is empty.</T>
            </p>
          ) : (
            props.entries.map((entry) => {
              const left = entry.purgeAt ? daysLeft(entry.purgeAt, props.now) : null;
              const agent = isAgentSource(entry.source);
              const isCurrent = Boolean(entry.trashId && purge?.currentId === entry.trashId);
              const isPurged = Boolean(entry.trashId && purge?.purgedIds.has(entry.trashId));
              if (phone)
                return (
                  <div
                    key={entry.trashId}
                    data-pac-files-trash-row=""
                    data-purging={isCurrent ? "active" : isPurged ? "done" : undefined}
                  >
                    <span data-pac-files-thumbnail="">
                      <PhoneFileArt entry={{ name: entry.name, type: entry.type }} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{fileDisplayName(entry)}</span>
                      <span className="block truncate text-sm text-muted-foreground">
                        {left !== null
                          ? gt`${{ count: left }} days left`
                          : where(parentPath(entry.path))}
                      </span>
                    </span>
                    {!purge && (
                      <>
                        <button
                          type="button"
                          aria-label={gt`Restore`}
                          disabled={!entry.trashId}
                          className="grid size-11 place-items-center"
                          onClick={() => props.onRestore(entry)}
                        >
                          <RotateCcwIcon size={19} />
                        </button>
                        <Menu>
                          <MenuTrigger
                            render={
                              <button
                                type="button"
                                disabled={!entry.trashId}
                                aria-label={gt`More actions`}
                                className="grid size-11 place-items-center"
                              />
                            }
                          >
                            <EllipsisIcon size={21} />
                          </MenuTrigger>
                          <MenuPopup data-pac-files-menu="" align="end">
                            <MenuItem
                              onClick={() => props.onRestore(entry)}
                            >{gt`Restore`}</MenuItem>
                            <MenuItem
                              variant="destructive"
                              onClick={() => props.onPurge(entry)}
                            >{gt`Delete forever`}</MenuItem>
                          </MenuPopup>
                        </Menu>
                      </>
                    )}
                  </div>
                );
              return (
                <div
                  key={entry.trashId}
                  data-purging={isCurrent ? "active" : isPurged ? "done" : undefined}
                  className={cn(
                    "group flex h-9 items-center gap-3 rounded-md px-3 text-sm transition-all duration-150 ease-out hover:bg-foreground/4 pointer-coarse:min-h-13 @max-[759px]/files:grid @max-[759px]/files:h-auto @max-[759px]/files:grid-cols-[minmax(0,1fr)_auto] @max-[759px]/files:gap-y-1 @max-[759px]/files:rounded-none @max-[759px]/files:border-b @max-[759px]/files:border-border @max-[759px]/files:px-1 @max-[759px]/files:py-3",
                    isCurrent ? "bg-destructive/8" : "",
                    isPurged
                      ? "pointer-events-none h-0 max-h-0 -translate-x-2 overflow-hidden border-transparent py-0 opacity-0 pointer-coarse:min-h-0 @max-[759px]/files:py-0"
                      : "",
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2.5 @max-[759px]/files:col-span-2 @max-[759px]/files:text-base @max-[759px]/files:font-medium">
                    <KindIcon entry={entry} />
                    <span className="truncate @max-[759px]/files:wrap-anywhere @max-[759px]/files:whitespace-normal">
                      {fileDisplayName(entry)}
                    </span>
                  </span>
                  <span className="flex w-[160px] shrink-0 items-center gap-1.5 truncate text-xs text-muted-foreground @max-[759px]/files:w-auto">
                    {agent ? (
                      <>
                        <AgentMark className="text-muted-foreground" />
                        <span className="truncate">
                          {gt`Agent · ${{ task: entry.source!.label }}`}
                        </span>
                      </>
                    ) : (
                      <SourceText source={entry.source} />
                    )}
                  </span>
                  <span className="w-[170px] shrink-0 truncate text-xs text-muted-foreground @max-[759px]/files:col-span-2 @max-[759px]/files:w-auto">
                    <span className="mr-2 hidden @max-[759px]/files:inline">
                      <T>Original location</T>
                    </span>
                    {where(parentPath(entry.originalPath ?? entry.path))}
                  </span>
                  <span className="w-[110px] shrink-0 text-xs text-muted-foreground @max-[759px]/files:col-start-2 @max-[759px]/files:row-start-2 @max-[759px]/files:w-auto">
                    {deletedAt(entry.mtime)}
                  </span>
                  <span className="flex w-[140px] shrink-0 items-center justify-end gap-1.5 text-xs @max-[759px]/files:col-span-2 @max-[759px]/files:mt-1 @max-[759px]/files:w-auto @max-[759px]/files:flex-wrap">
                    {isCurrent ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-destructive-foreground">
                        <Loader2Icon aria-hidden size={12} className="animate-spin" />
                        <T>Deleting…</T>
                      </span>
                    ) : (
                      <>
                        <span
                          className={cn(
                            purge
                              ? ""
                              : "group-hover:hidden group-focus-within:hidden pointer-coarse:hidden @max-[759px]/files:mr-auto @max-[759px]/files:inline!",
                            left !== null && left <= 2
                              ? "text-warning-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {left === null ? "" : gt`${{ count: left }} days left`}
                        </span>
                        {!purge ? (
                          <>
                            {/* Toggle the wrapper only. not-sr-only resets padding and would move a
                                focused button out from under a finger before click. */}
                            <span className="sr-only items-center justify-end gap-1.5 group-hover:not-sr-only group-hover:inline-flex group-focus-within:not-sr-only group-focus-within:inline-flex pointer-coarse:not-sr-only pointer-coarse:inline-flex @max-[759px]/files:not-sr-only @max-[759px]/files:inline-flex @max-[759px]/files:flex-wrap">
                              <button
                                type="button"
                                onClick={() => props.onRestore(entry)}
                                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full bg-foreground px-2.5 text-xs font-medium text-background pointer-coarse:min-h-11 @max-[759px]/files:min-h-11 @max-[759px]/files:px-3 @max-[759px]/files:text-sm"
                              >
                                <RotateCcwIcon size={12} />
                                <T>Restore</T>
                              </button>
                              <button
                                type="button"
                                onClick={() => props.onPurge(entry)}
                                className="inline-flex h-6 items-center whitespace-nowrap rounded-full border border-destructive/60 px-2.5 text-xs text-destructive-foreground hover:bg-destructive/10 pointer-coarse:min-h-11 @max-[759px]/files:min-h-11 @max-[759px]/files:px-3 @max-[759px]/files:text-sm"
                              >
                                <T>Delete forever</T>
                              </button>
                            </span>
                          </>
                        ) : null}
                      </>
                    )}
                  </span>
                </div>
              );
            })
          )}
        </ListState>
      </div>
    </div>
  );
}
