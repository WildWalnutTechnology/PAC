import { appUsage } from "../analytics";
import { pacApiScope } from "../cache/pacCache";
import { useFileOpenWith } from "./useFileOpenWith";
/**
 * The file viewer: one file large, with the listing's other files a key away. Opens on a double
 * click, Enter or Space; ← → walk the listing; Space or Esc closes it.
 */
import type { FileEntry } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  EllipsisIcon,
  FileTextIcon,
  FilmIcon,
  ImageIcon,
  InfoIcon,
  LayoutGridIcon,
  MonitorIcon,
  MusicIcon,
  ShareIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { cn } from "~/lib/utils";

import { PacLoaderBlock } from "../cache/PacLoading";
import { usePacCompact } from "../shell/pacPhone";
import { usePacApi } from "../usePacApi";
import { FilePreview, previewTooBig } from "./FilePreview";
import { formatSize } from "./files.logic";
import {
  FilePreviewArt,
  KindIcon,
  OpenInAppLabel,
  useDayStampFormatter,
  useKindLabel,
} from "./parts";

const iconButton =
  "flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-35 disabled:hover:bg-transparent";

/** The built-in viewers a file of an unknown kind can be tried in. */
const TRY_AS = ["text", "image", "audio", "video"] as const;
type TryAs = (typeof TRY_AS)[number];

/** One way to open the file, in the list shown when it has no preview. */
function OpenChoice(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={props.onClick}
        className="flex h-11 w-full items-center gap-3 px-3.5 text-left text-sm hover:bg-foreground/5"
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          {props.icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
        <ChevronRightIcon size={14} className="shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

function focusPreview(node: HTMLDivElement | null) {
  node?.focus();
}

export function FileViewer(props: {
  readonly embedded?: boolean;
  readonly entry: FileEntry;
  /** The listing's files in the order shown, for ← →. */
  readonly siblings: ReadonlyArray<FileEntry>;
  readonly hasDesktop: boolean;
  readonly now: number;
  readonly onNavigate: (entry: FileEntry) => void;
  readonly onClose: () => void;
  readonly onDownload: (entry: FileEntry) => void;
  readonly onShareOnDevice?: ((entry: FileEntry) => void) | undefined;
  readonly onShareLink?: ((entry: FileEntry) => void) | undefined;
  readonly onDetails?: (() => void) | undefined;
  readonly onOpenWith: (entry: FileEntry, appId: string) => void;
  /** Opens the file inside the Agent 电脑; null where there is none to open it in. */
  readonly onOpenOnComputer: ((entry: FileEntry) => void) | null;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const bodyRef = useRef<HTMLDivElement>(null);
  const api = usePacApi();
  const opened = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one preview per viewer, not one per sibling, render, or thumbnail.
  useEffect(() => {
    if (!opened.current) appUsage(pacApiScope(api)).action("file_preview_opened");
    opened.current = true;
  }, [api]);
  const { entry } = props;
  const openWith = useFileOpenWith(entry, props.hasDesktop);
  const kindLabel = useKindLabel();
  const formatDay = useDayStampFormatter(props.now);
  const [sourceOf, setSourceOf] = useState<string | null>(null);
  // The viewer the user picked for a file Pac has no preview for, until they move on.
  const [triedAs, setTriedAs] = useState<{ path: string; kind: TryAs } | null>(null);
  const chosen = triedAs?.path === entry.path ? triedAs.kind : null;
  const kind = chosen ?? openWith?.preview ?? null;
  const tooBig = previewTooBig(entry, kind);
  const apps = props.hasDesktop
    ? (openWith?.apps.filter((candidate) => candidate.installed) ?? [])
    : [];
  const app = apps[0];
  const onComputer =
    props.hasDesktop && openWith?.computer === true ? props.onOpenOnComputer : null;
  const tryAsLabel: Record<TryAs, string> = {
    text: gt`View as text`,
    image: gt`View as an image`,
    audio: gt`Play as audio`,
    video: gt`Play as video`,
  };
  const tryAsIcon: Record<TryAs, ReactNode> = {
    text: <FileTextIcon size={16} />,
    image: <ImageIcon size={16} />,
    audio: <MusicIcon size={16} />,
    video: <FilmIcon size={16} />,
  };
  const index = props.siblings.findIndex((other) => other.path === entry.path);
  const previous = index > 0 ? props.siblings[index - 1] : undefined;
  const next = index >= 0 ? props.siblings[index + 1] : undefined;
  const showSource = sourceOf === entry.path;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // Media and fields use these keys themselves.
    if (/^(INPUT|TEXTAREA|VIDEO|AUDIO|SELECT)$/.test(target.tagName)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowLeft" && previous) {
      event.preventDefault();
      props.onNavigate(previous);
    } else if (event.key === "ArrowRight" && next) {
      event.preventDefault();
      props.onNavigate(next);
    } else if (event.key === " " && target.tagName !== "BUTTON") {
      event.preventDefault();
      props.onClose();
    }
  };

  let body: ReactNode;
  if (!openWith) {
    body = (
      <div className="flex size-full items-center justify-center bg-pac-base">
        <PacLoaderBlock />
      </div>
    );
  } else if (kind === null || tooBig) {
    body = (
      <div
        data-pac-file-open-choices=""
        className="flex size-full flex-col items-center justify-center gap-4 p-8 text-center"
      >
        <div className="flex h-36 w-48 items-center justify-center overflow-hidden rounded-xl border border-border bg-card">
          <FilePreviewArt api={api} entry={entry} size={256} />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">{entry.name}</p>
          <p className="text-xs text-muted-foreground">
            {`${kindLabel(entry)} • ${formatSize(entry.size)}`}
          </p>
        </div>
        <p className="max-w-sm text-sm text-muted-foreground">
          {tooBig ? (
            <T>This file is too large to preview here. Choose another way to open it.</T>
          ) : (
            <T>Pac has no built-in preview for this kind of file. Choose how to open it.</T>
          )}
        </p>
        <ul
          aria-label={gt`Ways to open this file`}
          className="w-full max-w-sm divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
        >
          {apps.map((candidate) => (
            <OpenChoice
              key={candidate.appId}
              icon={<LayoutGridIcon size={16} />}
              label={gt`Open in “${{ app: candidate.title }}”`}
              onClick={() => props.onOpenWith(entry, candidate.appId)}
            />
          ))}
          {onComputer ? (
            <OpenChoice
              icon={<MonitorIcon size={16} />}
              label={gt`Open on the Agent computer`}
              onClick={() => onComputer(entry)}
            />
          ) : null}
          {/* Only a file of a kind Pac does not know is worth trying in another viewer. */}
          {openWith.preview === null
            ? TRY_AS.filter((candidate) => !previewTooBig(entry, candidate)).map((candidate) => (
                <OpenChoice
                  key={candidate}
                  icon={tryAsIcon[candidate]}
                  label={tryAsLabel[candidate]}
                  onClick={() => setTriedAs({ path: entry.path, kind: candidate })}
                />
              ))
            : null}
          <OpenChoice
            icon={<DownloadIcon size={16} />}
            label={gt`Download to this device`}
            onClick={() => props.onDownload(entry)}
          />
        </ul>
      </div>
    );
  } else {
    body = (
      <FilePreview
        key={`${entry.path}:${entry.mtime}:${kind}`}
        entry={entry}
        kind={kind}
        variant="viewer"
        source={showSource}
      />
    );
  }

  const Title = props.embedded ? "h2" : DialogPrimitive.Title;
  const Description = props.embedded ? "p" : DialogPrimitive.Description;
  const contents = phone ? (
    <>
      <header data-pac-files-inspector="">
        <button
          type="button"
          data-pac-phone-circle=""
          aria-label={gt`Close preview`}
          onClick={props.onClose}
        >
          <XIcon size={22} />
        </button>
        <div className="flex min-w-0 flex-1 flex-col text-center">
          <Title className="truncate">{entry.name}</Title>
          <Description className="truncate text-xs text-muted-foreground">
            {formatSize(entry.size)} · {formatDay(entry.mtime)}
          </Description>
        </div>
        <Menu>
          <MenuTrigger
            render={<button type="button" data-pac-phone-circle="" aria-label={gt`More actions`} />}
          >
            <EllipsisIcon size={23} />
          </MenuTrigger>
          <MenuPopup align="end" data-pac-files-menu="">
            {kind === "markdown" && !tooBig && (
              <MenuItem onClick={() => setSourceOf(showSource ? null : entry.path)}>
                {showSource
                  ? gt({ context: "show a Markdown file rendered" })`Reading`
                  : gt({ context: "show a Markdown file as its raw text" })`Source`}
                <FileTextIcon />
              </MenuItem>
            )}
            {chosen && <MenuItem onClick={() => setTriedAs(null)}>{gt`Open another way`}</MenuItem>}
            {props.onShareLink && (
              <MenuItem onClick={() => props.onShareLink?.(entry)}>
                {gt`Share…`}
                <ShareIcon />
              </MenuItem>
            )}
            {apps.map((candidate) => (
              <MenuItem
                key={candidate.appId}
                onClick={() => props.onOpenWith(entry, candidate.appId)}
              >
                {gt`Open in “${{ app: candidate.title }}”`}
                <LayoutGridIcon />
              </MenuItem>
            ))}
            {onComputer && (
              <MenuItem onClick={() => onComputer(entry)}>
                {gt`Open on the Agent computer`}
                <MonitorIcon />
              </MenuItem>
            )}
            {previous && (
              <MenuItem onClick={() => props.onNavigate(previous)}>
                {gt`Previous file`}
                <ChevronLeftIcon />
              </MenuItem>
            )}
            {next && (
              <MenuItem onClick={() => props.onNavigate(next)}>
                {gt`Next file`}
                <ChevronRightIcon />
              </MenuItem>
            )}
            <MenuItem onClick={() => props.onDownload(entry)}>
              {window.__pacExportFile ? gt`Save to Files` : gt`Download`}
              <DownloadIcon />
            </MenuItem>
          </MenuPopup>
        </Menu>
      </header>
      <div
        ref={bodyRef}
        data-pac-files-reading=""
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        {body}
      </div>
      <div
        data-pac-phone-capsule=""
        data-pac-files-actions=""
        role="group"
        aria-label={gt`Actions`}
      >
        {(props.onShareOnDevice || props.onShareLink) && (
          <button
            type="button"
            aria-label={props.onShareOnDevice ? gt`Share using iOS…` : gt`Share…`}
            onClick={() => (props.onShareOnDevice ?? props.onShareLink)?.(entry)}
          >
            <ShareIcon size={23} />
          </button>
        )}
        <button
          type="button"
          aria-label={window.__pacExportFile ? gt`Save to Files` : gt`Download`}
          onClick={() => props.onDownload(entry)}
        >
          <DownloadIcon size={23} />
        </button>
        {app && (
          <button
            type="button"
            aria-label={gt`Open in “${{ app: app.title }}”`}
            onClick={() => props.onOpenWith(entry, app.appId)}
          >
            <LayoutGridIcon size={23} />
          </button>
        )}
        {props.onDetails && (
          <button type="button" aria-label={gt`Show details`} onClick={props.onDetails}>
            <InfoIcon size={23} />
          </button>
        )}
      </div>
    </>
  ) : (
    <>
      {" "}
      <header
        data-pac-preview-heading=""
        className="@container/file-actions flex h-14 shrink-0 items-center gap-2 border-b border-border px-4"
      >
        <KindIcon entry={entry} size={18} />
        <div className="flex min-w-0 flex-1 flex-col">
          {/* The viewer's bar is a toolbar, not a dialog heading: its own small type. */}
          <Title className="truncate text-sm leading-tight font-medium">{entry.name}</Title>
          <Description className="truncate text-xs text-muted-foreground tabular-nums">
            {`${kindLabel(entry)} • ${formatSize(entry.size)} • ${formatDay(entry.mtime)}`}
          </Description>
        </div>
        <div data-pac-preview-tools="" className="contents">
          {kind === "markdown" && !tooBig ? (
            <div
              role="group"
              aria-label={gt`How the document is shown`}
              className="flex h-8 shrink-0 items-center rounded-lg border border-border p-0.5 text-xs"
            >
              {([false, true] as const).map((source) => (
                <button
                  key={String(source)}
                  type="button"
                  aria-pressed={showSource === source}
                  onClick={() => setSourceOf(source ? entry.path : null)}
                  className={cn(
                    "flex h-full items-center rounded-md px-2.5",
                    showSource === source
                      ? "bg-foreground/10 text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {source
                    ? gt({ context: "show a Markdown file as its raw text" })`Source`
                    : gt({ context: "show a Markdown file rendered" })`Reading`}
                </button>
              ))}
            </div>
          ) : null}
          {props.siblings.length > 1 && index >= 0 ? (
            <div className="flex shrink-0 items-center">
              <button
                type="button"
                aria-label={gt`Previous file`}
                disabled={!previous}
                onClick={() => previous && props.onNavigate(previous)}
                className={iconButton}
              >
                <ChevronLeftIcon size={16} />
              </button>
              <span className="min-w-12 text-center text-xs text-muted-foreground tabular-nums">
                {`${index + 1} / ${props.siblings.length}`}
              </span>
              <button
                type="button"
                aria-label={gt`Next file`}
                disabled={!next}
                onClick={() => next && props.onNavigate(next)}
                className={iconButton}
              >
                <ChevronRightIcon size={16} />
              </button>
            </div>
          ) : null}
          {chosen ? (
            <button
              type="button"
              onClick={() => setTriedAs(null)}
              className="inline-flex h-8 shrink-0 items-center rounded-full border border-border px-3 text-sm hover:bg-foreground/5"
            >
              {gt`Open another way`}
            </button>
          ) : null}
          {app ? (
            <button
              type="button"
              onClick={() => props.onOpenWith(entry, app.appId)}
              className="inline-flex h-8 max-w-full shrink-0 items-center gap-1.5 rounded-full bg-foreground px-3 text-sm font-medium text-background hover:bg-foreground/90"
            >
              <OpenInAppLabel title={app.title} />
            </button>
          ) : null}
          {props.onShareOnDevice && (
            <button
              type="button"
              className={iconButton}
              aria-label={gt`Share using iOS…`}
              onClick={() => props.onShareOnDevice?.(entry)}
            >
              <ShareIcon size={18} />
            </button>
          )}
          <button
            type="button"
            aria-label={window.__pacExportFile ? gt`Save to Files` : gt`Download`}
            onClick={() => props.onDownload(entry)}
            className={iconButton}
          >
            <DownloadIcon size={16} />
          </button>
        </div>
        <button
          type="button"
          aria-label={gt`Close preview`}
          onClick={props.onClose}
          className={iconButton}
        >
          <XIcon size={16} />
        </button>
      </header>
      <div ref={bodyRef} tabIndex={-1} className="min-h-0 flex-1 overflow-auto outline-none">
        {body}
      </div>
    </>
  );
  if (props.embedded)
    return (
      <div
        role="region"
        aria-label={entry.name}
        tabIndex={-1}
        ref={focusPreview}
        className="absolute inset-0 z-10 flex min-w-0 flex-col overflow-hidden bg-background"
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onClose();
          else onKeyDown(event);
        }}
      >
        {contents}
      </div>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        showCloseButton={false}
        initialFocus={bodyRef}
        onKeyDown={onKeyDown}
        data-pac-preview-sheet={phone ? undefined : ""}
        data-pac-files-viewer={phone ? "" : undefined}
        variant={phone ? "fullscreen" : "default"}
        className={
          phone
            ? "overflow-hidden"
            : "h-[calc(100dvh-3rem)] overflow-hidden sm:max-w-[min(78rem,calc(100vw-3rem))]"
        }
      >
        {contents}
      </DialogPopup>
    </Dialog>
  );
}
