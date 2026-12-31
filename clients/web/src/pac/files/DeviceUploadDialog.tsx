import type { EnvironmentId } from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  FILE_ROUTES,
  FILES,
  type FileDeviceListing,
  type FileListResponse,
  type FileRoot,
  type PacDeviceDirectory,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, CornerLeftUpIcon, MonitorSmartphoneIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

import type { PacApi } from "../api";
import { FileListGlyph } from "./FileThemeIcon";
import { PacSkeletonRows } from "../cache/PacLoading";
import { useApiGet } from "../desktop/useApiGet";


import { pacApiFor } from "../usePacApi";
import { pacLinkPath } from "../workspace/computerLink.logic";
import { PacPlaceIcon } from "../workspace/PlaceIcon";
import { cloudParent, pickerEntries, type PacFilesUploadSource } from "./attachSources.logic";
import { formatSize } from "./files.logic";
import { useRootLabel } from "./labels";
import type { RemoteUploadTask } from "./uploads";

interface PickedItem {
  readonly path: string;
  readonly name: string;
  readonly size?: number;
}

const ROW_CLASS =
  "flex h-10 shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function DeviceUploadDialog(props: {
  readonly api: PacApi | null;
  readonly source: PacFilesUploadSource;
  readonly sources: ReadonlyArray<PacFilesUploadSource>;
  readonly folderName: string;
  readonly onSelectSource: (source: PacFilesUploadSource) => void;
  readonly onPickLocalFiles: () => void;
  readonly onClose: () => void;
  readonly onUpload: (tasks: ReadonlyArray<RemoteUploadTask>) => void;
}) {
  const gt = useGT();
  const { source } = props;

  const [selected, setSelected] = useState<{
    readonly sourceKey: string;
    readonly items: ReadonlyMap<string, PickedItem>;
  }>({ sourceKey: source.key, items: new Map() });
  const pickedMap =
    selected.sourceKey === source.key ? selected.items : new Map<string, PickedItem>();
  const pickedList = [...pickedMap.values()];

  const toggleItem = (item: PickedItem) => {
    setSelected((prev) => {
      const base = prev.sourceKey === source.key ? prev.items : new Map<string, PickedItem>();
      const next = new Map(base);
      if (next.has(item.path)) next.delete(item.path);
      else next.set(item.path, item);
      return { sourceKey: source.key, items: next };
    });
  };

  const toTasks = (items: ReadonlyArray<PickedItem>): RemoteUploadTask[] => {
    if (source.kind === "linked-device") {
      return items.map((item) => ({
        kind: "linked-device",
        slug: source.slug,
        remotePath: item.path,
        name: item.name,
        ...(item.size !== undefined ? { size: item.size } : {}),
      }));
    }
    if (source.kind === "nodes-device") {
      return items.map((item) => ({
        kind: "nodes-device",
        deviceId: source.deviceId,
        remotePath: item.path,
        name: item.name,
        ...(item.size !== undefined ? { size: item.size } : {}),
      }));
    }
    if (source.kind === "relay-device") {
      const hostApi = pacApiFor(source.hostEnvironmentId as EnvironmentId);
      if (!hostApi) return [];
      const downloadPath = pacLinkPath(COMPUTER_LINK.files, { slug: source.slug });
      return items.map((item) => ({
        kind: "download",
        sourceApi: hostApi,
        downloadPath,
        downloadQuery: { path: item.path },
        name: item.name,
        ...(item.size !== undefined ? { size: item.size } : {}),
      }));
    }
    const computerApi = pacApiFor(source.environmentId as EnvironmentId);
    if (!computerApi) return [];
    return items.map((item) => ({
      kind: "download",
      sourceApi: computerApi,
      downloadPath: FILES.content,
      downloadQuery: { path: item.path },
      name: item.name,
      ...(item.size !== undefined ? { size: item.size } : {}),
    }));
  };

  const commit = (items: ReadonlyArray<PickedItem>) => {
    const tasks = toTasks(items);
    if (tasks.length === 0) return;
    props.onUpload(tasks);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        data-pac-task-dialog=""
        data-phone-file-upload={(undefined)}
        className="sm:max-w-[34rem]"
      >
        <DialogHeader>
          <DialogTitle>{gt`Choose files on ${{ name: source.name }}`}</DialogTitle>
          <DialogDescription>
            {gt`Selected files will be uploaded to “${{ folder: props.folderName }}”.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div
            role="group"
            aria-label={(undefined)}
            data-file-sources=""
            className="mb-2.5 flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              onClick={() => {
                props.onClose();
                props.onPickLocalFiles();
              }}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            >
              <MonitorSmartphoneIcon className="size-3.5" />
              {((
                <T context="attach menu item, opens this device's file picker">This device…</T>
              ))}
            </button>
            {props.sources.map((candidate) => {
              const active = candidate.key === source.key;
              return (
                <button
                  key={candidate.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => props.onSelectSource(candidate)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs",
                    active
                      ? "border-foreground bg-foreground font-medium text-background"
                      : "border-border text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                  )}
                >
                  {((
                    <PacPlaceIcon
                      kind={candidate.kind === "computer" ? "cloud" : "device"}
                      os={candidate.os}
                      className="size-3.5"
                    />
                  ))}
                  <span className="max-w-36 truncate">{candidate.name}</span>
                </button>
              );
            })}
          </div>
          <div
            className={("flex h-80 flex-col")}
            key={source.key}
          >
            {source.kind === "linked-device" || source.kind === "relay-device" ? (
              <SshDeviceFilePicker
                api={
                  source.kind === "linked-device"
                    ? props.api
                    : pacApiFor(source.hostEnvironmentId as EnvironmentId)
                }
                slug={source.slug}
                picked={pickedMap}
                onToggle={toggleItem}
                onImmediate={(item) => commit([item])}
              />
            ) : source.kind === "nodes-device" ? (
              <NodesDeviceFilePicker
                api={props.api}
                deviceId={source.deviceId}
                picked={pickedMap}
                onToggle={toggleItem}
                onImmediate={(item) => commit([item])}
              />
            ) : (
              <PeerComputerFilePicker
                name={source.name}
                api={pacApiFor(source.environmentId as EnvironmentId)}
                picked={pickedMap}
                onToggle={toggleItem}
                onImmediate={(item) => commit([item])}
              />
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {pickedList.length > 0 ? (
            <span className="mr-auto self-center text-xs text-muted-foreground">
              {gt`${plural(
                { count: pickedList.length },
                {
                  "=1": "1 file selected",
                  other: part`${{ count: pickedList.length }} files selected`,
                },
              )}`}
            </span>
          ) : null}
          <Button type="button" variant="ghost" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            disabled={pickedList.length === 0}
            onClick={() => commit(pickedList)}
          >

            <T>Upload</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function PickerMessage({
  children,
  kind,
}: {
  children: ReactNode;
  kind: "pair" | "warning" | "folder";
}) {
  const empty = kind === "folder";
  return ((
    <p
      role={empty ? undefined : "alert"}
      className={cn(
        "px-2 py-1.5 text-sm",
        empty ? "text-muted-foreground" : "text-destructive-foreground",
      )}
    >
      {children}
    </p>
  ));
}

function SelectableFileRow(props: {
  readonly item: PickedItem;
  readonly checked: boolean;
  readonly onToggle: (item: PickedItem) => void;
  readonly onImmediate: (item: PickedItem) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.checked}
      className={cn(ROW_CLASS, props.checked ? "bg-foreground/10 font-medium" : "")}
      onClick={() => props.onToggle(props.item)}
      onDoubleClick={() => props.onImmediate(props.item)}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded border",
          props.checked
            ? "border-foreground bg-foreground text-background"
            : "border-border text-transparent",
        )}
      >
        <CheckIcon className="size-3" strokeWidth={2.5} />
      </span>
      <FileListGlyph name={props.item.name} />
      <span className="min-w-0 flex-1 truncate">{props.item.name}</span>
      {props.item.size !== undefined ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatSize(props.item.size)}
        </span>
      ) : null}
    </button>
  );
}

function SshDeviceFilePicker(props: {
  readonly api: PacApi | null;
  readonly slug: string;
  readonly picked: ReadonlyMap<string, PickedItem>;
  readonly onToggle: (item: PickedItem) => void;
  readonly onImmediate: (item: PickedItem) => void;
}) {
  const gt = useGT();
  const [path, setPath] = useState("~");
  const [typed, setTyped] = useState<string | null>(null);
  const listing = useApiGet<PacDeviceDirectory>(
    props.api,
    pacLinkPath(COMPUTER_LINK.browse, { slug: props.slug }),
    { path },
  );
  if (props.api === null) {
    return (
      <PickerMessage kind="pair">
        <T>Not connected</T>
      </PickerMessage>
    );
  }
  const shown = listing.data;
  const loading = shown === undefined && listing.error === null;
  const folders = (shown?.entries ?? []).filter(
    (entry) => entry.kind === "directory" && !entry.name.startsWith("."),
  );
  const files = (shown?.entries ?? []).filter(
    (entry) => entry.kind === "file" && !entry.name.startsWith("."),
  );
  const go = (next: string) => {
    setTyped(null);
    setPath(next);
  };
  const shortcuts = [
    { path: "~", label: "~" },
    { path: "~/Desktop", label: gt({ context: "the Desktop folder" })`Desktop` },
    { path: "~/Documents", label: gt({ context: "the Documents folder" })`Documents` },
    { path: "~/Downloads", label: gt({ context: "the Downloads folder" })`Downloads` },
  ];

  return (
    <div
      data-pac-device-upload-browser=""
      className="flex min-h-0 flex-1 flex-col gap-2 rounded-lg border border-border p-2"
    >
      <div className="flex flex-wrap gap-1.5">
        {shortcuts.map((shortcut) => (
          <button
            key={shortcut.path}
            type="button"
            onClick={() => go(shortcut.path)}
            className="h-6 rounded-full border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
          >
            {shortcut.label}
          </button>
        ))}
      </div>
      <Input
        aria-label={gt`Folder path`}
        font="mono"
        size="sm"
        value={typed ?? shown?.path ?? path}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (typed !== null && typed.trim() !== "") go(typed.trim());
        }}
        spellCheck={false}
      />
      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        role="group"
        aria-label={gt`Files`}
      >
        {shown?.parent != null ? (
          <button
            type="button"
            className={cn(ROW_CLASS, "text-muted-foreground")}
            onClick={() => go(shown.parent ?? path)}
          >
            <CornerLeftUpIcon className="size-4 shrink-0" />
            <T>Parent folder</T>
          </button>
        ) : null}
        {folders.map((entry) => (
          <button
            key={entry.path}
            type="button"
            className={ROW_CLASS}
            onClick={() => go(entry.path)}
          >
            <FileListGlyph name={entry.name} directory />
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
        ))}
        {files.map((entry) => (
          <SelectableFileRow
            key={entry.path}
            item={{ path: entry.path, name: entry.name }}
            checked={props.picked.has(entry.path)}
            onToggle={props.onToggle}
            onImmediate={props.onImmediate}
          />
        ))}
        {loading ? <PacSkeletonRows /> : null}
        {shown !== undefined && listing.error === null && folders.length + files.length === 0 ? (
          <PickerMessage kind="folder">
            <T>Nothing here.</T>
          </PickerMessage>
        ) : null}
        {listing.error ? (
          <PickerMessage kind="warning">{listing.error.message}</PickerMessage>
        ) : null}
      </div>
    </div>
  );
}

function NodesDeviceFilePicker(props: {
  readonly api: PacApi | null;
  readonly deviceId: string;
  readonly picked: ReadonlyMap<string, PickedItem>;
  readonly onToggle: (item: PickedItem) => void;
  readonly onImmediate: (item: PickedItem) => void;
}) {
  const gt = useGT();
  const [stack, setStack] = useState<ReadonlyArray<string>>([""]);
  const path = stack.at(-1) ?? "";
  const listing = useApiGet<FileDeviceListing>(props.api, FILE_ROUTES.deviceList, {
    device: props.deviceId,
    path,
  });
  if (props.api === null) {
    return (
      <PickerMessage kind="pair">
        <T>Not connected</T>
      </PickerMessage>
    );
  }
  const shown = listing.data;
  const loading = shown === undefined && listing.error === null;
  const entries = (shown?.entries ?? []).filter((entry) => !entry.name.startsWith("."));
  const folders = entries.filter((entry) => entry.type === "dir");
  const files = entries.filter((entry) => entry.type === "file");

  return (
    <div
      data-pac-nodes-upload-browser=""
      className="flex min-h-0 flex-1 flex-col gap-2 rounded-lg border border-border p-2"
    >
      <p className="truncate px-1 font-mono text-xs text-muted-foreground">
        {path === "" ? "/" : path}
      </p>
      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        role="group"
        aria-label={gt`Files`}
      >
        {stack.length > 1 ? (
          <button
            type="button"
            className={cn(ROW_CLASS, "text-muted-foreground")}
            onClick={() => setStack((prev) => prev.slice(0, -1))}
          >
            <CornerLeftUpIcon className="size-4 shrink-0" />
            <T>Parent folder</T>
          </button>
        ) : null}
        {folders.map((entry) => (
          <button
            key={entry.path}
            type="button"
            className={ROW_CLASS}
            onClick={() => setStack((prev) => [...prev, entry.path])}
          >
            <FileListGlyph name={entry.name} directory />
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
        ))}
        {files.map((entry) => (
          <SelectableFileRow
            key={entry.path}
            item={{ path: entry.path, name: entry.name, size: entry.size }}
            checked={props.picked.has(entry.path)}
            onToggle={props.onToggle}
            onImmediate={props.onImmediate}
          />
        ))}
        {loading ? <PacSkeletonRows /> : null}
        {shown !== undefined && listing.error === null && folders.length + files.length === 0 ? (
          <PickerMessage kind="folder">
            <T>Nothing here.</T>
          </PickerMessage>
        ) : null}
        {listing.error ? (
          <PickerMessage kind="warning">{listing.error.message}</PickerMessage>
        ) : null}
      </div>
    </div>
  );
}

function PeerComputerFilePicker(props: {
  readonly name: string;
  readonly api: PacApi | null;
  readonly picked: ReadonlyMap<string, PickedItem>;
  readonly onToggle: (item: PickedItem) => void;
  readonly onImmediate: (item: PickedItem) => void;
}) {
  const gt = useGT();
  const rootLabel = useRootLabel();
  const [folder, setFolder] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const goToFolder = (next: string) => {
    setFolder(next);
    setCursors([]);
  };
  const roots = useApiGet<{ roots: FileRoot[] }>(props.api, FILES.roots);
  const listing = useApiGet<FileListResponse>(props.api, FILES.list, {
    path: folder,
    cursor: cursors.at(-1),
    limit: 200,
  });
  if (props.api === null) {
    return (
      <PickerMessage kind="pair">
        {(<T>Not connected</T>)}
      </PickerMessage>
    );
  }
  const entries = pickerEntries(listing.data?.path === folder ? listing.data.entries : []);
  const loading = listing.data?.path !== folder && listing.error === null;
  const parent = cloudParent(folder);
  const nextCursor = listing.data?.nextCursor;
  const places = (roots.data?.roots ?? []).filter((root) => root.path);

  return (
    <div
      data-pac-peer-computer-browser=""
      className="flex min-h-0 flex-1 flex-col gap-2 rounded-lg border border-border p-2"
    >
      {places.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {places.map((root) => (
            <button
              key={root.id}
              type="button"
              onClick={() => goToFolder(root.path!)}
              className="h-6 rounded-full border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              {rootLabel(root)}
            </button>
          ))}
        </div>
      ) : null}
      <p className="truncate px-1 font-mono text-xs text-muted-foreground">
        {folder === "" ? "~" : "~/" + folder}
      </p>
      <div
        key={JSON.stringify([folder, cursors.at(-1)])}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        role="group"
        aria-label={gt`Files`}
      >
        {parent !== null ? (
          <button
            type="button"
            className={cn(ROW_CLASS, "text-muted-foreground")}
            onClick={() => goToFolder(parent)}
          >
            <CornerLeftUpIcon className="size-4 shrink-0" />
            <T>Parent folder</T>
          </button>
        ) : null}
        {loading
          ? null
          : entries.map((entry) =>
              entry.type === "dir" ? (
                <button
                  key={entry.path}
                  type="button"
                  className={ROW_CLASS}
                  onClick={() => goToFolder(entry.path)}
                >
                  <FileListGlyph name={entry.name} directory />
                  <span className="min-w-0 truncate">{entry.name}</span>
                </button>
              ) : (
                <SelectableFileRow
                  key={entry.path}
                  item={{ path: entry.path, name: entry.name, size: entry.size }}
                  checked={props.picked.has(entry.path)}
                  onToggle={props.onToggle}
                  onImmediate={props.onImmediate}
                />
              ),
            )}
        {loading ? <PacSkeletonRows /> : null}
        {!loading && listing.error === null && entries.length === 0 ? (
          <PickerMessage kind="folder">
            <T>Nothing here.</T>
          </PickerMessage>
        ) : null}
        {listing.error ? (
          <PickerMessage kind="warning">{listing.error.message}</PickerMessage>
        ) : null}
      </div>
      {cursors.length > 0 || nextCursor ? (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={!cursors.length}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            {gt`Previous page`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={!nextCursor}
            onClick={() => nextCursor && setCursors([...cursors, nextCursor])}
          >
            {gt`Next page`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
