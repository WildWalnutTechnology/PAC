/**
 * The workspace composer's 「+」 when files can come from several computers:
 * a menu of where the file comes from (this device, the cloud computer, or a linked device), and
 * a dialog to pick a file on the cloud computer or a device.
 */
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  FILES,
  type FileEntry,
  type FileListResponse,
  type FileRoot,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { CornerLeftUpIcon, FolderIcon, MonitorSmartphoneIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { composerFloatingLayerProps } from "~/components/chat/composerEventScope";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import type { DraftId } from "~/composerDraftStore";

import { FileListGlyph } from "./FileThemeIcon";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";

import { PacSkeletonRows } from "../cache/PacLoading";
import { useApiGet } from "../desktop/useApiGet";
import { usePacApiFor } from "../usePacApi";
import { PacDeviceFolderBrowser } from "../workspace/DeviceFolderBrowser";
import { PacPlaceIcon } from "../workspace/PlaceIcon";
import { usePacComputerLink } from "../workspace/useComputerLink";
import { usePacComputers } from "../workspace/useComputers";
import {
  cloudParent,
  pacAttachSources,
  pickerEntries,
  type PacAttachSource,
} from "./attachSources.logic";
import { addDeviceFileToComposer, insertCloudPath } from "./chatDrop";
import { useRootLabel } from "./labels";

/** A file picked on another computer: a home path on the cloud computer, or a device's file. */
type PacAttachPick =
  | { readonly kind: "cloud"; readonly path: string }
  | {
      readonly kind: "device";
      readonly device: { readonly slug: string; readonly name: string };
      readonly file: { readonly path: string; readonly name: string };
    };

/** The dialog lives outside the footer, which collapses on mobile when the editor loses focus. */
export function usePacComposerAttachPicks(input: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly target: ScopedThreadRef | DraftId;
  readonly onOpenPicker: () => void;
  readonly onPickFolder?: (() => void) | undefined;
  readonly insert: (draftKey: string, text: string) => boolean;
}): { readonly button: ReactNode | null; readonly dialog: ReactNode } {
  const environmentId = input.enabled ? input.environmentId : null;
  const api = usePacApiFor(environmentId);
  const link = usePacComputerLink(environmentId, PAC_NAVIGATION_REUSE_MS);
  const computer = usePacComputers().find((entry) => entry.environmentId === environmentId);
  const cloudName = computer?.isLocal ? null : (link.state?.cloudName ?? computer?.label ?? "");
  const sources = api === null ? [] : pacAttachSources(cloudName, link.devices);
  const [open, setOpen] = useState<{
    source: PacAttachSource;
    owner: string;
  } | null>(null);
  const owner = JSON.stringify([environmentId, input.draftKey]);
  if (open && open.owner !== owner) setOpen(null);
  const button =
    sources.length === 0 ? null : (
      <PacAttachSourceMenu
        key={owner}
        sources={sources}
        onOpenPicker={input.onOpenPicker}
        onPickFolder={input.onPickFolder}
        onChoose={(source) => setOpen({ source, owner })}
      />
    );
  const dialog =
    !open || open.owner !== owner ? null : (
      <PacAttachFileDialog
        api={api}
        source={open.source}
        onClose={() => setOpen(null)}
        onPick={(pick) => {
          setOpen(null);
          const { draftKey, target, environmentId } = input;
          const into = { target, insert: (text: string) => input.insert(draftKey, text) };
          if (pick.kind === "cloud") insertCloudPath(into, pick.path);
          else
            void addDeviceFileToComposer({
              ...into,
              environmentId,
              draftKey,
              device: pick.device,
              file: pick.file,
            });
        }}
      />
    );
  return { button, dialog };
}

function PacAttachSourceMenu(props: {
  readonly sources: ReadonlyArray<PacAttachSource>;
  readonly onOpenPicker: () => void;
  readonly onPickFolder?: (() => void) | undefined;
  readonly onChoose: (source: PacAttachSource) => void;
}) {
  const gt = useGT();
  const phone = window.__pacFormFactor === "phone";
  const sources = (props.sources);
  const local = (
    <MenuGroup>
      <MenuGroupLabel>
        <T context="attach menu heading: which computer the file comes from">Upload from</T>
      </MenuGroupLabel>
      <MenuItem onClick={props.onOpenPicker}>
        <MonitorSmartphoneIcon />
        <T context="attach menu item, opens this device's file picker">This device…</T>
      </MenuItem>
      {props.onPickFolder ? (
        <MenuItem onClick={props.onPickFolder}>
          <FolderIcon />
          <T context="attach menu item, opens a folder picker on this device">
            Folder on this device…
          </T>
        </MenuItem>
      ) : null}
    </MenuGroup>
  );
  const devices = (
    <MenuGroup>
      {sources.map((source) => (
        <MenuItem
          key={source.kind === "cloud" ? "cloud" : source.slug}
          onClick={() => props.onChoose(source)}
          data-pac-attach-source={source.kind === "cloud" ? "cloud" : source.slug}
        >
          <PacPlaceIcon
            kind={source.kind}
            os={(source.kind === "device") ? source.os : null}
            className="size-4"
          />
          <span className="min-w-0 flex-1 truncate">
            {source.name || (source.kind === "cloud" ? gt`Cloud computer` : gt`Linked computer`)}
          </span>
          <span className="shrink-0 text-muted-foreground text-xs">
            {source.kind === "cloud" ? (
              <T context="attach menu: the PAC cloud computer">Cloud computer</T>
            ) : (
              <T context="attach menu: a computer linked to the cloud computer">Linked</T>
            )}
          </span>
        </MenuItem>
      ))}
    </MenuGroup>
  );
  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-pac-composer-action="attach"
                aria-label={gt`Attach files from a computer`}
              />
            }
          />
        }
        label={
          <>
            <T>Attach files from a computer</T>
          </>
        }
      >
        <PlusIcon />
      </SharedTooltipTrigger>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        {(local)}
        <MenuSeparator />
        {(devices)}
      </MenuPopup>
    </Menu>
  );
}

function PacAttachFileDialog(props: {
  readonly api: ReturnType<typeof usePacApiFor>;
  readonly source: PacAttachSource;
  readonly onClose: () => void;
  readonly onPick: (pick: PacAttachPick) => void;
}) {
  const gt = useGT();
  const api = props.api;
  const source = props.source;
  const name = source.name || gt`Cloud computer`;
  const phone = window.__pacFormFactor === "phone";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        data-pac-task-dialog=""
        className="sm:max-w-[30rem]"
        {...composerFloatingLayerProps}
      >
        <DialogHeader>
          <DialogTitle>{gt`Choose a file on ${{ name }}`}</DialogTitle>
          <DialogDescription>
            {source.kind === "cloud" ? (
              <T>The Agent reads it where it is; nothing is copied.</T>
            ) : (
              <T>The cloud computer copies the file to this conversation’s upload folder.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div
            className={("flex h-80 flex-col")}
          >
            {api === null ? (
              ((
                <p role="alert" className="px-2 py-1.5 text-destructive-foreground text-sm">
                  <T>Not connected</T>
                </p>
              ))
            ) : source.kind === "cloud" ? (
              <PacCloudFileBrowser
                api={api}
                onPickFile={(entry) => props.onPick({ kind: "cloud", path: "~/" + entry.path })}
              />
            ) : (
              <PacDeviceFolderBrowser
                api={api}
                slug={source.slug}
                initialPath="~"
                fill
                onPickFile={(entry) =>
                  props.onPick({
                    kind: "device",
                    device: { slug: source.slug, name: source.name },
                    file: { path: entry.path, name: entry.name },
                  })
                }
              />
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

const ROW_CLASS =
  "flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** Walks the cloud computer's home through the file service; a click on a file picks it. */
function PacCloudFileBrowser(props: {
  readonly api: NonNullable<ReturnType<typeof usePacApiFor>>;
  readonly onPickFile: (entry: FileEntry) => void;
}) {
  const gt = useGT();
  const rootLabel = useRootLabel();
  const phone = window.__pacFormFactor === "phone";
  const [folder, setFolder] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const goToFolder = (path: string) => {
    setFolder(path);
    setCursors([]);
  };
  const roots = useApiGet<{ roots: FileRoot[] }>(props.api, FILES.roots);
  const listing = useApiGet<FileListResponse>(
    props.api,
    FILES.list,
    {
      path: folder,
      cursor: cursors.at(-1),
      limit: 200,
    },
    { reportRefreshErrors: phone },
  );
  const entries = pickerEntries(listing.data?.path === folder ? listing.data.entries : []);
  const loading = listing.data?.path !== folder && listing.error === null;
  const parent = cloudParent(folder);
  const nextCursor = listing.data?.nextCursor;
  const places = (roots.data?.roots ?? []).filter((root) => root.path);
  return (
    <div
      data-pac-cloud-file-browser
      className="flex min-h-0 flex-1 flex-col gap-2 rounded-lg border border-border p-2"
    >
      {places.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {places.map((root) => (
            <button
              key={root.id}
              type="button"
              onClick={() => goToFolder(root.path!)}
              className="h-6 rounded-full border border-border px-2.5 text-muted-foreground text-xs hover:text-foreground"
            >
              {rootLabel(root)}
            </button>
          ))}
        </div>
      ) : null}
      <p className="truncate px-1 font-mono text-muted-foreground text-xs">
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
            className={`${ROW_CLASS} text-muted-foreground`}
            onClick={() => goToFolder(parent)}
          >
            <CornerLeftUpIcon className="size-4 shrink-0" />
            <T>Parent folder</T>
          </button>
        ) : null}
        {loading
          ? null
          : entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                className={ROW_CLASS}
                onClick={() =>
                  entry.type === "dir" ? goToFolder(entry.path) : props.onPickFile(entry)
                }
              >
                <FileListGlyph name={entry.name} directory={entry.type === "dir"} />
                <span className="min-w-0 truncate">{entry.name}</span>
              </button>
            ))}
        {((
          <>
            {loading ? <PacSkeletonRows /> : null}
            {!loading && listing.error === null && entries.length === 0 ? (
              <p className="px-2 py-1.5 text-muted-foreground text-sm">
                <T>Nothing here.</T>
              </p>
            ) : null}
            {listing.error ? (
              <p role="alert" className="px-2 py-1.5 text-destructive-foreground text-sm">
                {listing.error.message}
              </p>
            ) : null}
          </>
        ))}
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
