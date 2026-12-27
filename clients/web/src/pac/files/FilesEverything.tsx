import { appUsage } from "../analytics";
import {
  FILE_ROUTES,
  FILES,
  type EverythingCategory,
  type EverythingQueryResponse,
  type EverythingSortKey,
  type FileEntry,
  type FileListResponse,
  type FileRoot,
  type FileSearchResult,
} from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { part, plural, useGT, useLocale } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  EyeIcon,
  FolderSearchIcon,
  HelpCircleIcon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { Menu, MenuItem, MenuPopup, MenuSeparator } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";

import { PacSearchInput } from "../PacSearchInput";
import { openDesktopWindow } from "../desktop/desktopStore";
import { pacPagePath } from "../pages.logic";
import { usePacCompact } from "../shell/pacPhone";
import { usePacApi, usePacComputer } from "../usePacApi";
import { FileFolderIcon } from "./FileFolderIcon";
import { setPendingFileReveal } from "./FilesBrowser";
import { FileViewer } from "./FileViewer";
import {
  EVERYTHING_CATEGORIES,
  EVERYTHING_SYNTAX_EXAMPLES,
  filterAndSortEverythingFallback,
  highlightTermsOf,
  splitEverythingHighlights,
} from "./everything.logic";
import {
  allowAppFile,
  displayPath,
  downloadEntry,
  openInBrowserTab,
  openOnComputer,
  runOp,
} from "./fileActions";
import {
  fileDisplayName,
  formatSize,
  isAppShortcut,
  joinPath,
  parentPath,
  renamedFileName,
} from "./files.logic";
import { useLocationLabel } from "./labels";
import { KindIcon, useDayStampFormatter } from "./parts";
import { RenameInput } from "./RenameInput";
import { useItemMenuGesture } from "../touch/useItemMenuGesture";
import { useFileMoves } from "./useFileMoves";

interface ContextMenuState {
  readonly entry: FileEntry;
  readonly x: number;
  readonly y: number;
}

function HighlightText(props: {
  readonly text: string;
  readonly terms: ReadonlyArray<string>;
  readonly matchCase: boolean;
}) {
  const segments = splitEverythingHighlights(props.text, props.terms, props.matchCase);
  const keyed = segments.reduce<
    Array<{
      readonly text: string;
      readonly match: boolean;
      readonly key: string;
      readonly nextOffset: number;
    }>
  >((acc, segment) => {
    const start = acc.at(-1)?.nextOffset ?? 0;
    acc.push({
      ...segment,
      key: `${start}:${segment.match ? "m" : "n"}`,
      nextOffset: start + segment.text.length,
    });
    return acc;
  }, []);
  return (
    <>
      {keyed.map((segment) =>
        segment.match ? (
          <mark
            key={segment.key}
            className="rounded-xs bg-foreground/12 px-0.5 font-semibold text-foreground"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={segment.key}>{segment.text}</span>
        ),
      )}
    </>
  );
}

const pointAnchor = (point: { readonly x: number; readonly y: number }) => ({
  getBoundingClientRect: () => DOMRect.fromRect({ x: point.x, y: point.y, width: 0, height: 0 }),
});

/** Native PAC Paper Everything instant-search view embedded directly inside Files (under Recent). */
export function FilesEverything(props: {
  readonly roots: ReadonlyArray<FileRoot>;
  readonly modules: ReadonlyArray<string>;
  readonly onOpenFolder: (path: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const compact = usePacCompact();
  const router = useRouter();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const hasDesktop = props.modules.includes("desktop-shell");
  const hasComputer = props.modules.includes("computer");
  const [now] = useState(() => Date.now());
  const formatDay = useDayStampFormatter(now);
  const where = useLocationLabel(props.roots);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<EverythingCategory>("all");
  const [matchCase, setMatchCase] = useState(false);
  const [matchPath, setMatchPath] = useState(false);
  const [regex, setRegex] = useState(false);
  const [sort, setSort] = useState<{
    readonly key: EverythingSortKey;
    readonly descending: boolean;
  }>({ key: "mtime", descending: true });
  const [limit, setLimit] = useState(300);
  const [reloadTick, setReloadTick] = useState(0);
  const moves = useFileMoves(api, () => setReloadTick((tick) => tick + 1), computer?.environmentId);
  const [refreshing, setRefreshing] = useState(false);
  const [syntaxOpen, setSyntaxOpen] = useState(false);

  const [response, setResponse] = useState<EverythingQueryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [menuState, setMenuState] = useState<ContextMenuState | null>(null);

  const showMenu = (entry: FileEntry, point: { x: number; y: number }) => {
    setSelectedPath(entry.path);
    setMenuState({ entry, ...point });
  };
  const menuGesture = useItemMenuGesture("data-path", showMenu);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef(0);
  const pendingRefreshRef = useRef(false);

  // Instant query against ACO's Everything index, with graceful fallback for older runtimes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces live Everything index queries as filter controls change.
  useEffect(() => {
    if (!api || reloadTick < 0) return;
    const reqId = ++requestIdRef.current;
    const forceRefresh = pendingRefreshRef.current;
    pendingRefreshRef.current = false;
    const timer = window.setTimeout(
      () => {
        setLoading(true);
        setError(null);
        const started = performance.now();
        void api
          .post<EverythingQueryResponse>(FILE_ROUTES.everything, {
            query,
            category,
            matchCase,
            matchPath,
            regex,
            sort: sort.key,
            descending: sort.descending,
            limit,
            ...(forceRefresh ? { refresh: true } : {}),
          })
          .then((data) => {
            if (requestIdRef.current !== reqId) return;
            setResponse(data);
            setLoading(false);
            setRefreshing(false);
          })
          .catch(async (err: unknown) => {
            if (requestIdRef.current !== reqId) return;
            const status = (err as { status?: number } | null)?.status;
            if (status === 404 || status === 405) {
              try {
                const trimmed = query.trim();
                const entries: FileEntry[] =
                  trimmed.length > 0
                    ? (
                        await api.post<{ results: FileSearchResult[] }>(FILES.search, {
                          query: trimmed,
                          limit: 200,
                        })
                      ).results
                    : (
                        await api.get<FileListResponse>(FILES.list, {
                          query: { view: "recent", limit: 200 },
                        })
                      ).entries;
                if (requestIdRef.current !== reqId) return;
                const filtered = filterAndSortEverythingFallback(entries, {
                  locale,
                  category,
                  sort: sort.key,
                  descending: sort.descending,
                });
                setResponse({
                  results: filtered,
                  total: filtered.length,
                  indexedCount: entries.length,
                  indexing: false,
                  durationMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
                });
                setLoading(false);
                setRefreshing(false);
                return;
              } catch (fallbackErr: unknown) {
                if (requestIdRef.current !== reqId) return;
                setError(fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr));
                setLoading(false);
                setRefreshing(false);
                return;
              }
            }
            setError(err instanceof Error ? err.message : String(err));
            setLoading(false);
            setRefreshing(false);
          });
      },
      forceRefresh ? 0 : 65,
    );
    return () => {
      window.clearTimeout(timer);
      if (forceRefresh) pendingRefreshRef.current = true;
    };
  }, [api, query, category, matchCase, matchPath, regex, sort, limit, reloadTick, locale]);

  const results = response?.results ?? [];
  const highlightTerms = regex ? [] : highlightTermsOf(query);
  const previewSiblings = results.filter((entry) => entry.type !== "dir");

  const toggleSort = (key: EverythingSortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, descending: !prev.descending }
        : { key, descending: key === "mtime" || key === "size" },
    );
  };

  const openEntry = (entry: FileEntry) => {
    if (query.trim()) appUsage(computer?.environmentId ?? null).action("file_search_result_opened");
    if (entry.type === "dir") {
      props.onOpenFolder(entry.path);
      return;
    }
    setPreviewEntry(entry);
  };

  const locateEntry = (entry: FileEntry) => {
    if (entry.type !== "dir") {
      setPendingFileReveal(entry.path);
    }
    props.onOpenFolder(entry.type === "dir" ? entry.path : parentPath(entry.path));
  };

  const copyPath = (entry: FileEntry) => {
    void navigator.clipboard.writeText(displayPath(entry.path)).then(
      () => moves.notify({ type: "success", title: gt`Path copied` }),
      () => moves.notify({ type: "error", title: gt`Could not copy path` }),
    );
  };

  const renameEntry = (entry: FileEntry, rawName: string) => {
    setRenamingPath(null);
    const trimmed = rawName.trim();
    if (!api || trimmed === "" || trimmed === fileDisplayName(entry)) return;
    const nextName = renamedFileName(entry, trimmed);
    if (nextName === "" || nextName === "." || nextName === ".." || nextName.includes("/")) {
      moves.notify({ type: "error", title: gt`Could not rename` });
      return;
    }
    const nextPath = joinPath(parentPath(entry.path), nextName);
    const previous = response;
    setResponse((current) =>
      current
        ? {
            ...current,
            results: current.results.map((item) =>
              item.path === entry.path
                ? { ...item, path: nextPath, name: nextName }
                : item.path.startsWith(`${entry.path}/`)
                  ? { ...item, path: `${nextPath}${item.path.slice(entry.path.length)}` }
                  : item,
            ),
          }
        : current,
    );
    setSelectedPath((current) => (current === entry.path ? nextPath : current));
    void runOp(api, { op: "rename", path: entry.path, name: nextName }).then(
      () => {
        setReloadTick((tick) => tick + 1);
      },
      (err: unknown) => {
        setResponse(previous);
        setSelectedPath((current) => (current === nextPath ? entry.path : current));
        moves.notify({
          type: "error",
          title: gt`Could not rename`,
          description: err instanceof Error ? err.message : String(err),
        });
      },
    );
  };

  const insertSyntax = (snippet: string) => {
    setQuery((prev) => {
      const base = prev.trim();
      return base ? `${base} ${snippet}` : snippet;
    });
    setSyntaxOpen(false);
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (renamingPath !== null) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (previewEntry !== null || menuState !== null) return;
    if (!event.currentTarget.contains(event.target as Node)) return;

    const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
    const isEditable =
      activeTag === "INPUT" ||
      activeTag === "TEXTAREA" ||
      activeTag === "SELECT" ||
      (document.activeElement as HTMLElement | null)?.isContentEditable === true;

    if (event.key === "/" && !isEditable) {
      event.preventDefault();
      inputRef.current?.focus();
      return;
    }
    if (results.length === 0 || activeTag === "BUTTON") return;
    const currentIndex = selectedPath
      ? results.findIndex((item) => item.path === selectedPath)
      : -1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = results[Math.min(results.length - 1, currentIndex + 1)];
      if (next) setSelectedPath(next.path);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prev = results[Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1)];
      if (prev) setSelectedPath(prev.path);
    } else if (
      event.key === "F2" &&
      currentIndex >= 0 &&
      document.activeElement !== inputRef.current
    ) {
      const active = results[currentIndex];
      if (!active) return;
      event.preventDefault();
      setRenamingPath(active.path);
    } else if (event.key === "Enter" && currentIndex >= 0) {
      const active = results[currentIndex];
      if (!active) return;
      event.preventDefault();
      if (event.metaKey || event.ctrlKey) locateEntry(active);
      else openEntry(active);
    }
  };

  const categoryLabels: Record<EverythingCategory, string> = {
    all: gt({ context: "Everything file category filter" })`All`,
    folder: gt({ context: "Everything file category filter" })`Folders`,
    document: gt({ context: "Everything file category filter" })`Documents`,
    code: gt({ context: "Everything file category filter" })`Code`,
    image: gt({ context: "Everything file category filter" })`Images`,
    video: gt({ context: "Everything file category filter" })`Video`,
    audio: gt({ context: "Everything file category filter" })`Audio`,
    archive: gt({ context: "Everything file category filter" })`Archives`,
  };

  const syntaxLabels: Record<(typeof EVERYTHING_SYNTAX_EXAMPLES)[number]["key"], string> = {
    ext: gt`Filter by extensions`,
    folder: gt`Folders only`,
    size: gt`Minimum or maximum file size`,
    dm: gt`Modified today / thisweek / thismonth`,
    not: gt`Exclude matching term`,
    or: gt`Match either term`,
    path: gt`Match inside folder path`,
  };

  const columns = [
    { key: "name", title: gt`Name`, width: "min-w-0 flex-[2]" },
    { key: "path", title: gt`Path`, width: "hidden min-w-0 flex-[2] sm:block" },
    { key: "mtime", title: gt`Modified`, width: "w-24 shrink-0" },
    { key: "size", title: gt`Size`, width: "flex w-20 shrink-0 justify-end" },
  ] as const;
  const SortArrow = sort.descending ? ArrowDownIcon : ArrowUpIcon;

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-pac-base",
        compact && "overflow-y-auto overscroll-contain",
      )}
      data-pac-files-everything=""
      onKeyDown={handleKeyDown}
    >
      {/* Instant search & Everything modifier bar */}
      <div
        className={cn(
          "shrink-0 border-b border-border",
          compact ? "space-y-1 px-4 pt-2" : "space-y-2.5 px-4 py-3 sm:px-6",
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <PacSearchInput
            className="min-w-56 flex-1"
            onClear={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            ref={inputRef}
            type="search"
            autoFocus={!compact}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={gt`Everything instant search`}
          />

          <div
            className={cn(
              "flex items-center gap-1",
              compact &&
                "min-w-0 overflow-x-auto [&>button]:h-11 [&>button]:min-w-11 [&>button]:shrink-0",
            )}
          >
            <button
              type="button"
              aria-pressed={matchCase}
              aria-label={gt`Match case`}
              onClick={() => setMatchCase((value) => !value)}
              className={cn(
                "inline-flex h-8 items-center justify-center rounded-md border px-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                matchCase
                  ? "border-foreground bg-foreground text-background font-medium"
                  : "border-border bg-card text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              )}
            >
              <span>{gt({ context: "Everything match-case toggle abbreviation" })`Aa`}</span>
            </button>
            <button
              type="button"
              aria-pressed={matchPath}
              aria-label={gt`Match full path`}
              onClick={() => setMatchPath((value) => !value)}
              className={cn(
                "inline-flex h-8 items-center justify-center rounded-md border px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                matchPath
                  ? "border-foreground bg-foreground text-background font-medium"
                  : "border-border bg-card text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              )}
            >
              {gt({ context: "Everything toggle" })`Path`}
            </button>
            <button
              type="button"
              aria-pressed={regex}
              aria-label={gt`Regular expression`}
              onClick={() => setRegex((value) => !value)}
              className={cn(
                "inline-flex h-8 items-center justify-center rounded-md border px-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                regex
                  ? "border-foreground bg-foreground text-background font-medium"
                  : "border-border bg-card text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              )}
            >
              {".*"}
            </button>

            <Popover open={syntaxOpen} onOpenChange={setSyntaxOpen}>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Search syntax guide`}
                    className="grid size-8 place-items-center rounded-md border border-border bg-card text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                  />
                }
              >
                <HelpCircleIcon size={14} />
              </PopoverTrigger>
              <PopoverPopup
                align="end"
                className={cn(
                  "w-72",
                  compact &&
                    "max-h-[min(70dvh,var(--available-height))] overflow-y-auto [&_button]:min-h-11",
                )}
              >
                <div className="space-y-2 p-1">
                  <p className="text-xs font-semibold text-foreground">{gt`Everything syntax`}</p>
                  <ul className="space-y-1">
                    {EVERYTHING_SYNTAX_EXAMPLES.map((item) => (
                      <li key={item.key}>
                        <button
                          type="button"
                          onClick={() => insertSyntax(item.syntax)}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-foreground/5"
                        >
                          <code className="font-mono text-foreground">{item.syntax}</code>
                          <span className="truncate text-muted-foreground">
                            {syntaxLabels[item.key]}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </PopoverPopup>
            </Popover>

            <button
              type="button"
              aria-label={gt`Refresh index`}
              onClick={() => {
                setRefreshing(true);
                pendingRefreshRef.current = true;
                setReloadTick((tick) => tick + 1);
              }}
              className="grid size-8 place-items-center rounded-md border border-border bg-card text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            >
              <RefreshCwIcon size={14} className={cn(refreshing ? "animate-spin" : "")} />
            </button>
          </div>
        </div>

        {/* Category filter pills */}
        <div
          role="tablist"
          aria-label={gt`File categories`}
          className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          {EVERYTHING_CATEGORIES.map((item) => {
            const active = category === item;
            return (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(item)}
                className={cn(
                  "shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                  compact && "flex h-11 min-w-11 items-center justify-center",
                )}
              >
                <span
                  className={cn(
                    "block w-full rounded-full px-3 py-1 text-xs transition-colors",
                    active
                      ? "bg-foreground text-background font-medium"
                      : "bg-card text-muted-foreground border border-border hover:bg-foreground/5 hover:text-foreground",
                  )}
                >
                  {categoryLabels[item]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Sortable PAC Paper dense table */}
      <div
        className={cn("flex flex-1 flex-col px-3 sm:px-4", compact ? "min-h-36" : "min-h-0")}
        role="grid"
      >
        <div
          role="row"
          className={cn(
            "flex shrink-0 items-center border-b border-border text-xs text-muted-foreground",
            compact ? "h-11 justify-between" : "h-8 gap-3 px-3",
          )}
        >
          {columns.map(({ key, title, width }) => {
            const active = sort.key === key;
            return (
              <span
                key={key}
                role="columnheader"
                aria-sort={active ? (sort.descending ? "descending" : "ascending") : undefined}
                className={compact ? "min-w-0" : width}
              >
                <button
                  type="button"
                  onClick={() => toggleSort(key)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded hover:bg-foreground/5 hover:text-foreground",
                    compact ? "h-11 min-w-11 max-w-full justify-center px-1" : "-mx-1 h-6 px-1",
                    !compact && key === "size" && "flex-row-reverse",
                    active && "font-medium text-foreground",
                  )}
                >
                  <span className="truncate">{title}</span>
                  {active ? <SortArrow size={11} className="shrink-0" aria-hidden /> : null}
                </button>
              </span>
            );
          })}
        </div>

        <div tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto py-1 outline-none">
          {!api ? (
            <p className="py-16 text-center text-sm text-muted-foreground">
              {gt({ context: "PAC computer connection" })`Not connected`}
            </p>
          ) : error ? (
            <p className="py-16 text-center text-sm text-muted-foreground">{error}</p>
          ) : loading && response === null ? (
            <p className="py-16 text-center text-sm text-muted-foreground">{gt`Indexing files…`}</p>
          ) : results.length === 0 ? (
            <div className="py-16 text-center">
              <p className="text-sm font-medium text-foreground">
                {gt`No matching files or folders`}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {gt`Try simpler keywords, wildcards like *.md, or modifiers such as ext:pdf and folder:.`}
              </p>
            </div>
          ) : (
            results.map((entry) => {
              const selected = selectedPath === entry.path;
              const renaming = renamingPath === entry.path;
              const parent = parentPath(entry.path);
              const locationText = parent ? where(parent) : gt`Home`;
              const icon =
                entry.type === "dir" ? (
                  <FileFolderIcon size={compact ? 20 : 16} className="shrink-0" />
                ) : (
                  <KindIcon entry={entry} />
                );
              const name = (
                <HighlightText
                  text={fileDisplayName(entry)}
                  terms={highlightTerms}
                  matchCase={matchCase}
                />
              );
              const path = (
                <HighlightText
                  text={parent || locationText}
                  terms={matchPath ? highlightTerms : []}
                  matchCase={matchCase}
                />
              );
              const rename = renaming ? (
                <RenameInput
                  name={fileDisplayName(entry)}
                  keepExtension={entry.type !== "dir" && !isAppShortcut(entry)}
                  onDone={(name) => renameEntry(entry, name)}
                />
              ) : null;
              return (
                <div
                  key={entry.path}
                  role="row"
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  data-path={entry.path}
                  {...menuGesture.bind(entry, !renaming)}
                  onClick={() => setSelectedPath(entry.path)}
                  onDoubleClick={() => {
                    if (!compact && !renaming) openEntry(entry);
                  }}
                  className={cn(
                    "group flex cursor-default items-center rounded-md text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                    compact ? "min-h-16 gap-1 pl-2" : "h-10 gap-3 px-3",
                    selected
                      ? "bg-sidebar-row-active text-foreground"
                      : "text-foreground/90 hover:bg-foreground/4",
                  )}
                >
                  {compact ? (
                    renaming ? (
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {icon}
                        {rename}
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          aria-label={fileDisplayName(entry)}
                          className="flex min-h-16 min-w-0 flex-1 items-center gap-2.5 py-2 text-left"
                          onClick={() => openEntry(entry)}
                        >
                          {icon}
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate text-pac-md font-medium">{name}</span>
                            <span className="truncate text-xs text-muted-foreground">{path}</span>
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {formatDay(entry.mtime)}
                              {entry.type === "dir" ? null : <> · {formatSize(entry.size)}</>}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={gt`More actions`}
                          aria-haspopup="menu"
                          aria-expanded={menuState?.entry.path === entry.path}
                          className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground active:bg-foreground/5"
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            showMenu(entry, { x: rect.left, y: rect.bottom });
                          }}
                        >
                          <EllipsisIcon size={18} />
                        </button>
                      </>
                    )
                  ) : (
                    <>
                      <span className="flex min-w-0 flex-[2] items-center gap-2.5">
                        {icon}
                        {rename ?? (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              openEntry(entry);
                            }}
                            className="min-w-0 truncate text-left hover:underline"
                          >
                            {name}
                          </button>
                        )}
                      </span>

                      <span className="hidden min-w-0 flex-[2] items-center gap-1.5 sm:flex">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            locateEntry(entry);
                          }}
                          className="min-w-0 truncate font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
                        >
                          {path}
                        </button>
                      </span>

                      <span className="w-24 shrink-0 text-xs text-muted-foreground tabular-nums">
                        {formatDay(entry.mtime)}
                      </span>

                      <span className="flex w-20 shrink-0 items-center justify-end gap-1.5 text-xs text-muted-foreground tabular-nums">
                        <span>{entry.type === "dir" ? "-" : formatSize(entry.size)}</span>
                      </span>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Everything compact footer status bar */}
      <footer
        className={cn(
          "flex shrink-0 items-center justify-between gap-3 border-t border-border bg-pac-base px-4 text-xs text-muted-foreground sm:px-6",
          compact ? "min-h-8 flex-wrap gap-y-0" : "h-8",
        )}
      >
        <span
          className={cn(
            "flex min-w-0 items-center gap-2 tabular-nums",
            compact ? "flex-wrap gap-y-0 [&>button]:min-h-11" : "truncate",
          )}
        >
          <span>
            {response
              ? gt`${plural(
                  { count: response.total },
                  { "=1": "1 object", other: part`${{ count: response.total }} objects` },
                )} · ${{ ms: response.durationMs }} ms`
              : gt`Ready`}
          </span>
          {response && response.total > results.length ? (
            <button
              type="button"
              onClick={() => setLimit((prev) => Math.min(prev + 300, 1500))}
              className="shrink-0 rounded px-1.5 py-0.5 text-foreground underline-offset-2 hover:bg-foreground/5 hover:underline"
            >
              {gt`Showing first ${{ shown: results.length }} · Load more`}
            </button>
          ) : null}
        </span>
        <span className="shrink-0 tabular-nums">
          {response ? gt`Indexed ${{ count: response.indexedCount }}` : null}
        </span>
      </footer>

      {/* Context menu */}
      <Menu
        open={menuState !== null}
        onOpenChange={(open) => {
          if (!open) setMenuState(null);
        }}
      >
        {menuState ? (
          <MenuPopup
            data-pac-phone-sheet=""
            anchor={pointAnchor(menuState)}
            side="bottom"
            align="start"
            sideOffset={2}
            className="min-w-52"
            finalFocus={false}
          >
            <MenuItem
              onClick={() => {
                const target = menuState.entry;
                setMenuState(null);
                openEntry(target);
              }}
            >
              <EyeIcon size={14} />
              {menuState.entry.type === "dir" ? gt`Open folder` : gt`Preview`}
            </MenuItem>
            <MenuItem
              onClick={() => {
                const target = menuState.entry;
                setMenuState(null);
                locateEntry(target);
              }}
            >
              <FolderSearchIcon size={14} />
              {gt`Show in folder`}
            </MenuItem>
            <MenuItem
              onClick={() => {
                const target = menuState.entry;
                setMenuState(null);
                setRenamingPath(target.path);
              }}
            >
              <PencilIcon size={14} />
              {gt`Rename`}
            </MenuItem>
            <MenuItem
              onClick={() => {
                const target = menuState.entry;
                setMenuState(null);
                copyPath(target);
              }}
            >
              <CopyIcon size={14} />
              {gt`Copy path`}
            </MenuItem>
            {api ? (
              <MenuItem
                onClick={() => {
                  const target = menuState.entry;
                  setMenuState(null);
                  void downloadEntry(api, target).catch(moves.fail(gt`Download failed`));
                }}
              >
                <DownloadIcon size={14} />
                {gt`Download`}
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              variant="destructive"
              onClick={() => {
                const target = menuState.entry;
                setMenuState(null);
                void moves.trash([target]);
              }}
            >
              <Trash2Icon size={14} />
              {gt`Move to Trash`}
            </MenuItem>
          </MenuPopup>
        ) : null}
      </Menu>

      {/* Native inline FileViewer modal when previewing a file from Everything */}
      {previewEntry && api ? (
        <FileViewer
          entry={previewEntry}
          siblings={previewSiblings}
          hasDesktop={hasDesktop}
          now={now}
          onNavigate={setPreviewEntry}
          onClose={() => setPreviewEntry(null)}
          onDownload={(entry) =>
            void downloadEntry(api, entry).catch(moves.fail(gt`Download failed`))
          }
          onShareOnDevice={
            window.__pacExportFile
              ? (entry) =>
                  void openInBrowserTab(api, entry).catch(moves.fail(gt`Could not open the file`))
              : undefined
          }
          onOpenWith={(entry, appId) => {
            if (!computer) return;
            allowAppFile(api, appId, entry);
            setPreviewEntry(null);
            void Promise.all([
              openDesktopWindow({
                api,
                key: computer.environmentId,
                appId,
                title: entry.name,
                target: entry.path,
              }),
              router.navigate({ to: pacPagePath("desktop") }),
            ]).catch((err: unknown) => {
              moves.notify({
                type: "error",
                title: err instanceof Error ? err.message : gt`Could not open the file`,
              });
            });
          }}
          onOpenOnComputer={
            hasComputer
              ? (entry) => {
                  void openOnComputer(api, entry);
                }
              : null
          }
        />
      ) : null}
    </div>
  );
}
