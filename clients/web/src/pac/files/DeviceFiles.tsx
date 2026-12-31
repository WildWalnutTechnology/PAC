import {
  COMPUTER_LINK,
  type PacDeviceDirectory,
  type PacDeviceDirectoryEntry,
  type PacLinkedDevice,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ArrowUpIcon, UploadIcon } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { PacSearchInput } from "../PacSearchInput";

import { PacPageMessage } from "../PacPageFrame";
import type { PacApi } from "../api";
import { PacFileRowsSkeleton } from "../PacSkeletons";
import { useApiGet } from "../desktop/useApiGet";
import { pacPillStyles } from "../onboarding/pacPillStyles";
import {
  RemoteTransferList,
  useRemoteTransfers,
  type RemoteTransfers,
} from "../remote/RemoteFiles";

import { pacLinkPath } from "../workspace/computerLink.logic";
import { FileGridRows, GRID_ITEM_CLASS, GridSkeleton } from "./FileViews";
import { type ViewMode } from "./FilesViewControls";
import { FileFormatIcon } from "./FileFormatIcon";
import { FilesViewControls, useFileFilterOptions, useFilesViewMode } from "./FilesViewControls";
import { FolderPreview } from "./FolderContentsIcon";

import { matchesFilter, type FileFilter } from "./files.logic";
import { FileGridName, KindIcon } from "./parts";

const deviceFile = (entry: PacDeviceDirectoryEntry) => ({
  name: entry.name,
  type: entry.kind === "directory" ? ("dir" as const) : ("file" as const),
});

type DeviceFilesProps = {
  api: PacApi;
  device: PacLinkedDevice;
  path: string;
  onNavigate: (path: string) => void;
  onSearchInputMount: (input: HTMLInputElement | null) => void;
  onPlaces: () => void;
  phoneBack?: (() => void) | undefined;
  windowControls?: ReactNode;
};

export function DeviceFiles(props: DeviceFilesProps & { canPinDeviceFiles: boolean }) {
  const gt = useGT();
  // The Files sidebar keeps its slug across directory navigation. Do not let a live
  // device-list refresh move its uploads, previews or retries to a new registration.
  const [openedId] = useState(props.device.id);
  if (!props.canPinDeviceFiles || openedId !== props.device.id) {
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {((
          props.windowControls
        ))}
        {((
          <PacPageMessage
            title={
              props.canPinDeviceFiles
                ? gt`Connection unverified`
                : gt`Update ACO to transfer files securely.`
            }
          />
        ))}
      </section>
    );
  }
  return <DeviceTransfers {...props} />;
}

type DeviceVisit = {
  readonly search: string;
  readonly filter: FileFilter;
  readonly view: ViewMode;
  readonly top: number;
};

function DeviceTransfers(props: DeviceFilesProps) {
  // Keep searches local to this verified device registration and this screen.
  const [visits, setVisits] = useState<ReadonlyMap<string, DeviceVisit>>(() => new Map());
  const transfers = useRemoteTransfers(props.api, props.device);
  return (
    <section className="@container/files relative flex min-h-0 min-w-0 flex-1 flex-col">
      <DeviceDirectory
        key={props.path}
        {...props}
        transfers={transfers}
        visit={visits.get(props.path)}
        remember={(visit) => setVisits((previous) => new Map(previous).set(props.path, visit))}
      />
      <RemoteTransferList transfers={transfers} />
    </section>
  );
}

function DeviceDirectory({
  onSearchInputMount,
  ...props
}: DeviceFilesProps & {
  transfers: RemoteTransfers;
  visit: DeviceVisit | undefined;
  remember: (visit: DeviceVisit) => void;
}) {
  const gt = useGT();


  const endpoint = pacLinkPath(COMPUTER_LINK.boundBrowse, {
    slug: props.device.slug,
    deviceId: props.device.id,
  });
  const listing = useApiGet<PacDeviceDirectory>(props.api, endpoint, { path: props.path });
  const [view, setView] = useFilesViewMode("grid");
  const [filter, setFilter] = useState<FileFilter>(props.visit?.filter ?? "all");
  const options = useFileFilterOptions();
  const [search, setSearch] = useState(props.visit?.search ?? "");
  const [typedPath, setTypedPath] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const directory = listing.data;
  const ready = !!directory;
  const [restoreTop] = useState(props.visit?.view === view ? props.visit.top : 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore after the asynchronous device directory is rendered.
  useLayoutEffect(() => {
    if (ready && grid.current && restoreTop > 0) grid.current.scrollTop = restoreTop;
  }, [ready, restoreTop]);
  const needle = search.trim().toLocaleLowerCase();
  const entries =
    directory?.entries.filter(
      (entry) =>
        !entry.name.startsWith(".") &&
        matchesFilter(deviceFile(entry), filter) &&
        entry.name.toLocaleLowerCase().includes(needle),
    ) ?? [];
  const folderPaths = entries
    .filter((entry) => entry.kind === "directory")
    .map((entry) => entry.path)
    .join("\0");
  const [previews, setPreviews] = useState<Record<string, PacDeviceDirectory>>({});
  const hasPreview = useEffectEvent((path: string) => Object.hasOwn(previews, path));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe visible folders and bound concurrent SFTP directory reads.
  useEffect(() => {
    if (view !== "grid" || !folderPaths || !grid.current) return;
    const controller = new AbortController();
    const queued = new Set<string>();
    let active = 0;
    const load = () => {
      for (const path of queued) {
        if (active >= 2 || controller.signal.aborted) break;
        queued.delete(path);
        active += 1;
        void props.api
          .get<PacDeviceDirectory>(endpoint, { query: { path }, signal: controller.signal })
          .then(
            (result) => {
              if (!controller.signal.aborted) setPreviews((old) => ({ ...old, [path]: result }));
            },
            () => {
              // A visible folder may not grant permission to list its contents.
            },
          )
          .finally(() => {
            active -= 1;
            load();
          });
      }
    };
    const observer = new IntersectionObserver(
      (items) => {
        for (const item of items) {
          const path = (item.target as HTMLElement).dataset.folderPath!;
          if (item.isIntersecting && !hasPreview(path)) {
            queued.add(path);
            observer.unobserve(item.target);
          }
        }
        load();
      },
      { root: grid.current },
    );
    for (const element of grid.current.querySelectorAll("[data-folder-path]"))
      observer.observe(element);
    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [props.api, endpoint, folderPaths, grid, view]);

  const open = (entry: PacDeviceDirectoryEntry) => {
    if (entry.kind === "directory") {

      props.onNavigate(entry.path);
    } else void props.transfers.download(entry);
  };
  const currentPath = directory?.path ?? props.path;
  const title =
    props.path === "~"
      ? props.device.name
      : (currentPath.split(/[/\\]/).filter(Boolean).at(-1) ?? currentPath);
  const up = directory?.parent;
  const upload = () => picker.current?.click();

  return (
    <>
      {((
        <header
          data-pac-section-header=""
          className={cn(
            "flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2 @min-[700px]/files:gap-3 @min-[700px]/files:px-3",
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          <div className="flex min-w-24 flex-1 items-center gap-1">
            {props.windowControls}
            {up && (
              <button
                type="button"
                aria-label={gt`Parent folder`}
                onClick={() => props.onNavigate(up)}
                className="grid size-7 shrink-0 place-items-center rounded hover:bg-accent"
              >
                <ArrowUpIcon size={14} />
              </button>
            )}
            {typedPath === null ? (
              <button
                type="button"
                aria-description={currentPath}
                aria-label={gt`Folder path`}
                onClick={() => setTypedPath(currentPath)}
                className="min-w-0 truncate text-sm font-medium"
              >
                {title}
              </button>
            ) : (
              <input
                autoFocus
                aria-label={gt`Folder path`}
                value={typedPath}
                className="min-w-0 flex-1 rounded border border-border px-1 text-sm"
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setTypedPath(e.target.value)}
                onBlur={() => setTypedPath(null)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setTypedPath(null);
                  if (e.key === "Enter" && typedPath.trim()) {
                    setTypedPath(null);
                    props.onNavigate(typedPath.trim());
                  }
                }}
              />
            )}
          </div>
          <FilesViewControls
            view={view}
            onView={setView}
            filter={filter}
            onFilter={setFilter}
            options={options}
          />
          <div className="flex min-w-fit flex-1 items-center justify-end gap-1 @min-[700px]/files:gap-2">
            <PacSearchInput
              className="w-16 shrink-0 @min-[540px]/files:w-28 @min-[860px]/files:w-44"
              ref={onSearchInputMount}
              aria-label={gt`Search files…`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              type="button"
              disabled={!directory}
              className={cn(
                pacPillStyles("outline"),
                "@max-[700px]/files:w-10 @max-[700px]/files:px-0",
              )}
              onClick={upload}
            >
              <UploadIcon size={14} />
              <span className="sr-only @min-[700px]/files:not-sr-only">{gt`Upload`}</span>
            </button>
          </div>
        </header>
      ))}
      <input
        type="file"
        hidden
        multiple
        ref={picker}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (directory && files.length)
            void props.transfers.upload(files, directory.path).then(listing.reload);
        }}
      />
      <div
        ref={grid}
        data-phone-device-files={(undefined)}
        className={cn("min-h-0 flex-1 overflow-auto pt-1 pb-6", view === "grid" ? "px-6" : "px-3")}
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelected(null);
        }}
      >
        {((
          listing.error && (
            <p role="alert" className="p-3 text-sm text-muted-foreground">
              {listing.error.message}{" "}
              <button type="button" onClick={listing.reload}>{gt`Try again`}</button>
            </p>
          )
        ))}
        {!directory && !listing.error ? (
          view === "grid" ? (
            <GridSkeleton />
          ) : (
            <PacFileRowsSkeleton />
          )
        ) : null}
        {directory &&
          entries.length === 0 &&
          (((
            <p className="px-6 py-16 text-center text-sm text-muted-foreground">{gt`Nothing here.`}</p>
          )))}
        {directory && entries.length > 0 && (
          <FileGridRows
            label={gt`Folders`}
            list={view === "list"}
            items={entries}
            renderItem={(entry) => {
              const folder = entry.kind === "directory";
              const meta = deviceFile(entry);
              const preview = previews[entry.path];
              return (
                <button
                  type="button"
                  role="gridcell"
                  key={entry.path}
                  aria-label={entry.name}
                  aria-description={(undefined)}
                  data-path={entry.path}
                  data-folder-path={folder ? entry.path : undefined}
                  aria-selected={selected === entry.path}
                  className={
                    view === "grid"
                      ? GRID_ITEM_CLASS
                      : "flex h-11 items-center gap-2.5 rounded-md px-3 text-left text-sm hover:bg-foreground/4 aria-selected:bg-foreground/10 @min-[600px]/files:h-9"
                  }
                  onClick={(e) => {
                    setSelected(entry.path);
                    if ((e.detail === 0)) open(entry);
                  }}
                  onDoubleClick={() => {
                    open(entry);
                  }}
                >
                  {view === "list" ? (
                    <>
                      <KindIcon entry={meta} />
                      {((
                        <span className="truncate">{entry.name}</span>
                      ))}
                    </>
                  ) : folder ? (
                    <FolderPreview
                      name={entry.name}
                      entries={preview?.entries
                        .filter((child) => !child.name.startsWith("."))
                        .map(deviceFile)}
                      // Legacy device listings are capped at 1000 and carry no total.
                      complete={!!preview && preview.entries.length < 1000}
                    />
                  ) : (
                    <>
                      <div
                        data-file-grid-icon=""
                        className="flex h-24 w-28 max-w-full items-center justify-center rounded-lg"
                      >
                        <FileFormatIcon entry={meta} size={80} />
                      </div>
                      <FileGridName name={entry.name} />
                    </>
                  )}
                </button>
              );
            }}
          />
        )}
      </div>

    </>
  );
}
