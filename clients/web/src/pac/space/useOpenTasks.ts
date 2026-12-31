import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { PacGitHubTaskQuery } from "@t3tools/pac-bridge";
import { Atom } from "effect/reactivity";
import type { MouseEvent } from "react";

import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { ensureLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { issueEnvironment } from "~/state/issues";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { pacBridge } from "../account/pacAccountStore";
import {
  belongsTo,
  createGitHubPages,
  type Row,
  rowState,
  type Tab,
  unavailable,
} from "./ProjectTasks";
import { hostedRepository, type Repository, taskLink } from "./projectGit";

const PAGE_SIZE = 50;
const STALE_MS = 30_000;

// Switching threads remounts the rows; keep the answer so that does not run `gh` every time.
const desktopPages = createGitHubPages();
const desktopPage = Atom.family((query: PacGitHubTaskQuery) =>
  Atom.setIdleTTL(desktopPages(query), 5 * 60_000),
);

/** The repository whose work a project shows, and where it can be read. */
export function projectRepository(project: EnvironmentProject) {
  const hosted = hostedRepository(project.repositoryIdentity);
  if (!hosted) return;
  // In a fork, the work happens in origin, as the project's Git page also assumes.
  const origin =
    hosted.origin?.toLowerCase() === hosted.repository.toLowerCase() ? undefined : hosted.origin;
  const selected: Repository = { host: hosted.host, repository: origin ?? hosted.repository };
  const desktopRepository =
    selected.host === "github.com" && pacBridge()?.listGitHubTasks
      ? selected.repository
      : undefined;
  return {
    selected,
    fork: origin !== undefined,
    desktopRepository,
    // The computer lists a fork's upstream, never its origin.
    readsServer: !(origin && desktopRepository),
  };
}

export function repositoryTasksUrl({ host, repository }: Repository, tab: Tab) {
  return host === "github.com"
    ? `https://github.com/${repository}/${tab === "prs" ? "pulls" : "issues"}`
    : null;
}

/** Opens a listed pull request or issue beside the thread, or in the browser when it must. */
export function useOpenTask(threadRef: ScopedThreadRef) {
  const openPrLink = useOpenPrLink(threadRef);
  return (event: MouseEvent<HTMLElement>, row: Row) => {
    if ("headBranch" in row) return void openPrLink(event, row.url);
    const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    // The project's computer cannot read what only this App's `gh` could list.
    if ("closed" in row || modified) {
      const link = taskLink(row.url);
      if (link) void ensureLocalApi().shell.openExternal(link);
      return;
    }
    useRightPanelStore.getState().openIssue(threadRef, row);
  };
}

/**
 * A project's open pull requests or issues. The project's computer answers first; one without
 * `gh`, such as a cloud computer holding a device's project, leaves it to this App's own `gh`.
 */
export function useOpenTasks(project: EnvironmentProject, tab: Tab) {
  const { environmentId, id: projectId } = project;
  const repository = projectRepository(project);
  const { selected, desktopRepository, fork = false, readsServer = false } = repository ?? {};
  const target = {
    environmentId,
    input: { projectId, state: "open", involvement: "all", limit: PAGE_SIZE },
  } as const;
  const pullRequests = useEnvironmentQuery(
    readsServer && tab === "prs" ? pullRequestEnvironment.list(target) : null,
  );
  const issues = useEnvironmentQuery(
    readsServer && tab === "issues" ? issueEnvironment.list(target) : null,
  );
  const server = tab === "prs" ? pullRequests : issues;
  const serverRows = (server.data?.entries ?? []).filter((row) =>
    belongsTo(row, projectId, selected),
  );
  const serverFailed =
    serverRows.length === 0 &&
    (unavailable(server.data, server.error, projectId, selected) || (fork && server.data !== null));

  const fromDesktop = desktopRepository !== undefined && (!readsServer || serverFailed);
  const desktop = useEnvironmentQuery(
    fromDesktop
      ? desktopPage({ repository: desktopRepository, tab, state: "open", cursor: null })
      : null,
  );
  const query = fromDesktop ? desktop : server;
  const failed = fromDesktop
    ? desktop.error !== null || (desktop.isSuccess && desktop.data === null)
    : serverFailed;
  return {
    rows: (fromDesktop ? (desktop.data?.nodes ?? []) : serverRows).filter(
      (row) => rowState(row) === "open",
    ),
    more: fromDesktop
      ? desktop.data?.pageInfo.hasNextPage === true
      : Object.keys(server.data?.nextCursors ?? {}).length > 0,
    failed,
    pending: !failed && query.data === null,
    refreshIfStale: () => {
      if (!query.isPending && Date.now() - query.dataUpdatedAt > STALE_MS) query.refresh();
    },
  };
}
