/**
 * Real first-page thumbnails drawn in the App: a PDF's first page, the opening of a Markdown or
 * text file. The runtime only makes image thumbnails, and a drawn stand-in tells nothing apart.
 */
import type { FileEntry } from "@t3tools/pac-contracts";
import { type ReactNode, type RefObject, useRef, useSyncExternalStore } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { cn } from "~/lib/utils";

import { currentPacApi } from "../cache/pacCache";
import type { PacApi } from "../api";
import { contentPath } from "./fileActions";
import { splitFrontMatter } from "./filePreview.logic";
import { fileKind } from "./files.logic";
import { cachedThumbnail, watchThumbnail } from "./thumbnailReads";
import "./filePreview.css";

/** Larger files keep the drawn stand-in: a thumbnail is not worth reading them whole. */
const PDF_THUMB_LIMIT = 20 * 1024 * 1024;
const TEXT_THUMB_LIMIT = 512 * 1024;
/** Enough of the text to fill a card. */
const TEXT_THUMB_CHARS = 2400;
// At most three UTF-8 bytes per UTF-16 code unit plus an optional byte order mark.
const TEXT_THUMB_BYTES = TEXT_THUMB_CHARS * 3 + 3;

export type ContentThumbKind = "pdf" | "markdown" | "text";

export function contentThumbKind(entry: FileEntry): ContentThumbKind | null {
  if (entry.type === "dir") return null;
  const kind = fileKind(entry);
  if (kind === "pdf") return entry.size > 0 && entry.size <= PDF_THUMB_LIMIT ? "pdf" : null;
  if (entry.size === 0 || entry.size > TEXT_THUMB_LIMIT) return null;
  if (/\.(md|markdown|mdx)$/i.test(entry.name)) return "markdown";
  if (kind === "code" || /\.(txt|log|csv|tsv)$/i.test(entry.name)) return "text";
  return null;
}

/** One read at a time per kind of work, so a folder of PDFs does not stall the page. */
function limiter(max: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <A,>(task: () => Promise<A>): Promise<A> => {
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await task();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}
const pdfQueue = limiter(2);
const textQueue = limiter(4);

async function renderPdfFirstPage(api: PacApi, path: string, width: number, signal: AbortSignal) {
  const blob = await api.download(contentPath(path), { signal });
  signal.throwIfAborted();
  const { openPdf } = await import("~/components/files/pdfDocument");
  const bytes = await blob.arrayBuffer();
  signal.throwIfAborted();
  const task = openPdf(bytes);
  try {
    const document_ = await task.promise;
    signal.throwIfAborted();
    const page = await document_.getPage(1);
    signal.throwIfAborted();
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    // Cards show a top-aligned crop. A long page must not allocate a canvas
    // as tall as the original document just to draw its opening.
    canvas.height = Math.min(Math.ceil(viewport.height), width * 2);
    const render = page.render({ canvas, viewport, background: "white" });
    const cancel = () => render.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await render.promise;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (png === null) throw new Error("The page could not be drawn.");
    return png;
  } finally {
    void task.destroy();
  }
}

async function readTextStart(api: PacApi, path: string, signal: AbortSignal): Promise<string> {
  const response = await api.request("GET", contentPath(path), {
    headers: { Range: `bytes=0-${TEXT_THUMB_BYTES - 1}` },
    signal,
  });
  signal.throwIfAborted();
  const text = await response.text();
  return text.slice(0, TEXT_THUMB_CHARS);
}

// A tile can leave the screen while earlier thumbnails are still reading. Only
// start queued work if someone on this connection still needs the result.
function watchThumb(
  api: PacApi,
  key: string,
  path: string,
  kind: ContentThumbKind,
  width: number,
  notify: () => void,
) {
  const queue = kind === "pdf" ? pdfQueue : textQueue;
  return watchThumbnail(
    api,
    key,
    (signal) =>
      queue(async () => {
        if (signal.aborted || currentPacApi(api) !== api) return null;
        return kind === "pdf"
          ? renderPdfFirstPage(api, path, width, signal)
          : readTextStart(api, path, signal);
      }).catch(() => null),
    notify,
  );
}

/** Paint a saved first page immediately. Observe only misses, without rendering
 * the entire grid again just because its tiles entered the viewport. */
function useContentThumb(
  ref: RefObject<HTMLDivElement | null>,
  api: PacApi | null,
  entry: FileEntry,
  kind: ContentThumbKind,
  width: number,
) {
  const path = entry.path;
  const key = JSON.stringify([kind, width, path, entry.mtime]);
  return useSyncExternalStore(
    (notify) => {
      if (!api) return () => {};
      const start = () => watchThumb(api, key, path, kind, width, notify);
      const tile = ref.current;
      if (
        cachedThumbnail(api, key) !== undefined ||
        !tile ||
        typeof IntersectionObserver === "undefined"
      )
        return start();
      let active = true;
      let stop: (() => void) | undefined;
      const observer = new IntersectionObserver(
        (records) => {
          if (!active || !records.some((record) => record.isIntersecting)) return;
          observer.disconnect();
          stop = start();
        },
        { rootMargin: "200px" },
      );
      observer.observe(tile);
      return () => {
        active = false;
        observer.disconnect();
        stop?.();
      };
    },
    () => (api === null ? undefined : cachedThumbnail(api, key)),
    () => undefined,
  );
}

/**
 * The file's own first page, or `fallback` while it loads and when it cannot be drawn.
 * `width` is the bitmap width for PDFs.
 */
export function ContentThumb(props: {
  readonly api: PacApi | null;
  readonly entry: FileEntry;
  readonly kind: ContentThumbKind;
  readonly width: number;
  readonly fallback: ReactNode;
  /** Shown when the file cannot be drawn; `fallback` when not given. */
  readonly failure?: ReactNode;
  readonly className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const value = useContentThumb(ref, props.api, props.entry, props.kind, props.width);
  let body = value === null ? (props.failure ?? props.fallback) : props.fallback;
  if (typeof value === "string") {
    if (props.kind === "pdf") {
      body = (
        <img
          alt=""
          src={value}
          draggable={false}
          className="size-full bg-white object-cover object-top"
        />
      );
    } else if (value.trim() !== "") {
      body = <TextPage text={value} markdown={props.kind === "markdown"} />;
    }
  }
  return (
    <div ref={ref} className={cn("flex size-full items-center justify-center", props.className)}>
      {body}
    </div>
  );
}

/** The opening of a document as a small page: rendered Markdown, or the text in mono. */
function TextPage(props: { readonly text: string; readonly markdown: boolean }) {
  const body = props.markdown ? splitFrontMatter(props.text).body : props.text;
  return (
    <div
      aria-hidden
      className="pointer-events-none relative size-full self-stretch overflow-hidden bg-background"
    >
      {props.markdown ? (
        <div data-pac-doc="thumb" className="px-3.5 pt-3">
          <ChatMarkdown text={body} cwd={undefined} parseRawHtml={false} />
        </div>
      ) : (
        <pre className="px-3 pt-2.5 font-mono text-4xs leading-normal whitespace-pre text-muted-foreground">
          {body}
        </pre>
      )}
      <span className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-background to-transparent" />
    </div>
  );
}
