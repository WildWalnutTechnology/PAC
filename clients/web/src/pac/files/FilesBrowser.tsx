import { appUsage } from "../analytics";
import { trackSubmission } from "../submissionAnalytics";
import { fileTagLabel } from "./fileColorTags";
import { PacSearchInput } from "../PacSearchInput";
import { PillButton } from "../settings/ui";
import { pacPillStyles } from "../onboarding/pacPillStyles";
import { PacNavigationButtons } from "../shell/PacSidebarToolbar";
import { usePacCompact } from "../shell/pacPhone";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import {
  PhoneFilesHeader,
  PhoneSelectionBar,
  PhoneSelectionActions,
  PhoneSearchOptions,
} from "./PhoneFilesHeader";
/** The 文件 page's content: header, the listing of a folder or view, search, details. */
import {
  FILE_ROUTES,
  FILES,
  SLIDES_FILE,
  nativeFileApp,
  type FileDeviceRoot,
  type FileEntry,
  type FileListResponse,
  type FileRoot,
} from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  FolderUpIcon,
  Loader2Icon,
  MonitorSmartphoneIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { create, useStore } from "zustand";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import { FilesViewControls, useFileFilterOptions, useFilesViewMode } from "./FilesViewControls";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";

import { usePacSnapshot } from "../account/pacAccountStore";
import type { PacApi } from "../api";
import {
  PAC_NAVIGATION_REUSE_MS,
  pacCache,
  pacCacheKey,
  pacReadName,
  prefetchPacRead,
} from "../cache/pacCache";
import { openDesktopWindow } from "../desktop/desktopStore";
import { openAppShortcut } from "../desktop/openDesktopApp";
import { pacPagePath } from "../pages.logic";
import { useCreateAppWorkspace } from "../create/useCreateAppWorkspace";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import { subscribePacWorkspaceChange } from "../workspaceScope";
import { localDeviceIdentity } from "../workspace/computerLink.logic";
import { PacPlaceIcon } from "../workspace/PlaceIcon";
import { usePacComputerLinks, usePacWorkPlaces } from "../workspace/useComputerLink";
import { pacFilesUploadSources, type PacFilesUploadSource } from "./attachSources.logic";
import { DeviceUploadDialog } from "./DeviceUploadDialog";
import { SearchResults } from "./SearchResults";
import { dropTarget, endDrag, useDragStore } from "./dragMove";
import { PhoneFileNameDialog } from "./PhoneFileNameDialog";
import { ConfirmDialog, MoveDialog, NewTagDialog } from "./FileDialogs";
import { FileDetail } from "./FileDetail";
import { FileMenu, FolderMenu, type MenuTarget } from "./FileMenu";
import { FileViewer } from "./FileViewer";
import { FileGrid, FileList, TrashTable, type TrashPurgeProgress } from "./FileViews";
import { SendToBotDialog } from "./SendToBot";
import { ShareDialog, SharesView } from "./Shares";
import { UploadPanel } from "./UploadPanel";
import {
  allowAppFile,
  createFolder,
  displayPath,
  downloadEntry,
  installedAppFor,
  openInBrowserTab,
  openOnComputer,
  runOp,
} from "./fileActions";
import {
  applyOptimisticFilePatches,
  fileDisplayName,
  folderListingQuery,
  isAppShortcut,
  joinPath,
  type OptimisticFilePatch,
  pruneOptimisticFilePatches,
  remapSelectionPath,
  renamedFileName,
  breadcrumb,
  canGoBack,
  canGoForward,
  DEFAULT_FOLDER,
  EMPTY_HISTORY,
  EMPTY_SELECTION,
  type FileFilter,
  type FileSort,
  type SortKey,
  formatSize,
  type FilesLocation,
  filesSubpath,
  matchesFilter,
  moveBlocked,
  moveSelection,
  type NavHistory,
  nextSort,
  parentPath,
  pruneSelection,
  selectEntry,
  type Selection,
  sortEntries,
  totalSize,
  uploadsInto,
  visit,
  thisHour,
  weekAgoIso,
} from "./files.logic";
import { isFinished } from "./uploadQueue.logic";
import {
  type RemoteUploadTask,
  startRemoteUploads,
  startUploads,
  uploadDropped,
  uploadsFor,
} from "./uploads";
import { useFileMoves } from "./useFileMoves";
import { useRootLabel } from "./labels";
import { useListing } from "./useFilesData";

export interface FilesSearch {
  readonly q?: string;
}

const SORT_KEY = "pac:files-sort:v1";
const PHONE_SORT_KEY = "pac:phone-files-sort:v1";

function readSort(key: string): FileSort | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? "null") as FileSort | null;
    return saved && ["name", "mtime", "size", "kind"].includes(saved.key)
      ? { key: saved.key, descending: saved.descending === true }
      : null;
  } catch {
    return null;
  }
}

/** The order folders are listed in, kept across folders and runs of the App. */
const useFolderSort = create(() => ({
  [SORT_KEY]: readSort(SORT_KEY),
  [PHONE_SORT_KEY]: readSort(PHONE_SORT_KEY),
}));

const folderReadsInFlight = new Set<string>();

function readFolderAhead(api: PacApi, scope: string, path: string): void {
  const query = folderListingQuery(path);
  const key = pacCacheKey(scope, pacReadName(FILES.list, query));
  const saved = pacCache.read(key);
  if (folderReadsInFlight.has(key) || (saved && Date.now() - saved.at < 15_000)) return;
  folderReadsInFlight.add(key);
  void prefetchPacRead(api, scope, FILES.list, query).finally(() =>
    folderReadsInFlight.delete(key),
  );
}

/** Keep only visits to the current computer in the page's back / forward buttons. */
const useNavHistory = create<{ readonly history: NavHistory }>(() => ({ history: EMPTY_HISTORY }));

/** 在文件夹中显示: the file to select once its folder opens. */
const usePendingReveal = create<{ readonly path: string | null }>(() => ({ path: null }));

export function setPendingFileReveal(path: string | null): void {
  usePendingReveal.setState({ path });
}

const unsubscribe = subscribePacWorkspaceChange(() => {
  useNavHistory.setState({ history: EMPTY_HISTORY });
  setPendingFileReveal(null);
  endDrag();
});
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);

/** The pending reveal when it belongs to this place, as the page's first selection. */
function revealIn(location: FilesLocation, search: FilesSearch): string | null {
  const path = usePendingReveal.getState().path;
  if (path === null || search.q || location.kind !== "folder") return null;
  return parentPath(path) === location.path ? path : null;
}

/** One string per place and search; the page remounts its state when it changes. */
export const filesHref = (location: FilesLocation, search: FilesSearch) =>
  `${filesSubpath(location)}?${search.q ?? ""}`;

export function FilesBrowser(props: {
  readonly appRoot?: string | null;
  readonly initialView?: "list" | "grid";
  readonly initialPreview?: FileEntry | undefined;
  readonly initialReveal?: string | undefined;
  readonly windowControls?: ReactNode;
  readonly windowNavigation?: { back: (() => void) | null; forward: (() => void) | null };
  /** The full-screen Browse tab on a phone, or the desktop column. */
  readonly onPlaces?: (() => void) | undefined;
  readonly location: FilesLocation;
  readonly search: FilesSearch;
  readonly roots: ReadonlyArray<FileRoot>;
  readonly modules: ReadonlyArray<string>;
  readonly onGo: (location: FilesLocation, search?: FilesSearch) => void;
  readonly onSearchInputMount?: (input: HTMLInputElement | null) => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const router = useRouter();
  const { computer, computers } = usePacComputer();
  const environmentId = computer?.environmentId ?? null;
  const creator = useCreateAppWorkspace(environmentId);
  const computerLabel = props.appRoot ? gt`PAC computer` : (computer?.label ?? "");
  const rootLabel = useRootLabel();
  const { location, search, onSearchInputMount } = props;
  // A phone gets the iOS Files header (PhoneFilesHeader) in place of the desktop toolbar.
  const phone = usePacCompact();
  const [artifactsSince] = useState(() => weekAgoIso(thisHour(Date.now())));
  const [searchHere, setSearchHere] = useState(false);
  const [searchTag, setSearchTag] = useState<string | null>(null);
  const here = phone && location.kind === "folder" ? location.path : "";
  const listing = useListing(
    location,
    artifactsSince,
    search.q,
    (searchHere && here) || props.appRoot,
    phone ? searchTag : null,
  );
  usePacWorkPlaces(false);
  const links = usePacComputerLinks();
  const localDevice = localDeviceIdentity(usePacSnapshot()?.deviceNode);
  const hasNodes = props.modules.includes("nodes");
  const nodeDevices = usePacResource<{ devices: FileDeviceRoot[] }>(
    hasNodes ? FILE_ROUTES.devices : null,
    // Recents and the destination folder share upload sources on this connection.
    phone ? { reuseMs: PAC_NAVIGATION_REUSE_MS, revalidateOnReuse: true } : undefined,
  );
  const uploadSources = pacFilesUploadSources({
    currentEnvironmentId: environmentId,
    computers,
    links,
    localDevice,
    nodeDevices: nodeDevices.data?.devices,
  });
  const [viewMode, setViewMode] = useFilesViewMode(props.initialView ?? "list");
  const [filter, setFilter] = useState<FileFilter>("all");
  const [selectingAt, setSelectingAt] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(() => {
    const path = props.initialReveal ?? revealIn(location, search);
    return path === null ? EMPTY_SELECTION : { paths: new Set([path]), anchor: path };
  });
  const revealing = useRef(props.initialReveal ?? revealIn(location, search));
  // 文件详情 opens only from 查看详情, for that one item.
  const [detailPath, setDetailPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [optimisticPatches, setOptimisticPatches] = useState<ReadonlyArray<OptimisticFilePatch>>(
    [],
  );
  const [deviceUploadSource, setDeviceUploadSource] = useState<PacFilesUploadSource | null>(null);
  const patchSeq = useRef(0);
  const renameChains = useRef(new Map<string, Promise<boolean>>());
  const [preview, setPreview] = useState<FileEntry | null>(props.initialPreview ?? null);
  // Items a move or the Trash is taking away, hidden until the listing is read again.
  const [leaving, setLeaving] = useState<{
    readonly paths: ReadonlySet<string>;
    readonly listed: ReadonlyArray<FileEntry> | undefined;
  } | null>(null);
  const sortKey = phone ? PHONE_SORT_KEY : SORT_KEY;
  const folderSort = useFolderSort((state) => state[sortKey]);
  const [viewSort, setViewSort] = useState<FileSort | null>(null);
  const uploadSession = uploadsFor(environmentId);
  const uploads = useStore(uploadSession.store, (state) => state.queue.items);
  // The place under a drag: a crumb of the path, or a folder of the listing.
  const dropOver = useDragStore((state) => state.over);
  const [moving, setMoving] = useState<ReadonlyArray<FileEntry> | null>(null);
  const [tagging, setTagging] = useState<FileEntry | null>(null);
  const [sharing, setSharing] = useState<FileEntry | null>(null);
  const [sendingToBot, setSendingToBot] = useState<ReadonlyArray<FileEntry> | null>(null);
  const [searchTrash, setSearchTrash] = useState(false);
  const [restoreIds, setRestoreIds] = useState<string[]>([]);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [purging, setPurging] = useState<FileEntry | null>(null);
  const [trashPurge, setTrashPurge] = useState<TrashPurgeProgress | null>(null);
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime for async trash purge updates
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [dragDepth, setDragDepth] = useState(0);
  const [searchText, setSearchText] = useState(search.q ?? "");
  const [trashFilter, setTrashFilter] = useState("");
  const history = useNavHistory((state) => state.history);
  const [now] = useState(() => Date.now());
  const listRef = useRef<HTMLDivElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);

  const href = filesHref(location, search);
  const windowNavigation = Boolean(props.windowNavigation);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records each place the page visits for its own back / forward buttons
  useEffect(() => {
    if (windowNavigation) return;
    useNavHistory.setState((state) => ({ history: visit(state.history, href) }));
  }, [href, windowNavigation]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a revealed file is scrolled to once the folder's listing has it
  useEffect(() => {
    const path = revealing.current;
    if (path === null || !listing.entries?.some((entry) => entry.path === path)) return;
    revealing.current = null;
    setPendingFileReveal(null);
    listRef.current
      ?.querySelector(`[data-path="${CSS.escape(path)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    listRef.current?.focus();
  }, [listing.entries]);

  const hasDesktop = props.modules.includes("desktop-shell");
  const hasBots = props.modules.includes("bots");
  const inFolder = location.kind === "folder";
  const uploadFolder = inFolder ? location.path : DEFAULT_FOLDER;
  // Views (recent, tags…) come in their own order; a folder keeps the order last chosen.
  const sort = search.q ? (phone ? viewSort : null) : inFolder ? folderSort : viewSort;
  const gone = leaving !== null && leaving.listed === listing.entries ? leaving.paths : null;
  const patchedListing = applyOptimisticFilePatches(listing.entries ?? [], optimisticPatches);
  const entries = sortEntries(
    patchedListing.filter(
      (entry) => matchesFilter(entry, filter) && gone?.has(entry.path) !== true,
    ),
    sort,
  );
  const order = entries.map((entry) => entry.path);
  const files = entries.filter((entry) => entry.type !== "dir");
  const uploading =
    inFolder && filter === "all" && listing.entries !== undefined
      ? uploadsInto(
          uploads.filter((item) => !isFinished(item)),
          location.path,
          new Set(patchedListing.map((entry) => entry.path)),
        )
      : [];
  const current = pruneSelection(selection, order);
  const selected = entries.filter((entry) => current.paths.has(entry.path));
  const single = selected.length === 1 ? selected[0]! : null;
  const showDetail = single !== null && detailPath === single.path;

  const moves = useFileMoves(api, listing.reload, computer?.environmentId);
  const { fail } = moves;
  /** Takes the items off the list at once; they come back if the computer refuses. */
  const whileLeaving = (targets: ReadonlyArray<FileEntry>, action: Promise<boolean>) => {
    const pending = {
      paths: new Set(targets.map((entry) => entry.path)),
      listed: listing.entries,
    };
    setLeaving(pending);
    void action.then((done) => {
      if (!done) setLeaving((current) => (current === pending ? null : current));
    });
  };
  const moveInto = (targets: ReadonlyArray<FileEntry>, folder: string, label: string) => {
    if (moveBlocked(targets, folder) !== null) return;
    whileLeaving(
      targets.filter((entry) => parentPath(entry.path) !== folder),
      moves.move(targets, folder, label),
    );
  };
  const changeSort = (key: SortKey) => {
    const next = nextSort(sort, key);
    if (!inFolder || search.q) return setViewSort(next);
    useFolderSort.setState({ [sortKey]: next });
    try {
      window.localStorage.setItem(sortKey, JSON.stringify(next));
    } catch {
      // Storage can be blocked; the order holds until reload.
    }
  };
  const readAhead = (path: string) => {
    if (api && computer) readFolderAhead(api, computer.environmentId, path);
  };

  /** Opens the folder a file sits in, with the file selected. */
  const reveal = (path: string) => {
    setPendingFileReveal(path);
    props.onGo({ kind: "folder", path: parentPath(path) });
  };
  const openEntry = (entry: FileEntry) => {
    if (entry.type === "dir") return props.onGo({ kind: "folder", path: entry.path });
    if (isAppShortcut(entry) && api && computer) {
      const title = gt`Could not open ${{ name: fileDisplayName(entry) }}`;
      void openAppShortcut(
        {
          api,
          key: computer.environmentId,
          onCreateApp: creator.start,
          onOpenMemory: () => {
            if (!moves.isCurrent()) return;
            void router.navigate({ to: pacPagePath("memory") });
          },
        },
        entry,
      ).then((opened) => {
        if (!moves.isCurrent()) return;
        if (!opened) moves.notify({ type: "error", title });
        else if (opened === "desktop" && !props.windowNavigation)
          void router.navigate({ to: pacPagePath("desktop") });
      }, fail(title));
      return;
    }
    if (
      api &&
      computer &&
      hasDesktop &&
      (SLIDES_FILE.test(entry.name) || nativeFileApp(entry.path, false))
    ) {
      void installedAppFor(api, entry.path).then(
        (appId) => (appId ? openWithApp(entry, appId) : setPreview(entry)),
        () => setPreview(entry),
      );
      return;
    }
    setPreview(entry);
  };
  const goThread = (threadId: string) => {
    if (!computer) return;
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: computer.environmentId, threadId },
    });
  };
  const copyPath = (entry: FileEntry) =>
    void navigator.clipboard
      .writeText(displayPath(entry.path))
      .catch(fail(gt`Could not copy the path`));
  const trash = (targets: ReadonlyArray<FileEntry>) => {
    if (targets.length > 0) whileLeaving(targets, moves.trash(targets));
  };
  /** One after another, so the device saves each and no download waits on a dialog. */
  const download = (targets: ReadonlyArray<FileEntry>) => {
    if (!api || targets.length === 0) return;
    void (async () => {
      for (const entry of targets) await downloadEntry(api, entry);
    })().catch(fail(gt`Download failed`));
  };
  const openWithApp = (entry: FileEntry, appId: string) => {
    if (!api || !computer || !moves.isCurrent()) return;
    allowAppFile(api, appId, entry);
    const open = async () => {
      const opening = openDesktopWindow({
        api,
        key: computer.environmentId,
        appId,
        title: entry.name,
        target: entry.path,
      });
      await Promise.all([
        opening,
        !props.windowNavigation && router.navigate({ to: pacPagePath("desktop") }),
      ]);
    };
    void open().catch(fail(gt`Could not open the file`));
  };
  const openOnAgentComputer = (entry: FileEntry) => {
    if (!api) return;
    void Promise.all([
      openOnComputer(api, { path: entry.path, with: "computer" }),
      !props.windowNavigation && router.navigate({ to: pacPagePath("desktop") }),
    ]).catch(fail(gt`Could not open the file`));
  };
  const openInNewTab = (entry: FileEntry, appId: string | null) => {
    if (!api || entry.type === "dir" || !moves.isCurrent()) return;
    if (appId && hasDesktop && computer) return openWithApp(entry, appId);
    void openInBrowserTab(api, entry).catch(fail(gt`Could not open the file`));
  };
  const rename = (entry: FileEntry, name: string): Promise<FileEntry | null> => {
    setRenaming(null);
    const trimmed = name.trim();
    if (!api || trimmed === "" || trimmed === fileDisplayName(entry)) return Promise.resolve(null);
    const nextName = renamedFileName(entry, trimmed);
    if (nextName === "" || nextName === "." || nextName === ".." || nextName.includes("/")) {
      fail(gt`Could not rename`)(new Error(gt`Invalid file name.`));
      return Promise.resolve(null);
    }
    const nextPath = joinPath(parentPath(entry.path), nextName);
    const collides = patchedListing.some(
      (other) => other.path === nextPath && other.path !== entry.path,
    );
    const optimisticEntry: FileEntry = { ...entry, path: nextPath, name: nextName };
    const patchId = collides ? null : ++patchSeq.current;
    const folderCacheKey =
      !collides &&
      computer &&
      location.kind === "folder" &&
      parentPath(entry.path) === location.path
        ? pacCacheKey(
            computer.environmentId,
            pacReadName(FILES.list, folderListingQuery(location.path)),
          )
        : null;
    const previousCached = folderCacheKey
      ? (pacCache.read(folderCacheKey)?.data as FileListResponse | undefined)
      : undefined;

    const baseListing = listing.entries;
    if (patchId !== null) {
      setOptimisticPatches((prev) => [
        ...pruneOptimisticFilePatches(prev, baseListing),
        { id: patchId, fromPath: entry.path, entry: optimisticEntry, baseListing },
      ]);
      setSelection((prev) => remapSelectionPath(prev, entry.path, nextPath));
      setDetailPath((prev) => (prev === entry.path ? nextPath : prev));
      setPreview((prev) => (prev?.path === entry.path ? optimisticEntry : prev));
      if (folderCacheKey && previousCached) {
        pacCache.write(folderCacheKey, {
          ...previousCached,
          entries: previousCached.entries.map((item) =>
            item.path === entry.path ? optimisticEntry : item,
          ),
        });
      }
    }

    const prior = renameChains.current.get(entry.path) ?? Promise.resolve(true);
    const request = prior.then(async (ok) => {
      if (!ok) throw new Error(gt`Previous rename failed.`);
      return runOp(api, { op: "rename", path: entry.path, name: nextName });
    });
    const chain = request.then(
      () => true,
      () => false,
    );
    renameChains.current.set(nextPath, chain);
    void chain.finally(() => {
      if (renameChains.current.get(nextPath) === chain) renameChains.current.delete(nextPath);
    });

    return request.then(
      (result) => {
        const confirmed = result.entry?.path === nextPath ? result.entry : optimisticEntry;
        if (patchId !== null) {
          setOptimisticPatches((prev) =>
            prev.map((patch) =>
              patch.id === patchId ? { ...patch, entry: confirmed, settled: true } : patch,
            ),
          );
          if (folderCacheKey && previousCached) {
            const currentCached = pacCache.read(folderCacheKey)?.data as
              | FileListResponse
              | undefined;
            if (currentCached) {
              pacCache.write(folderCacheKey, {
                ...currentCached,
                entries: currentCached.entries.map((item) =>
                  item.path === nextPath ? confirmed : item,
                ),
              });
            }
          }
        } else if (result.entry) {
          setSelection({ paths: new Set([result.entry.path]), anchor: result.entry.path });
        }
        listing.reload();
        return confirmed;
      },
      (error: unknown) => {
        if (patchId !== null) {
          setOptimisticPatches((prev) => prev.filter((patch) => patch.id !== patchId));
          setSelection((prev) => remapSelectionPath(prev, nextPath, entry.path));
          setDetailPath((prev) => (prev === nextPath ? entry.path : prev));
          setPreview((prev) => (prev?.path === nextPath ? entry : prev));
          if (folderCacheKey && previousCached) pacCache.write(folderCacheKey, previousCached);
        }
        fail(gt`Could not rename`)(error);
        return null;
      },
    );
  };
  const setTags = (entry: FileEntry, tags: ReadonlyArray<string>) => {
    if (!api) return;
    void runOp(api, { op: "tag", path: entry.path, tags: [...new Set(tags)] }).then(
      listing.reload,
      fail(gt`Could not change tags`),
    );
  };
  const newFolder = () => (phone ? setCreating(true) : makeFolder(gt`Untitled folder`));
  const makeFolder = (name: string) => {
    if (!api || !inFolder) return;
    const baseListing = listing.entries;
    const taken = new Set(patchedListing.map((entry) => entry.name));
    void createFolder(api, location.path, name, taken).then(
      (entry) => {
        if (entry) {
          const patchId = ++patchSeq.current;
          setOptimisticPatches((prev) => [
            ...pruneOptimisticFilePatches(prev, baseListing),
            { id: patchId, fromPath: null, entry, baseListing, settled: true },
          ]);
          setSelection({ paths: new Set([entry.path]), anchor: entry.path });
          if (!phone) setRenaming(entry.path);
        }
        listing.reload();
      },
      fail(gt`Could not create the folder`),
    );
  };
  const upload = (files: ReadonlyArray<File | { readonly file: File; readonly path: string }>) => {
    if (!api) return;
    startUploads(uploadSession, api, files, uploadFolder, listing.reload);
  };
  const uploadFromDevice = (tasks: ReadonlyArray<RemoteUploadTask>) => {
    if (!api) return;
    setDeviceUploadSource(null);
    startRemoteUploads(uploadSession, api, tasks, uploadFolder, listing.reload);
  };
  /** A drop keeps its folders; it lands in the folder shown, or the folder it was dropped on. */
  const uploadDrop = (transfer: DataTransfer, folder: string = uploadFolder) => {
    if (!api) return;
    void uploadDropped(uploadSession, api, transfer, folder, listing.reload).catch(
      fail(gt`Could not read what was dropped`),
    );
  };
  /** 上传文件夹: the picked folder keeps its name and the folders below it. */
  const uploadPickedFolder = (picked: ReadonlyArray<File>) =>
    upload(picked.map((file) => ({ file, path: file.webkitRelativePath || file.name })));
  const submitSearch = (value = searchText) => {
    const text = value.trim();
    if (text === "") return props.onGo(location);
    appUsage(environmentId).action("file_search_submitted");
    props.onGo(location, { q: text });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (renaming !== null || target.closest("input")) return;
    const meta = event.metaKey || event.ctrlKey;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSelection(moveSelection(current, order, event.key === "ArrowDown" ? 1 : -1));
    } else if (meta && event.key === "Enter" && single && single.type !== "dir") {
      event.preventDefault();
      const entry = single;
      if (!api || !hasDesktop) openInNewTab(entry, null);
      else
        void installedAppFor(api, entry.path).then(
          (appId) => openInNewTab(entry, appId),
          () => openInNewTab(entry, null),
        );
    } else if (event.key === "Enter" && single) {
      event.preventDefault();
      openEntry(single);
    } else if (
      event.key === " " &&
      single &&
      single.type !== "dir" &&
      (event.target as HTMLElement).tagName !== "BUTTON"
    ) {
      // Space looks at the file without leaving the list.
      event.preventDefault();
      setPreview(single);
    } else if (event.key === "F2" && single) {
      event.preventDefault();
      setRenaming(single.path);
    } else if (
      ((meta && event.key === "Backspace") || event.key === "Delete") &&
      selected.length > 0
    ) {
      event.preventDefault();
      trash(selected);
    } else if (meta && event.altKey && event.code === "KeyC" && single) {
      event.preventDefault();
      copyPath(single);
    } else if (meta && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setSelection({ paths: new Set(order), anchor: order[0] ?? null });
    } else if (event.key === "Escape") {
      setSelection(EMPTY_SELECTION);
    }
  };

  const dropEnabled = location.kind !== "trash" && location.kind !== "shares";
  const blankMenuEnabled = dropEnabled && !search.q;
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const dragHandlers = dropEnabled
    ? {
        onDragEnter: (event: DragEvent) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          setDragDepth((depth) => depth + 1);
        },
        onDragOver: (event: DragEvent) => {
          if (hasFiles(event)) event.preventDefault();
        },
        onDragLeave: (event: DragEvent) => {
          if (hasFiles(event)) setDragDepth((depth) => Math.max(0, depth - 1));
        },
        // A folder of the listing or the path may take the drop first; the count ends either way.
        onDropCapture: (event: DragEvent) => {
          if (hasFiles(event)) setDragDepth(0);
        },
        onDrop: (event: DragEvent) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          uploadDrop(event.dataTransfer);
        },
      }
    : {};

  const folderName = (() => {
    if (!inFolder) return gt({ context: "the Documents folder" })`Documents`;
    const crumbs = breadcrumb(location.path, props.roots);
    const last = crumbs.at(-1)!;
    return last.root ? rootLabel(last.root) : (last.name ?? computerLabel);
  })();
  const folderWhere = inFolder
    ? breadcrumb(location.path, props.roots)
        .slice(1)
        .map((crumb) => (crumb.root ? rootLabel(crumb.root) : crumb.name))
        .join(" / ")
    : gt({ context: "the Documents folder" })`Documents`;

  const title = (() => {
    if (search.q) {
      return <ViewTitle name={gt`Search`} detail={[computerLabel, gt`All files`]} />;
    }
    if (location.kind === "folder") {
      const crumbs = breadcrumb(location.path, props.roots).slice(props.appRoot ? 1 : 0);
      return (
        <nav aria-label={gt`Folder path`} className="flex min-w-0 items-center gap-1 text-sm">
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1;
            const label = crumb.root ? rootLabel(crumb.root) : (crumb.name ?? computerLabel);
            return (
              <span
                key={crumb.path || "~"}
                className={cn(
                  "flex items-center gap-1",
                  last ? "min-w-12" : "min-w-0 max-w-32 shrink-[3]",
                )}
              >
                {index > 0 ? (
                  <ChevronRightIcon
                    aria-hidden
                    size={13}
                    className="shrink-0 text-muted-foreground"
                  />
                ) : null}
                <button
                  type="button"
                  aria-current={last ? "page" : undefined}
                  onClick={() => props.onGo({ kind: "folder", path: crumb.path })}
                  onMouseEnter={() => (last ? undefined : readAhead(crumb.path))}
                  {...dropTarget(
                    api,
                    `crumb:${crumb.path}`,
                    (dragged) => moveBlocked(dragged, crumb.path) === null,
                    (dragged) => moveInto(dragged, crumb.path, label),
                    (transfer) => uploadDrop(transfer, crumb.path),
                  )}
                  className={cn(
                    "min-w-0 truncate rounded px-1 py-0.5 hover:bg-foreground/5",
                    last ? "font-medium text-foreground" : "text-muted-foreground",
                    dropOver === `crumb:${crumb.path}` ? "bg-info/15 ring-2 ring-info/70" : "",
                  )}
                >
                  {label}
                </button>
              </span>
            );
          })}
        </nav>
      );
    }
    if (location.kind === "trash") {
      return (
        <ViewTitle icon={<Trash2Icon size={14} />} name={gt`Trash`} detail={[computerLabel]} />
      );
    }
    if (location.kind === "recent") return <ViewTitle name={gt`Recent`} detail={[computerLabel]} />;
    if (location.kind === "shares")
      return <ViewTitle name={gt`Shared by me`} detail={[computerLabel]} />;
    if (location.kind === "artifacts") {
      return <ViewTitle name={gt`New this week`} detail={[computerLabel]} />;
    }
    return <ViewTitle name={fileTagLabel(location.tag, gt)} detail={[gt`Tag`, computerLabel]} />;
  })();

  /** The screen's name as plain text, for the phone's large title. */
  const titleText =
    location.kind === "folder"
      ? (() => {
          const crumbs = breadcrumb(location.path, props.roots);
          const last = crumbs[crumbs.length - 1];
          return last
            ? last.root
              ? rootLabel(last.root)
              : (last.name ?? computerLabel)
            : computerLabel;
        })()
      : location.kind === "trash"
        ? gt`Recently Deleted`
        : location.kind === "recent"
          ? gt`Recents`
          : location.kind === "shares"
            ? gt({ context: "Files tab" })`Shared`
            : location.kind === "artifacts"
              ? gt`New this week`
              : fileTagLabel(location.tag, gt);

  const isTrash = location.kind === "trash" && !search.q;
  const trashEntriesShown = isTrash
    ? (listing.entries ?? []).filter((entry) =>
        trashFilter.trim() === ""
          ? true
          : entry.name.toLowerCase().includes(trashFilter.trim().toLowerCase()),
      )
    : [];

  const showListingTools = !search.q && location.kind !== "shares" && !isTrash;
  const filterOptions = useFileFilterOptions();
  const phoneDetail = phone && showDetail;
  const selecting = phone && showListingTools && selectingAt === href;
  const finishSelection = () => {
    setSelectingAt(null);
    setSelection(EMPTY_SELECTION);
  };
  const closeDetail = () => setDetailPath(null);
  const back =
    props.windowNavigation?.back ??
    (!props.windowNavigation && canGoBack(history) ? () => router.history.back() : props.onPlaces);
  const cancelSearch = () => props.onGo(location);
  const editing = phone && renaming ? entries.find((entry) => entry.path === renaming) : null;
  const closeNameDialog = () => {
    setCreating(false);
    setRenaming(null);
  };
  const phoneBack = () => {
    if (menu) return () => setMenu(null);
    if (folderMenu) return () => setFolderMenu(null);
    if (creating || editing) return closeNameDialog;
    if (tagging) return () => setTagging(null);
    if (purging) return () => setPurging(null);
    if (confirmEmpty) return () => setConfirmEmpty(false);
    if (restoreIds.length) return () => setRestoreIds([]);
    if (isTrash && searchTrash)
      return () => {
        setSearchTrash(false);
        setTrashFilter("");
      };
    if (moving) return () => setMoving(null);
    if (sharing) return () => setSharing(null);
    if (preview) return () => setPreview(null);
    if (phoneDetail) return closeDetail;
    if (selecting) return finishSelection;
    if (search.q) return cancelSearch;
    return location.kind === "recent" || location.kind === "shares" ? null : (back ?? null);
  };
  usePhonePageBack(phone ? phoneBack() : null);

  return (
    <div
      data-pac-file-screen={
        phone ? (phoneDetail ? "details" : selecting ? "selection" : location.kind) : undefined
      }
      className="@container/files flex h-full min-h-0 min-w-0 flex-1 flex-col"
      {...dragHandlers}
    >
      {phoneDetail ? null : selecting ? (
        <PhoneSelectionBar
          count={selected.length}
          onSelectAll={() => setSelection({ paths: new Set(order), anchor: order[0] ?? null })}
          onDone={finishSelection}
        />
      ) : phone ? (
        <PhoneFilesHeader
          title={titleText}
          back={location.kind === "recent" || location.kind === "shares" ? null : (back ?? null)}
          viewMode={showListingTools ? viewMode : null}
          onViewMode={setViewMode}
          sort={sort}
          onSort={showListingTools ? changeSort : undefined}
          onSelect={
            showListingTools && entries.length > 0
              ? () => {
                  setSelection(EMPTY_SELECTION);
                  setDetailPath(null);
                  setSelectingAt(href);
                }
              : undefined
          }
          filter={showListingTools ? filter : null}
          filterOptions={filterOptions}
          onFilter={setFilter}
          {...((location.kind === "shares" && !search.q) || (isTrash && !searchTrash)
            ? {}
            : {
                search: isTrash
                  ? {
                      value: trashFilter,
                      label: gt`Search the Trash`,
                      onChange: setTrashFilter,
                      onCancel: () => {
                        setSearchTrash(false);
                        setTrashFilter("");
                      },
                      onInputMount: onSearchInputMount,
                    }
                  : {
                      value: searchText,
                      label: gt`Search files…`,
                      placeholder:
                        inFolder && !search.q ? gt`Search “${{ name: titleText }}”` : gt`Search`,
                      onChange: setSearchText,
                      onSubmit: submitSearch,
                      onInputMount: onSearchInputMount,
                      onCancel: search.q ? cancelSearch : undefined,
                    },
              })}
          menuActions={
            isTrash
              ? [{ label: gt`Search the Trash`, run: () => setSearchTrash(true) }]
              : location.kind === "recent"
                ? [{ label: gt`Upload to Documents`, run: () => filePicker.current?.click() }]
                : []
          }
          actions={
            inFolder
              ? [
                  { label: gt`New folder`, run: newFolder },
                  { label: gt`Upload`, run: () => filePicker.current?.click() },
                  { label: gt`Upload folder…`, run: () => folderPicker.current?.click() },
                  ...uploadSources.map((source) => ({
                    label: gt`Upload from ${{ name: source.name }}`,
                    run: () => setDeviceUploadSource(source),
                  })),
                ]
              : []
          }
        >
          {search.q && (
            <PhoneSearchOptions
              scope={here && here !== props.appRoot ? titleText : null}
              searchHere={searchHere}
              onScope={setSearchHere}
              tag={searchTag}
              onTag={setSearchTag}
              sort={sort}
              onSort={changeSort}
              filter={filter}
              options={filterOptions}
              onFilter={setFilter}
            />
          )}
        </PhoneFilesHeader>
      ) : (
        <header
          data-pac-section-header={props.windowNavigation ? undefined : ""}
          className={cn(
            "flex shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-border px-2 @min-[700px]/files:gap-3 @min-[700px]/files:px-3",
            props.windowNavigation ? "h-[52px]" : "h-(--workspace-topbar-height)",
            // A phone-wide browser: search and the upload buttons take a second row.
            "@max-[449px]/files:h-auto @max-[449px]/files:flex-wrap @max-[449px]/files:gap-y-2 @max-[449px]/files:overflow-visible @max-[449px]/files:py-2",
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          <div className="flex min-w-24 flex-1 items-center gap-1 @min-[700px]/files:gap-2">
            {props.windowControls ?? (
              <PacNavigationButtons
                backLabel={gt`Back`}
                forwardLabel={gt`Forward`}
                {...(props.windowNavigation ?? {
                  back: canGoBack(history) ? () => router.history.back() : null,
                  forward: canGoForward(history) ? () => router.history.forward() : null,
                })}
              />
            )}
            <div className="min-w-0 overflow-hidden">{title}</div>
            {showListingTools && (
              <span className="hidden min-w-0 items-center gap-2 truncate text-xs text-muted-foreground @min-[980px]/files:flex">
                <span className="shrink-0">
                  {gt`${plural({ count: entries.length }, { "=1": "1 item", other: part`${{ count: entries.length }} items` })}`}
                  {selected.length > 0 ? (
                    <>
                      {" • "}
                      {gt`${{ count: selected.length }} selected`}
                    </>
                  ) : null}
                </span>
                {files.length > 0 ? (
                  <span className="truncate tabular-nums">
                    {selected.some((entry) => entry.type !== "dir")
                      ? gt({
                          context: "total size of the selected files",
                        })`${{ size: formatSize(totalSize(selected)) }} selected`
                      : gt`${{ size: formatSize(totalSize(files)) }} in total`}
                  </span>
                ) : null}
              </span>
            )}
          </div>
          {showListingTools && (
            <FilesViewControls
              view={viewMode}
              onView={setViewMode}
              filter={filter}
              options={filterOptions}
              onFilter={setFilter}
            />
          )}
          <div className="flex min-w-fit flex-1 items-center justify-end gap-1 @max-[449px]/files:basis-full @min-[700px]/files:gap-2">
            {isTrash ? (
              <>
                <PacSearchInput
                  className="w-16 min-w-0 @max-[449px]/files:flex-1 @min-[540px]/files:w-28 @min-[860px]/files:w-44"
                  ref={onSearchInputMount}
                  aria-label={gt`Search the Trash`}
                  value={trashFilter}
                  onChange={(event) => setTrashFilter(event.target.value)}
                />
                <PillButton
                  tone="danger"
                  disabled={(listing.entries ?? []).length === 0 || trashPurge !== null}
                  onClick={() => setConfirmEmpty(true)}
                >
                  {trashPurge?.mode === "empty" ? (
                    <>
                      <Loader2Icon size={14} className="animate-spin" />
                      <T>Emptying…</T>
                    </>
                  ) : (
                    <>
                      <Trash2Icon size={14} />
                      <T>Empty Trash</T>
                    </>
                  )}
                </PillButton>
              </>
            ) : (
              <>
                <form
                  className="w-16 min-w-0 @max-[449px]/files:flex-1 @min-[540px]/files:w-28 @min-[860px]/files:w-44"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitSearch();
                  }}
                >
                  <PacSearchInput
                    showEnterHint={!!search.q}
                    ref={onSearchInputMount}
                    aria-label={gt`Search files…`}
                    value={searchText}
                    onChange={(event) => setSearchText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && search.q) props.onGo(location);
                    }}
                  />
                </form>
                {location.kind === "shares" ? null : (
                  <>
                    {uploadSources.length === 0 ? (
                      <button
                        type="button"
                        className={cn(
                          pacPillStyles("outline"),
                          "@max-[700px]/files:w-10 @max-[700px]/files:px-0",
                        )}
                        onClick={() => filePicker.current?.click()}
                      >
                        <UploadIcon size={14} />
                        <span className="sr-only @min-[700px]/files:not-sr-only">
                          {inFolder ? gt`Upload` : gt`Upload to Documents`}
                        </span>
                      </button>
                    ) : (
                      <Menu>
                        <MenuTrigger
                          render={
                            <button
                              type="button"
                              className={cn(
                                pacPillStyles("outline"),
                                "@max-[700px]/files:w-10 @max-[700px]/files:px-0",
                              )}
                            />
                          }
                        >
                          <UploadIcon size={14} />
                          <span className="sr-only @min-[700px]/files:not-sr-only">
                            {inFolder ? gt`Upload` : gt`Upload to Documents`}
                          </span>
                        </MenuTrigger>
                        <MenuPopup align="end" className="min-w-56">
                          <MenuGroup>
                            <MenuGroupLabel>
                              <T context="attach menu heading: which computer the file comes from">
                                Upload from
                              </T>
                            </MenuGroupLabel>
                            <MenuItem onClick={() => filePicker.current?.click()}>
                              <MonitorSmartphoneIcon />
                              <T context="attach menu item, opens this device's file picker">
                                This device…
                              </T>
                            </MenuItem>
                            {inFolder ? (
                              <MenuItem onClick={() => folderPicker.current?.click()}>
                                <FolderUpIcon />
                                <T context="attach menu item, opens a folder picker on this device">
                                  Folder on this device…
                                </T>
                              </MenuItem>
                            ) : null}
                          </MenuGroup>
                          <MenuSeparator />
                          <MenuGroup>
                            {uploadSources.map((source) => (
                              <MenuItem
                                key={source.key}
                                data-pac-upload-source={source.key}
                                onClick={() => setDeviceUploadSource(source)}
                              >
                                <PacPlaceIcon
                                  kind={source.kind === "computer" ? "cloud" : "device"}
                                  os={source.os}
                                  className="size-4"
                                />
                                <span className="min-w-0 flex-1 truncate">{source.name}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                  {source.kind === "computer" ? (
                                    <T context="attach menu: the PAC cloud computer">
                                      Cloud computer
                                    </T>
                                  ) : (
                                    <T context="attach menu: a computer linked to the cloud computer">
                                      Linked
                                    </T>
                                  )}
                                </span>
                              </MenuItem>
                            ))}
                          </MenuGroup>
                        </MenuPopup>
                      </Menu>
                    )}
                  </>
                )}
                {inFolder ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          className={cn(
                            pacPillStyles("primary"),
                            "@max-[700px]/files:w-10 @max-[700px]/files:px-0",
                          )}
                        />
                      }
                    >
                      <PlusIcon size={14} />
                      <span className="sr-only @min-[700px]/files:not-sr-only">
                        <T>New</T>
                      </span>
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={newFolder}>
                        <T>New folder</T>
                      </MenuItem>
                      <MenuItem onClick={() => folderPicker.current?.click()}>
                        {gt`Upload folder…`}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ) : null}
              </>
            )}
          </div>
        </header>
      )}
      <input
        ref={filePicker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          upload([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />

      <div className="flex min-h-0 flex-1">
        <div
          ref={listRef}
          data-pac-file-drop-directory={inFolder && !search.q ? location.path : undefined}
          data-pac-file-drop-computer={computer?.environmentId}
          role="presentation"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onContextMenu={(event) => {
            // A file or folder opens its own menu; text fields keep the system one.
            if (event.defaultPrevented || !blankMenuEnabled) return;
            if ((event.target as HTMLElement).closest("input, textarea")) return;
            event.preventDefault();
            setSelection(EMPTY_SELECTION);
            setFolderMenu({ x: event.clientX, y: event.clientY });
          }}
          className={cn(
            "relative min-w-0 flex-1 flex-col outline-none",
            phoneDetail ? "hidden" : "flex",
          )}
        >
          {search.q ? (
            <SearchResults
              results={entries}
              error={listing.error}
              loading={listing.loading}
              now={now}
              roots={props.roots}
              renaming={phone ? null : renaming}
              onOpen={openEntry}
              onMenu={(entry, point) => {
                setSelection({ paths: new Set([entry.path]), anchor: entry.path });
                setMenu({ entry, point });
              }}
              onRename={rename}
            />
          ) : location.kind === "shares" ? (
            <SharesView
              now={now}
              onReveal={reveal}
              onBrowse={props.onPlaces ?? (() => props.onGo({ kind: "recent" }))}
            />
          ) : isTrash ? (
            <TrashTable
              entries={trashEntriesShown}
              total={listing.entries ?? []}
              loading={listing.entries === undefined && listing.error === null && api !== null}
              error={listing.error}
              roots={props.roots}
              now={now}
              purgeProgress={trashPurge}
              onRetry={listing.reload}
              onRestore={(entry) =>
                api &&
                !trashPurge &&
                void trackSubmission(api, "file_restore", () =>
                  runOp(api, { op: "restore", trashId: entry.trashId! }),
                ).then(listing.reload, fail(gt`Could not restore`))
              }
              onPurge={(entry) => {
                if (!trashPurge) setPurging(entry);
              }}
            />
          ) : (
            <>
              {viewMode === "list" ? (
                <FileList
                  entries={entries}
                  sort={sort}
                  onSort={changeSort}
                  uploading={uploading}
                  onRetry={listing.reload}
                  dragged={(entry) => (current.paths.has(entry.path) ? selected : [entry])}
                  onMoveInto={(dragged, folder) => moveInto(dragged, folder.path, folder.name)}
                  onUploadInto={(transfer, folder) => uploadDrop(transfer, folder.path)}
                  onHoverFolder={(entry) => readAhead(entry.path)}
                  selection={current}
                  selecting={selecting}
                  renaming={phone ? null : renaming}
                  now={now}
                  loading={listing.entries === undefined && listing.error === null && api !== null}
                  error={listing.error}
                  empty={<EmptyListing location={location} filtered={filter !== "all"} />}
                  onSelect={(entry, modifiers) => {
                    setSelection(selectEntry(current, entry.path, modifiers, order));
                    listRef.current?.focus();
                  }}
                  onOpen={openEntry}
                  onMenu={(entry, point) => {
                    if (!current.paths.has(entry.path)) {
                      setSelection({ paths: new Set([entry.path]), anchor: entry.path });
                    }
                    setMenu({ entry, point });
                  }}
                  onRename={rename}
                  onClear={() => setSelection(EMPTY_SELECTION)}
                />
              ) : (
                <FileGrid
                  fileCount={files.length}
                  scope={computer?.environmentId ?? null}
                  entries={entries}
                  uploading={uploading}
                  onRetry={listing.reload}
                  dragged={(entry) => (current.paths.has(entry.path) ? selected : [entry])}
                  onMoveInto={(dragged, folder) => moveInto(dragged, folder.path, folder.name)}
                  onUploadInto={(transfer, folder) => uploadDrop(transfer, folder.path)}
                  onHoverFolder={(entry) => readAhead(entry.path)}
                  selection={current}
                  selecting={selecting}
                  renaming={phone ? null : renaming}
                  now={now}
                  loading={listing.entries === undefined && listing.error === null && api !== null}
                  error={listing.error}
                  empty={<EmptyListing location={location} filtered={filter !== "all"} />}
                  onSelect={(entry, modifiers) => {
                    if (entry.type === "dir") readAhead(entry.path);
                    setSelection(selectEntry(current, entry.path, modifiers, order));
                    listRef.current?.focus();
                  }}
                  onOpen={openEntry}
                  onMenu={(entry, point) => {
                    if (!current.paths.has(entry.path)) {
                      setSelection({ paths: new Set([entry.path]), anchor: entry.path });
                    }
                    setMenu({ entry, point });
                  }}
                  onRename={rename}
                  onClear={() => setSelection(EMPTY_SELECTION)}
                />
              )}
            </>
          )}
          {dragDepth > 0 && dropOver === null ? (
            <DropOverlay folderName={folderName} where={`${computerLabel} · ${folderWhere}`} />
          ) : null}
        </div>
        {showDetail && single ? (
          <FileDetail
            key={single.path}
            entry={single}
            roots={props.roots}
            computerLabel={computerLabel}
            hasDesktop={hasDesktop}
            now={now}
            onClose={closeDetail}
            onReveal={inFolder && !search.q ? null : () => reveal(single.path)}
            onOpen={() => openEntry(single)}
            onOpenWith={(appId) => openWithApp(single, appId)}
            onDownload={() => download([single])}
            onMenu={(point) => setMenu({ entry: single, point })}
            onOpenThread={goThread}
            onSendToBot={hasBots ? () => setSendingToBot([single]) : null}
            onTagsChange={(tags) => setTags(single, tags)}
            onChanged={listing.reload}
          />
        ) : null}
      </div>

      {phone && isTrash && (
        <div data-pac-files-trash-actions="">
          <button
            type="button"
            disabled={
              !listing.entries?.some((entry) => entry.trashId) || !!trashPurge || !!trashFilter
            }
            onClick={() =>
              setRestoreIds(
                (listing.entries ?? []).flatMap((entry) => (entry.trashId ? [entry.trashId] : [])),
              )
            }
          >
            {gt`Restore all`}
          </button>
          <button
            type="button"
            aria-label={gt`Empty Trash`}
            disabled={!listing.entries?.length || !!trashPurge || !!trashFilter}
            onClick={() => setConfirmEmpty(true)}
          >
            {trashPurge?.mode === "empty" ? gt`Emptying…` : gt`Delete all`}
          </button>
        </div>
      )}
      {restoreIds.length > 0 && (
        <ConfirmDialog
          restore
          title={gt`Restore these files?`}
          detail={gt`The items will return to their original folders.`}
          confirm={gt`Restore all`}
          onClose={() => setRestoreIds([])}
          onConfirm={() => {
            setRestoreIds([]);
            if (!trashPurge) moves.restoreTrashed(restoreIds);
          }}
        />
      )}
      {selecting && !phoneDetail && (
        <PhoneSelectionActions
          disabled={selected.length === 0}
          onShare={single?.type === "file" ? () => setSharing(single) : null}
          onMove={() => setMoving(selected)}
          onTrash={() => {
            trash(selected);
            finishSelection();
          }}
          onMenu={(point) => {
            if (selected[0]) setMenu({ entry: selected[0], point });
          }}
        />
      )}
      <FileMenu
        target={menu}
        selected={selected}
        hasDesktop={hasDesktop}
        onClose={() => setMenu(null)}
        onOpen={openEntry}
        onOpenInNewTab={openInNewTab}
        onPreview={setPreview}
        onShowDetails={(entry) => setDetailPath(entry.path)}
        onOpenWith={openWithApp}
        onReveal={inFolder && !search.q ? null : (entry) => reveal(entry.path)}
        onDownload={download}
        onSendToBot={hasBots ? setSendingToBot : null}
        onRename={(entry) => {
          if (phone) {
            setDetailPath(null);
            setSelectingAt(null);
          }
          setRenaming(entry.path);
        }}
        onMove={(targets) => setMoving(targets)}
        onTagsChange={setTags}
        onNewTag={setTagging}
        onCopyPath={copyPath}
        onShare={setSharing}
        onTrash={trash}
      />
      <FolderMenu
        point={folderMenu}
        inFolder={inFolder}
        uploadSources={uploadSources}
        onClose={() => setFolderMenu(null)}
        onNewFolder={newFolder}
        onUploadFiles={() => filePicker.current?.click()}
        onUploadFolder={() => folderPicker.current?.click()}
        onUploadFromSource={setDeviceUploadSource}
      />
      {deviceUploadSource ? (
        <DeviceUploadDialog
          api={api}
          source={deviceUploadSource}
          sources={uploadSources}
          folderName={folderName}
          onSelectSource={setDeviceUploadSource}
          onPickLocalFiles={() => filePicker.current?.click()}
          onClose={() => setDeviceUploadSource(null)}
          onUpload={uploadFromDevice}
        />
      ) : null}
      <input
        ref={folderPicker}
        type="file"
        aria-hidden
        tabIndex={-1}
        className="sr-only"
        // Chromium's folder picker; each file keeps its path below the picked folder.
        {...{ webkitdirectory: "" }}
        onChange={(event) => {
          uploadPickedFolder([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      {phone && (creating || editing) && (
        <PhoneFileNameDialog
          entry={editing ?? null}
          onClose={closeNameDialog}
          onSubmit={(name) => {
            if (editing) void rename(editing, name);
            else {
              setCreating(false);
              makeFolder(name);
            }
          }}
        />
      )}
      {sharing ? <ShareDialog entry={sharing} onClose={() => setSharing(null)} /> : null}
      {sendingToBot ? (
        <SendToBotDialog
          entries={sendingToBot}
          onClose={() => setSendingToBot(null)}
          onSent={(bot) => {
            setSendingToBot(null);
            moves.notify({
              type: "success",
              title: gt`Sent to ${{ name: bot.name }}`,
              actionProps: {
                children: gt`Open conversation`,
                onClick: () => {
                  void router.navigate({ to: pacPagePath("bots", bot.botId) });
                },
              },
            });
          }}
        />
      ) : null}
      <UploadPanel session={uploadSession} />
      {preview ? (
        <FileViewer
          embedded={!!props.windowNavigation}
          entry={preview}
          siblings={files.some((entry) => entry.path === preview.path) ? files : [preview]}
          hasDesktop={hasDesktop}
          now={now}
          onNavigate={(entry) => {
            setPreview(entry);
            // The list follows, so closing the viewer leaves you on the file you were reading.
            if (order.includes(entry.path))
              setSelection({ paths: new Set([entry.path]), anchor: entry.path });
          }}
          onClose={() => {
            setPreview(null);
            listRef.current?.focus();
          }}
          onDownload={(entry) => download([entry])}
          onDetails={
            order.includes(preview.path)
              ? () => {
                  setPreview(null);
                  setSelection({ paths: new Set([preview.path]), anchor: preview.path });
                  setDetailPath(preview.path);
                }
              : undefined
          }
          onShareLink={(entry) => {
            setPreview(null);
            setSharing(entry);
          }}
          onShareOnDevice={
            window.__pacExportFile ? (entry) => openInNewTab(entry, null) : undefined
          }
          onOpenWith={(entry, appId) => {
            setPreview(null);
            openWithApp(entry, appId);
          }}
          onOpenOnComputer={(entry) => {
            setPreview(null);
            openOnAgentComputer(entry);
          }}
        />
      ) : null}
      {moving ? (
        <MoveDialog
          entries={moving}
          start={inFolder ? location.path : DEFAULT_FOLDER}
          roots={props.roots}
          onClose={() => setMoving(null)}
          onMove={(folder) => {
            setMoving(null);
            const crumb = breadcrumb(folder, props.roots).at(-1)!;
            moveInto(
              moving,
              folder,
              crumb.root ? rootLabel(crumb.root) : (crumb.name ?? computerLabel),
            );
          }}
        />
      ) : null}
      {tagging ? (
        <NewTagDialog
          onClose={() => setTagging(null)}
          onAdd={(tag) => {
            setTagging(null);
            setTags(tagging, [...(tagging.tags ?? []), tag]);
          }}
        />
      ) : null}
      {purging ? (
        <ConfirmDialog
          title={gt`Delete “${{ name: purging.name }}” forever?`}
          detail={gt`It leaves the Trash and cannot be restored.`}
          confirm={gt`Delete forever`}
          onClose={() => setPurging(null)}
          onConfirm={() => {
            const entry = purging;
            setPurging(null);
            if (!api || !entry.trashId || trashPurge) return;
            const id = entry.trashId;
            setTrashPurge({
              mode: "single",
              total: 1,
              completed: 0,
              currentId: id,
              currentName: fileDisplayName(entry),
              purgedIds: new Set(),
            });
            void runOp(api, { op: "purge", trashId: id })
              .then(async () => {
                if (!mountedRef.current) return;
                setTrashPurge({
                  mode: "single",
                  total: 1,
                  completed: 1,
                  currentId: null,
                  currentName: fileDisplayName(entry),
                  purgedIds: new Set([id]),
                });
                await new Promise((resolve) => window.setTimeout(resolve, 160));
                if (!mountedRef.current) return;
                setTrashPurge(null);
                listing.reload();
              })
              .catch((error) => {
                if (mountedRef.current) setTrashPurge(null);
                listing.reload();
                fail(gt`Could not delete`)(error);
              });
          }}
        />
      ) : null}
      {confirmEmpty ? (
        <ConfirmDialog
          title={gt`Empty the Trash?`}
          detail={gt`Everything in the Trash is deleted for good. This cannot be undone.`}
          confirm={gt`Empty Trash`}
          onClose={() => setConfirmEmpty(false)}
          onConfirm={() => {
            setConfirmEmpty(false);
            if (!api || trashPurge) return;
            const items = (listing.entries ?? []).filter(
              (entry): entry is FileEntry & { readonly trashId: string } => Boolean(entry.trashId),
            );
            if (items.length === 0) {
              void runOp(api, { op: "emptyTrash" }).then(
                listing.reload,
                fail(gt`Could not empty the Trash`),
              );
              return;
            }
            void (async () => {
              const purgedIds = new Set<string>();
              try {
                for (let i = 0; i < items.length; i += 1) {
                  const item = items[i]!;
                  if (mountedRef.current) {
                    setTrashPurge({
                      mode: "empty",
                      total: items.length,
                      completed: i,
                      currentId: item.trashId,
                      currentName: fileDisplayName(item),
                      purgedIds: new Set(purgedIds),
                    });
                  }
                  await runOp(api, { op: "purge", trashId: item.trashId });
                  purgedIds.add(item.trashId);
                  if (mountedRef.current) {
                    setTrashPurge({
                      mode: "empty",
                      total: items.length,
                      completed: i + 1,
                      currentId: null,
                      currentName: fileDisplayName(item),
                      purgedIds: new Set(purgedIds),
                    });
                  }
                }
                await new Promise((resolve) => window.setTimeout(resolve, 180));
                if (!mountedRef.current) return;
                setTrashPurge(null);
                listing.reload();
              } catch (error) {
                if (mountedRef.current) setTrashPurge(null);
                listing.reload();
                fail(gt`Could not empty the Trash`)(error);
              }
            })();
          }}
        />
      ) : null}
    </div>
  );
}

function ViewTitle(props: {
  readonly name: string;
  readonly detail: ReadonlyArray<string>;
  readonly icon?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      {props.icon ? <span className="text-muted-foreground">{props.icon}</span> : null}
      <span className="shrink-0 font-medium">{props.name}</span>
      {props.detail
        .filter((part) => part !== "")
        .map((part) => (
          <span key={part} className="truncate text-xs text-muted-foreground">
            {"· "}
            {part}
          </span>
        ))}
    </div>
  );
}

function EmptyListing(props: { readonly location: FilesLocation; readonly filtered: boolean }) {
  const gt = useGT();
  const text = props.filtered
    ? gt`Nothing here matches this filter.`
    : props.location.kind === "folder"
      ? gt`This folder is empty. Drop files here to upload them.`
      : props.location.kind === "recent"
        ? gt`Files you or your agents touch show up here.`
        : props.location.kind === "artifacts"
          ? gt`Files sessions made this week show up here.`
          : props.location.kind === "shares"
            ? ""
            : gt`No files with this tag.`;
  return <p className="px-6 py-16 text-center text-sm text-muted-foreground">{text}</p>;
}

function DropOverlay(props: { readonly folderName: string; readonly where: string }) {
  const gt = useGT();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-info/70 bg-background/85"
    >
      <span aria-hidden className="absolute inset-0 rounded-xl bg-info/15" />
      <span className="relative flex size-16 items-center justify-center rounded-2xl bg-info/40 text-foreground">
        <UploadIcon size={26} />
      </span>
      <p className="relative text-xl font-semibold text-foreground">
        {gt`Drop to upload to “${{ folder: props.folderName }}”`}
      </p>
      <p className="relative text-sm text-info-foreground">
        {gt`Files are saved to ${{ where: props.where }}; your agents can read them right away.`}
      </p>
    </div>
  );
}
