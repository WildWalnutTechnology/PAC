import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { FILE_COLOR_TAGS, fileTagLabel } from "./fileColorTags";
import { FileFolderIcon } from "./FileFolderIcon";
import { FileListGlyph } from "./FileThemeIcon";
import { FileFormatIcon } from "./FileFormatIcon";
/** Small pieces the 文件 page repeats: kind icons, the 来源 cell, times, tag dots, thumbnails. */
import { FILE_ROUTES, type FileEntry, type FileSource } from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import {
  ArrowUpRightIcon,
  FileArchiveIcon,
  FileAudioIcon,
  FileCodeIcon,
  FileIcon as FileBlankIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  PresentationIcon,
  SheetIcon,
  BotIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { clientId, currentPacApi } from "../cache/pacCache";
import type { PacApi } from "../api";
import { usePacApi } from "../usePacApi";
import { FileShortcutIcon } from "./AppShortcutIcon";
import { cachedThumbnail, watchThumbnail } from "./thumbnailReads";
import { ContentThumb, contentThumbKind } from "./contentThumb";
import {
  isAppShortcut,
  dayStamp,
  fileKind,
  type FileKind,
  sourceDisplay,
  tagTone,
  type TagTone,
} from "./files.logic";

const KIND_ICON: Record<Exclude<FileKind, "folder">, typeof FileBlankIcon> = {
  sheet: SheetIcon,
  doc: FileTextIcon,
  pdf: FileTextIcon,
  image: FileImageIcon,
  slides: PresentationIcon,
  code: FileCodeIcon,
  archive: FileArchiveIcon,
  audio: FileAudioIcon,
  video: FileVideoIcon,
  file: FileBlankIcon,
};

export function FileGridName({ name }: { readonly name: string }) {
  return (
    <SharedTooltipTrigger
      render={
        <span className="line-clamp-2 w-full wrap-anywhere px-1 text-sm pointer-coarse:px-0 pointer-coarse:text-balance" />
      }
      label={name}
    >
      <span data-file-grid-name="" className="rounded-sm box-decoration-clone px-1">
        {name}
      </span>
    </SharedTooltipTrigger>
  );
}

export function KindIcon(props: {
  readonly entry: Pick<FileEntry, "name" | "type"> | FileEntry;
  readonly size?: number;
  readonly className?: string;
}) {
  const kind = fileKind(props.entry);
  if ("path" in props.entry && isAppShortcut(props.entry))
    return <FileShortcutIcon entry={props.entry} size={props.size ?? 16} />;
  if (kind === "folder") {
    return (
      <FileFolderIcon
        size={props.size ?? 16}
        className={cn("text-muted-foreground", props.className)}
      />
    );
  }
  const Icon = KIND_ICON[kind];
  return (
    <FileListGlyph name={props.entry.name} size={props.size ?? 16} className={props.className}>
      <Icon
        aria-hidden
        className={cn("shrink-0 text-muted-foreground", props.className)}
        size={props.size ?? 16}
      />
    </FileListGlyph>
  );
}

/** Keep the full accessible action when only the app name fits next to the other tools. */
export function OpenInAppLabel({ title }: { readonly title: string }) {
  const gt = useGT();
  return (
    <>
      <span className="min-w-0 truncate @max-[344px]/file-actions:sr-only">
        {gt`Open in “${{ app: title }}”`}
      </span>
      <span
        aria-hidden="true"
        className="hidden min-w-0 items-center gap-1 @max-[344px]/file-actions:inline-flex"
      >
        <span className="truncate">{title}</span>
        <ArrowUpRightIcon size={16} className="shrink-0" />
      </span>
    </>
  );
}

/** Marks what an agent made. */
export function AgentMark(props: { readonly size?: number; readonly className?: string }) {
  return (
    <BotIcon aria-hidden size={props.size ?? 14} className={cn("shrink-0", props.className)} />
  );
}

/** Translate only system labels. Older ACO versions recorded the localized defaults as text. */
export function useSourceDisplay(source: FileSource | undefined) {
  const gt = useGT();
  const display = sourceDisplay(source);
  if (!display || !source) return null;
  if (display.kind === "agent") {
    const untitled = source.defaultLabel ?? (source.kind === "thread" && source.label === "会话");
    const label = untitled ? (source.kind === "thread" ? gt`Thread` : gt`Bot`) : display.label;
    return { kind: display.kind, label, author: gt`Agent` };
  }
  const you = gt({ context: "who wrote or deleted a file" })`You`;
  if (display.kind === "you") {
    const label =
      display.action === "upload"
        ? gt`Uploaded by you`
        : display.action === "edit"
          ? gt`Edited by you`
          : display.action === "restore"
            ? gt`Restored by you`
            : display.action === "import"
              ? gt`Imported by you`
              : you;
    return { kind: display.kind, label, author: display.action === "upload" ? label : you };
  }
  let label = display.label;
  if (source.kind === "browser") {
    const browser = gt`Remote browser`;
    if (label === "远程浏览器") label = browser;
    else if (label === "远程浏览器 · 你") label = browser + " · " + you;
    else if (label === "远程浏览器 · Agent") label = browser + " · " + gt`Agent`;
  }
  return { kind: display.kind, label, author: label };
}

/** The 来源 column: a session title with the sparkle, 你上传 / 你编辑, a device or the browser. */
export function SourceText(props: {
  readonly source: FileSource | undefined;
  readonly className?: string;
  readonly empty?: string;
}) {
  const display = useSourceDisplay(props.source);
  if (display === null) {
    return (
      <span className={cn("text-muted-foreground", props.className)}>{props.empty ?? "–"}</span>
    );
  }
  if (display.kind === "agent") {
    return (
      <span
        className={cn("flex min-w-0 items-center gap-1.5 text-muted-foreground", props.className)}
      >
        <AgentMark className="text-muted-foreground" />
        <span className="truncate">{display.label}</span>
      </span>
    );
  }
  return (
    <span className={cn("truncate text-muted-foreground", props.className)}>{display.label}</span>
  );
}

/** 今天 14:31 · 昨天 18:20 · 9月16日. */
export function useDayStampFormatter(now: number, brief = false) {
  const gt = useGT();
  const locale = useLocale();
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const date = new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" });
  const dateWithYear = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return (iso: string) => {
    const stamp = dayStamp(iso, now);
    if (stamp.day === "today")
      return brief ? time.format(stamp.at) : gt`Today ${{ time: time.format(stamp.at) }}`;
    if (stamp.day === "yesterday")
      return brief ? gt`Yesterday` : gt`Yesterday ${{ time: time.format(stamp.at) }}`;
    return (stamp.day === "date" && stamp.withYear ? dateWithYear : date).format(stamp.at);
  };
}

const TONE_DOT: Record<TagTone, string> = {
  neutral: "bg-muted-foreground",
  amber: "bg-warning",
  emerald: "bg-success",
  red: "bg-destructive",
  blue: "bg-info",
  violet: "bg-guest",
};

const COLOR_DOTS: Record<(typeof FILE_COLOR_TAGS)[number], string> = {
  Red: "bg-red-500",
  Orange: "bg-orange-500",
  Yellow: "bg-yellow-400",
  Blue: "bg-blue-500",
  Purple: "bg-purple-500",
  Green: "bg-green-500",
  Gray: "bg-zinc-500",
};

function dotClass(name: string) {
  const color = FILE_COLOR_TAGS.find((tag) => tag === name);
  return color ? COLOR_DOTS[color] : TONE_DOT[tagTone(name)];
}

export function FileTagDot({ name }: { name: string }) {
  return <span aria-hidden className={cn("size-3 shrink-0 rounded-full", dotClass(name))} />;
}

export function TagChip(props: {
  readonly name: string;
  readonly active?: boolean;
  readonly onClick?: () => void;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  const body = (
    <>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClass(props.name))} />
      <span className="truncate">{fileTagLabel(props.name, gt)}</span>
    </>
  );
  const chip = cn(
    "inline-flex h-6 max-w-40 items-center gap-1 rounded-full border px-2 text-xs",
    props.active
      ? "border-foreground/40 bg-foreground/10 text-foreground"
      : "border-border text-muted-foreground",
  );
  if (props.onClick) {
    return (
      <button type="button" className={cn(chip, "hover:text-foreground")} onClick={props.onClick}>
        {body}
      </button>
    );
  }
  return (
    <span className={chip}>
      {body}
      {props.onRemove ? (
        <button
          type="button"
          aria-label={gt`Remove tag ${{ name: fileTagLabel(props.name, gt) }}`}
          className="-mr-1 text-muted-foreground hover:text-foreground"
          onClick={props.onRemove}
        >
          ×
        </button>
      ) : null}
    </span>
  );
}

interface BlobRead {
  /** Null while loading, and when the read failed. */
  readonly url: string | null;
  readonly error: string | null;
  readonly retry: () => void;
}

/**
 * An object URL for a `/pac/...` route read with the computer's credential (an `<img>` cannot
 * send it). `cache` keeps small reads (thumbnails) for the App's run.
 */
export function useBlob(path: string | null, options: { readonly cache?: boolean } = {}): BlobRead {
  return useBlobForApi(usePacApi(), path, options.cache === true);
}

function useBlobForApi(api: PacApi | null, path: string | null, cache: boolean): BlobRead {
  const key = api === null || path === null ? null : `${clientId(api)}|image|${path}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly attempt: number;
    readonly url: string | null;
    readonly error: string | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads bytes from the computer's PAC runtime, an external system
  useEffect(() => {
    if (api === null || path === null || key === null) return;
    if (cache) {
      return watchThumbnail(
        api,
        path,
        (signal) => api.download(path, { signal }),
        (url, error) => setLoaded({ key, attempt, url, error }),
      );
    }
    const controller = new AbortController();
    let url: string | null = null;
    api.download(path, { signal: controller.signal }).then(
      (blob) => {
        if (controller.signal.aborted || currentPacApi(api) !== api) return;
        url = URL.createObjectURL(blob);
        setLoaded({ key, attempt, url, error: null });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded({
          key,
          attempt,
          url: null,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return () => {
      controller.abort();
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [api, path, key, cache, attempt]);
  // An answer belongs to the try that asked for it: 重试 drops the error at once.
  const own = loaded !== null && loaded.key === key && loaded.attempt === attempt ? loaded : null;
  const saved = cache && api && path ? (cachedThumbnail(api, path) ?? null) : null;
  return {
    url: own?.url ?? saved,
    error: own?.error ?? null,
    retry: () => setAttempt((value) => value + 1),
  };
}

/** `version` (the file's mtime) makes a changed file a new thumbnail. */
export const thumbPath = (path: string, size: number, version?: string) =>
  `${FILE_ROUTES.thumb}?path=${encodeURIComponent(path)}&size=${size}${version ? `&v=${encodeURIComponent(version)}` : ""}`;

/** 表格, 文档, PDF, 图片…: the file's kind in words. */
export function useKindLabel() {
  const gt = useGT();
  return (entry: Pick<FileEntry, "name" | "type">): string => {
    switch (fileKind(entry)) {
      case "folder":
        return gt({ context: "file kind" })`Folder`;
      case "sheet":
        return gt({ context: "file kind" })`Spreadsheet`;
      case "doc":
        return gt({ context: "file kind" })`Document`;
      case "pdf":
        return "PDF";
      case "image":
        return gt({ context: "file kind" })`Image`;
      case "slides":
        return gt({ context: "file kind" })`Presentation`;
      case "code":
        return gt({ context: "file kind" })`Code`;
      case "archive":
        return gt({ context: "file kind" })`Archive`;
      case "audio":
        return gt({ context: "file kind" })`Audio`;
      case "video":
        return gt({ context: "file kind" })`Video`;
      default:
        return gt({ context: "file kind" })`File`;
    }
  };
}

function ImageThumbnail(props: {
  readonly api: PacApi | null;
  readonly path: string;
  readonly fallback: ReactNode;
}) {
  const { url } = useBlobForApi(props.api, props.path, true);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!url || url === failedUrl) return props.fallback;
  return (
    <img
      alt=""
      src={url}
      className="size-full object-contain"
      draggable={false}
      onError={() => setFailedUrl(url)}
    />
  );
}

/** Share the listing's connection instead of subscribing to every computer for each tile. */
export function FilePreviewArt(props: {
  readonly api: PacApi | null;
  readonly entry: FileEntry;
  readonly size: number;
  readonly variant?: "grid";
  readonly iconSize?: number;
  readonly fallback?: ReactNode;
}) {
  const kind = fileKind(props.entry);
  if (isAppShortcut(props.entry))
    return <FileShortcutIcon entry={props.entry} size={props.iconSize ?? 64} />;
  if (kind === "folder") {
    return <FileFolderIcon size={61} className="text-muted-foreground" />;
  }
  const grid = props.variant === "grid";
  // Align the visible paper bounds with the folder artwork in the same grid slot.
  const fallback = props.fallback ?? (
    <FileFormatIcon
      entry={props.entry}
      size={props.iconSize ?? (grid ? 77 : 100)}
      className={grid ? "translate-y-1.25" : undefined}
    />
  );
  if (kind === "image") {
    return (
      <ImageThumbnail
        api={props.api}
        path={thumbPath(props.entry.path, props.size, props.entry.mtime)}
        fallback={fallback}
      />
    );
  }
  const content = contentThumbKind(props.entry);
  if (content !== null) {
    return (
      <ContentThumb
        api={props.api}
        entry={props.entry}
        kind={content}
        width={Math.round(props.size * 1.5)}
        fallback={fallback}
      />
    );
  }
  return fallback;
}
