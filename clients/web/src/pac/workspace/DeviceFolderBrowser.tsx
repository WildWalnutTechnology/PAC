import {
  COMPUTER_LINK,
  type PacDeviceDirectory,
  type PacDeviceDirectoryEntry,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { CornerLeftUpIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

import type { PacApi } from "../api";
import { useApiGet } from "../desktop/useApiGet";
import { pacLinkPath } from "./computerLink.logic";
import { FileListGlyph } from "../files/FileThemeIcon";

import { PacSkeletonRows } from "../cache/PacLoading";

/**
 * Picks a folder on one of the account's devices, or with `onPickFile` a file in it. The cloud
 * computer lists the device's folders over ssh, so a typed path is read on Enter rather than on
 * every key.
 */
export function PacDeviceFolderBrowser(props: {
  readonly api: PacApi;
  readonly slug: string;
  readonly deviceId?: string;
  readonly initialPath: string;
  readonly onNavigate?: (path: string) => void;
  readonly onPick?: (path: string) => void;
  readonly onCancel?: () => void;
  readonly onPickFile?: (entry: PacDeviceDirectoryEntry) => void;
  /** Enables file selection and actions scoped to this confirmed directory. */
  readonly renderFileActions?: (state: {
    readonly directory: string | null;
    readonly refreshing: boolean;
    readonly reload: () => void;
    readonly selected: readonly PacDeviceDirectoryEntry[];
    readonly clearSelection: () => void;
  }) => ReactNode;
  /** Takes the height of its container instead of a short list. */
  readonly fill?: boolean;
}) {
  const gt = useGT();

  const [path, setPath] = useState(props.initialPath);
  const [typed, setTyped] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const clearSelection = () => setSelected((current) => (current.size ? new Set() : current));
  const listing = useApiGet<PacDeviceDirectory>(
    props.api,
    props.deviceId === undefined
      ? pacLinkPath(COMPUTER_LINK.browse, { slug: props.slug })
      : pacLinkPath(COMPUTER_LINK.boundBrowse, { slug: props.slug, deviceId: props.deviceId }),
    { path },
    { reportRefreshErrors: props.renderFileActions !== undefined },
  );
  const shown = listing.data;
  const loading = shown === undefined && listing.error === null;
  // The cache can still show an old listing while a device reconnects or after a failed read.
  // Only a device-confirmed absolute path may become an upload destination.
  const directory =
    typed === null &&
    shown &&
    !listing.refreshing &&
    !listing.error &&
    /^(?:\/|[a-zA-Z]:[\\/])/u.test(shown.path) &&
    !shown.path.split(/[\\/]/u).some((part) => part === ".." || part === ".")
      ? shown.path
      : null;
  const folders = (shown?.entries ?? []).filter(
    (entry) => entry.kind === "directory" && !entry.name.startsWith("."),
  );
  const pickFile = props.onPickFile;
  const files = pickFile
    ? (shown?.entries ?? []).filter((entry) => entry.kind === "file" && !entry.name.startsWith("."))
    : [];
  const go = (next: string) => {
    setTyped(null);
    clearSelection();
    if (props.onNavigate) props.onNavigate(next);
    else if (next === path) listing.reload();
    else setPath(next);
  };

  return (
    <div
      data-pac-device-folder-browser
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border p-2",
        props.fill && "min-h-0 flex-1",
      )}
    >
      <Input
        aria-label={gt`Folder path`}
        font="mono"
        size="sm"
        value={typed ?? shown?.path ?? path}
        onChange={(event) => {
          clearSelection();
          setTyped(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (typed !== null && typed.trim() !== "") go(typed.trim());
        }}
        spellCheck={false}
      />
      {props.renderFileActions?.({
        directory,
        refreshing: loading || listing.refreshing,
        reload: () => {
          setTyped(null);
          clearSelection();
          listing.reload();
        },
        selected: directory ? files.filter((entry) => selected.has(entry.path)) : [],
        clearSelection,
      })}
      <div
        className={cn("flex min-h-32 flex-col overflow-y-auto", props.fill ? "flex-1" : "max-h-56")}
        role="group"
        aria-label={gt`Folders`}
      >
        {shown?.parent != null ? (
          <button
            type="button"
            className="flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-muted-foreground text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
            className="flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => go(entry.path)}
          >
            <FileListGlyph name={entry.name} directory />
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
        ))}
        {pickFile
          ? files.map((entry) => (
              <div key={entry.path} className="flex shrink-0 items-center">
                {props.renderFileActions ? (
                  <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
                    <Checkbox
                      aria-label={gt`Select ${{ name: entry.name }}`}
                      disabled={!directory}
                      checked={directory !== null && selected.has(entry.path)}
                      onCheckedChange={(checked) => {
                        setSelected((current) => {
                          const next = new Set(current);
                          if (checked) next.add(entry.path);
                          else next.delete(entry.path);
                          return next;
                        });
                      }}
                    />
                  </label>
                ) : null}
                <button
                  type="button"
                  disabled={props.renderFileActions !== undefined && !directory}
                  className="flex h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => pickFile(entry)}
                >
                  <FileListGlyph name={entry.name} />
                  <span className="min-w-0 truncate">{entry.name}</span>
                </button>
              </div>
            ))
          : null}
        {((
          <>
            {loading ? <PacSkeletonRows /> : null}
            {shown !== undefined &&
            listing.error === null &&
            folders.length + files.length === 0 ? (
              <p className="px-2 py-1.5 text-muted-foreground text-sm">
                {pickFile ? <T>Nothing here.</T> : <T>No folders here.</T>}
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

      {props.onPick ? (
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={props.onCancel}>
            <T>Back</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={shown === undefined}
            onClick={() => shown && props.onPick?.(shown.path)}
          >
            <T>Use this folder</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
