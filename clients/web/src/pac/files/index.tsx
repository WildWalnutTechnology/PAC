import { TouchLoading } from "../cache/PhoneLoading";
import { PacSearchInput } from "../PacSearchInput";

import { usePacCompact } from "../shell/pacPhone";
import { FILE_COLOR_TAGS, fileTagLabel } from "./fileColorTags";
import { BlendIcon } from "lucide-react";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { findPacLinkedPlace } from "../workspace/computerLink.logic";
import { formatBytes } from "~/lib/formatBytes";
import { usePacWorkPlaces, usePacComputerLinks } from "../workspace/useComputerLink";
import { DeviceFiles } from "./DeviceFiles";
import { DesktopGlyph, useEntryTitle } from "../desktop/glyphs";
import {
  entryKindOf,
  isEmbeddedCapabilityApp,
  matchesAppTitle,
  desktopApps,
  PAC_APP_IDS,
} from "../desktop/desktop.logic";
import { openDesktopWindow } from "../desktop/desktopStore";
import { pacPagePath } from "../pages.logic";
import { toastManager } from "~/components/ui/toast";
import { FileFolderIcon } from "./FileFolderIcon";
import { FilesEverything } from "./FilesEverything";
import {
  APPS,
  SYSTEM,
  type InstalledApp,
  type PacSystemDetails,
  type FileEntry,
  type FileRoot,
  PAC_UPLOADS_DIR,
} from "@t3tools/pac-contracts";
import { useLocation, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  AppWindowIcon,
  HardDriveIcon,
  ChevronRightIcon,
  CloudIcon,
  DownloadIcon,
  StarIcon,
  XIcon,
  ClockIcon,
  FileTextIcon,
  MonitorIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useSidebar } from "~/components/ui/sidebar";

import { cn } from "~/lib/utils";
import { useProjects, useServerConfigs } from "~/state/entities";

import { PacContentSkeleton } from "../PacSkeletons";
import { PacComputerGate, PacPageColumn, PacPageFrame } from "../PacPageFrame";
import { isBotProjectRoot } from "../bots/botProjects.logic";
import type { PacPageProps } from "../pages";
import type { PacComputer } from "../workspace/computers.logic";
import { useFavoriteFolders } from "./useFavoriteFolders";
import { PacComputerScope, usePacApi, usePacResource, usePacComputer } from "../usePacApi";
import { carriesDeviceFiles, dropTarget, useDragStore } from "./dragMove";
import { FilesBrowser, filesHref, type FilesSearch } from "./FilesBrowser";
import { activeColumnKey, filesSubpath, type FilesLocation, moveBlocked, parseFilesLocation, parentPath } from "./files.logic";
import { FilesViewSwitch, type ViewMode } from "./FilesViewControls";

import { type OverviewPosition } from "./PhoneFilesNavigation";


import { GRID_CLASS, GridSkeleton } from "./FileViews";


import { FileGridName, FileTagDot, useDayStampFormatter } from "./parts";
import { uploadDropped, uploadsFor } from "./uploads";
import { useFileMoves } from "./useFileMoves";
import { useRootLabel } from "./labels";
import { useRoots, useTags } from "./useFilesData";

/** 05 文件 (/pac/files/<folder or :view>). */
export function FilesPage(props: PacPageProps) {
  const { computer } = usePacComputer();
  if (!computer) return null;
  return (
    <PacComputerScope key={computer.environmentId} value={computer.environmentId}>
      <FilesWorkspace {...props} />
    </PacComputerScope>
  );
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Only a drill-down within this computer has a Files parent to return to. */
    pacFileParent?: string;
  }
}

type PhoneFileStep = "place" | "child" | "query";

function FilesWorkspace({ subpath }: PacPageProps) {
  const { computer } = usePacComputer();
  const parent = useLocation({
    select: ({ state }) =>
      (state.pacFileParent),
  });
  const index = useLocation({ select: (location) => location.state.__TSR_index });
  const [lastChild, setLastChild] = useState<number | null>(null);
  const sidebar = useSidebar();
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false });
  const router = useRouter();
  const computerId = computer?.environmentId;
  return (
    <FilesWorkspaceView
      subpath={subpath}
      rawSearch={rawSearch}
      sidebar={sidebar}
      hasFileParent={!!parent && parent === computer?.environmentId}
      hasFileForward={lastChild !== null && index < lastChild}
      navigateTo={(path, search, step) => {
        // A new place starts its own stack. A query replaces the current visit.
        if (step === "place") setLastChild(null);
        if (step === "child") setLastChild(index + 1);
        void navigate({
          ...(step && {
            replace: step === "query",
            state:
              step === "query"
                ? (true as const)
                : step === "child" && computer
                  ? { pacFileParent: computer.environmentId }
                  : {},
          }),
          to: "/pac/$",
          params: { _splat: `files/${path}` },
          search: search as never,
        });
      }}
    />
  );
}

export type FilesQuery = FilesSearch & { target?: string };

export function FilesWorkspaceView({
  subpath,
  rawSearch,
  sidebar,
  navigateTo,
  hasFileParent,
  hasFileForward,
  embedded,
}: {
  subpath: string;
  rawSearch: { q?: unknown; target?: unknown };
  sidebar?: Pick<ReturnType<typeof useSidebar>, "isMobile" | "openMobile" | "setOpenMobile">;
  navigateTo: (path: string, search: FilesQuery, step?: PhoneFileStep) => void;
  hasFileParent?: boolean;
  hasFileForward?: boolean;
  embedded?: {
    navigation: { back: (() => void) | null; forward: (() => void) | null };
    controls: ReactNode;
    sidebarButton: ReactNode;
    toggle: () => void;
    visible: boolean;
    overlay: boolean;
    preview: FileEntry | undefined;
    reveal: string | undefined;
  };
}) {
  const { computer } = usePacComputer();
  const phone = usePacCompact();
  const phoneFiles = false;
  const drawer = false;
  const router = useRouter();
  const localPosition = useRef<OverviewPosition>(null);

  const [placesOpen, setPlacesOpen] = useState(false);
  // A history entry for another computer must not reopen it or replay its target on this one.
  const route = subpath.split("/");
  const stale = route[0] === ":computer" && route[1] !== computer?.environmentId;
  // Old phone bookmarks used :browse for the full-screen list of places.
  const compactTablet = false;
  const place =
    stale || (false)
      ? ""
      : ((subpath === ":browse")) || (!subpath && compactTablet)
        ? ":recent"
        : subpath;
  const [kind, owner, slug] = stale ? [] : route;
  const special = [
    ":pac",
    ":projects",
    ":computer",
    ":applications",
    ":disk",
    ":tags",
    ":everything",
  ].includes(kind ?? "");
  const gt = useGT();
  const links = usePacComputerLinks();
  const [searchInput, setSearchInput] = useState<HTMLInputElement | null>(null);
  const searchAfterClose = useRef(false);
  const openPlaces = ((((embedded?.toggle ?? (() => sidebar?.setOpenMobile(!sidebar.openMobile))))));
  const targetPath = !stale && typeof rawSearch.target === "string" ? rawSearch.target : "";
  const device =
    slug && owner ? links[owner]?.devices.find((entry) => entry.slug === slug) : undefined;
  const api = usePacApi();
  const cloudFolder =
    kind === ":computer" && !!computer && computer.environmentId === owner && !slug;
  const applications =
    kind === ":applications" || (kind === ":pac" && (!owner || owner === "apps"));
  const appRoot =
    kind === ":pac" && owner === "documents"
      ? parentPath(PAC_UPLOADS_DIR)
      : kind === ":pac" && owner === "uploads"
        ? PAC_UPLOADS_DIR
        : null;
  const appPath =
    appRoot &&
    targetPath.startsWith(appRoot + "/") &&
    !targetPath.split("/").some((segment) => segment === ".." || segment === ".")
      ? targetPath
      : appRoot;
  const location: FilesLocation = appPath
    ? { kind: "folder", path: appPath }
    : cloudFolder
      ? { kind: "folder", path: targetPath }
      : parseFilesLocation(place);
  const search: FilesSearch =
    !stale && typeof rawSearch.q === "string" && rawSearch.q.trim() !== ""
      ? { q: rawSearch.q }
      : {};
  const goTo = (path: string, query: FilesQuery = {}, step: PhoneFileStep = "child") => {
    if (placesOpen) setPlacesOpen(false);
    navigateTo(path, query, (undefined));
  };
  // The full list is the phone tab root. A window or split layout already has its own column.
  const standalone = false;
  const overview = false;
  const onPlaces = (openPlaces);
  // The normal browser registers its own back step, including search and selection.

  const mountSearch = (input: HTMLInputElement | null) => {
    setSearchInput(input);

  };
  const go = (next: FilesLocation, search?: FilesSearch) => goTo(filesSubpath(next), search);
  const roots = useRoots();
  const shortcutRef = useRef<HTMLDivElement>(null);
  const placeStep = ("place");
  const openComputer = (target: PacComputer, path: string, deviceSlug?: string) => {
    goTo(
      `:computer/${target.environmentId}${deviceSlug ? "/" + deviceSlug : ""}`,
      {
        target: path,
      },
      placeStep,
    );
  };
  const tabs =
    (null);
  const column = ((
    <FilesColumn
      shortcutRef={shortcutRef}
      phoneMode={((null))}
      placesOpen={placesOpen}
      setPlacesOpen={setPlacesOpen}
      windowColumn={embedded}
      place={place}
      targetPath={targetPath}
      openComputer={openComputer}
      goTo={(path) => goTo(path, {}, placeStep)}
      searchFiles={(q) => goTo(":recent", { q })}
      location={((special && !cloudFolder)) || search.q ? null : location}
      roots={roots}
      onGo={(next) => goTo(filesSubpath(next), {}, placeStep)}
      mobileFinalFocus={() => {
        if (!searchAfterClose.current) return true;
        searchAfterClose.current = false;
        return searchInput ?? true;
      }}
      onSearch={
        searchInput
          ? () => {
              if (sidebar?.isMobile && sidebar.openMobile) {
                searchAfterClose.current = true;
                sidebar.setOpenMobile(false);
              } else {
                searchInput.focus();
              }
            }
          : undefined
      }
    />
  ));
  const frame = (
    <PacPageFrame
      className={cn(embedded && "relative h-full min-h-0")}
      column={(column)}
    >
      {((kind === ":projects" ? (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <FilesSectionHeader
            back={onPlaces}
            controls={embedded?.controls}
          >{gt`Projects`}</FilesSectionHeader>
          <div className="flex-1 space-y-4 overflow-auto p-4">
            {computer ? (
              <>
                <section>
                  <h2 className="mb-2 text-sm text-muted-foreground">{computer.label}</h2>
                  <ComputerProjects
                    computer={computer}
                    listing={roots}
                    open={(path) => openComputer(computer, path)}
                  />
                </section>
                {links[computer.environmentId]?.devices
                  .filter((device) => device.projects.length > 0)
                  .map((device) => (
                    <section key={device.slug}>
                      <h2 className="mb-2 text-sm text-muted-foreground">{device.name}</h2>
                      {device.projects.map((project) => (
                        <ColumnItem
                          key={project.remotePath}
                          icon={<FileFolderIcon size={16} />}
                          label={project.name}
                          active={false}
                          onClick={() => openComputer(computer, project.remotePath, device.slug)}
                        />
                      ))}
                    </section>
                  ))}
              </>
            ) : (
              <p>{gt`No computer yet`}</p>
            )}
          </div>
        </section>
      ) : (
        <PacComputerGate placeholder={<PacContentSkeleton />}>
          {(system) =>
            kind === ":computer" && slug && device && api && computer?.environmentId === owner ? (
              <DeviceFiles
                key={place}
                canPinDeviceFiles={owner !== undefined && links[owner]?.canPinDeviceFiles === true}
                api={api}
                device={device}
                path={targetPath || "~"}
                phoneBack={(undefined)}
                onNavigate={(target) => goTo(place, { target })}
                onSearchInputMount={mountSearch}
                onPlaces={onPlaces}
                windowControls={embedded?.controls}
              />
            ) : applications ? (
              <Applications
                back={onPlaces}
                controls={embedded?.controls}
                onSearchInputMount={mountSearch}
              />
            ) : special && !cloudFolder && !appRoot ? (
              <section className="flex min-h-0 min-w-0 flex-1 flex-col">
                <FilesSectionHeader back={onPlaces} controls={embedded?.controls}>
                  {kind === ":everything"
                    ? gt({ context: "Files integrated instant search engine" })`Everything`
                    : kind === ":tags"
                      ? gt`All tags`
                      : kind === ":disk"
                        ? gt({ context: "disk use" })`Disk`
                        : slug
                          ? (device?.name ?? slug)
                          : computer && computer.environmentId === owner
                            ? computer.label
                            : owner}
                </FilesSectionHeader>
                <div
                  className={cn(
                    "flex min-h-0 flex-1 flex-col",
                    kind === ":everything" ? "overflow-hidden" : "overflow-auto p-4",
                  )}
                >
                  {kind === ":everything" ? (
                    <FilesEverything
                      focusOnMount={standalone}
                      key={computer?.environmentId ?? "none"}
                      roots={roots.data?.roots ?? []}
                      modules={system.runtime.modules}
                      onOpenFolder={(path) => go({ kind: "folder", path })}
                    />
                  ) : kind === ":tags" ? (
                    <AllFileTags open={(tag) => go({ kind: "tag", tag })} />
                  ) : kind === ":disk" ? (
                    <DiskList />
                  ) : (
                    <p>{gt({ context: "PAC computer connection" })`Not connected`}</p>
                  )}
                </div>
              </section>
            ) : (
              <FilesBrowser
                phoneFiles={phoneFiles}
                hasFileParent={!!hasFileParent && !stale}
                hasFileForward={!!hasFileForward && !stale}
                {...(embedded
                  ? {
                      windowNavigation: embedded.navigation,
                      initialPreview: embedded.preview,
                      initialReveal: embedded.reveal,
                    }
                  : {})}
                initialView={
                  (((cloudFolder))) ||
                  appRoot ||
                  (location.kind === "folder" && !location.path)
                    ? "grid"
                    : "list"
                }
                appRoot={appRoot}
                onPlaces={(onPlaces)}
                windowControls={embedded?.controls}
                key={JSON.stringify([computer?.environmentId, filesHref(location, search)])}
                location={location}
                search={search}
                roots={
                  appRoot
                    ? [{ id: owner!, path: appRoot, label: owner! }]
                    : (roots.data?.roots ?? [])
                }
                modules={system.runtime.modules}
                onGo={(next, nextSearch) => {
                  // Updating or cancelling a query must not add a second visit to the same folder.

                  if (appRoot && next.kind === "folder") {
                    if (next.path === appRoot || next.path.startsWith(appRoot + "/")) {
                      goTo(place, { ...nextSearch, target: next.path });
                    } else goTo(place);
                  } else if (cloudFolder && next.kind === "folder") {
                    goTo(place, { ...nextSearch, target: next.path });
                  } else go(next, nextSearch);
                }}
                onSearchInputMount={mountSearch}
              />
            )
          }
        </PacComputerGate>
      )))}
    </PacPageFrame>
  );
  return (
    frame
  );
}

function FilesSectionHeader({
  children,
  actions,
  controls,
  back,
}: {
  controls?: ReactNode;
  children: string | undefined;
  actions?: ReactNode;
  back: () => void;
}) {
  const phone = usePacCompact();

  return (
    <header
      data-pac-section-header=""
      className={cn(
        "flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b border-border px-3",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
    >
      {controls}
      <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{children}</h1>
      {actions}
    </header>
  );
}

function ColumnItem(props: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly offline?: boolean;
  /**
   * Dragged files can be dropped here: `key` names the place, `accepts` refuses a no-op.
   * `onUpload` takes files dragged in from the device.
   */
  readonly drop?:
    | {
        readonly api: ReturnType<typeof usePacApi>;
        readonly key: string;
        readonly accepts: (entries: ReadonlyArray<FileEntry>) => boolean;
        readonly onDrop: (entries: ReadonlyArray<FileEntry>) => void;
        readonly onUpload?: (transfer: DataTransfer) => void;
      }
    | undefined;
}) {
  const over = useDragStore((state) => state.over);
  const filter = "";
  if (
    filter &&
    (typeof props.label !== "string" || !props.label.toLocaleLowerCase().includes(filter))
  )
    return null;
  const dropping = props.drop !== undefined && over === props.drop.key;
  return (
    <button
      type="button"
      aria-current={props.active ? "page" : undefined}
      disabled={props.offline}
      onClick={props.onClick}
      {...(props.drop
        ? dropTarget(
            props.drop.api,
            props.drop.key,
            props.drop.accepts,
            props.drop.onDrop,
            props.drop.onUpload,
          )
        : {})}
      className={cn(
        "pac-sidebar-row flex w-full items-center text-left text-sm leading-5.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
        dropping
          ? "bg-info/15 text-sidebar-foreground ring-2 ring-info/70 ring-inset"
          : props.active
            ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
            : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover",
      )}
    >
      <span
        aria-hidden="true"
        className="flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground"
      >
        {props.icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
    </button>
  );
}

function PlacesGroup({
  title,
  children,
  action,
  section,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
  section?: "latest" | "computer" | "projects" | "locations" | "tags" | undefined;
}) {

  const filter = "";
  const group = (
    <details open className="group/places mt-3">
      <summary className="flex min-h-6 cursor-pointer list-none items-center justify-between rounded-md px-3 text-xs leading-4 text-sidebar-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden">
        {title}

        <ChevronRightIcon
          aria-hidden
          size={13}
          className="group-open/places:rotate-90 group-open/places:opacity-0 group-hover/places:opacity-100 group-focus-within/places:opacity-100 pointer-coarse:opacity-100"
        />
      </summary>
      <div className="pac-sidebar-list-gap mt-1 flex flex-col">
        {filter && title.toLocaleLowerCase().includes(filter) ? (
          children
        ) : (
          children
        )}
      </div>
    </details>
  );
  if (!section) return group;
  return (
    <div data-overview-group={section}>
      {group}
      {(action)}
    </div>
  );
}

const COMPUTER_FOLDERS = [
  { id: "desktop", icon: MonitorIcon },
  { id: "downloads", icon: DownloadIcon },
  { id: "documents", icon: FileTextIcon },
] as const;

const PROJECT_TONES = [
  "text-info-foreground",
  "text-success-foreground",
  "text-warning-foreground",
  "text-guest-foreground",
];

type FilesColumnProps = {
  shortcutRef: RefObject<HTMLDivElement | null>;
  phoneMode: "overview" | "column" | "drawer" | null;
  placesOpen: boolean;
  setPlacesOpen: (open: boolean) => void;
  windowColumn:
    | { sidebarButton: ReactNode; visible: boolean; overlay: boolean; toggle: () => void }
    | undefined;
  place: string;
  targetPath: string;
  openComputer: (target: PacComputer, path: string, slug?: string) => void;
  goTo: (path: string) => void;
  searchFiles: (query: string) => void;
  readonly location: FilesLocation | null;
  readonly roots: ReturnType<typeof useRoots>;
  readonly onGo: (location: FilesLocation) => void;
  readonly onSearch: (() => void) | undefined;
  readonly mobileFinalFocus: () => HTMLElement | true;
};

function FilePlacesList(props: FilesColumnProps) {
  const gt = useGT();
  const roots = props.roots.data?.roots ?? [];
  const rootLabel = useRootLabel();
  const active = props.location === null ? null : activeColumnKey(props.location, roots);
  const { computer } = usePacComputer();
  const favorites = useFavoriteFolders();
  const places = usePacWorkPlaces(false, computer?.environmentId ?? null);
  const links = usePacComputerLinks();
  const folder = (path: string) => props.onGo({ kind: "folder", path });
  // A place of the column takes dragged files: they move into its folder (撤销 on the toast).
  // Files dragged in from the device upload into it.
  const api = usePacApi();
  const moves = useFileMoves(api);
  const dropInto = (path: string, label: string) => ({
    api,
    key: `place:${path}`,
    accepts: (entries: ReadonlyArray<FileEntry>) => moveBlocked(entries, path) === null,
    onDrop: (entries: ReadonlyArray<FileEntry>) => void moves.move(entries, path, label),
    onUpload: (transfer: DataTransfer) => {
      if (api && computer)
        void uploadDropped(uploadsFor(computer.environmentId), api, transfer, path).catch(
          moves.fail(gt`Could not read what was dropped`),
        );
    },
  });
  const overview = props.phoneMode === "overview";
  const homeDrop = computer && dropInto("", computer.label);
  const latest = gt({ context: "Files sidebar: recent files" })`Latest`;
  const everything = gt({ context: "Files integrated instant search engine" })`Everything`;
  const openLatest = () => props.onGo({ kind: "recent" });
  const openEverything = () => props.goTo(":everything");
  const openHome = () => computer && props.goTo(`:computer/${computer.environmentId}`);
  const locationsGroup = (
    <PlacesGroup title={gt`Locations`} section={(undefined)}>
      {computer &&
        places.map((place) => {
          if (place.kind !== "device") return null;
          const path = `:computer/${computer.environmentId}/${place.device.slug}`;
          return (
            <ColumnItem
              key={path}
              icon={
                ((
                  <MonitorIcon size={15} />
                ))
              }
              label={
                (place.device.name)
              }
              offline={false}
              active={
                props.place === path &&
                (true)
              }
              onClick={() => props.goTo(path)}
            />
          );
        })}
      <ColumnItem
        icon={(<Trash2Icon size={15} />)}
        label={gt`Trash`}
        active={active === "trash"}
        onClick={() => props.onGo({ kind: "trash" })}
        drop={{
          api,
          key: "place:trash",
          accepts: (entries) => entries.length > 0,
          onDrop: (entries) => void moves.trash(entries),
        }}
      />
    </PlacesGroup>
  );
  return (
    <nav
      aria-label={gt`File places`}
      aria-busy={(undefined)}
      className="pac-sidebar-list-gap flex flex-col pb-4"
      // Device files dropped between places are refused, not opened by the browser.
      onDragOver={(event) => {
        if (!carriesDeviceFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "none";
      }}
      onDrop={(event) => {
        if (carriesDeviceFiles(event)) event.preventDefault();
      }}
    >
      {((
        <>
          <ColumnItem
            icon={<ClockIcon size={15} />}
            label={latest}
            active={active === "recent"}
            onClick={openLatest}
          />
          <ColumnItem
            icon={<SearchIcon size={15} />}
            label={everything}
            active={props.place === ":everything"}
            onClick={openEverything}
          />
        </>
      ))}
      <PlacesGroup
        title={gt`PAC computer`}
        section={(undefined)}
        action={
          false
        }
      >
        <div
          ref={(undefined)}
          role="group"
          aria-label={gt`PAC computer`}
          className="pac-sidebar-list-gap flex flex-col"
        >
          {(computer) && (
            <ColumnItem
              icon={<CloudIcon size={15} />}
              label={computer.label}
              active={props.location?.kind === "folder" && props.location.path === ""}
              onClick={openHome}
              drop={homeDrop ?? undefined}
            />
          )}
          <ColumnItem
            icon={(<AppWindowIcon size={15} />)}
            label={gt`Applications`}
            active={[":pac/apps", ":applications", ":pac"].includes(props.place)}
            onClick={() => props.goTo(":pac/apps")}
          />

          {computer &&
            COMPUTER_FOLDERS.map(({ id, icon: Icon }) => {
              const root = roots.find((candidate) => candidate.id === id);
              if (!root?.path) return null;
              const path = root.path;
              const label = rootLabel(root);
              const inDocuments =
                id === "documents" &&
                (active === "uploads" ||
                  props.place === ":pac/documents" ||
                  props.place === ":pac/uploads");
              return (
                <ColumnItem
                  key={id}
                  icon={(<Icon size={15} />)}
                  label={label}
                  active={active === id || inDocuments}
                  onClick={() => props.openComputer(computer, path)}
                  drop={dropInto(path, label)}
                />
              );
            })}
        </div>
      </PlacesGroup>

      {computer && (
        <ComputerProjects
          computer={computer}
          listing={props.roots}
          sidebar
          overview={overview}
          linked={links[computer.environmentId]?.devices.flatMap((device) =>
            ((device.projects)).map((project) => (
              <ColumnItem
                key={JSON.stringify([device.slug, project.remotePath])}
                icon={(<FileFolderIcon size={15} />)}
                label={project.name}
                active={
                  props.place === `:computer/${computer.environmentId}/${device.slug}` &&
                  props.targetPath === project.remotePath
                }
                onClick={() => props.openComputer(computer, project.remotePath, device.slug)}
              />
            )),
          )}
          activePath={
            props.place === `:computer/${computer.environmentId}`
              ? props.targetPath
              : props.location?.kind === "folder"
                ? props.location.path
                : undefined
          }
          open={(path) => props.openComputer(computer, path)}
        />
      )}
      {favorites.paths.length > 0 && (
        <PlacesGroup
          title={gt({
            context: "personal folders in the Files sidebar",
          })`Favorites`}
        >
          {favorites.paths.map((path) => (
            <div key={path} className="group flex items-center gap-1">
              <ColumnItem
                icon={<StarIcon size={15} />}
                label={path.split("/").at(-1)}
                active={props.location?.kind === "folder" && props.location.path === path}
                onClick={() => folder(path)}
                drop={dropInto(path, path)}
              />
              <button
                type="button"
                aria-label={gt`Remove ${{ name: path }} from favorites`}
                className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground opacity-0 hover:bg-sidebar-row-hover focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                onClick={() => favorites.toggle(path)}
              >
                <XIcon size={13} />
              </button>
            </div>
          ))}
        </PlacesGroup>
      )}
      {(locationsGroup)}
      <PlacesGroup title={gt`Tags`} section={(undefined)}>
        {FILE_COLOR_TAGS.map((tag) => (
          <ColumnItem
            key={tag}
            icon={<FileTagDot name={tag} />}
            label={fileTagLabel(tag, gt)}
            active={active === `tag:${tag}`}
            onClick={() => props.onGo({ kind: "tag", tag })}
          />
        ))}
        <ColumnItem
          icon={<BlendIcon size={16} />}
          label={gt`All tags…`}
          active={props.place === ":tags"}
          onClick={() => props.goTo(":tags")}
        />
      </PlacesGroup>
    </nav>
  );
}

function FilesColumn(props: FilesColumnProps) {
  const gt = useGT();
  const nav = <FilePlacesList {...props} />;


  if (props.windowColumn) {
    const { visible, overlay, toggle } = props.windowColumn;
    return (
      visible && (
        <>
          {overlay && (
            <button
              type="button"
              aria-label={gt`Close`}
              className="absolute inset-0 z-20 bg-black/15"
              onClick={toggle}
            />
          )}
          <aside
            className={cn(
              "flex w-[220px] max-w-[85%] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
              overlay && "absolute inset-y-0 left-0 z-30 shadow-lg",
            )}
          >
            <div className="pac-sidebar-gutter flex h-[52px] shrink-0 items-center justify-end text-sidebar-muted-foreground">
              {props.windowColumn.sidebarButton}
            </div>
            <div className="pac-sidebar-gutter min-h-0 flex-1 overflow-y-auto">{nav}</div>
          </aside>
        </>
      )
    );
  }
  return (
    <PacPageColumn
      resizeKey="pac_files_column_width"
      title={gt({ context: "PAC section name" })`Files`}
      toolbarSearch={{ label: gt`Search files…`, onSearch: props.onSearch }}
      mobileFinalFocus={props.mobileFinalFocus}
    >
      {nav}
    </PacPageColumn>
  );
}

function ComputerProjects(props: {
  computer: PacComputer;
  listing: ReturnType<typeof useRoots>;
  open: (path: string) => void;
  sidebar?: boolean;
  overview?: boolean;
  linked?: ReactNode[] | undefined;
  activePath?: string | undefined;
}) {
  const gt = useGT();
  const { listing } = props;
  const roots = listing.data?.roots ?? [];
  // The scratch project (titled "No project") holds the files of sessions without a project:
  // it reads as such, in the UI language, below the named projects.

  const serverConfigs = useServerConfigs();
  const scratchRoot = serverConfigs.get(props.computer.environmentId)?.scratchWorkspaceRoot ?? null;
  // The server assigns this title, so it identifies the project when the computer's config has no root.
  const isScratch = (root: FileRoot) =>
    root.label === "No project" ||
    (scratchRoot !== null && root.path !== undefined && scratchRoot.endsWith(`/${root.path}`));
  const links = usePacComputerLinks();
  const localProjects = useProjects().filter(
    (project) => project.environmentId === props.computer.environmentId,
  );
  const updated = props.overview
    ? new Map(localProjects.map((project) => [`project:${project.id}`, project.updatedAt]))
    : null;
  const [now] = useState(() => Date.now());
  const day = useDayStampFormatter(now);
  const deviceProjects = new Set(
    localProjects
      .filter((project) =>
        findPacLinkedPlace(links[props.computer.environmentId], project.workspaceRoot),
      )
      .map((project) => `project:${project.id}`),
  );
  const projects = roots
    .filter(
      (root) =>
        root.id.startsWith("project:") &&
        root.path &&
        !deviceProjects.has(root.id) &&
        !isBotProjectRoot(`/${root.path}`),
    )
    .toSorted((left, right) => Number(isScratch(left)) - Number(isScratch(right)));
  const count = projects.length + (props.linked?.length ?? 0);
  if (!count) {
    if (props.sidebar) return null;
    return (
      <p className="px-3 py-1 text-xs text-sidebar-muted-foreground">
        {props.computer.status !== "online" ? (
          gt({ context: "PAC computer connection" })`Not connected`
        ) : listing.loading && !listing.data ? (
          <TouchLoading page />
        ) : listing.error ? (
          <button onClick={listing.reload}>{gt`Retry`}</button>
        ) : (
          <T>No projects yet</T>
        )}
      </p>
    );
  }
  const rows = projects.map((project, index) => {
    const title = isScratch(project)
      ? gt({ context: "PAC sidebar section: threads without a project" })`No project`
      : project.label;
    const stamp = updated?.get(project.id);
    return (
      <ColumnItem
        key={project.id}
        icon={
          ((
            <FileFolderIcon size={15} className={PROJECT_TONES[index % PROJECT_TONES.length]} />
          ))
        }
        label={
          stamp ? (
            <>
              <span className="block truncate">{title}</span>
              <time dateTime={stamp}>{day(stamp)}</time>
            </>
          ) : (
            title
          )
        }
        active={props.activePath === project.path}
        onClick={() => props.open(project.path!)}
      />
    );
  });
  if (!props.sidebar) return rows;
  return (
    <PlacesGroup
      title={gt`Projects`}
      section={props.overview ? "projects" : undefined}
      action={props.overview && <span>{count}</span>}
    >
      {rows}
      {props.linked}
    </PlacesGroup>
  );
}

function DiskList() {
  const gt = useGT();
  const disks = usePacResource<PacSystemDetails>(SYSTEM.details);
  if (!disks.data)
    return disks.error ? <button onClick={disks.reload}>{gt`Retry`}</button> : <p>{gt`Loading`}</p>;
  return (
    <ul>
      {disks.data.mounts.map((d) => (
        <li className="flex items-center gap-3 border-b border-border py-3 text-sm" key={d.mount}>
          <HardDriveIcon size={16} />
          <span>
            {d.mount} · {d.filesystem}
          </span>
          <span className="ml-auto text-muted-foreground">
            {formatBytes(d.usedBytes)} / {formatBytes(d.totalBytes)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Applications({
  controls,
  onSearchInputMount,
  back,
}: {
  controls?: ReactNode;
  onSearchInputMount: (input: HTMLInputElement | null) => void;
  back: () => void;
}) {
  const phone = usePacCompact();
  const [view, setView] = useState<ViewMode>("grid");
  const [search, setSearch] = useState("");
  const gt = useGT();
  const apps = usePacResource<{ apps: InstalledApp[] }>(APPS.list);
  const { computer } = usePacComputer();
  const api = usePacApi();
  const navigate = useNavigate();
  async function launch(app: InstalledApp) {
    if (!computer || !api) return;
    try {
      await openDesktopWindow({
        api,
        key: computer.environmentId,
        appId: app.id,
        title: app.title,
      });
      if (!controls) await navigate({ to: pacPagePath("desktop") });
    } catch (error) {
      toastManager.add({ type: "error", title: String(error) });
    }
  }
  const entryTitle = useEntryTitle();
  const visibleApps =
    apps.data &&
    desktopApps(apps.data.apps)
      .map((app) =>
        app.id === PAC_APP_IDS.network ? { ...app, title: entryTitle("network", null) } : app,
      )
      .filter(
        (app) => !isEmbeddedCapabilityApp(app.id) && matchesAppTitle(app.id, app.title, search),
      );
  return (
    <section className="@container/files flex min-h-0 min-w-0 flex-1 flex-col">
      {((
        <FilesSectionHeader
          back={back}
          controls={controls}
          actions={
            <>
              <FilesViewSwitch view={view} onView={setView} />
              <PacSearchInput
                className="w-24 @min-[540px]/files:w-44"
                ref={onSearchInputMount}
                aria-label={gt`Search apps`}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </>
          }
        >{gt`Applications`}</FilesSectionHeader>
      ))}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto pt-1 pb-6",
          view === "grid" ? "px-6" : "px-3",
        )}
      >
        {!visibleApps ? (
          apps.error ? (
            ((
              <button type="button" onClick={apps.reload}>{gt`Retry`}</button>
            ))
          ) : (
            <GridSkeleton />
          )
        ) : (visibleApps.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {search.trim() ? gt`No apps match.` : gt`Nothing installed yet.`}
          </p>
        ) : (
          <div
            data-pac-files-apps={(undefined)}
            data-phone-app-library={(undefined)}
            className={view === "grid" ? GRID_CLASS : "flex flex-col"}
          >
            {visibleApps.map((app) => (
              <button
                type="button"
                key={app.id}
                onClick={() => void launch(app)}
                className={cn(
                  "min-w-0 rounded-lg hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                  view === "grid"
                    ? "flex flex-col items-center gap-2 p-1 text-center"
                    : "flex h-11 items-center gap-2.5 px-3 text-left text-sm",
                )}
              >
                <span
                  className={cn(
                    "flex shrink-0 items-center justify-center",
                    view === "grid" && "h-24 w-28 max-w-full",
                  )}
                >
                  <DesktopGlyph
                    phone={false}
                    kind={entryKindOf(app.id)}
                    appId={app.id}
                    icon={app.icon}
                    size={
                      view === "grid"
                        ? (72)
                        : (24)
                    }
                  />
                </span>
                {view === "grid" ? (
                  <FileGridName name={app.title} />
                ) : (
                  <span className="truncate">{app.title}</span>
                )}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function AllFileTags({ open }: { open: (name: string) => void }) {
  const gt = useGT();
  const tags = useTags();
  const names = new Set<string>([
    ...FILE_COLOR_TAGS,
    ...(tags.data?.tags.map((tag) => tag.name) ?? []),
  ]);
  return (
    <>
      {Array.from(names, (name) => (
        <ColumnItem
          key={name}
          icon={<FileTagDot name={name} />}
          label={fileTagLabel(name, gt)}
          active={false}
          onClick={() => open(name)}
        />
      ))}
      {tags.error ? <button onClick={tags.reload}>{gt`Retry`}</button> : null}
    </>
  );
}
