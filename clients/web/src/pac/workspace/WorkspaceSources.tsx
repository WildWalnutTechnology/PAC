import type { EnvironmentId } from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  FILES,
  type PacDeviceDirectory,
  type PacWorkspaceSource,
  type FileListResponse,
} from "@t3tools/pac-contracts";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { useEnvironment } from "~/state/environments";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  CloudIcon,
  LaptopIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { cn } from "~/lib/utils";
import { useApiGet } from "../desktop/useApiGet";
import { FileListGlyph } from "../files/FileThemeIcon";
import { parentPath } from "../files/files.logic";
import { usePacApiFor } from "../usePacApi";
import { PacDeviceFolderButton, PacComputerFolderButton } from "./FolderPicker";
import { pacLinkPath } from "./computerLink.logic";
import { leafFolderName } from "./macFolderBrowser.logic";
import { usePacWorkPlaces } from "./useComputerLink";
import { sourceKey, toggleSource } from "./workspaceSources.logic";
import { isLocalPacWorkPlace, type PacWorkPlace } from "./workPlaces.logic";

export function WorkspaceSourceList({
  items,
  change,
  edit,
  focusEdit,
}: {
  items: PacWorkspaceSource[];
  change?: (next: PacWorkspaceSource[]) => void;
  edit?: (() => void) | undefined;
  focusEdit?: boolean;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">
          {gt`Linked files and folders`}{" "}
          {items.length > 0 && <span className="text-muted-foreground"> · {items.length}</span>}
        </span>
        {edit && (
          <Button type="button" size="xs" variant="outline" autoFocus={focusEdit} onClick={edit}>
            <PlusIcon size={13} />
            {items.length ? gt`Edit selection` : gt`Select files and folders`}
          </Button>
        )}
      </div>
      {items.map((item) => (
        <div
          key={sourceKey(item)}
          className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/45 px-2 py-1.5 text-xs"
        >
          <FileListGlyph directory={item.kind === "directory"} name={leafFolderName(item.path)} />
          <span className="max-w-1/3 truncate text-muted-foreground">{item.computer}</span>
          <span className="flex min-w-0 flex-1">
            <MiddleTruncate value={item.path} />
          </span>
          {change && (
            <button
              type="button"
              aria-label={gt`Unlink ${{ path: item.path }}`}
              className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              onClick={() => change(toggleSource(items, item))}
            >
              <XIcon size={14} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

const placeId = (place: PacWorkPlace) =>
  place.kind === "computer" ? place.key : "device:" + place.device.id;
const placeName = (place: PacWorkPlace) =>
  place.kind === "computer" ? place.computer.label : place.device.name;

export function WorkspaceSourcePicker(props: {
  embedded?: boolean;
  initialDeviceId?: string | undefined;
  places?: readonly PacWorkPlace[] | undefined;
  busy?: boolean;
  environmentId: EnvironmentId | null;
  items: PacWorkspaceSource[];
  confirm: (items: PacWorkspaceSource[]) => void;
  cancel: () => void;
}) {
  const gt = useGT();
  // Reuse the creation dialog’s live device checks so switching panels never flashes offline.
  const available = usePacWorkPlaces(props.places === undefined);
  const places = props.places ?? available;
  const [draft, setDraft] = useState(props.items);
  const [picked, setPicked] = useState(() =>
    props.initialDeviceId ? "device:" + props.initialDeviceId : undefined,
  );
  const [review, setReview] = useState(false);
  const [browseFiles, setBrowseFiles] = useState(false);
  const [paths, setPaths] = useState<Record<string, string>>({});
  const selected =
    picked === undefined
      ? (places.find(
          (entry) =>
            entry.kind === "computer" && entry.computer.environmentId === props.environmentId,
        ) ?? places.find((entry) => entry.available))
      : places.find((entry) => placeId(entry) === picked);
  const id = selected ? placeId(selected) : "";
  const path = paths[id] ?? (selected?.kind === "device" ? "~" : "");
  const move = (value: string) => setPaths({ ...paths, [id]: value });
  const Title = props.embedded ? "h4" : DialogTitle;
  const Description = props.embedded ? "p" : DialogDescription;
  return (
    <div
      data-pac-source-picker={props.embedded ? undefined : ""}
      inert={props.busy}
      className="flex h-full min-h-0 flex-1 flex-col sm:flex-row"
    >
      <aside className="flex shrink-0 flex-col border-b border-border bg-muted/35 sm:w-[16.5rem] sm:border-r sm:border-b-0 dark:bg-foreground/[0.025]">
        <div className="px-5 pt-5 pb-3">
          <Title className="text-sm font-semibold">
            <T>Select files and folders</T>
          </Title>
          <Description className="mt-1 text-xs text-muted-foreground">
            <T>Keep the originals in place. Only the computer and path are linked.</T>
          </Description>
        </div>
        <div className="flex min-h-0 gap-1 overflow-auto px-3 pb-3 sm:flex-col">
          {places.map((entry) => {
            const Icon =
              entry.kind === "device" || isLocalPacWorkPlace(entry) ? LaptopIcon : CloudIcon;
            return (
              <button
                key={placeId(entry)}
                type="button"
                disabled={!entry.available}
                aria-pressed={!review && id === placeId(entry)}
                onClick={() => {
                  setPicked(placeId(entry));
                  setBrowseFiles(false);
                  setReview(false);
                }}
                className="flex shrink-0 items-center gap-2 rounded-xl border border-transparent px-3 py-2 text-left text-sm enabled:hover:bg-foreground/5 disabled:opacity-50 aria-pressed:border-foreground/15 aria-pressed:bg-foreground/10"
              >
                <Icon size={16} />
                <span className="min-w-0 truncate">{placeName(entry)}</span>
                <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
                  {!entry.available
                    ? gt({ context: "computer status" })`Offline`
                    : isLocalPacWorkPlace(entry)
                      ? gt`Local`
                      : entry.kind === "computer"
                        ? gt`Cloud computer`
                        : gt`Device`}
                </span>
              </button>
            );
          })}
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-popover">
        <div className="flex min-h-0 flex-1 flex-col px-5 py-4">
          {review ? (
            <div className="min-h-0 overflow-y-auto">
              <WorkspaceSourceList items={draft} change={setDraft} />
            </div>
          ) : selected?.available ? (
            <SourceDirectory
              key={JSON.stringify([id, path])}
              browseFiles={browseFiles}
              setBrowseFiles={setBrowseFiles}
              place={selected}
              path={path}
              move={move}
              preferred={props.environmentId}
              draft={draft}
              change={setDraft}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              <T>Choose an online computer to continue.</T>
            </p>
          )}
        </div>
        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-muted/35 px-5 py-3.5">
          <button
            type="button"
            aria-pressed={review}
            onClick={() => setReview(!review)}
            className="mr-auto rounded-lg px-2 py-1.5 text-xs font-medium hover:bg-foreground/5 aria-pressed:bg-foreground/10"
          >
            {review ? gt`Continue selecting` : gt`Selected`} · {draft.length}
          </button>
          <Button type="button" variant="outline" onClick={props.cancel}>
            <T>Cancel</T>
          </Button>
          <Button type="button" onClick={() => props.confirm(draft)}>
            <T>Done</T>
          </Button>
        </footer>
      </div>
    </div>
  );
}

function SourceDirectory({
  browseFiles,
  setBrowseFiles,
  place,
  path,
  move,
  preferred,
  draft,
  change,
}: {
  browseFiles: boolean;
  setBrowseFiles: (browse: boolean) => void;
  place: PacWorkPlace;
  path: string;
  move: (path: string) => void;
  preferred: EnvironmentId | null;
  draft: PacWorkspaceSource[];
  change: (items: PacWorkspaceSource[]) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<string>();
  const device = place.kind === "device" ? place.device : null;
  const host =
    place.kind === "computer"
      ? place.computer
      : (place.hosts.find((host) => host.environmentId === preferred) ?? place.hosts[0]);
  const api = usePacApiFor(host?.environmentId ?? null);
  const home = useEnvironment(place.kind === "computer" ? place.computer.environmentId : null)
    ?.serverConfig?.homeDirectory;
  const cloud = useApiGet<FileListResponse>(
    api,
    browseFiles && !device ? FILES.list : null,
    { path, limit: 500, ...(cursor && { cursor }) },
    { reportRefreshErrors: true },
  );
  const linked = useApiGet<PacDeviceDirectory>(
    api,
    browseFiles && device
      ? pacLinkPath(COMPUTER_LINK.boundBrowse, { slug: device.slug, deviceId: device.id })
      : null,
    { path },
    { reportRefreshErrors: true },
  );
  const listing = device ? linked : cloud;
  const parent = device ? linked.data?.parent : path ? parentPath(path) : null;
  const entries = device
    ? linked.data?.entries
    : cloud.data?.entries.map((file) => ({
        name: file.name,
        path: "~/" + file.path,
        kind: file.type === "dir" ? ("directory" as const) : ("file" as const),
      }));
  const visible = entries?.filter((file) =>
    file.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const keys = new Set(draft.map(sourceKey));
  const next = cloud.data?.nextCursor;
  const addFolder = (pickedPath: string) => {
    if (!host) return;
    // The Files listing keys computer entries relative to home. Device paths stay absolute.
    const relative = workspaceRelativeFilePath(pickedPath, home);
    const item: PacWorkspaceSource = {
      environmentId: host.environmentId,
      computer: placeName(place),
      kind: "directory",
      path: relative === null ? pickedPath : relative === "." ? "~" : "~/" + relative,
      ...(device && { deviceId: device.id, deviceSlug: device.slug }),
    };
    if (!keys.has(sourceKey(item))) change([...draft, item]);
  };
  if (!browseFiles) {
    return (
      <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
        <button
          type="button"
          className="self-end rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:underline"
          onClick={() => setBrowseFiles(true)}
        >
          <T>Choose files</T>
        </button>
        <div className="flex flex-1 flex-col pt-2">
          {device ? (
            <PacDeviceFolderButton
              panel
              api={api}
              device={device}
              initialPath={path}
              onPick={addFolder}
            />
          ) : host ? (
            <PacComputerFolderButton
              panel
              environmentId={host.environmentId}
              initialPath={path ? "~/" + path : (home ?? "~")}
              onPick={addFolder}
            />
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="mb-3 flex items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setBrowseFiles(false)}>
          <ArrowLeftIcon size={15} />
          <T>Back</T>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={parent == null}
          aria-label={gt`Parent folder`}
          onClick={() => {
            if (parent != null) move(parent);
          }}
        >
          <ArrowUpIcon size={15} />
        </Button>
        <span className="flex min-w-0 flex-1 text-xs">
          <MiddleTruncate value={device ? (linked.data?.path ?? path) : "~/" + path} />
        </span>
        <div className="w-2/5 min-w-0">
          <Input
            size="sm"
            placeholder={gt`Filter files and folders`}
            aria-label={gt`Filter files and folders`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
        {listing.error || !host || !api ? (
          <div role="alert" className="flex items-center gap-2 text-xs">
            {listing.error?.message ?? gt`Not connected`}
            <Button variant="outline" type="button" size="xs" onClick={listing.reload}>
              <T>Retry</T>
            </Button>
          </div>
        ) : !visible ? (
          <p role="status" className="text-xs text-muted-foreground">
            <T>Loading…</T>
          </p>
        ) : visible.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>Nothing here.</T>
          </p>
        ) : (
          visible.map((file) => {
            const source: PacWorkspaceSource = {
              environmentId: host.environmentId,
              computer: placeName(place),
              kind: file.kind,
              path: file.path,
              ...(device && { deviceId: device.id, deviceSlug: device.slug }),
            };
            const key = sourceKey(source);
            const directory = file.kind === "directory";
            const checked = keys.has(key);
            const open = () => move(device ? file.path : file.path.slice(2));
            return (
              <div
                key={key}
                className={cn(
                  "flex min-w-0 items-center gap-1 rounded-lg text-sm hover:bg-foreground/5",
                  checked && "bg-foreground/8",
                )}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  aria-label={file.name}
                  onClick={() => change(toggleSource(draft, source))}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2.5 text-left"
                >
                  <span
                    className={cn(
                      "grid size-4 shrink-0 place-items-center rounded border",
                      checked
                        ? "border-pac-action bg-pac-action text-pac-ink"
                        : "border-muted-foreground",
                    )}
                  >
                    {checked && <CheckIcon size={12} />}
                  </span>
                  <FileListGlyph name={file.name} directory={directory} />
                  <span className="truncate">{file.name}</span>
                </button>
                {directory && (
                  <button
                    type="button"
                    onClick={open}
                    aria-label={gt`Open ${{ name: file.name }}`}
                    className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-2 text-xs text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                  >
                    <T>Open</T>
                    <ChevronRightIcon size={13} />
                  </button>
                )}
              </div>
            );
          })
        )}
        {!device && (cursor || next) && (
          <div className="flex gap-2 py-2">
            {cursor && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setCursor(undefined)}
              >
                <T>First page</T>
              </Button>
            )}
            {next && (
              <Button type="button" size="xs" variant="outline" onClick={() => setCursor(next)}>
                <T>Next page</T>
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
