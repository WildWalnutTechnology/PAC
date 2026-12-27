/** Dialogs of the 文件 page: same-name upload, move, new tag, empty trash. */
import {
  FILES,
  type FileEntry,
  type FileListResponse,
  type FileRoot,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, FolderIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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

import { usePacResource } from "../usePacApi";
import { usePacCompact } from "../shell/pacPhone";
import { breadcrumb, fileDisplayName, formatSize, moveBlocked, parentPath } from "./files.logic";
import { PhoneFileArt, PhoneFolderArt } from "./PhoneFileArt";
import { useRootLabel } from "./labels";
import { useDayStampFormatter } from "./parts";
import type { PendingConflict } from "./uploadSession";
import { PacLoaderBlock } from "../cache/PacLoading";

/** 同名文件: keep both, replace (the old one is kept as a version), or skip. */
export function ConflictDialog({ conflict }: { conflict: PendingConflict }) {
  const gt = useGT();
  const [forAll, setForAll] = useState(false);
  const [now] = useState(() => Date.now());
  const formatDay = useDayStampFormatter(now);
  const choose = (choice: "keep-both" | "replace" | "skip") => {
    conflict.resolve(choice, forAll);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) choose("skip");
      }}
    >
      <DialogPopup className="sm:max-w-[28rem]" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{gt`“${{ name: conflict.name }}” already exists here`}</DialogTitle>
          <DialogDescription>
            {conflict.existing
              ? gt`The one here is ${{ size: formatSize(conflict.existing.size) }}, changed ${{ when: formatDay(conflict.existing.mtime) }}. If you replace it, it stays as an earlier version you can restore.`
              : gt`If you replace it, the file here stays as an earlier version you can restore.`}
          </DialogDescription>
        </DialogHeader>
        {conflict.remaining > 0 ? (
          <DialogPanel>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={forAll}
                onCheckedChange={(checked) => setForAll(checked === true)}
              />
              {gt`Do the same for the other ${{ count: conflict.remaining }} files`}
            </label>
          </DialogPanel>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => choose("skip")}>
            <T>Skip</T>
          </Button>
          <Button variant="outline" onClick={() => choose("replace")}>
            <T>Replace</T>
          </Button>
          <Button onClick={() => choose("keep-both")}>
            <T>Keep both</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ConfirmDialog(props: {
  readonly title: string;
  readonly detail: string;
  readonly confirm: string;
  readonly restore?: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const phone = usePacCompact();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        data-pac-files-confirm={phone ? (props.restore ? "restore" : "delete") : undefined}
        className="sm:max-w-[26rem]"
        showCloseButton={!phone}
      >
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.detail}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button variant={props.restore ? "default" : "destructive"} onClick={props.onConfirm}>
            {props.confirm}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function NewTagDialog(props: {
  readonly onClose: () => void;
  readonly onAdd: (tag: string) => void;
}) {
  const gt = useGT();
  const [value, setValue] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-[22rem]">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim() !== "") props.onAdd(value.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>New tag</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              autoFocus
              aria-label={gt`Tag name`}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={value.trim() === ""}>
              <T>Add</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** 移动到…: walk folders from the current one and pick where the items go. */
export function MoveDialog(props: {
  readonly entries: ReadonlyArray<FileEntry>;
  readonly start: string;
  readonly roots: ReadonlyArray<FileRoot>;
  readonly onClose: () => void;
  readonly onMove: (folder: string) => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const rootLabel = useRootLabel();
  const [folder, setFolder] = useState(props.start);
  const listing = usePacResource<FileListResponse>(FILES.list, {
    query: { path: folder, limit: 1000 },
  });
  const moving = new Set(props.entries.map((entry) => entry.path));
  const folders = (listing.data?.entries ?? []).filter(
    (entry) => entry.type === "dir" && !moving.has(entry.path),
  );
  const crumbs = breadcrumb(folder, props.roots);
  const places = props.roots.filter((root) => root.path);
  // Nothing would move: every item is already here, or this is inside a folder being moved.
  const blocked = moveBlocked(props.entries, folder);
  const alreadyHere = blocked === "same";
  const intoItself = blocked === "inside";
  const first = props.entries[0];
  const current = crumbs.at(-1);
  const parent = crumbs.at(-2);
  if (phone)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
      >
        <DialogPopup
          variant="fullscreen"
          showCloseButton={false}
          data-pac-files-viewer=""
          data-pac-files-move=""
        >
          <header data-pac-files-inspector="">
            <button
              type="button"
              aria-label={gt`Cancel`}
              data-pac-phone-circle=""
              onClick={props.onClose}
            >
              <XIcon size={22} />
            </button>
            <DialogTitle className="flex-1 text-center">{gt`Move`}</DialogTitle>
            <span className="size-11" />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5">
            {first && (
              <div className="flex min-w-0 items-center gap-5 py-5">
                <span data-pac-files-thumbnail="">
                  <PhoneFileArt entry={first} />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="truncate text-lg font-medium">
                    {props.entries.length === 1
                      ? fileDisplayName(first)
                      : gt`Move ${{ count: props.entries.length }} items`}
                  </span>
                  <span className="truncate text-sm text-muted-foreground">
                    {parentPath(first.path)}
                  </span>
                </span>
              </div>
            )}
            {folder && (
              <button
                type="button"
                className="flex h-11 items-center gap-1 text-base text-(--pac-touch-blue)"
                onClick={() => setFolder(parent?.path ?? "")}
              >
                <ChevronLeftIcon size={18} />
                {parent?.root ? rootLabel(parent.root) : (parent?.name ?? gt`Locations`)}
              </button>
            )}
            <h2 className="mb-3 truncate text-2xl font-semibold">
              {current?.root ? rootLabel(current.root) : (current?.name ?? gt`Locations`)}
            </h2>
            {listing.error ? (
              <button
                type="button"
                className="min-h-11 text-(--pac-touch-blue)"
                onClick={listing.reload}
              >{gt`Retry`}</button>
            ) : listing.loading && !listing.data ? (
              <PacLoaderBlock size="sm" />
            ) : folders.length === 0 ? (
              <p className="pt-6 text-center text-base text-muted-foreground">
                <T>No folders inside.</T>
              </p>
            ) : (
              folders.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  data-pac-files-target=""
                  onClick={() => setFolder(entry.path)}
                >
                  <span data-pac-files-thumbnail="">
                    <PhoneFolderArt name={entry.name} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-left">{entry.name}</span>
                  <ChevronRightIcon size={16} className="text-muted-foreground" />
                </button>
              ))
            )}
          </div>
          <button
            type="button"
            disabled={!!blocked || !!listing.error || !listing.data}
            onClick={() => props.onMove(folder)}
          >
            <T>Move here</T>
          </button>
        </DialogPopup>
      </Dialog>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="sm:max-w-[30rem]">
        <DialogHeader>
          <DialogTitle>
            {props.entries.length === 1
              ? gt`Move “${{ name: props.entries[0]!.name }}”`
              : gt`Move ${{ count: props.entries.length }} items`}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {places.map((root) => (
              <button
                key={root.id}
                type="button"
                onClick={() => setFolder(root.path!)}
                className="h-6 rounded-full border border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
              >
                {rootLabel(root)}
              </button>
            ))}
          </div>
          <nav className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {crumbs.map((crumb, index) => (
              <span key={crumb.path || "~"} className="flex items-center gap-1">
                {index > 0 ? <ChevronRightIcon size={11} /> : null}
                <button
                  type="button"
                  className="hover:text-foreground"
                  onClick={() => setFolder(crumb.path)}
                >
                  {crumb.root ? rootLabel(crumb.root) : (crumb.name ?? "~")}
                </button>
              </span>
            ))}
          </nav>
          <div className="h-64 overflow-y-auto rounded-lg border border-border p-1">
            {listing.loading && !listing.data ? (
              <PacLoaderBlock size="sm" />
            ) : folders.length === 0 ? (
              <p className="py-10 text-center text-xs text-muted-foreground">
                <T>No folders inside.</T>
              </p>
            ) : (
              folders.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => setFolder(entry.path)}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-foreground/5"
                >
                  <FolderIcon size={14} className="text-muted-foreground" />
                  <span className="truncate">{entry.name}</span>
                </button>
              ))
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          {alreadyHere || intoItself ? (
            <span className="mr-auto self-center text-xs text-muted-foreground">
              {alreadyHere ? (
                <T>Already in this folder.</T>
              ) : (
                <T>A folder cannot go inside itself.</T>
              )}
            </span>
          ) : null}
          <Button disabled={alreadyHere || intoItself} onClick={() => props.onMove(folder)}>
            <T>Move here</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
