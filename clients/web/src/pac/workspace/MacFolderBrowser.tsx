import {
  ensureBrowseDirectoryPath,
  getBrowseParentPath,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  type PacDeviceDirectory,
  type PacLinkedProject,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  Columns3Icon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  FolderGit2Icon,
  FolderInputIcon,
  HardDriveIcon,
  HomeIcon,
  LayoutGridIcon,
  ListIcon,
  MonitorIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";

import type { PacApi } from "../api";
import { useApiGet } from "../desktop/useApiGet";
import { FileFolderIcon } from "../files/FileFolderIcon";
import { FileFormatIcon } from "../files/FileFormatIcon";
import { FileGridName, KindIcon } from "../files/parts";
import { PacFileRowsSkeleton, PacSkeleton } from "../PacSkeletons";
import { Segmented } from "../settings/ui";
import { PacNavigationButtons } from "../shell/PacSidebarToolbar";
import { pacLinkPath } from "./computerLink.logic";
import {
  buildBrowserBreadcrumbs,
  buildColumnChain,
  buildSidebarFavorites,
  canStepBack,
  canStepForward,
  createBrowserHistory,
  filterAndSortBrowserEntries,
  isSameBrowserPath,
  leafFolderName,
  type MacBrowserEntry,
  type MacBrowserSidebarItem,
  type MacBrowserViewMode,
  normalizeBrowserPath,
  parentBrowserPath,
  stepBrowserHistory,
  visitBrowserHistory,
} from "./macFolderBrowser.logic";
import { PacPlaceIcon } from "./PlaceIcon";

export type MacFolderBrowserTarget =
  | {
      readonly kind: "computer";
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly os?: string | null;
      readonly baseDirectory?: string | null;
    }
  | {
      readonly kind: "device";
      readonly api: PacApi;
      readonly slug: string;
      readonly deviceId?: string;
      readonly label: string;
      readonly os?: string | null;
      readonly projects?: ReadonlyArray<PacLinkedProject>;
    };

const VIEW_STORAGE_KEY = "pac:new-project-browser-view:v1";

function readInitialViewMode(): MacBrowserViewMode {
  try {
    const saved = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (saved === "grid" || saved === "list" || saved === "columns") return saved;
  } catch {
    // Storage may be unavailable in private windows.
  }
  return "grid";
}

interface DirectoryListingState {
  readonly resolvedPath: string | null;
  readonly parentPath: string | null;
  readonly entries: ReadonlyArray<MacBrowserEntry>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly reload: () => void;
}

function useComputerDirectoryListing(
  environmentId: EnvironmentId | null,
  dirPath: string | null,
): DirectoryListingState {
  const gt = useGT();
  const messages = useMessages();
  const access = useFilesystemReadAccess(environmentId, messages);
  const queryPath = dirPath !== null ? ensureBrowseDirectoryPath(dirPath) : "";
  const listing = useEnvironmentQuery(
    environmentId !== null && access.canReadFiles && queryPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: queryPath },
        })
      : null,
    messages,
  );
  const resolvedPath = listing.data?.parentPath
    ? normalizeBrowserPath(listing.data.parentPath)
    : null;
  const parentPath =
    resolvedPath !== null
      ? parentBrowserPath(resolvedPath)
      : queryPath.length > 0
        ? getBrowseParentPath(queryPath)
        : null;
  const entries: MacBrowserEntry[] = (listing.data?.entries ?? []).map((entry) => ({
    name: entry.name,
    path: normalizeBrowserPath(entry.fullPath),
    kind: "directory",
  }));
  const error =
    environmentId !== null && !access.isPending && !access.canReadFiles
      ? (access.error ?? gt`This connection cannot browse folders on that computer.`)
      : listing.error;
  return {
    resolvedPath,
    parentPath,
    entries,
    loading: listing.isPending && listing.data == null && error === null,
    error,
    reload: () => listing.refresh?.(),
  };
}

function useDeviceDirectoryListing(
  api: PacApi | null,
  device: Extract<MacFolderBrowserTarget, { kind: "device" }> | null,
  dirPath: string | null,
): DirectoryListingState {
  const listing = useApiGet<PacDeviceDirectory>(
    api,
    device && dirPath !== null
      ? device.deviceId
        ? pacLinkPath(COMPUTER_LINK.boundBrowse, { slug: device.slug, deviceId: device.deviceId })
        : pacLinkPath(COMPUTER_LINK.browse, { slug: device.slug })
      : null,
    dirPath !== null ? { path: dirPath } : undefined,
  );
  const shown = listing.data;
  const resolvedPath = shown?.path ? normalizeBrowserPath(shown.path) : null;
  const entries: MacBrowserEntry[] = (shown?.entries ?? []).map((entry) => ({
    name: entry.name,
    path: normalizeBrowserPath(entry.path),
    kind: entry.kind,
  }));
  return {
    resolvedPath,
    parentPath: shown?.parent ? normalizeBrowserPath(shown.parent) : null,
    entries,
    loading: shown === undefined && listing.error === null,
    error: listing.error?.message ?? null,
    reload: listing.reload,
  };
}

function useTargetDirectoryListing(
  target: MacFolderBrowserTarget,
  dirPath: string | null,
): DirectoryListingState {
  const computerListing = useComputerDirectoryListing(
    target.kind === "computer" ? target.environmentId : null,
    target.kind === "computer" ? dirPath : null,
  );
  const deviceListing = useDeviceDirectoryListing(
    target.kind === "device" ? target.api : null,
    target.kind === "device" ? target : null,
    target.kind === "device" ? dirPath : null,
  );
  return target.kind === "computer" ? computerListing : deviceListing;
}

const GRID_CLASS = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,108px),1fr))] gap-x-3 gap-y-4";

function FolderGridSkeleton() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading`}
      data-pac-skeleton-group=""
      className={cn(GRID_CLASS, "p-4 text-foreground")}
    >
      {Array.from({ length: 12 }, (_, index) => (
        <div
          key={index}
          className="flex flex-col items-center gap-2 p-1"
          style={{ opacity: 1 - index / 16 }}
        >
          <div className="grid h-[76px] w-full place-items-center">
            <PacSkeleton
              index={index}
              className="h-12 w-[62px] max-w-full"
              style={{ borderRadius: 8 }}
            />
          </div>
          <PacSkeleton index={index} className="my-0.5 h-3 w-3/5" />
        </div>
      ))}
    </div>
  );
}

function SidebarIcon({ icon }: { readonly icon: MacBrowserSidebarItem["icon"] }) {
  switch (icon) {
    case "home":
      return <HomeIcon size={15} />;
    case "desktop":
      return <MonitorIcon size={15} />;
    case "documents":
      return <FileTextIcon size={15} />;
    case "downloads":
      return <DownloadIcon size={15} />;
    case "projects":
      return <FolderGit2Icon size={15} />;
    case "root":
      return <HardDriveIcon size={15} />;
    case "folder":
      return <FileFolderIcon size={15} />;
  }
}

function MillerColumnPane(props: {
  readonly target: MacFolderBrowserTarget;
  readonly columnPath: string;
  readonly activeChildPath: string | null;
  readonly isTerminal: boolean;
  readonly showHidden: boolean;
  readonly query: string;
  readonly sortDescending: boolean;
  readonly onSelectFolder: (entry: MacBrowserEntry) => void;
  readonly onOpenFolder: (entry: MacBrowserEntry) => void;
}) {
  const listing = useTargetDirectoryListing(props.target, props.columnPath);
  const entries = filterAndSortBrowserEntries(listing.entries, {
    query: props.isTerminal ? props.query : "",
    showHidden: props.showHidden,
    sortDescending: props.sortDescending,
  });

  return (
    <div
      role="listbox"
      aria-label={leafFolderName(props.columnPath)}
      className="flex h-full w-56 shrink-0 flex-col overflow-y-auto p-1.5"
    >
      {listing.loading ? (
        <div className="p-1">
          <PacFileRowsSkeleton />
        </div>
      ) : listing.error ? (
        <p role="alert" className="px-2.5 py-4 text-xs text-destructive-foreground">
          {listing.error}
        </p>
      ) : entries.length === 0 ? (
        <p className="px-2.5 py-6 text-center text-xs text-muted-foreground">
          <T>Empty folder</T>
        </p>
      ) : (
        entries.map((entry) => {
          const isDir = entry.kind === "directory";
          const isActive =
            props.activeChildPath !== null && isSameBrowserPath(props.activeChildPath, entry.path);
          return (
            <button
              key={entry.path}
              type="button"
              role="option"
              aria-selected={isActive}
              disabled={!isDir}
              data-path={entry.path}
              onClick={() => {
                if (isDir) props.onSelectFolder(entry);
              }}
              onDoubleClick={() => {
                if (isDir) props.onOpenFolder(entry);
              }}
              className={cn(
                "flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                !isDir && "cursor-default opacity-45",
                isDir &&
                  (isActive
                    ? props.isTerminal
                      ? "bg-(--pac-task-selected) font-medium text-foreground"
                      : "bg-foreground/9 font-medium text-foreground"
                    : "text-foreground hover:bg-foreground/5"),
              )}
            >
              {isDir ? (
                <FileFolderIcon size={16} className="shrink-0" />
              ) : (
                <KindIcon entry={{ name: entry.name, type: "file" }} size={15} />
              )}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {isDir ? (
                <ChevronRightIcon
                  aria-hidden
                  size={13}
                  className={cn(
                    "shrink-0",
                    isActive && props.isTerminal ? "text-foreground" : "text-muted-foreground/70",
                  )}
                />
              ) : null}
            </button>
          );
        })
      )}
    </div>
  );
}

/**
 * macOS Finder-style folder browser for cloud computers and linked remote devices.
 * Uses PAC's Files visual language (`FileFolderIcon`, `FileFormatIcon`, Paper surfaces).
 */
export function PacMacFolderBrowser(props: {
  readonly target: MacFolderBrowserTarget;
  readonly initialPath: string;
  readonly onPick: (path: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [history, setHistory] = useState(() =>
    createBrowserHistory(normalizeBrowserPath(props.initialPath || "~")),
  );
  const currentPath = history.entries[history.index] ?? "~";
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<MacBrowserViewMode>(readInitialViewMode);
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [sortDescending, setSortDescending] = useState(false);
  const [pathBarOpen, setPathBarOpen] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const [homePath, setHomePath] = useState<string | null>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);

  const listing = useTargetDirectoryListing(props.target, currentPath);
  const resolvedPath = listing.resolvedPath ?? currentPath;

  // Capture the resolved home directory path once when browsing `~`.
  if (currentPath === "~" && listing.resolvedPath && listing.resolvedPath !== "~") {
    if (homePath !== listing.resolvedPath) {
      setHomePath(listing.resolvedPath);
    }
  }

  const entries = filterAndSortBrowserEntries(listing.entries, {
    query,
    showHidden,
    sortDescending,
  });
  const directories = entries.filter((entry) => entry.kind === "directory");
  const activeSelected =
    selectedPath !== null &&
    directories.some((entry) => isSameBrowserPath(entry.path, selectedPath))
      ? selectedPath
      : null;

  const navigateTo = (nextPath: string) => {
    const normalized = normalizeBrowserPath(nextPath);
    setHistory((prev) => visitBrowserHistory(prev, normalized));
    setSelectedPath(null);
    setQuery("");
    setPathBarOpen(false);
  };

  const stepHistory = (delta: -1 | 1) => {
    setHistory((prev) => stepBrowserHistory(prev, delta));
    setSelectedPath(null);
    setQuery("");
  };

  const parentPath = listing.parentPath ?? parentBrowserPath(resolvedPath);
  const effectivePickPath = activeSelected ?? resolvedPath;
  const effectivePickName = leafFolderName(effectivePickPath);
  const crumbs = buildBrowserBreadcrumbs(resolvedPath, homePath);
  const columnChain = buildColumnChain(resolvedPath, homePath);
  const isWindows = props.target.os === "windows";
  const favorites = buildSidebarFavorites({
    baseDirectory: props.target.kind === "computer" ? (props.target.baseDirectory ?? null) : null,
    homePath,
  });
  const linkedProjects = props.target.kind === "device" ? (props.target.projects ?? []) : [];

  const openPathEditor = () => {
    setPathInput(resolvedPath);
    setPathBarOpen(true);
    window.setTimeout(() => {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    }, 0);
  };

  const submitPathEditor = () => {
    const trimmed = pathInput.trim();
    if (trimmed !== "") {
      navigateTo(trimmed);
    } else {
      setPathBarOpen(false);
    }
  };

  const changeViewMode = (next: MacBrowserViewMode) => {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Ignore storage failures.
    }
  };

  const sidebarLabel = (item: MacBrowserSidebarItem): string => {
    switch (item.icon) {
      case "home":
        return gt({ context: "home directory in Finder sidebar" })`Home`;
      case "desktop":
        return gt({ context: "the Desktop folder" })`Desktop`;
      case "documents":
        return gt({ context: "the Documents folder" })`Documents`;
      case "downloads":
        return gt({ context: "the Downloads folder" })`Downloads`;
      case "root":
        return gt({ context: "filesystem root" })`Root`;
      default:
        return item.label ?? leafFolderName(item.path);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const targetEl = event.target as HTMLElement;
    const inInput = targetEl.closest("input, textarea") !== null;
    const meta = event.metaKey || event.ctrlKey;

    if (meta && event.shiftKey && event.key.toLowerCase() === "g") {
      event.preventDefault();
      openPathEditor();
      return;
    }
    if (meta && event.shiftKey && event.key === ".") {
      event.preventDefault();
      setShowHidden((prev) => !prev);
      return;
    }
    if (inInput) return;

    if (meta && event.key === "ArrowUp" && parentPath !== null) {
      event.preventDefault();
      navigateTo(parentPath);
      return;
    }
    if ((event.key === "ArrowDown" || event.key === "ArrowRight") && directories.length > 0) {
      event.preventDefault();
      const idx = activeSelected
        ? directories.findIndex((entry) => isSameBrowserPath(entry.path, activeSelected))
        : -1;
      const next = directories[Math.min(directories.length - 1, idx + 1)];
      if (next) setSelectedPath(next.path);
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowLeft") && directories.length > 0) {
      event.preventDefault();
      const idx = activeSelected
        ? directories.findIndex((entry) => isSameBrowserPath(entry.path, activeSelected))
        : directories.length;
      const next = directories[Math.max(0, idx - 1)];
      if (next) setSelectedPath(next.path);
      return;
    }
    if (event.key === "Enter" && activeSelected !== null) {
      event.preventDefault();
      navigateTo(activeSelected);
      return;
    }
    if (event.key === "Escape") {
      if (pathBarOpen) {
        event.preventDefault();
        setPathBarOpen(false);
      } else if (activeSelected !== null) {
        event.preventDefault();
        setSelectedPath(null);
      }
    }
  };

  const canConfirm =
    !listing.loading &&
    !listing.error &&
    (listing.resolvedPath !== null || activeSelected !== null);

  return (
    <div
      data-pac-mac-folder-browser=""
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="flex h-full min-h-0 flex-1 flex-col bg-popover text-popover-foreground outline-none"
    >
      {/* Finder Top Toolbar */}
      <header className="flex h-13 shrink-0 items-center gap-2 border-b border-border px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <PacNavigationButtons
            backLabel={gt`Back`}
            forwardLabel={gt`Forward`}
            back={canStepBack(history) ? () => stepHistory(-1) : null}
            forward={canStepForward(history) ? () => stepHistory(1) : null}
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Parent folder`}
                  disabled={parentPath === null}
                  onClick={() => {
                    if (parentPath !== null) navigateTo(parentPath);
                  }}
                  className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none enabled:hover:bg-foreground/6 enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-35"
                />
              }
            >
              <ArrowUpIcon size={15} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt`Parent folder (⌘↑)`}</TooltipPopup>
          </Tooltip>
          <div className="ml-1 flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-foreground">
              {crumbs.at(-1)?.isHome
                ? props.target.label
                : (crumbs.at(-1)?.label ?? props.target.label)}
            </h2>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Segmented<MacBrowserViewMode>
            label={gt`View`}
            value={viewMode}
            onChange={changeViewMode}
            options={[
              {
                value: "grid",
                label: (
                  <>
                    <LayoutGridIcon size={14} aria-hidden />
                    <span className="sr-only">{gt`Grid view`}</span>
                  </>
                ),
              },
              {
                value: "list",
                label: (
                  <>
                    <ListIcon size={14} aria-hidden />
                    <span className="sr-only">{gt`List view`}</span>
                  </>
                ),
              },
              {
                value: "columns",
                label: (
                  <>
                    <Columns3Icon size={14} aria-hidden />
                    <span className="sr-only">{gt`Column view`}</span>
                  </>
                ),
              },
            ]}
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={showHidden ? gt`Hide hidden folders` : gt`Show hidden folders`}
                  aria-pressed={showHidden}
                  onClick={() => setShowHidden((prev) => !prev)}
                  className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                    showHidden
                      ? "bg-foreground/10 text-foreground"
                      : "text-muted-foreground hover:bg-foreground/6 hover:text-foreground",
                  )}
                />
              }
            >
              {showHidden ? <EyeIcon size={14} /> : <EyeOffIcon size={14} />}
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              {showHidden ? gt`Hide hidden folders (⌘⇧.)` : gt`Show hidden folders (⌘⇧.)`}
            </TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Go to folder`}
                  aria-pressed={pathBarOpen}
                  onClick={() => (pathBarOpen ? setPathBarOpen(false) : openPathEditor())}
                  className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                    pathBarOpen
                      ? "bg-foreground/10 text-foreground"
                      : "text-muted-foreground hover:bg-foreground/6 hover:text-foreground",
                  )}
                />
              }
            >
              <FolderInputIcon size={14} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt`Go to folder (⌘⇧G)`}</TooltipPopup>
          </Tooltip>
          <label
            data-pac-folder-filter=""
            className="hidden h-8 w-36 items-center gap-1.5 rounded-full border border-border bg-foreground/[0.03] px-2.5 text-xs sm:flex"
          >
            <SearchIcon aria-hidden size={13} className="shrink-0 text-muted-foreground" />
            <input
              aria-label={gt`Filter folders`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={gt`Search`}
              className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
            />
            {query ? (
              <button
                type="button"
                aria-label={gt`Clear search`}
                onClick={() => setQuery("")}
                className="text-muted-foreground hover:text-foreground"
              >
                <XIcon size={12} />
              </button>
            ) : null}
          </label>
        </div>
      </header>

      {/* Go to Folder Input Bar (⌘⇧G) */}
      {pathBarOpen ? (
        <div
          data-pac-folder-bar=""
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/35 px-3 py-2"
        >
          <span className="shrink-0 text-xs font-medium text-muted-foreground">
            <T>Go to folder:</T>
          </span>
          <input
            ref={pathInputRef}
            aria-label={gt`Folder path`}
            value={pathInput}
            onChange={(event) => setPathInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitPathEditor();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setPathBarOpen(false);
              }
            }}
            spellCheck={false}
            placeholder="~/Projects"
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          />
          <Button type="button" size="xs" variant="outline" onClick={submitPathEditor}>
            <T>Go</T>
          </Button>
        </div>
      ) : null}

      {/* Finder Sidebar + Main Content */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          aria-label={gt`Locations`}
          className="hidden w-48 shrink-0 flex-col overflow-y-auto border-r border-border bg-muted/35 px-2 py-2.5 sm:flex dark:bg-foreground/[0.025]"
        >
          <div className="mb-2 flex items-center gap-2 rounded-lg border border-border/80 bg-card/80 px-2.5 py-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-popover text-foreground">
              <PacPlaceIcon
                kind={props.target.kind === "computer" ? "cloud" : "device"}
                os={props.target.os}
                className="size-3.5"
                badge={false}
              />
            </span>
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              {props.target.label}
            </span>
          </div>

          <p className="mt-1 mb-1 px-2.5 text-2xs font-medium text-muted-foreground">
            <T>Favorites</T>
          </p>
          <div className="flex flex-col gap-0.5">
            {favorites.map((item) => {
              const active =
                isSameBrowserPath(resolvedPath, item.path) ||
                (item.icon === "home" && currentPath === "~");
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => navigateTo(item.path)}
                  className={cn(
                    "pac-sidebar-row flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                    active
                      ? "bg-foreground/9 font-medium text-foreground"
                      : "text-foreground/75 hover:bg-foreground/5 hover:text-foreground",
                  )}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                    <SidebarIcon icon={item.icon} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{sidebarLabel(item)}</span>
                </button>
              );
            })}
          </div>

          {!isWindows || linkedProjects.length > 0 ? (
            <>
              <p className="mt-3 mb-1 px-2.5 text-2xs font-medium text-muted-foreground">
                <T>Locations</T>
              </p>
              <div className="flex flex-col gap-0.5">
                {!isWindows ? (
                  <button
                    type="button"
                    aria-current={isSameBrowserPath(resolvedPath, "/") ? "page" : undefined}
                    onClick={() => navigateTo("/")}
                    className={cn(
                      "pac-sidebar-row flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                      isSameBrowserPath(resolvedPath, "/")
                        ? "bg-foreground/9 font-medium text-foreground"
                        : "text-foreground/75 hover:bg-foreground/5 hover:text-foreground",
                    )}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                      <HardDriveIcon size={15} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">/</span>
                  </button>
                ) : null}
                {linkedProjects.map((project) => {
                  const active = isSameBrowserPath(resolvedPath, project.remotePath);
                  return (
                    <button
                      key={project.remotePath}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => navigateTo(project.remotePath)}
                      className={cn(
                        "pac-sidebar-row flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                        active
                          ? "bg-foreground/9 font-medium text-foreground"
                          : "text-foreground/75 hover:bg-foreground/5 hover:text-foreground",
                      )}
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        <FileFolderIcon size={15} />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
        </aside>

        {/* Browser Content Area */}
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          role="region"
          aria-label={gt`Folders`}
        >
          {viewMode === "columns" ? (
            <div className="flex min-h-0 flex-1 overflow-x-auto divide-x divide-border">
              {columnChain.map((colPath, index) => {
                const isLast = index === columnChain.length - 1;
                const nextPath = isLast ? activeSelected : (columnChain[index + 1] ?? null);
                return (
                  <MillerColumnPane
                    key={colPath}
                    target={props.target}
                    columnPath={colPath}
                    activeChildPath={nextPath}
                    isTerminal={isLast}
                    showHidden={showHidden}
                    query={query}
                    sortDescending={sortDescending}
                    onSelectFolder={(entry) => {
                      if (isLast) {
                        setSelectedPath(entry.path);
                      } else {
                        navigateTo(entry.path);
                      }
                    }}
                    onOpenFolder={(entry) => navigateTo(entry.path)}
                  />
                );
              })}
              {activeSelected !== null ? (
                <MillerColumnPane
                  key={`preview:${activeSelected}`}
                  target={props.target}
                  columnPath={activeSelected}
                  activeChildPath={null}
                  isTerminal={false}
                  showHidden={showHidden}
                  query=""
                  sortDescending={sortDescending}
                  onSelectFolder={(entry) => {
                    navigateTo(activeSelected);
                    setSelectedPath(entry.path);
                  }}
                  onOpenFolder={(entry) => navigateTo(entry.path)}
                />
              ) : null}
            </div>
          ) : listing.error ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <FileFolderIcon size={54} className="opacity-45" />
              <p role="alert" className="max-w-sm text-sm text-destructive-foreground">
                {listing.error}
              </p>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={listing.reload}>
                  <RotateCcwIcon size={13} />
                  <T>Try again</T>
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => navigateTo("~")}>
                  <HomeIcon size={13} />
                  <T>Go to Home</T>
                </Button>
              </div>
            </div>
          ) : listing.loading ? (
            viewMode === "grid" ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <FolderGridSkeleton />
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
                <PacFileRowsSkeleton />
              </div>
            )
          ) : entries.length === 0 ? (
            <div
              className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center"
              onClick={() => setSelectedPath(null)}
            >
              <FileFolderIcon size={56} className="opacity-40" />
              <p className="text-sm text-muted-foreground">
                {query.trim() !== "" ? <T>No matching folders.</T> : <T>No folders here.</T>}
              </p>
              {query.trim() !== "" ? (
                <Button type="button" size="xs" variant="ghost" onClick={() => setQuery("")}>
                  <T>Clear search</T>
                </Button>
              ) : null}
            </div>
          ) : viewMode === "grid" ? (
            <div
              className="min-h-0 flex-1 overflow-y-auto p-4"
              onClick={(event) => {
                if (event.target === event.currentTarget) setSelectedPath(null);
              }}
            >
              <div role="grid" className={GRID_CLASS}>
                {entries.map((entry) => {
                  const isDir = entry.kind === "directory";
                  const selected =
                    isDir &&
                    activeSelected !== null &&
                    isSameBrowserPath(activeSelected, entry.path);
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      role="gridcell"
                      aria-selected={selected}
                      disabled={!isDir}
                      data-path={entry.path}
                      onClick={() => {
                        if (isDir) setSelectedPath(entry.path);
                      }}
                      onDoubleClick={() => {
                        if (isDir) navigateTo(entry.path);
                      }}
                      className={cn(
                        "flex min-w-0 flex-col items-center gap-1.5 rounded-lg p-1.5 text-center select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                        isDir ? "cursor-default" : "cursor-default opacity-45",
                        "aria-selected:[&_[data-file-grid-icon]]:bg-foreground/10",
                        "aria-selected:[&_[data-file-grid-name]]:bg-(--pac-task-selected) aria-selected:[&_[data-file-grid-name]]:text-foreground",
                      )}
                    >
                      <div
                        data-file-grid-icon=""
                        className="flex h-[74px] w-24 max-w-full items-center justify-center rounded-lg transition-colors"
                      >
                        {isDir ? (
                          <FileFolderIcon size={66} />
                        ) : (
                          <FileFormatIcon entry={{ name: entry.name, type: "file" }} size={56} />
                        )}
                      </div>
                      <FileGridName name={entry.name} />
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col px-3">
              <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setSortDescending((prev) => !prev)}
                    className="-mx-1 inline-flex h-6 items-center gap-1 rounded px-1 text-foreground hover:bg-foreground/5"
                  >
                    <T>Name</T>
                    {sortDescending ? (
                      <ArrowDownIcon aria-hidden size={11} />
                    ) : (
                      <ArrowUpIcon aria-hidden size={11} />
                    )}
                  </button>
                </span>
                <span className="w-20 shrink-0 text-right">
                  <T>Kind</T>
                </span>
                <span className="size-6 shrink-0" />
              </div>
              <div
                className="min-h-0 flex-1 overflow-y-auto pt-1 pb-3"
                onClick={(event) => {
                  if (event.target === event.currentTarget) setSelectedPath(null);
                }}
              >
                {entries.map((entry) => {
                  const isDir = entry.kind === "directory";
                  const selected =
                    isDir &&
                    activeSelected !== null &&
                    isSameBrowserPath(activeSelected, entry.path);
                  return (
                    <div
                      key={entry.path}
                      role="row"
                      aria-selected={selected}
                      data-path={entry.path}
                      className={cn(
                        "group flex h-9 items-center gap-2 rounded-md px-3 text-sm select-none",
                        !isDir && "opacity-45",
                        isDir &&
                          (selected
                            ? "bg-(--pac-task-selected) font-medium text-foreground"
                            : "hover:bg-foreground/4"),
                      )}
                    >
                      <button
                        type="button"
                        disabled={!isDir}
                        onClick={() => {
                          if (isDir) setSelectedPath(entry.path);
                        }}
                        onDoubleClick={() => {
                          if (isDir) navigateTo(entry.path);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none focus-visible:underline"
                      >
                        {isDir ? (
                          <FileFolderIcon size={18} className="shrink-0" />
                        ) : (
                          <KindIcon entry={{ name: entry.name, type: "file" }} size={16} />
                        )}
                        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                      </button>
                      <span className="w-20 shrink-0 text-right text-xs text-muted-foreground">
                        {isDir
                          ? gt({ context: "file kind" })`Folder`
                          : gt({ context: "file kind" })`File`}
                      </span>
                      {isDir ? (
                        <button
                          type="button"
                          aria-label={gt`Open ${{ name: entry.name }}`}
                          onClick={() => navigateTo(entry.path)}
                          className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-foreground/8 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                        >
                          <ChevronRightIcon size={14} />
                        </button>
                      ) : (
                        <span className="size-6 shrink-0" />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Finder Path Bar */}
      <div
        data-pac-folder-bar=""
        className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-border bg-muted/25 px-3 text-xs"
      >
        <nav
          aria-label={gt`Folder path`}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        >
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1;
            return (
              <span key={crumb.path} className="flex shrink-0 items-center gap-0.5">
                {index > 0 ? (
                  <ChevronRightIcon aria-hidden size={12} className="text-muted-foreground/70" />
                ) : null}
                <button
                  type="button"
                  aria-current={last ? "page" : undefined}
                  onClick={() => navigateTo(crumb.path)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-foreground/6",
                    last ? "font-medium text-foreground" : "text-muted-foreground",
                  )}
                >
                  {crumb.isHome ? (
                    <HomeIcon size={12} aria-hidden />
                  ) : crumb.isRoot ? (
                    <HardDriveIcon size={12} aria-hidden />
                  ) : (
                    <FileFolderIcon size={13} />
                  )}
                  <span className="max-w-36 truncate">{crumb.label}</span>
                </button>
              </span>
            );
          })}
        </nav>
        <span className="hidden shrink-0 text-muted-foreground tabular-nums sm:inline">
          {gt`${plural({ count: directories.length }, { "=1": "1 folder", other: part`${{ count: directories.length }} folders` })}`}
        </span>
      </div>

      {/* Action Footer */}
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-muted/45 px-5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
          <FileFolderIcon size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 font-mono text-foreground/85">
            <MiddleTruncate value={effectivePickPath} />
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={props.onCancel}>
            <T>Back</T>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canConfirm}
            title={effectivePickName}
            onClick={() => props.onPick(effectivePickPath)}
          >
            <T>Use this folder</T>
          </Button>
        </div>
      </footer>
    </div>
  );
}
