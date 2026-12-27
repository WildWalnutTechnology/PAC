import type { PacComputerStatus, PacNodeLogEntry } from "@t3tools/pac-bridge";
import { T, useGT, useLocale } from "gt-react";
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { createContext, type ReactNode, use, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "~/components/ui/button";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowSecond } from "~/hooks/useNowSecond";
import { ConnectionLogDialog } from "./ConnectionLogDialog";
import { nodeLogScope, recoveryLogText, safeNodeLog, shareableLogText } from "./recoveryLogText";

// The full-screen wait keeps the log mounted. Only its preview lives in device details.
export const RecoveryPreviewTarget = createContext<HTMLElement | null | undefined>(undefined);

interface TimelineProps {
  readonly computerId?: string | null | undefined;
  readonly entries: ReadonlyArray<PacNodeLogEntry>;
  readonly events: NonNullable<PacComputerStatus["monitor"]>["events"];
  readonly rows: ReadonlyArray<{
    readonly id: number;
    readonly time: number;
    readonly detail: string;
  }>;
  readonly children?: ReactNode;
}

interface LogLine {
  readonly id: string;
  readonly source: "app" | "cloud" | "computer" | "device";
  readonly at: number | null;
  readonly text: string;
}

function timestamp(value: string | number | null) {
  if (value === null) return null;
  const at = new Date(value).getTime();
  return Number.isNaN(at) ? null : at;
}

function timeline({ rows, events, entries, computerId }: TimelineProps): ReadonlyArray<LogLine> {
  const lines: LogLine[] = [
    ...rows.toReversed().map((row): LogLine => ({
      id: "app-" + row.id,
      source: "app",
      at: timestamp(row.time),
      text: recoveryLogText(row.detail),
    })),
    ...events.map((event, index): LogLine => ({
      id: "cloud-" + index,
      source: "cloud",
      at: timestamp(event.at),
      text: recoveryLogText([event.kind, event.message].filter(Boolean).join(" · ")),
    })),
    ...safeNodeLog(entries).flatMap((entry, index): LogLine[] => {
      const source = nodeLogScope(entry.text, computerId);
      return source === "other"
        ? []
        : [
            {
              id: "node-" + index,
              source,
              at: timestamp(entry.time),
              text: entry.text,
            },
          ];
    }),
  ];
  return lines.sort((a, b) => (b.at ?? -1) - (a.at ?? -1));
}

function downloadLog(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "pac-connection-" + new Date().toISOString().replaceAll(":", "-") + ".log";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function RecoveryTimeline(props: TimelineProps) {
  return <Timeline key={props.computerId} {...props} />;
}

function Timeline(props: TimelineProps) {
  const gt = useGT();
  const previewTarget = use(RecoveryPreviewTarget);
  const shortcut = previewTarget !== undefined;
  const locale = useLocale();
  const { rows, events, entries, computerId } = props;
  const lines = timeline({ rows, events, entries, computerId });
  const [paused, setPaused] = useState<ReadonlyArray<LogLine> | null>(null);
  const viewport = useRef<HTMLElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (cause) => setError(cause.message),
  });
  const sources = {
    app: "PAC App",
    cloud: gt`Cloud computer`,
    computer: gt`Network node`,
    device: gt`Device node · all computers`,
  };
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const calendar = new Intl.DateTimeFormat(locale, { dateStyle: "short" });
  const today = new Date(useNowSecond()).toDateString();
  const displayed = paused ?? lines;
  const share = () =>
    displayed
      .map((line) =>
        [
          line.at === null ? "-" : new Date(line.at).toISOString(),
          sources[line.source],
          shareableLogText(line.text),
        ].join("  "),
      )
      .join("\n");

  const renderPreviewLine = (line: LogLine) => (
    <li
      key={line.id}
      className="group/entry flex min-w-0 items-baseline gap-2.5 py-1.5 text-left text-xs leading-4.5"
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 self-center rounded-full bg-pac-fg/20 group-first/entry:bg-pac-fg/55"
      />
      <time
        className="shrink-0 font-pac-mono text-2xs text-pac-dim tabular-nums"
        dateTime={line.at === null ? undefined : new Date(line.at).toISOString()}
      >
        {line.at !== null && new Date(line.at).toDateString() !== today
          ? `${calendar.format(line.at)} `
          : null}
        {line.at === null ? "-" : clock.format(line.at)}
      </time>
      <span className="max-w-44 shrink-0 truncate font-medium text-pac-muted">
        {sources[line.source]}
      </span>
      <p className="min-w-0 flex-1 truncate text-pac-fg/85">{line.text}</p>
    </li>
  );

  const renderDialogLine = (line: LogLine) => (
    <li
      key={line.id}
      className="group/entry relative grid min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-2 pb-3 text-left text-pac-sm leading-5 last:pb-0 @min-[30rem]/log:grid-cols-[4.75rem_1rem_7.25rem_minmax(0,1fr)] @min-[30rem]/log:gap-x-3 @min-[30rem]/log:pb-4"
    >
      <time
        className="col-start-3 row-start-1 flex flex-wrap justify-end gap-x-1 text-xs leading-5 text-pac-muted tabular-nums @min-[30rem]/log:col-start-1 @min-[30rem]/log:flex-col @min-[30rem]/log:wrap-anywhere"
        dateTime={line.at === null ? undefined : new Date(line.at).toISOString()}
      >
        {line.at !== null ? <span>{calendar.format(line.at)}</span> : null}
        {line.at === null ? "-" : clock.format(line.at)}
      </time>
      <span
        aria-hidden
        className="relative col-start-1 row-span-2 row-start-1 flex h-full justify-center @min-[30rem]/log:col-start-2 @min-[30rem]/log:row-span-1"
      >
        <span className="absolute top-4 -bottom-4 w-px bg-pac-fg/10 group-last/entry:hidden @min-[30rem]/log:-bottom-5" />
        <span className="mt-1.5 size-2 rounded-full bg-pac-fg/20 group-first/entry:bg-pac-running-blue group-first/entry:ring-4 group-first/entry:ring-pac-running-blue/10" />
      </span>
      <span className="col-start-2 row-start-1 min-w-0 font-medium wrap-anywhere @min-[30rem]/log:col-start-3">
        {sources[line.source]}
      </span>
      <p className="col-span-2 col-start-2 min-w-0 select-text font-pac-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap text-pac-fg @min-[30rem]/log:col-span-1 @min-[30rem]/log:col-start-4">
        {line.text}
      </p>
    </li>
  );

  const notice = gt`Logs may include device names. Review before sharing.`;
  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={displayed.length === 0}
        onClick={() => {
          setError(null);
          copyToClipboard(share());
        }}
      >
        {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        {isCopied ? gt`Copied` : gt`Copy log`}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={displayed.length === 0}
        onClick={() => {
          setError(null);
          try {
            downloadLog(share());
          } catch {
            setError(gt`Could not export the log. Try copying it instead.`);
          }
        }}
      >
        <DownloadIcon aria-hidden />
        <T>Export log</T>
      </Button>
      {paused && (
        <Button
          size="sm"
          variant="ghost-muted"
          onClick={() => {
            viewport.current?.scrollTo({ top: 0 });
            setPaused(null);
          }}
        >
          <ArrowUpIcon aria-hidden />
          <T>Jump to latest</T>
        </Button>
      )}
      {error && (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
  const content = (
    <>
      {props.children}
      <ol role="log" className="@container/log pt-4 select-text [overflow-anchor:none]">
        {displayed.map(renderDialogLine)}
      </ol>
    </>
  );
  const dialog = (
    <ConnectionLogDialog
      recovery
      shortcut={shortcut}
      description={notice}
      onViewportScroll={(element) => {
        viewport.current = element;
        setPaused((previous) => (element.scrollTop > 4 ? (previous ?? lines) : null));
      }}
      onClose={() => {
        viewport.current = null;
        setPaused(null);
        setError(null);
      }}
      toolbar={toolbar}
    >
      {content}
    </ConnectionLogDialog>
  );
  if (previewTarget === null) return dialog;
  const recent =
    lines.length > 0 ? (
      <ol className="@container/log min-w-0 divide-y divide-pac-fg/6 select-text">
        {lines.slice(0, 4).map(renderPreviewLine)}
      </ol>
    ) : null;
  const preview = (
    <ActivityPreview recent={recent} dialog={shortcut ? null : dialog}>
      <p className="mb-3 text-xs text-pac-muted">{notice}</p>
      {toolbar}
      <div className="mt-3">{content}</div>
    </ActivityPreview>
  );
  return previewTarget ? (
    <>
      {dialog}
      {createPortal(preview, previewTarget)}
    </>
  ) : (
    preview
  );
}

// Inside device details, expand in place instead of opening a second dialog.
function ActivityPreview({
  recent,
  dialog,
  children,
}: {
  readonly recent: ReactNode;
  readonly dialog: ReactNode;
  readonly children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="grid min-w-0 gap-1 rounded-pac-card border border-pac-fg/10 bg-pac-fg/[0.018] px-4 py-2.5 text-left dark:border-pac-fg/8 dark:bg-pac-card/50 @min-[26rem]/device:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-pac-muted">
          <T>Recent activity</T>
        </h3>
        <div className="-mr-2">
          {dialog ?? (
            <Button
              size="xs-multiline"
              variant="ghost-muted"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <T>Connection log</T>
              <ChevronDownIcon aria-hidden className={expanded ? "rotate-180" : undefined} />
            </Button>
          )}
        </div>
      </div>
      {expanded ? children : recent}
    </section>
  );
}
