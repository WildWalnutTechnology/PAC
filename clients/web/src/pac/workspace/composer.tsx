import { msg, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  GitForkIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";

export function usePacCompletionMark(completedRunId: string | null) {
  const [seenRun, setSeenRun] = useState(completedRunId);
  const [shownRun, setShownRun] = useState<string | null>(null);

  if (completedRunId !== seenRun) {
    setSeenRun(completedRunId);
    setShownRun(completedRunId);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns the button to its idle icon after the completion cue
  useEffect(() => {
    if (shownRun === null) return;
    const timeout = window.setTimeout(() => setShownRun(null), 400);
    return () => window.clearTimeout(timeout);
  }, [shownRun]);

  return shownRun !== null;
}

/** The composer's resting copy: a follow-up typed while the agent works joins the queue. */
export function pacComposerPlaceholder(running: boolean): string {
  return running
    ? msg("Keep describing. It joins the queue when the current step finishes…")
    : msg("Describe a task, or @ an app, file, or device…");
}

/**
 * The strip under the composer (computer · worktree · branch) stays on for every session in a
 * project. A new session names its computer and project in the composer row; the strip stays
 * only for what that row does not offer: worktree and branch of a project on a cloud computer.
 */
export function pacShowsComposerContextStrip(input: {
  readonly hasActiveProject: boolean;
  readonly isUnattached: boolean;
  readonly isOnDevice: boolean;
  readonly isDraftHeroState: boolean;
  /** Chats have a fixed cloud folder and full-access permissions; nothing in the strip is theirs to change. */
  readonly isChatSession: boolean;
}): boolean {
  if (!input.hasActiveProject || input.isChatSession) return false;
  return !((input.isUnattached || input.isOnDevice) && input.isDraftHeroState);
}

export function PacChatBannerSeparator() {
  return (
    <ChevronRightIcon
      aria-hidden
      data-pac-composer-crumb-sep=""
      className="size-3 shrink-0 text-muted-foreground/45"
    />
  );
}

export function PacChatProjectLabel({ title }: { readonly title: string | null | undefined }) {
  const gt = useGT();
  const label =
    title ?? gt({ context: "PAC sidebar section: threads without a project" })`No project`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-pac-composer-crumb="project"
          className="inline-flex h-7 min-w-0 max-w-44 shrink-0 items-center gap-1.5 px-1.5 text-sm font-medium text-foreground/85 sm:h-6 sm:text-xs"
        />
      }
      label={label}
    >
      <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/80" />
      <span className="truncate">{label}</span>
    </SharedTooltipTrigger>
  );
}

export function PacChatSessionTrail(props: {
  readonly mainSessionTitle: string | null | undefined;
  readonly forkTitle?: string | null | undefined;
  readonly onOpenMainSession?: (() => void) | undefined;
}) {
  const gt = useGT();
  const mainTitle = props.mainSessionTitle?.trim() || null;
  const forkTitle = props.forkTitle?.trim() || null;
  if (!mainTitle && !forkTitle) return null;

  const isFork = forkTitle !== null;
  const resolvedMainTitle = mainTitle ?? gt`Main session`;

  return (
    <>
      <PacChatBannerSeparator />
      {isFork && props.onOpenMainSession ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              data-pac-composer-crumb="session"
              onClick={props.onOpenMainSession}
              className="inline-flex h-7 min-w-0 max-w-48 flex-initial items-center gap-1.5 rounded-md px-1.5 text-sm text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus sm:h-6 sm:text-xs"
            />
          }
          label={resolvedMainTitle}
        >
          <MessageSquareIcon aria-hidden className="size-3 shrink-0 opacity-75" />
          <span className="truncate">{resolvedMainTitle}</span>
        </SharedTooltipTrigger>
      ) : (
        <SharedTooltipTrigger
          render={
            <span
              data-pac-composer-crumb="session"
              className={cn(
                "inline-flex h-7 min-w-0 items-center gap-1.5 px-1.5 text-sm sm:h-6 sm:text-xs",
                isFork
                  ? "max-w-48 flex-initial text-muted-foreground"
                  : "flex-1 font-medium text-foreground/90",
              )}
            />
          }
          label={resolvedMainTitle}
        >
          <MessageSquareIcon aria-hidden className="size-3 shrink-0 opacity-75" />
          <span className="truncate">{resolvedMainTitle}</span>
        </SharedTooltipTrigger>
      )}
      {forkTitle ? (
        <>
          <PacChatBannerSeparator />
          <SharedTooltipTrigger
            render={
              <span
                data-pac-composer-crumb="fork"
                className="inline-flex h-7 min-w-0 flex-1 items-center gap-1.5 px-1.5 text-sm font-medium text-foreground/90 sm:h-6 sm:text-xs"
              />
            }
            label={forkTitle}
          >
            <GitForkIcon aria-hidden className="size-3 shrink-0 opacity-75" />
            <span className="truncate">{forkTitle}</span>
          </SharedTooltipTrigger>
        </>
      ) : null}
    </>
  );
}

export type PacComposerActivity = "resting" | "running" | "attention" | "error";

export function pacComposerActivity(input: {
  needsInput: boolean;
  hasError: boolean;
  working: boolean;
  lastRunFailed: boolean;
}): PacComposerActivity {
  if (input.needsInput) return "attention";
  if (input.hasError) return "error";
  if (input.working) return "running";
  return input.lastRunFailed ? "error" : "resting";
}

export function PacComposerRim(props: {
  activity: PacComposerActivity;
  completedRunId: string | null;
}) {
  const completed = usePacCompletionMark(props.completedRunId);
  const state = props.activity === "resting" && completed ? "completed" : props.activity;
  const gradient = useId();
  return (
    <svg aria-hidden="true" focusable="false" data-pac-composer-rim={state}>
      <defs>
        <linearGradient
          id={gradient}
          x1="0%"
          y1="0%"
          x2="100%"
          y2="100%"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="var(--rim-start)" stopOpacity="var(--rim-head)" />
          <stop
            offset="32%"
            stopColor="var(--rim-center-start, var(--rim-start))"
            stopOpacity="var(--rim-middle)"
          />
          <stop
            offset="70%"
            stopColor="var(--rim-center-end, var(--rim-end))"
            stopOpacity="var(--rim-middle)"
          />
          <stop offset="100%" stopColor="var(--rim-end)" stopOpacity="var(--rim-tail)" />
        </linearGradient>
      </defs>
      <rect fill="none" stroke={`url(#${gradient})`} />
    </svg>
  );
}

export function PacComposerQueue({ count, children }: { count: number; children: ReactNode }) {
  const gt = useGT();
  return (
    <details open data-pac-composer-queue>
      <summary>
        {gt({ context: "number of queued follow-up messages" })`Queue ${{ count }}`}
        <ChevronDownIcon aria-hidden className="size-3.5" />
      </summary>
      <div>{children}</div>
    </details>
  );
}
