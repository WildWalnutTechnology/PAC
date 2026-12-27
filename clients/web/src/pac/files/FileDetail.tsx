import { trackSubmission } from "../submissionAnalytics";
import { useFileOpenWith } from "./useFileOpenWith";
/** The detail panel: preview, open, who made it, where it is, tags and versions. */
import {
  FILES,
  type FileEntry,
  type FileListResponse,
  type FileMeta,
  type FileRoot,
  type FileSource,
  type FileVersion,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT, useLocale } from "gt-react";
import {
  BotIcon,
  ChevronLeftIcon,
  DownloadIcon,
  EllipsisIcon,
  Maximize2Icon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { PacRightPanel } from "../PacPageFrame";
import { usePacCompact } from "../shell/pacPhone";
import { usePacApi, usePacResource } from "../usePacApi";
import { runOp } from "./fileActions";
import { FilePreview, previewTooBig } from "./FilePreview";
import { PhoneFileArt } from "./PhoneFileArt";
import { fileDisplayName, formatSize, parentPath, totalSize } from "./files.logic";
import { useLocationLabel } from "./labels";
import {
  FilePreviewArt,
  KindIcon,
  OpenInAppLabel,
  SourceText,
  TagChip,
  useDayStampFormatter,
  useKindLabel,
  useSourceDisplay,
} from "./parts";

export function FileDetail(props: {
  readonly entry: FileEntry;
  readonly roots: ReadonlyArray<FileRoot>;
  readonly computerLabel: string;
  readonly hasDesktop: boolean;
  readonly now: number;
  readonly onClose: () => void;
  /** Opens the file's folder with it selected; null when the listing is that folder. */
  readonly onReveal: (() => void) | null;
  /** Opens a folder, or a file in the viewer. */
  readonly onOpen: () => void;
  readonly onOpenWith: (appId: string) => void;
  readonly onDownload: () => void;
  readonly onMenu: (point: { readonly x: number; readonly y: number }) => void;
  readonly onOpenThread: (threadId: string) => void;
  /** Hands the file to a bot; null when this computer has no bots. */
  readonly onSendToBot: (() => void) | null;
  readonly onTagsChange: (tags: ReadonlyArray<string>) => void;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const phone = usePacCompact();
  const api = usePacApi();
  const { entry } = props;
  const isFolder = entry.type === "dir";
  const meta = usePacResource<FileMeta>(isFolder ? null : FILES.meta, {
    query: { path: entry.path, at: entry.mtime },
  });
  const openWith = useFileOpenWith(isFolder ? null : entry, props.hasDesktop);
  // The same read the page makes when the folder opens, so opening it afterwards is instant.
  const inside = usePacResource<FileListResponse>(isFolder ? FILES.list : null, {
    query: { path: entry.path, limit: 1000 },
  });
  const where = useLocationLabel(props.roots);
  const formatDay = useDayStampFormatter(props.now);
  const kindLabel = useKindLabel();
  const [addingTag, setAddingTag] = useState(false);
  const app = props.hasDesktop
    ? openWith?.apps.find((candidate) => candidate.installed)
    : undefined;
  const versions = meta.data?.versions ?? [];
  const tags = entry.tags ?? [];
  const source = entry.source;
  const kind = openWith?.preview ?? null;
  const previewable = !isFolder && kind !== null && !previewTooBig(entry, kind);
  const children = inside.data?.entries;
  const contains =
    children === undefined
      ? null
      : children.length === 0
        ? gt({ context: "a folder with nothing inside" })`Empty`
        : gt`${plural({ count: children.length }, { "=1": "1 item", other: part`${{ count: children.length }} items` })} • ${{ size: formatSize(totalSize(children)) }}`;

  const restore = (version: FileVersion) => {
    if (!api) return;
    void trackSubmission(api, "file_version_restore", () =>
      runOp(api, { op: "restoreVersion", path: entry.path, versionId: version.versionId }),
    ).then(
      () => {
        props.onChanged();
        meta.reload();
      },
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not restore this version`,
          description: error instanceof Error ? error.message : String(error),
        }),
    );
  };

  return (
    <PacRightPanel
      ariaLabel={gt`File details`}
      defaultWidth={380}
      minWidth={260}
      resizeKey="pac_files_detail_width"
      className={cn(phone && "w-full! border-l-0 [&_[data-pac-right-panel-resize]]:hidden")}
    >
      {phone ? (
        <header data-pac-phone-files-header="" data-pac-files-inspector="">
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={gt`Close details`}
            onClick={props.onClose}
          >
            <ChevronLeftIcon size={22} />
          </button>
          <h2 className="flex-1 text-center">{gt`File details`}</h2>
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={gt`More actions`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              props.onMenu({ x: rect.left, y: rect.bottom });
            }}
          >
            <EllipsisIcon size={23} />
          </button>
        </header>
      ) : (
        <header className="flex shrink-0 items-start gap-2.5 px-4 pt-3.5 pb-3">
          <KindIcon entry={entry} size={18} className="mt-0.5" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="text-sm leading-snug font-medium [overflow-wrap:anywhere]">
              {fileDisplayName(entry)}
            </h2>
            <p className="text-xs text-muted-foreground tabular-nums">
              {isFolder
                ? [kindLabel(entry), contains, formatDay(entry.mtime)]
                    .filter((part) => part !== null)
                    .join(" • ")
                : `${kindLabel(entry)} • ${formatSize(entry.size)} • ${formatDay(entry.mtime)}`}
            </p>
          </div>
          <button
            type="button"
            aria-label={gt`Close details`}
            onClick={props.onClose}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground pointer-coarse:-mr-2 pointer-coarse:size-11"
          >
            <XIcon size={14} />
          </button>
        </header>
      )}
      <div
        data-pac-files-info={phone ? "" : undefined}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-5"
      >
        {phone ? (
          <button type="button" data-pac-files-info-title="" onClick={props.onOpen}>
            <PhoneFileArt entry={entry} large />
            <span className="flex min-w-0 flex-1 flex-col gap-1 text-left">
              <span className="line-clamp-2 text-xl font-semibold wrap-anywhere">
                {fileDisplayName(entry)}
              </span>
              <span className="text-base text-muted-foreground">
                {[kindLabel(entry), isFolder ? contains : formatSize(entry.size)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </button>
        ) : isFolder ? null : (
          <div
            className={cn(
              "group relative shrink-0 overflow-hidden rounded-xl border border-border bg-card",
              kind === "audio" ? "h-24" : "h-60",
            )}
          >
            {previewable ? (
              <div className="size-full overflow-auto">
                <FilePreview
                  key={`${entry.path}:${entry.mtime}`}
                  entry={entry}
                  kind={kind}
                  variant="panel"
                />
              </div>
            ) : (
              <div className="flex size-full items-center justify-center">
                <FilePreviewArt api={api} entry={entry} size={512} />
              </div>
            )}
            {previewable && kind !== "audio" && kind !== "video" ? (
              <button
                type="button"
                aria-label={gt`Open the preview large`}
                onClick={props.onOpen}
                className="absolute top-2 right-2 flex size-7 items-center justify-center rounded-md border border-border bg-background/90 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100"
              >
                <Maximize2Icon size={13} />
              </button>
            ) : null}
          </div>
        )}
        <div
          data-pac-files-info-actions={phone ? "" : undefined}
          className="@container/file-actions flex shrink-0 items-center gap-2 pointer-coarse:[&>button]:h-11 pointer-coarse:[&>button[aria-label]]:w-11 pointer-coarse:[&>button>svg]:size-4"
        >
          {!isFolder && app ? (
            <PrimaryButton onClick={() => props.onOpenWith(app.appId)}>
              <KindIcon
                entry={entry}
                size={14}
                className="text-current @max-[344px]/file-actions:hidden"
              />
              <OpenInAppLabel title={app.title} />
            </PrimaryButton>
          ) : (
            // A file Pac cannot show opens on the ways to open it.
            <PrimaryButton onClick={props.onOpen}>
              <T>Open</T>
            </PrimaryButton>
          )}
          {!isFolder ? (
            <button
              type="button"
              aria-label={gt`Download`}
              onClick={props.onDownload}
              className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"
            >
              <DownloadIcon size={14} />
            </button>
          ) : null}
          {!isFolder && props.onSendToBot ? (
            <button
              type="button"
              aria-label={gt`Send to bot…`}
              onClick={props.onSendToBot}
              className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"
            >
              <BotIcon size={14} />
            </button>
          ) : null}
          {!phone && (
            <button
              type="button"
              aria-label={gt`More actions`}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                props.onMenu({ x: rect.left, y: rect.bottom + 4 });
              }}
              className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"
            >
              <EllipsisIcon size={14} />
            </button>
          )}
        </div>

        <section className="flex shrink-0 flex-col gap-2.5">
          <h3 className="text-xs text-muted-foreground">
            <T>Information</T>
          </h3>
          <dl className="flex flex-col gap-2.5 text-xs">
            <Row label={gt`Kind`}>{kindLabel(entry)}</Row>
            {isFolder ? (
              <Row label={gt`Contains`}>{contains ?? "…"}</Row>
            ) : (
              <Row label={gt`Size`}>
                <span className="tabular-nums">
                  {entry.size < 1024
                    ? formatSize(entry.size)
                    : gt`${{ size: formatSize(entry.size) }} (${{ bytes: entry.size.toLocaleString(locale) }} bytes)`}
                </span>
              </Row>
            )}
            <Row label={gt`Modified`}>{formatDay(entry.mtime)}</Row>
            {isFolder ? null : (
              <Row label={gt`Source`}>
                {source?.threadId ? (
                  <button
                    type="button"
                    onClick={() => props.onOpenThread(source.threadId!)}
                    className="ml-auto flex max-w-full min-w-0 hover:underline"
                  >
                    <SourceText source={source} className="justify-end text-foreground" />
                  </button>
                ) : (
                  <SourceText source={source} className="justify-end text-foreground" />
                )}
              </Row>
            )}
            <Row label={gt`Location`}>
              {props.onReveal ? (
                <button
                  type="button"
                  onClick={props.onReveal}
                  className="text-right hover:underline"
                >
                  {where(parentPath(entry.path))}
                </button>
              ) : (
                where(parentPath(entry.path))
              )}
            </Row>
            <Row label={gt`Computer`}>
              <span className="flex items-center justify-end gap-1.5">
                <span aria-hidden className="size-1.5 rounded-full bg-success" />
                {props.computerLabel}
              </span>
            </Row>
            <Row label={gt`Tags`}>
              <span className="flex flex-wrap justify-end gap-1">
                {tags.map((tag) => (
                  <TagChip
                    key={tag}
                    name={tag}
                    onRemove={() => props.onTagsChange(tags.filter((other) => other !== tag))}
                  />
                ))}
                {addingTag ? (
                  <input
                    autoFocus
                    aria-label={gt`New tag`}
                    placeholder={gt`Tag name`}
                    onKeyDown={(event) => {
                      const value = event.currentTarget.value.trim();
                      if (event.key === "Enter" && value !== "") {
                        props.onTagsChange([...tags, value]);
                        setAddingTag(false);
                      }
                      if (event.key === "Escape") setAddingTag(false);
                    }}
                    onBlur={() => setAddingTag(false)}
                    className="h-6 w-24 rounded-full border border-border bg-transparent px-2.5 text-xs outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    aria-label={gt`Add tag`}
                    onClick={() => setAddingTag(true)}
                    className="flex size-6 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground hover:text-foreground"
                  >
                    <PlusIcon size={11} />
                  </button>
                )}
              </span>
            </Row>
          </dl>
        </section>

        {isFolder ? null : (
          <section className="flex shrink-0 flex-col gap-3 border-t border-border pt-3">
            <h3 className="text-xs text-muted-foreground">
              <T>Versions</T>
            </h3>
            <ol className="flex flex-col gap-3">
              <VersionRow
                number={versions.length + 1}
                current
                source={source}
                at={formatDay(entry.mtime)}
              />
              {versions.map((version, index) => (
                <VersionRow
                  key={version.versionId}
                  number={versions.length - index}
                  source={version.source}
                  at={formatDay(version.at)}
                  onRestore={() => restore(version)}
                />
              ))}
            </ol>
          </section>
        )}
      </div>
    </PacRightPanel>
  );
}

function PrimaryButton(props: { readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-foreground px-3 text-sm font-medium text-background hover:bg-foreground/90 [&>span]:truncate"
    >
      {props.children}
    </button>
  );
}

function Row(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 text-right">{props.children}</dd>
    </div>
  );
}

function VersionRow(props: {
  readonly number: number;
  readonly source: FileSource | undefined;
  readonly at: string;
  readonly current?: boolean;
  readonly onRestore?: () => void;
}) {
  const display = useSourceDisplay(props.source);
  const who = display?.author;
  const task = display?.kind === "agent" ? display.label : null;
  return (
    <li className="group flex items-start gap-2.5 text-xs">
      <span
        aria-hidden
        className={cn(
          "mt-1 size-2 shrink-0 rounded-full",
          props.current ? "bg-guest" : "border border-muted-foreground",
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span>
          {`v${props.number}`}
          {who ? <span className="text-muted-foreground">{` · ${who}`}</span> : null}
        </span>
        <span className="truncate text-muted-foreground">
          {task ? `${props.at} • ${task}` : props.at}
        </span>
      </span>
      {props.onRestore ? (
        <button
          type="button"
          onClick={props.onRestore}
          className="h-6 shrink-0 rounded-full border border-border px-2.5 text-xs opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-foreground/5 pointer-coarse:opacity-100"
        >
          <T>Restore</T>
        </button>
      ) : null}
    </li>
  );
}
