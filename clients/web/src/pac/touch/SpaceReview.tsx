import type {
  EnvironmentId,
  ReviewDiffFileStat,
  ReviewDiffPreviewSource,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { vcsEnvironment } from "~/state/vcs";
import { usePacCompact } from "../shell/pacPhone";
import {
  PhoneReviewFiles,
  PhoneReviewHeading,
  PhoneReviewProject,
  type ReviewWorkspace,
} from "./PhoneReview";
import { filePatch, patchLines } from "./spaceDiff";
import "./touchSpace.css";

interface ReviewTarget {
  readonly environmentId: EnvironmentId;
  readonly workspace: string;
  readonly work?: ReviewWorkspace;
  readonly onChangeBranch?: (() => void) | undefined;
}

type ReviewScope = "working-tree" | "branch-range";

function Patch({
  diff,
  singleFile = false,
}: {
  readonly diff: string;
  readonly singleFile?: boolean;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(180);
  const { rows, more, metadata } = singleFile
    ? filePatch(diff, limit)
    : { ...patchLines(diff, limit), metadata: "" };
  return (
    <>
      <div data-pac-touch-patch="" tabIndex={0} role="region" aria-label={gt`Code review`}>
        <pre dir="ltr">
          {rows.map((line) => (
            <span key={line.offset} data-patch={line.kind}>
              <i aria-hidden="true">{line.number ?? ""}</i>
              {line.text}
            </span>
          ))}
        </pre>
      </div>
      {metadata && (
        <details className="border-t border-border px-3 text-xs text-muted-foreground">
          <summary className="min-h-11 cursor-pointer leading-11">{gt`Details`}</summary>
          <pre className="mb-3 overflow-auto select-text" dir="ltr">
            {metadata}
          </pre>
        </details>
      )}
      {more && (
        <button
          type="button"
          className="h-11 w-full font-medium text-pac-focus"
          onClick={() => setLimit(limit + 200)}
        >{gt`Show more`}</button>
      )}
    </>
  );
}

/** Load one file from the same review service as the desktop diff viewer. Never ask a
 * phone to materialize an entire repository when a single file is expanded. */
function useFileDiff(
  props: ReviewTarget,
  range: ReviewScope,
  source: ReviewDiffPreviewSource | undefined,
  file: ReviewDiffFileStat | undefined,
) {
  return useEnvironmentQuery(
    source && file
      ? reviewEnvironment.diffPreview({
          environmentId: props.environmentId,
          input: {
            cwd: props.workspace,
            sourceKind: range,
            ...(range === "branch-range" && source.baseRef ? { baseRef: source.baseRef } : {}),
            ...(range === "branch-range" && source.mergeBase
              ? { mergeBase: source.mergeBase }
              : {}),
            file: {
              path: file.path,
              previousPath: file.previousPath,
              sourceKind: range,
              ...(file.changeType ? { changeType: file.changeType } : {}),
            },
          },
        })
      : null,
    useMessages(),
  );
}

function ReviewFile({
  result,
  range,
}: {
  readonly result: ReturnType<typeof useFileDiff>;
  readonly range: ReviewScope;
}) {
  const gt = useGT();
  const full = result.data?.sources.find((item) => item.kind === range);
  if (result.error)
    return (
      <p role="alert" className="px-4 py-3 text-sm wrap-anywhere">
        {result.error}{" "}
        <button
          type="button"
          onClick={result.refresh}
          className="min-h-11 font-medium text-pac-focus"
        >{gt`Retry`}</button>
      </p>
    );
  if (!result.data) return <p role="status" className="px-4 py-3 text-sm">{gt`Loading…`}</p>;
  return (
    <>
      {full?.diff ? (
        <Patch singleFile diff={full.diff} />
      ) : (
        <p className="px-4 py-3 text-sm text-muted-foreground">{gt`No changes recorded yet`}</p>
      )}
      {full?.truncated && <p className="p-3 text-sm text-muted-foreground">{gt`Diff truncated`}</p>}
    </>
  );
}

export default function SpaceReview(props: ReviewTarget) {
  const gt = useGT();
  const resolve = useMessages();
  const openPr = useOpenPrLink();
  const phone = usePacCompact();
  const [scope, choose] = useState<ReviewScope>("working-tree");
  const [selected, select] = useState<string | null>(null);
  const [maxFiles, setMaxFiles] = useState(60);
  const status = useEnvironmentQuery(
    vcsEnvironment.status({
      environmentId: props.environmentId,
      input: { cwd: props.workspace },
    }),
    resolve,
  );
  const repo = status.data;
  const branch = repo?.pr?.baseRef ?? repo?.branchChanges?.baseRef;
  const range = branch || !repo?.isDefaultRef ? scope : "working-tree";
  const preview = useEnvironmentQuery(
    repo?.isRepo
      ? reviewEnvironment.diffPreview({
          environmentId: props.environmentId,
          input: {
            cwd: props.workspace,
            sourceKind: range,
            metadataOnly: true,
            ...(range === "branch-range" && branch ? { baseRef: branch } : {}),
          },
        })
      : null,
    resolve,
  );
  const source = preview.data?.sources.find((item) => item.kind === range);
  const files = source?.files ?? [];
  const fileDiff = useFileDiff(
    props,
    range,
    source,
    selected ? files.find((file) => file.path === selected) : undefined,
  );
  const failure = status.error ?? preview.error;
  const request = repo?.pr;
  const refresh = () => {
    status.refresh();
    preview.refresh();
    if (selected) fileDiff.refresh();
  };
  return (
    <section className="flex min-w-0 flex-col gap-4" data-pac-space-review="">
      {phone ? (
        <PhoneReviewHeading
          work={props.work}
          refresh={refresh}
          changeBranch={props.onChangeBranch}
        />
      ) : (
        <header className="flex min-w-0 items-center gap-2">
          <h2 className="me-auto shrink-0 text-base font-semibold">{gt`Code review`}</h2>
          {repo?.refName && (
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <GitBranchIcon size={14} className="shrink-0" />
              <span className="truncate">{repo.refName}</span>
            </span>
          )}
          <button
            type="button"
            aria-label={gt`Refresh`}
            className="grid size-11 shrink-0 place-items-center"
            onClick={refresh}
          >
            <RefreshCwIcon size={16} />
          </button>
        </header>
      )}
      {repo?.isRepo && (branch || !repo.isDefaultRef) && (
        <div
          data-pac-touch-segments={phone ? undefined : ""}
          data-phone-segments={phone ? "" : undefined}
        >
          {(["working-tree", "branch-range"] as const).map((kind) => (
            <button
              type="button"
              key={kind}
              aria-pressed={range === kind}
              onClick={() => {
                choose(kind);
                select(null);
                setMaxFiles(60);
              }}
            >
              {kind === "working-tree"
                ? gt`Uncommitted changes`
                : branch
                  ? gt`vs ${{ ref: branch }}`
                  : gt`Branch changes`}
            </button>
          ))}
        </div>
      )}
      {props.work && <PhoneReviewProject work={props.work} branch={repo?.refName ?? undefined} />}
      {failure ? (
        <p role="alert" className="text-sm wrap-anywhere text-muted-foreground">
          {failure}
        </p>
      ) : repo && !repo.isRepo ? (
        <p className="text-sm text-muted-foreground">{gt`Not a Git repository`}</p>
      ) : !preview.data ? (
        <p role="status">{gt`Loading…`}</p>
      ) : phone && files.length && source ? (
        <PhoneReviewFiles
          key={source.diffHash}
          source={source}
          select={select}
          selected={selected}
          refresh={refresh}
          workspace={Boolean(props.work)}
        >
          <ReviewFile key={selected} result={fileDiff} range={range} />
        </PhoneReviewFiles>
      ) : files.length && source ? (
        <ul className="divide-y divide-border overflow-hidden rounded-pac-card border border-border bg-card">
          {files.slice(0, maxFiles).map((file) => {
            const open = selected === file.path;
            return (
              <li key={file.path}>
                <button
                  type="button"
                  aria-expanded={open}
                  className="flex min-h-14 w-full items-center gap-2 px-3 py-2 text-left"
                  onClick={() => select(open ? null : file.path)}
                >
                  <ChevronRightIcon
                    size={14}
                    className={open ? "shrink-0 rotate-90" : "shrink-0"}
                  />
                  <span className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">
                    {file.previousPath && file.previousPath !== file.path
                      ? file.previousPath + " → "
                      : ""}
                    {file.path}
                  </span>
                  <span className="text-xs text-pac-ok-text tabular-nums">+{file.additions}</span>
                  <span className="text-xs text-destructive tabular-nums">−{file.deletions}</span>
                </button>
                {open && <ReviewFile key={source.diffHash} result={fileDiff} range={range} />}
              </li>
            );
          })}
          {files.length > maxFiles && (
            <li>
              <button
                type="button"
                className="h-11 w-full text-sm text-pac-focus"
                onClick={() => setMaxFiles(maxFiles + 60)}
              >{gt`Show more`}</button>
            </li>
          )}
        </ul>
      ) : source?.diff ? (
        <Patch diff={source.diff} />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {preview.data.incomplete ? gt`Loading…` : gt`No changes recorded yet`}
        </p>
      )}
      {source?.truncated && <p className="text-sm text-muted-foreground">{gt`Diff truncated`}</p>}
      {request && /^https?:\/\//iu.test(request.url) && (
        <section>
          <h3 className="mb-2 text-base font-semibold">{gt`Linked pull requests`}</h3>
          <a
            data-pac-touch-surface-card=""
            className="flex min-h-16 items-center gap-3 py-3"
            href={request.url}
            onClick={(event) => openPr(event, request.url)}
          >
            <PullRequestGlyph.pullRequest size={18} className="shrink-0" />
            <span className="min-w-0 flex-1 text-sm wrap-anywhere">
              {request.title}
              <span className="mt-1 block text-xs text-muted-foreground">
                #{request.number} · {request.state}
              </span>
            </span>
            <ChevronRightIcon size={16} />
          </a>
        </section>
      )}
    </section>
  );
}
