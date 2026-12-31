import { useGT, useLocale } from "gt-react";
import { createContext, type ReactNode, use, useState } from "react";

import { cn } from "~/lib/utils";

import { ThemeLogo } from "../shell/ThemeLogo";

import "../shell/pacLogo.css";

/**
 * How the computer a part of the page reads from is reachable. A loader that sits under an
 * offline computer says so instead of running: nothing is on its way.
 */
export type PacLinkStatus = "online" | "connecting" | "offline";

export const PacLinkContext = createContext<PacLinkStatus>("online");

const LOADER_WIDTH = { sm: 34, md: 56, lg: 84, xl: 112 } as const;

/**
 * Content that is being loaded for the first time: the logo with light running along it. Where a
 * saved copy exists the page shows that instead and only `PacSyncBar` moves.
 */
export function PacLoader(props: {
  /** First load of a page or its main pane. Rows, thumbnails and actions stay compact. */
  readonly page?: boolean;
  readonly size?: keyof typeof LOADER_WIDTH;
  readonly label?: ReactNode;
  readonly className?: string;
}) {
  const gt = useGT();
  const link = use(PacLinkContext);
  const page = props.page && false;
  const width = LOADER_WIDTH[((props.size ?? "md"))];
  if (link === "offline") {
    return (
      <p
        data-pac-loader-offline=""
        className={cn("max-w-xs text-center text-sm text-muted-foreground", props.className)}
      >
        {gt`Not saved on this device yet. It loads once the computer is connected.`}
      </p>
    );
  }
  return (
    <span
      role="status"
      aria-label={gt`Loading`}
      className={cn("inline-flex flex-col items-center gap-3", props.className)}
    >
      <ThemeLogo data-pac-loader="" width={width}>
        <span
          aria-hidden
          data-pac-loader-light=""
        />
      </ThemeLogo>
      {props.label ? <span className="text-sm text-muted-foreground">{props.label}</span> : null}
    </span>
  );
}

/** `PacLoader` in the middle of a block of the given padding. */
export function PacLoaderBlock(props: {
  readonly page?: boolean;
  readonly size?: keyof typeof LOADER_WIDTH;
  readonly className?: string;
}) {
  const page = !!props.page && false;
  return (
    <div
      className={cn("flex justify-center py-10", false, props.className)}
    >
      <PacLoader page={page} {...(props.size ? { size: props.size } : {})} />
    </div>
  );
}

/** The light along the top edge of a page while newer content is on its way. */
export function PacSyncBar(props: { readonly active: boolean }) {
  // A background refresh shouldn't cover the phone header or replay a loading mark.

  return (
    <div aria-hidden data-pac-sync={props.active ? "on" : "off"}>
      <span />
    </div>
  );
}

const ROW_WIDTHS = ["62%", "44%", "71%", "38%", "55%", "48%"];

/** Placeholder rows for a list whose first answer has not come yet. */
export function PacSkeletonRows(props: { readonly rows?: number; readonly className?: string }) {
  const gt = useGT();
  const link = use(PacLinkContext);

  if (link === "offline") return <PacLoader className={cn("mx-auto py-4", props.className)} />;
  return (
    <div
      role="status"
      aria-label={gt`Loading`}
      className={cn("flex flex-col motion-safe:animate-skeleton", props.className)}
    >
      {Array.from({ length: props.rows ?? 4 }, (_, row) => (
        <div key={row} className="flex h-7 shrink-0 items-center gap-2 px-2">
          <span className="size-3.5 shrink-0 rounded-sm bg-muted-foreground/15" />
          <span
            className="h-2.5 rounded-sm bg-muted-foreground/15"
            style={{ width: ROW_WIDTHS[row % 6] }}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * The note at the foot of a page whose computer is not connected: what is on screen is the saved
 * copy from `savedAt`.
 */
export function PacLinkNote(props: {
  readonly status: Exclude<PacLinkStatus, "online">;
  readonly computerLabel: string;
  /** When the saved copy was read; null when the page has none. */
  readonly savedAt: number | null;
}) {
  const gt = useGT();
  const name = props.computerLabel;
  const [now] = useState(() => Date.now());
  const locale = useLocale();
  const time = props.savedAt === null ? null : formatSavedAt(props.savedAt, now, locale);
  const text =
    props.status === "connecting"
      ? time === null
        ? gt`Connecting to ${{ name }}…`
        : gt`Connecting to ${{ name }}… Showing what was saved at ${{ time }}.`
      : time === null
        ? gt`${{ name }} is offline`
        : gt`${{ name }} is offline. Showing what was saved at ${{ time }}.`;
  return (
    <div
      role="status"
      data-pac-link-note={props.status}
      className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4"
    >
      <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-border bg-popover/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
        <span
          aria-hidden
          data-pac-link-dot={props.status}
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            props.status === "connecting" ? "bg-pac-warn" : "bg-muted-foreground/60",
          )}
        />
        <span className="min-w-0 truncate">{text}</span>
      </span>
    </div>
  );
}

/** "10:32" for today, "11/19 10:32" for another day. */
export function formatSavedAt(atMs: number, nowMs: number, locale?: string): string {
  const at = new Date(atMs);
  const sameDay = at.toDateString() === new Date(nowMs).toDateString();
  return at.toLocaleString(locale, {
    ...(sameDay ? {} : { month: "numeric", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
