/** The built-in preview itself, shared by the viewer (large) and the detail panel (inline). */
import type { FileEntry, FileOpenWith } from "@t3tools/pac-contracts";
import { parseDelimitedPreview } from "@t3tools/shared/delimitedPreview";
import { T, useGT } from "gt-react";
import { RotateCcwIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { cn } from "~/lib/utils";

import { PreviewRevision, usePreviewPainted } from "../preview/PreviewRevision";
import { PreviewLoading } from "../preview/PreviewLoading";

import { PacLoaderBlock } from "../cache/PacLoading";
import { PacSkeleton } from "../PacSkeletons";
import { usePacApi, usePacComputer } from "../usePacApi";
import { contentPath } from "./fileActions";
import {
  fenced,
  fenceLanguage,
  HIGHLIGHT_LIMIT_CHARS,
  prettyJson,
  splitFrontMatter,
} from "./filePreview.logic";
import { thumbPath, useBlob } from "./parts";
import "./filePreview.css";

// pdf.js renders the pages itself: a browser's built-in PDF plugin is off in the desktop App.
const PdfViewer = lazy(() => import("~/components/files/PdfViewer"));

const PREVIEW_LIMIT_BYTES = 30 * 1024 * 1024;
const TEXT_LIMIT_BYTES = 2 * 1024 * 1024;

type Variant = "viewer" | "panel";

export const previewTooBig = (entry: FileEntry, kind: FileOpenWith["preview"]) =>
  entry.size >
  (kind === "markdown" || kind === "text" || kind === "code"
    ? TEXT_LIMIT_BYTES
    : PREVIEW_LIMIT_BYTES);

/**
 * Renders the file; callers check `kind !== null` and `!previewTooBig` first. `source` shows a
 * Markdown file as the text it is.
 */
export function FilePreview(props: {
  readonly entry: FileEntry;
  readonly kind: FileOpenWith["preview"];
  readonly variant: Variant;
  readonly source?: boolean;
}) {
  const { computer } = usePacComputer();
  if (props.kind === null) return null;
  if (props.kind === "markdown" || props.kind === "text" || props.kind === "code") {
    return (
      <TextPreview
        entry={props.entry}
        kind={props.kind}
        variant={props.variant}
        source={props.source === true}
      />
    );
  }
  const media = (
    <MediaPreview
      key={props.entry.path}
      entry={props.entry}
      kind={props.kind}
      variant={props.variant}
    />
  );
  return props.kind === "pdf" || props.kind === "image" ? (
    <PreviewRevision
      key={JSON.stringify([computer?.environmentId, props.entry.path])}
      revision={props.entry.mtime}
    >
      {media}
    </PreviewRevision>
  ) : (
    media
  );
}

/** What went wrong and a way to ask again, in place of the content. */
function PreviewError(props: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
      <p className="max-w-sm">
        <T>This file could not be loaded.</T>
      </p>
      <p className="max-w-sm text-xs">{props.message}</p>
      <button
        type="button"
        data-phone-files-retry={(undefined)}
        onClick={props.onRetry}
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-xs text-foreground hover:bg-foreground/5"
      >
        <RotateCcwIcon size={12} />
        <T>Try again</T>
      </button>
    </div>
  );
}

function MediaPreview(props: {
  readonly entry: FileEntry;
  readonly kind: "image" | "pdf" | "audio" | "video";
  readonly variant: Variant;
}) {
  const gt = useGT();
  const panel = props.variant === "panel";
  const full = useBlob(
    `${contentPath(props.entry.path)}&inline=1&v=${encodeURIComponent(props.entry.mtime)}`,
  );
  const [painted, setPainted] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  // The small picture the listing already has stands in while the whole one arrives.
  usePreviewPainted(
    !!full.error || (!!full.url && (painted === full.url || failedSrc === full.url)),
  );
  const thumb = useBlob(
    props.kind === "image" && (!full.url || painted !== full.url)
      ? thumbPath(props.entry.path, panel ? 512 : 256, props.entry.mtime)
      : null,
    { cache: true },
  );
  const [actualSize, setActualSize] = useState(false);
  if (full.error !== null) return <PreviewError message={full.error} onRetry={full.retry} />;
  if (full.url === null && props.kind !== "image") {
    return (
      <div className="flex size-full items-center justify-center bg-pac-base">
        <PacLoaderBlock page />
      </div>
    );
  }
  if (props.kind === "image") {
    if (full.url && full.url === failedSrc)
      return <PreviewError message={gt`Unable to load image.`} onRetry={full.retry} />;
    const image = full.url && (
      <img
        alt={props.entry.name}
        src={full.url}
        draggable={false}
        onLoad={(event) => {
          const image = event.currentTarget;
          void image.decode().then(
            () => {
              if (image.isConnected) setPainted(full.url);
            },
            () => {
              if (image.isConnected) setFailedSrc(full.url);
            },
          );
        }}
        onError={() => setFailedSrc(full.url)}
        className={cn(
          "block",
          panel
            ? "size-full object-contain"
            : actualSize
              ? "max-w-none"
              : "max-h-[calc(100dvh-10rem)] max-w-full object-contain",
        )}
      />
    );
    return (
      <div
        className={cn(
          "relative flex size-full scrollbar-gutter-both",
          !panel && "overflow-auto bg-foreground/3 p-4",
        )}
      >
        {panel ? (
          image
        ) : (
          <button
            type="button"
            aria-label={actualSize ? gt`Fit to window` : gt`Show at actual size`}
            aria-pressed={actualSize}
            onClick={() => setActualSize((value) => !value)}
            className={cn(
              "m-auto block",
              actualSize ? "shrink-0 cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in",
            )}
          >
            {image}
          </button>
        )}
        {(!full.url || painted !== full.url) && (
          <>
            <PreviewLoading retry={full.retry} />
            {thumb.url && (
              <img
                aria-hidden
                alt=""
                src={thumb.url}
                className="pointer-events-none absolute inset-0 z-10 size-full object-contain backdrop-blur-sm"
              />
            )}
          </>
        )}
      </div>
    );
  }
  if (full.url === null) return null;
  if (props.kind === "pdf")
    return (
      <Suspense
        fallback={
          <div className="flex size-full items-center justify-center bg-pac-base">
            <PacLoaderBlock page />
          </div>
        }
      >
        <div className="flex size-full min-h-0 flex-col">
          <PdfViewer
            src={full.url}
            title={props.entry.name}
            positionKey={`pac-file:${props.entry.path}:${props.entry.mtime}`}
          />
        </div>
      </Suspense>
    );
  if (props.kind === "audio")
    return (
      <div className={cn("flex size-full items-center justify-center", panel ? "px-3" : "px-10")}>
        <audio controls src={full.url} className="w-full max-w-xl" />
      </div>
    );
  return (
    <div className="flex size-full items-center justify-center bg-black">
      <video controls src={full.url} className="max-h-full max-w-full" />
    </div>
  );
}

type TextRead = { readonly path: string; readonly attempt: number } & (
  | { readonly text: string }
  | { readonly error: string }
);

/** Lines of a page, while its text is on the way. */
function TextSkeleton(props: { readonly panel: boolean }) {
  const gt = useGT();

  const widths = ["38%", "92%", "86%", "95%", "71%", "0", "89%", "94%", "62%", "83%", "47%"];
  return (
    <div
      role="status"
      aria-label={gt`Loading`}
      data-pac-skeleton-group=""
      className={cn(
        "mx-auto flex w-full flex-col text-foreground",
        props.panel ? "gap-2 p-3" : "max-w-[760px] gap-3.5 px-10 py-10",
      )}
    >
      {widths.slice(0, props.panel ? 6 : widths.length).map((width, index) =>
        width === "0" ? (
          // oxlint-disable-next-line react/no-array-index-key -- a fixed outline
          <span key={index} className="h-2" />
        ) : (
          <PacSkeleton
            // oxlint-disable-next-line react/no-array-index-key -- a fixed outline
            key={index}
            index={index}
            className={
              index === 0 ? (props.panel ? "h-4" : "h-7") : props.panel ? "h-2.5" : "h-3.5"
            }
            style={{ width }}
          />
        ),
      )}
    </div>
  );
}

function TextPreview(props: {
  readonly entry: FileEntry;
  readonly kind: "markdown" | "text" | "code";
  readonly variant: Variant;
  readonly source: boolean;
}) {
  const panel = props.variant === "panel";
  const api = usePacApi();
  const path = props.entry.path;
  const [read, setRead] = useState<TextRead | null>(null);
  const [attempt, setAttempt] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file from the computer's PAC runtime, an external system
  useEffect(() => {
    if (api === null) return;
    const controller = new AbortController();
    api
      .request("GET", contentPath(path), { signal: controller.signal })
      .then((response) => response.text())
      .then(
        (text) => setRead({ path, attempt, text }),
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setRead({
            path,
            attempt,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
    return () => controller.abort();
  }, [api, path, attempt]);
  const current = read !== null && read.path === path && read.attempt === attempt ? read : null;
  if (current === null) return <TextSkeleton panel={panel} />;
  if ("error" in current) {
    return (
      <PreviewError message={current.error} onRetry={() => setAttempt((value) => value + 1)} />
    );
  }
  const { text } = current;
  if (text.trim() === "") {
    return (
      <p className="flex size-full items-center justify-center p-6 text-sm text-muted-foreground">
        <T>This file is empty.</T>
      </p>
    );
  }
  if (props.kind === "markdown" && !props.source) {
    return <MarkdownDocument text={text} panel={panel} />;
  }
  const name = props.entry.name;
  if (!panel && /\.(csv|tsv)$/i.test(name)) {
    return <TablePreview text={text} delimiter={/\.tsv$/i.test(name) ? "\t" : ","} />;
  }
  const language = props.kind === "markdown" ? "markdown" : fenceLanguage(name);
  const highlight =
    !panel &&
    (props.kind === "code" ||
      props.kind === "markdown" ||
      /\.(json|ya?ml|toml|xml|ini)$/i.test(name)) &&
    language !== "" &&
    text.length <= HIGHLIGHT_LIMIT_CHARS;
  if (highlight) {
    const shown = /\.json$/i.test(name) ? prettyJson(text) : text;
    return (
      <div className="mx-auto w-full max-w-[1100px] px-6 py-5">
        <ChatMarkdown text={fenced(shown, language)} cwd={undefined} parseRawHtml={false} />
      </div>
    );
  }
  return (
    <pre
      className={cn(
        "min-h-full w-max min-w-full font-mono leading-relaxed whitespace-pre",
        panel ? "p-3 text-xs" : "px-8 py-6 text-pac-sm",
      )}
    >
      {text}
    </pre>
  );
}

/** A Markdown file as a page: its front matter as a small table, then the document. */
function MarkdownDocument(props: { readonly text: string; readonly panel: boolean }) {
  const { fields, body } = splitFrontMatter(props.text);
  return (
    <article
      data-pac-doc={props.panel ? "compact" : "page"}
      className={cn("mx-auto w-full", props.panel ? "p-3" : "max-w-[800px] px-10 pt-10 pb-16")}
    >
      {fields.length > 0 ? (
        <dl
          className={cn(
            "grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-lg border border-border bg-foreground/3 text-xs",
            props.panel ? "mb-3 p-2.5" : "mb-8 p-4",
          )}
        >
          {fields.map(([key, value]) => (
            <Field key={key} name={key}>
              {value}
            </Field>
          ))}
        </dl>
      ) : null}
      <ChatMarkdown text={body} cwd={undefined} />
    </article>
  );
}

function Field(props: { readonly name: string; readonly children: ReactNode }) {
  return (
    <>
      <dt className="font-mono text-muted-foreground">{props.name}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{props.children}</dd>
    </>
  );
}

const TABLE_LIMITS = { maxRows: 500, maxColumns: 60, maxCellLength: 400 };

/** A .csv / .tsv as the table it is; the first row is the header. */
function TablePreview(props: { readonly text: string; readonly delimiter: "," | "\t" }) {
  const gt = useGT();
  const { rows, truncated } = parseDelimitedPreview(props.text, props.delimiter, TABLE_LIMITS);
  const [header, ...body] = rows;
  if (!header) return null;
  return (
    <div className="min-h-full w-max min-w-full">
      <table className="w-full border-separate border-spacing-0 text-xs">
        <thead>
          <tr>
            <th className="sticky top-0 left-0 z-20 w-10 border-r border-b border-border bg-card" />
            {header.map((cell, index) => (
              <th
                // oxlint-disable-next-line react/no-array-index-key -- columns have no other identity
                key={index}
                className="sticky top-0 z-10 max-w-80 truncate border-r border-b border-border bg-card px-3 py-2 text-left font-medium whitespace-nowrap"
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            // oxlint-disable-next-line react/no-array-index-key -- rows have no other identity
            <tr key={rowIndex} className="hover:bg-foreground/3">
              <td className="sticky left-0 border-r border-b border-border bg-card px-2 py-1.5 text-right text-muted-foreground tabular-nums">
                {rowIndex + 1}
              </td>
              {header.map((_, index) => (
                <td
                  // oxlint-disable-next-line react/no-array-index-key -- columns have no other identity
                  key={index}
                  className="max-w-80 truncate border-r border-b border-border px-3 py-1.5 whitespace-nowrap"
                >
                  {row[index] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {truncated ? (
        <p className="sticky left-0 px-4 py-3 text-xs text-muted-foreground">
          {gt`Showing the first ${{ count: body.length }} rows. Open or download the file to see all of it.`}
        </p>
      ) : null}
    </div>
  );
}
