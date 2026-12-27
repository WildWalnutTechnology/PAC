import type { EnvironmentId } from "@t3tools/contracts";
import type { SpaceIssue } from "@t3tools/pac-contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDotIcon,
  FileDiffIcon,
  GitCommitHorizontalIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { usePacCompact } from "../shell/pacPhone";
import { formatSpaceTime } from "../space/formatSpaceTime";
import { useSpaceDateLabel } from "../space/useSpaceDateLabel";

type Change = {
  readonly key: string;
  readonly title: string;
  readonly author: string;
  readonly date: string;
  readonly detail: string;
  readonly hash?: string;
};

export function TouchHistory(props: {
  readonly environmentId: EnvironmentId;
  readonly workspace: string;
  readonly paths: readonly string[];
  readonly changes: readonly Change[];
  readonly onReview: () => void;
  readonly onRefresh: () => void;
  readonly empty: string | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const label = useSpaceDateLabel();
  const preview = useEnvironmentQuery(
    props.paths.length
      ? reviewEnvironment.diffPreview({
          environmentId: props.environmentId,
          input: { cwd: props.workspace, sourceKind: "working-tree", metadataOnly: true },
        })
      : null,
    resolve,
  );
  const source = preview.data?.sources.find((row) => row.kind === "working-tree");
  const files = source && !source.truncated && !preview.data?.incomplete ? source.files : undefined;
  const count = files?.length || props.paths.length;
  const groups = new Map<string, Change[]>();
  for (const change of props.changes) {
    const day = label(change.date);
    const group = groups.get(day);
    if (group) group.push(change);
    else groups.set(day, [change]);
  }
  return (
    <section data-pac-touch-changes="">
      <div className="flex items-center justify-between">
        <h2>{gt`Change history`}</h2>
        <button
          type="button"
          className="min-h-11 min-w-11 text-end text-sm text-pac-muted"
          onClick={() => {
            props.onRefresh();
            if (props.paths.length) preview.refresh();
          }}
        >{gt`Refresh`}</button>
      </div>
      {count > 0 && (
        <button
          type="button"
          data-pac-touch-surface-card=""
          className="flex min-h-17 w-full items-center gap-3 py-3 text-start"
          onClick={props.onReview}
        >
          <FileDiffIcon size={18} className="shrink-0" />
          <span className="min-w-0 flex-1 text-sm font-medium">
            {gt`Uncommitted changes`}
            <span className="mt-1 flex flex-wrap gap-x-2 text-xs font-normal text-pac-muted tabular-nums">
              {gt`${plural({ count }, { "=1": "1 file", other: part`${{ count }} files` })}`}
              {Boolean(files?.length) && (
                <>
                  <span className="text-pac-ok-text">
                    +{files?.reduce((sum, file) => sum + file.additions, 0)}
                  </span>
                  <span className="text-destructive">
                    −{files?.reduce((sum, file) => sum + file.deletions, 0)}
                  </span>
                </>
              )}
            </span>
          </span>
          <ChevronRightIcon size={15} className="shrink-0" />
        </button>
      )}
      {props.empty && (
        <p role="status" className="py-4 text-sm text-pac-muted">
          {props.empty}
        </p>
      )}
      {Array.from(groups, ([date, rows]) => (
        <section key={date} className="mt-6">
          <h3 className="mb-2 text-base font-semibold">{date}</h3>
          <ol className="divide-y divide-border">
            {rows.map((row) => (
              <li key={row.key} className="flex min-h-16 items-center gap-3 py-3">
                <GitCommitHorizontalIcon className="shrink-0 text-pac-muted" size={16} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium wrap-anywhere">{row.title}</p>
                  <p className="mt-1 text-xs wrap-anywhere text-pac-muted">
                    {[row.author, !row.hash && row.detail].filter(Boolean).join(" · ")}
                  </p>
                </div>
                {row.hash && <code className="select-text text-xs text-pac-muted">{row.hash}</code>}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </section>
  );
}

export function TouchIssues(props: {
  readonly issues: readonly SpaceIssue[];
  readonly busy: boolean;
  readonly canWrite: boolean;
  readonly onChange: (issue: SpaceIssue) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const phone = usePacCompact();
  const [expanded, setExpanded] = useState<number | null | undefined>(undefined);
  const selected = expanded === undefined ? props.issues[0]?.number : expanded;
  return (
    <div className="space-y-3">
      {props.issues.map((issue) => {
        const open = issue.state === "open";
        const active = issue.number === selected;
        const date = formatSpaceTime(issue.updatedAt ?? issue.createdAt, resolve);
        const state = open ? gt`Open issue` : gt`Closed issue`;
        const actor =
          issue.source === "bot" ? gt`Bot` : issue.source === "agent" ? gt`Agent` : null;
        return (
          <article
            key={issue.number}
            data-pac-touch-surface-card=""
            data-space-issue={issue.number}
          >
            {phone && active && (
              <div
                data-phone-issue-state=""
                className="mt-4 inline-block rounded-full bg-(--pac-touch-blue)/10 px-3 py-1 text-xs text-(--pac-touch-blue)"
              >
                {state}
              </div>
            )}
            <button
              type="button"
              className="flex min-h-17 w-full items-center gap-3 py-3 text-start"
              aria-expanded={active}
              onClick={() => setExpanded(active ? null : issue.number)}
            >
              {phone && active ? null : open ? (
                <CircleDotIcon className="shrink-0 text-pac-ok-text" size={17} />
              ) : (
                <CircleCheckIcon className="shrink-0 text-pac-running-pink" size={17} />
              )}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium wrap-anywhere">{issue.title}</span>
                <span className="mt-1 block text-xs text-pac-muted">
                  {["#" + issue.number, phone ? issue.author : null, date, phone ? null : state]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <ChevronRightIcon size={14} className={active ? "shrink-0 rotate-90" : "shrink-0"} />
            </button>
            {active && (
              <div data-issue-body="" className="space-y-3 border-t border-border py-4">
                {!phone && (actor || issue.author) && (
                  <p className="text-xs wrap-anywhere text-pac-muted">
                    {[actor, issue.author].filter(Boolean).join(" · ")}
                  </p>
                )}
                {issue.body && (
                  <p className="select-text text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                    {issue.body}
                  </p>
                )}
                {props.canWrite && (
                  <button
                    type="button"
                    className="min-h-11 rounded-full bg-foreground/5 px-4 text-sm font-medium disabled:opacity-50"
                    disabled={props.busy}
                    onClick={() => props.onChange(issue)}
                  >
                    {open ? gt`Close issue` : gt`Reopen issue`}
                  </button>
                )}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
