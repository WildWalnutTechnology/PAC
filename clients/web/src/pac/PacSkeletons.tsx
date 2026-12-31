/**
 * Outlines shaped like the content a PAC page is about to show, for a first load that has no
 * saved copy yet (cache/pacCache.ts). Where nothing can be outlined, `PacLoader` is the look.
 */
import { useGT } from "gt-react";
import { type CSSProperties, type ReactNode, use } from "react";

import { cn } from "~/lib/utils";


import { PacLinkContext, PacLoader } from "./cache/PacLoading";
import "./pacMotion.css";

/** One skeleton bar. `index` staggers its sweep within a group. */
export function PacSkeleton(props: {
  readonly className?: string;
  readonly index?: number;
  readonly style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden
      data-pac-skeleton=""
      className={props.className}
      style={{ "--pac-skeleton-i": props.index ?? 0, ...props.style } as CSSProperties}
    />
  );
}

function SkeletonGroup(props: { readonly className?: string; readonly children: ReactNode }) {
  const gt = useGT();
  // Nothing is on its way from an offline computer: the loader says so instead.
  if (use(PacLinkContext) === "offline") {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <PacLoader />
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-label={gt`Loading`}
      data-pac-skeleton-group=""
      className={cn("text-foreground", props.className)}
    >
      {props.children}
    </div>
  );
}

const ROW_WIDTHS = ["42%", "58%", "36%", "51%", "64%", "40%", "55%", "33%"];

/** Rows of a list: a square glyph, a name, and the trailing columns, fading out downwards. */
export function PacFileRowsSkeleton(props: {
  readonly rows?: number;
  readonly className?: string;
}) {
  const rows = props.rows ?? 8;
  return (
    <SkeletonGroup className={cn("flex flex-col", props.className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="flex h-10 items-center gap-3 px-3"
          style={{ opacity: 1 - index / (rows + 2) }}
        >
          <PacSkeleton index={index} className="size-5" />
          <div className="min-w-0 flex-1">
            <PacSkeleton
              index={index}
              className="h-3"
              style={{ width: ROW_WIDTHS[index % ROW_WIDTHS.length] }}
            />
          </div>
          <PacSkeleton index={index} className="h-3 w-24" />
          <PacSkeleton index={index} className="h-3 w-14" />
        </div>
      ))}
    </SkeletonGroup>
  );
}

/** Rows of a sidebar column: an avatar and two lines. */
export function PacColumnSkeleton(props: { readonly rows?: number; readonly className?: string }) {
  const rows = props.rows ?? 5;
  return (
    <SkeletonGroup className={cn("flex flex-col gap-1 px-3 py-3", props.className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="flex items-center gap-3 py-2"
          style={{ opacity: 1 - index / (rows + 1) }}
        >
          <PacSkeleton index={index} className="size-9" style={{ borderRadius: 999 }} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <PacSkeleton
              index={index}
              className="h-3"
              style={{ width: index % 2 ? "46%" : "62%" }}
            />
            <PacSkeleton
              index={index}
              className="h-2.5"
              style={{ width: index % 2 ? "78%" : "54%" }}
            />
          </div>
        </div>
      ))}
    </SkeletonGroup>
  );
}

const BUBBLES: ReadonlyArray<{
  readonly mine: boolean;
  readonly width: string;
  readonly lines: number;
}> = [
  { mine: false, width: "46%", lines: 2 },
  { mine: true, width: "30%", lines: 1 },
  { mine: false, width: "58%", lines: 3 },
  { mine: true, width: "38%", lines: 1 },
];

/** A conversation: the name pill, a few messages from both sides, and the composer. */
export function PacConversationSkeleton({ draftTitle }: { draftTitle?: string | undefined } = {}) {
  return (
    <SkeletonGroup className="flex h-full min-w-0 flex-1 flex-col">
      <div className="flex h-16 shrink-0 items-center justify-center">
        {draftTitle ? (
          <span className="max-w-full truncate px-4 text-sm font-medium">{draftTitle}</span>
        ) : (
          <PacSkeleton className="h-9 w-36" style={{ borderRadius: 999 }} />
        )}
      </div>
      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col justify-end gap-5 px-6 pb-6">
        {BUBBLES.map((bubble, index) => (
          <div
            key={bubble.width}
            className={cn("flex flex-col gap-2", bubble.mine ? "items-end" : "items-start")}
            style={{ width: "100%" }}
          >
            <PacSkeleton
              index={index * 2}
              style={{ width: bubble.width, height: 18 + bubble.lines * 20, borderRadius: 14 }}
            />
          </div>
        ))}
      </div>
      <div className="mx-auto w-full max-w-3xl shrink-0 px-6 pb-6">
        {draftTitle ? (
          <div className="h-24" />
        ) : (
          <PacSkeleton index={8} className="h-24 w-full" style={{ borderRadius: 18 }} />
        )}
      </div>
    </SkeletonGroup>
  );
}

export function PacDocsSkeleton() {
  // Landscape phones also match md:block. Never mount a second sidebar mark.

  return (
    <div className="flex min-w-0 flex-1 overflow-hidden bg-background">
      <div className="hidden w-[260px] shrink-0 bg-sidebar md:block">
        <div data-pac-skeleton-group="" className="flex flex-col gap-5 px-4 pt-5">
          <PacSkeleton className="h-5 w-24" />
          <PacSkeleton className="h-8 w-full" />
          {ROW_WIDTHS.map((width, index) => (
            <PacSkeleton key={width} index={index} className="h-3" style={{ width }} />
          ))}
        </div>
      </div>
      <SkeletonGroup className="flex min-w-0 flex-1 flex-col gap-6 px-6 pt-5">
        <PacSkeleton className="h-5 w-20" />
        <div className="flex gap-3">
          {[0, 1, 2].map((index) => (
            <PacSkeleton key={index} index={index} className="h-16 flex-1 rounded-lg" />
          ))}
        </div>
        <PacSkeleton className="h-4 w-48" />
        <PacFileRowsSkeleton className="-mx-3" />
      </SkeletonGroup>
    </div>
  );
}

/** A page whose shape is not known yet: a heading, then rows. */
export function PacContentSkeleton() {
  return (
    <SkeletonGroup className="flex flex-1 flex-col gap-5 px-6 pt-5">
      <div className="flex items-center gap-3">
        <PacSkeleton className="h-5 w-40" />
        <span className="flex-1" />
        <PacSkeleton className="h-7 w-20" style={{ borderRadius: 999 }} />
      </div>
      <PacFileRowsSkeleton className="-mx-3" />
    </SkeletonGroup>
  );
}

/** Card surfaces reserve their first row in the same responsive grid as the content. */
export function PacCardSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <SkeletonGroup
      className={cn(
        "grid gap-4 p-4",
        compact ? "grid-cols-3 sm:grid-cols-5" : "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3",
      )}
    >
      {Array.from({ length: compact ? 5 : 6 }, (_, index) => (
        <div
          key={index}
          className={cn(
            "flex flex-col gap-3",
            compact ? "items-center" : "rounded-xl border border-border/50 p-4",
          )}
        >
          <PacSkeleton index={index} className={compact ? "size-10 rounded-xl" : "h-16 w-full"} />
          <PacSkeleton className={compact ? "h-2 w-12" : "h-3 w-2/3"} />
        </div>
      ))}
    </SkeletonGroup>
  );
}
