import { RegistryContext } from "@effect/atom-react";
import { cn } from "~/lib/utils";
import { Atom } from "effect/reactivity";
import * as Effect from "effect/Effect";
import type {
  EnvironmentId,
  IssueListEntry,
  IssueListResult,
  PullRequestListResult,
  PullRequestListEntry,
  VcsStatusResult,
} from "@t3tools/contracts";
import { ProjectId } from "@t3tools/contracts";
import type { PacGitHubTaskQuery, PacGitHubTasks } from "@t3tools/pac-bridge";
import { useGT, useMessages } from "gt-react";
import { type MouseEvent, useContext, useState } from "react";
import { ArrowUpRightIcon, CircleDotIcon, SearchIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { resolvePullRequestState } from "~/components/pullRequest/pullRequestPresentation";
import { ensureLocalApi } from "~/localApi";
import { issueEnvironment } from "~/state/issues";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { pacBridge } from "../account/pacAccountStore";
import { RequestRow } from "./RequestRow";
import {
  githubRepository,
  openBranchRequest,
  sameRepository,
  taskLink,
  type Repository,
} from "./projectGit";

// Keep reads shared between the summary and list, but never revive a previous
// checkout's cached first page after switching repositories or refreshing.
export function createGitHubPages() {
  return Atom.family((query: PacGitHubTaskQuery) =>
    Atom.make(
      Effect.promise(
        async () =>
          pacBridge()
            ?.listGitHubTasks?.(query)
            .catch(() => null) ?? null,
      ),
    ).pipe(Atom.withLabel("pac-github-tasks")),
  );
}
export type Tab = PacGitHubTaskQuery["tab"];
type State = PacGitHubTaskQuery["state"];
export type Row = PullRequestListEntry | IssueListEntry | PacGitHubTasks["nodes"][number];
type Cursors = Readonly<Record<string, string>>;

interface Source {
  readonly projectId: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly selected: Repository | undefined;
  readonly branch: VcsStatusResult["refName"];
  readonly list: PullRequestListResult | null;
  readonly requestError: string | null | undefined;
  readonly preferLocal: boolean;
  readonly tracked: boolean;
  readonly enabled: boolean;
  /** The status a list starts with. */
  readonly defaultState?: State;
}

export function rowState(row: Row) {
  if ("closed" in row) return row.merged ? "merged" : row.closed ? "closed" : "open";
  return typeof row.state === "string" ? row.state : row.state.category;
}

const sameHost = (selected: Repository, host: string) =>
  selected.host.toLowerCase() === host.toLowerCase();

export function belongsTo(row: Row, projectId: string, selected: Repository | undefined) {
  if ("projectId" in row) {
    if (row.projectId !== projectId) return false;
    if (!selected) return true;
    if (!("scope" in row)) return sameRepository(selected, row.host, row.repository);
    // A project can track its issues outside its repository's host, such as in Linear.
    return !sameHost(selected, row.host) || sameRepository(selected, row.host, row.scope);
  }
  return !!selected && sameRepository(selected, "github.com", githubRepository(row.url) ?? "");
}

function matchesSearch(row: Row, needle: string) {
  return [
    row.title,
    "displayKey" in row ? row.displayKey : "#" + row.number,
    row.author?.login,
    "headBranch" in row ? row.headBranch : "headRefName" in row ? row.headRefName : "",
  ]
    .join(" ")
    .toLowerCase()
    .includes(needle);
}

// A project can return several checkouts, or both sides of a fork. Follow only this
// repository's continuation, even when all of its rows have already been returned.
function repositoryCursors(
  cursors: Cursors | undefined,
  selected: Repository | undefined,
  tab: Tab,
) {
  if (!selected || !cursors) return cursors;
  const key = (selected.host + " " + selected.repository).toLowerCase();
  return Object.fromEntries(
    Object.entries(cursors).filter(([name]) => {
      const [host = "", scope] = name.split(" ", 2);
      if (scope === undefined || name.toLowerCase() === key) return true;
      return tab === "issues" && !sameHost(selected, host);
    }),
  );
}

export function unavailable(
  result: PullRequestListResult | IssueListResult | null,
  error: string | null | undefined,
  projectId: string,
  selected: Repository | undefined,
) {
  return !!(
    error ||
    result?.errors.some((e) => e.projectId === projectId) ||
    (result &&
      ("providers" in result ? result.providers : result.trackers).some(
        (p) => !p.configured && (!selected || sameHost(selected, p.host)),
      ))
  );
}

export function useProjectTasks({
  projectId,
  environmentId,
  selected,
  branch,
  list,
  requestError,
  preferLocal,
  tracked,
  enabled,
  defaultState = "all",
}: Source) {
  const registry = useContext(RegistryContext);
  const [tab, setTab] = useState<Tab>("prs");
  const [state, setState] = useState<State>(defaultState);
  const [search, setSearch] = useState("");
  const [githubPage, resetGitHubPages] = useState(createGitHubPages);
  const [page, setPage] = useState<{ past: Row[]; cursors: Cursors }>();
  const desktopRepo =
    enabled && selected?.host === "github.com" && pacBridge()?.listGitHubTasks
      ? selected.repository
      : undefined;
  const baseError = unavailable(list, requestError, projectId, selected);
  const readFork = preferLocal && !!desktopRepo;
  const useLocalBase =
    !!desktopRepo &&
    (preferLocal ||
      (baseError && !list?.entries.some((row) => belongsTo(row, projectId, selected))));
  const baseQuery =
    useLocalBase && desktopRepo
      ? githubPage({ repository: desktopRepo, tab: "prs", state: "all", cursor: null })
      : null;
  // The branch summary keeps reading the unfiltered first page while the user
  // searches, changes status, pages through older records, or opens Issues.
  const baseLocal = useEnvironmentQuery(baseQuery);
  const firstPage = useLocalBase ? baseLocal.data?.nodes : list?.entries;
  const base = firstPage?.filter((row) => belongsTo(row, projectId, selected)) ?? [];
  const forkMissing = preferLocal && !desktopRepo && !!list && !base.length;
  const baseFailed = useLocalBase
    ? !!baseLocal.error || (baseLocal.isSuccess && !baseLocal.data)
    : forkMissing || baseError;
  const basePending = enabled && !baseFailed && (useLocalBase ? !baseLocal.data : !list);
  const input = { projectId: ProjectId.make(projectId), limit: 50, involvement: "all" as const };
  const allPrs = tab === "prs" && state === "all";
  const filtered = useEnvironmentQuery(
    enabled && environmentId && tab === "prs" && !readFork && !allPrs
      ? pullRequestEnvironment.list({ environmentId, input: { ...input, state } })
      : null,
  );
  // The issues service binds the root project, not its tracked child folders.
  const issueTarget =
    enabled && environmentId && tab === "issues" && state !== "merged" && !tracked && !readFork
      ? { environmentId, input: { ...input, state } }
      : null;
  const issues = useEnvironmentQuery(issueTarget ? issueEnvironment.list(issueTarget) : null);
  const first = tab === "issues" ? issues.data : allPrs ? list : filtered.data;
  const firstError = unavailable(
    first,
    tab === "issues" ? issues.error : allPrs ? requestError : filtered.error,
    projectId,
    selected,
  );
  const needsDesktop = readFork || (tab === "issues" ? tracked : forkMissing);
  const desktop = page
    ? !!page.cursors.githubDesktop
    : !!desktopRepo &&
      (needsDesktop ||
        (firstError && !first?.entries.some((row) => belongsTo(row, projectId, selected))));
  const desktopPage = useEnvironmentQuery(
    desktop && desktopRepo && !(allPrs && !page)
      ? githubPage({
          repository: desktopRepo,
          tab,
          state,
          cursor: page?.cursors.githubDesktop ?? null,
        })
      : null,
  );
  const local = allPrs && !page ? baseLocal : desktopPage;
  const morePrs = useEnvironmentQuery(
    page && !desktop && environmentId && tab === "prs"
      ? pullRequestEnvironment.list({
          environmentId,
          input: { ...input, state, cursors: page.cursors },
        })
      : null,
  );
  const moreIssues = useEnvironmentQuery(
    page && !desktop && issueTarget
      ? issueEnvironment.list({
          ...issueTarget,
          input: { ...issueTarget.input, cursors: page.cursors },
        })
      : null,
  );
  const continuation = tab === "prs" ? morePrs : moreIssues;
  const result = page ? continuation.data : first;
  const failed = desktop
    ? !!local.error || (local.isSuccess && !local.data)
    : needsDesktop ||
      (page ? unavailable(result, continuation.error, projectId, selected) : firstError);
  const pending = !failed && (desktop ? !local.data : !result);
  const info = local.data?.pageInfo;
  const cursors = desktop
    ? info?.hasNextPage && info.endCursor
      ? { githubDesktop: info.endCursor }
      : undefined
    : needsDesktop
      ? undefined
      : repositoryCursors(result?.nextCursors, selected, tab);
  const more =
    !!cursors &&
    Object.keys(cursors).length > 0 &&
    JSON.stringify(cursors) !== JSON.stringify(page?.cursors);
  const partial =
    !desktop &&
    !!(
      result &&
      "truncated" in result &&
      result.truncated &&
      !Object.keys(result.nextCursors).length
    );
  const incoming = desktop ? local.data?.nodes : needsDesktop ? undefined : result?.entries;
  const unique = new Map<string, Row>();
  for (const row of [...(page?.past ?? []), ...(incoming ?? [])]) {
    if (!belongsTo(row, projectId, selected) || (state !== "all" && state !== rowState(row)))
      continue;
    if (!unique.has(row.url)) unique.set(row.url, row);
  }
  const all = [...unique.values()].sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );
  const needle = search.trim().toLowerCase();
  const rows = needle ? all.filter((row) => matchesSearch(row, needle)) : all;
  // A matching PR can first appear on an older page. Keep just that match
  // when switching views, until the source changes or the user refreshes.
  const [known, setKnown] = useState<{
    branch: typeof branch;
    firstPage: typeof firstPage;
    pr: ReturnType<typeof openBranchRequest>;
  }>();
  const extra = tab === "prs" && (!allPrs || page) ? openBranchRequest(branch, all) : undefined;
  const branchPr =
    openBranchRequest(branch, base) ??
    extra ??
    (known && known.branch === branch && known.firstPage === firstPage ? known.pr : undefined);
  function resetPage() {
    if (extra) setKnown({ branch, firstPage, pr: extra });
    setPage(undefined);
  }
  return {
    tab,
    state,
    search,
    setSearch,
    all,
    rows,
    more,
    partial,
    pending,
    failed,
    baseFailed,
    basePending,
    branchPr,
    selectTab(next: Tab) {
      setTab(next);
      setState(defaultState);
      setSearch("");
      resetPage();
    },
    selectState(next: State) {
      setState(next);
      resetPage();
    },
    loadMore() {
      if (more && cursors) setPage({ past: all, cursors });
    },
    refresh() {
      setPage(undefined);
      setKnown(undefined);
      if (desktopRepo) resetGitHubPages(createGitHubPages);
      if (tab === "prs" && !allPrs && !readFork) filtered.refresh();
      if (issueTarget) issueEnvironment.refreshList(registry, issueTarget, "manual");
    },
  };
}

/** Opens a row in the App; without it, a row opens in the browser. */
type OpenRow = (event: MouseEvent<HTMLElement>, row: Row) => void;

function OtherRow({
  row,
  onOpen,
}: {
  row: Exclude<Row, PullRequestListEntry>;
  onOpen: OpenRow | undefined;
}) {
  const resolve = useMessages();
  const issue = "displayKey" in row;
  const status = issue
    ? null
    : resolvePullRequestState(
        { state: row.merged ? "merged" : row.closed ? "closed" : "open", isDraft: !!row.isDraft },
        resolve,
      );
  const Icon = !issue && row.__typename === "PullRequest" && status ? status.Icon : CircleDotIcon;
  const link = taskLink(row.url);
  return (
    <button
      type="button"
      disabled={!link}
      onClick={(event) => {
        if (onOpen) onOpen(event, row);
        else if (link) void ensureLocalApi().shell.openExternal(link);
      }}
      className="group flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-2.5 text-left enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      <Icon
        size={16}
        className={cn("mt-0.5 shrink-0", status?.toneClassName ?? "text-pac-muted")}
      />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-pac-sm leading-5 font-medium wrap-anywhere">
          <span className="mr-2 text-pac-muted">{issue ? row.displayKey : "#" + row.number}</span>
          <span>{row.title}</span>
        </span>
        <span className="mt-1 block text-xs leading-4 wrap-anywhere text-pac-muted">
          {issue
            ? [
                row.state.name,
                row.author?.login,
                row.updatedAt.slice(0, 10),
                ...row.labels.map((l) => l.name),
              ]
                .filter(Boolean)
                .join(" · ")
            : [
                status?.label,
                row.updatedAt.slice(0, 10),
                row.author?.login,
                row.headRefName && row.headRefName + " → " + row.baseRefName,
              ]
                .filter(Boolean)
                .join(" · ")}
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

export function ProjectTasks({
  model,
  onOpen,
}: {
  model: ReturnType<typeof useProjectTasks>;
  /** For the rows the project's computer listed; it cannot read the others. */
  onOpen?: OpenRow;
}) {
  const gt = useGT();
  const { tab, state, search, all, rows, more, partial, pending, failed } = model;
  const resolve = useMessages();
  return (
    <div className="mt-3 border-t border-border">
      <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 bg-pac-base px-1 py-2">
        <div className="flex min-w-0 items-center gap-1">
          {(["prs", "issues"] as const).map((id) => (
            <button
              type="button"
              key={id}
              aria-pressed={tab === id}
              onClick={() => {
                if (tab !== id) {
                  model.selectTab(id);
                }
              }}
              className="min-w-0 truncate rounded-md px-2 py-1.5 text-pac-sm font-medium text-pac-muted hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus aria-pressed:bg-pac-focus/10 aria-pressed:text-pac-focus"
            >
              {id === "prs" ? gt`Pull requests` : gt`Issues`}
            </button>
          ))}
        </div>
        <select
          aria-label={gt`Filter`}
          value={state}
          onChange={(e) => model.selectState(e.target.value as State)}
          className="h-8 max-w-28 cursor-pointer truncate rounded-md border border-border bg-transparent px-2 text-xs"
        >
          {(["all", "open", "merged", "closed"] as const)
            .filter((s) => s !== "merged" || tab === "prs")
            .map((s) => (
              <option value={s} key={s}>
                {s === "all"
                  ? gt`All`
                  : resolvePullRequestState({ state: s, isDraft: false }, resolve).label}
              </option>
            ))}
        </select>
        <label className="col-span-2 flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border border-border px-2 text-pac-sm text-pac-muted focus-within:border-pac-focus">
          <SearchIcon size={14} />
          <input
            type="search"
            aria-label={gt`Search`}
            placeholder={gt`Search`}
            value={search}
            onChange={(e) => model.setSearch(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-pac-fg outline-none"
          />
        </label>
      </div>
      <div className="min-w-0">
        {all.length > 0 && (
          <div className="px-2 pb-1 text-xs tabular-nums text-pac-muted">
            {tab === "prs" ? gt`Pull requests` : gt`Issues`} · {rows.length}
            {more || partial || pending || failed ? "+" : ""}
          </div>
        )}
        <div className="divide-y divide-border/60">
          {rows.map((row) =>
            "headBranch" in row ? (
              <RequestRow
                key={row.url}
                entry={row}
                onOpen={onOpen && ((event) => onOpen(event, row))}
              />
            ) : (
              <OtherRow key={row.url} row={row} onOpen={"closed" in row ? undefined : onOpen} />
            ),
          )}
        </div>
        {(failed || pending || partial || !rows.length) && (
          <p role="status" className="px-2 py-3 text-xs text-pac-muted">
            {failed || partial
              ? tab === "prs"
                ? gt`Pull requests unavailable`
                : gt`Unavailable`
              : pending
                ? gt`Loading…`
                : search || state !== "all"
                  ? gt`No results found`
                  : tab === "prs"
                    ? gt`No pull requests`
                    : gt`No results found`}
          </p>
        )}
        {more && (
          <Button size="sm" variant="ghost-muted" onClick={model.loadMore}>{gt`Load more`}</Button>
        )}
      </div>
    </div>
  );
}
