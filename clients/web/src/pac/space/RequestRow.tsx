import { cn } from "~/lib/utils";
import type { PullRequestListEntry } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import type { MouseEvent } from "react";
import { ensureLocalApi } from "~/localApi";
import { taskLink } from "./projectGit";
import {
  resolvePullRequestState,
  pullRequestChecksStatePresentation,
  resolvePullRequestConflict,
  reviewDecisionPresentation,
} from "~/components/pullRequest/pullRequestPresentation";
export function RequestRow({
  entry,
  onOpen,
}: {
  entry: PullRequestListEntry;
  /** Opens it in the App instead of the browser. */
  onOpen?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
}) {
  const resolve = useMessages();
  const status = resolvePullRequestState(entry, resolve);
  const conflict = resolvePullRequestConflict(entry, resolve);
  const checks =
    entry.checksState && pullRequestChecksStatePresentation(entry.checksState, resolve);
  const review = entry.reviewDecision && reviewDecisionPresentation(entry.reviewDecision);
  const link = taskLink(entry.url);
  return (
    <button
      type="button"
      disabled={!link}
      onClick={(event) => {
        if (onOpen) onOpen(event);
        else if (link) void ensureLocalApi().shell.openExternal(link);
      }}
      className="group flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-2.5 text-left enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      <status.Icon size={16} className={cn("mt-0.5 shrink-0", status.toneClassName)} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-pac-sm leading-5 font-medium wrap-anywhere">
          <span className="mr-2 text-pac-muted">#{entry.number}</span>
          <span>{entry.title}</span>
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-pac-muted">
          <span>{entry.updatedAt.slice(0, 10)}</span>
          {entry.author && <span>{entry.author.login}</span>}
          <span className="truncate">
            {entry.headBranch} → {entry.baseBranch}
          </span>
          <span className={status.toneClassName}>{status.label}</span>
          {conflict && <span className={conflict.toneClassName}>{conflict.label}</span>}
          {review && <span className={review.toneClassName}>{resolve(review.label)}</span>}
          {checks && <span className={checks.toneClassName}>{checks.label}</span>}
        </span>
      </span>
      {link && !onOpen && (
        <ArrowUpRightIcon
          size={14}
          className="mt-0.5 shrink-0 text-pac-muted opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
        />
      )}
    </button>
  );
}
