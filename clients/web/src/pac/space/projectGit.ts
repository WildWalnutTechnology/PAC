import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type {
  IssueListEntry,
  PullRequestListEntry,
  RepositoryIdentity,
  VcsStatusResult,
} from "@t3tools/contracts";
import type { PacGitHubTasks } from "@t3tools/pac-bridge";

export type Repository = { repository: string; host: string };
export type DesktopTask = PacGitHubTasks["nodes"][number];

export function taskLink(raw: string) {
  const url = URL.parse(raw);
  return url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password
    ? url.href
    : null;
}

export function githubRepository(value?: string) {
  const url = URL.parse(value ?? "");
  const path =
    url?.hostname === "github.com" && ["https:", "ssh:", "http:", "git:"].includes(url.protocol)
      ? url.pathname.split("/").slice(1, 3).join("/")
      : value?.match(/^(?:git@)?github\.com:([\w.-]+\/[\w.-]+)$/i)?.[1];
  return path && /^[\w-]+\/[\w.-]+$/.test(path) ? path.replace(/\.git$/i, "") : undefined;
}

export function hostedRepository(identity: RepositoryIdentity | null | undefined) {
  if (!identity) return;
  const github = githubRepository(identity.locator.remoteUrl) ?? githubRepository(identity.webUrl);
  const repository = github ?? sourceControlClients.repositorySelector(identity);
  const host = github
    ? "github.com"
    : sourceControlClients.changeRequestHost(identity, identity.provider);
  if (!repository || !host) return;
  const origin = identity.origin;
  return {
    host,
    repository,
    origin:
      host === "github.com" && origin
        ? (githubRepository(origin.remoteUrl) ?? githubRepository("https://" + origin.canonicalKey))
        : undefined,
  };
}

export function sameRepository(selected: Repository, host: string, repository: string) {
  return (
    selected.host.toLowerCase() === host.toLowerCase() &&
    selected.repository.toLowerCase() === repository.toLowerCase()
  );
}

export function repositoryFromPr(url: string): Repository | undefined {
  const github = githubRepository(url);
  if (github) return { host: "github.com", repository: github };
  const link = sourceControlClients.parseChangeRequestUrl(url)?.link;
  return link ? { host: link.host, repository: link.repository } : undefined;
}

export function openBranchRequest(
  branch: VcsStatusResult["refName"],
  rows: readonly (PullRequestListEntry | IssueListEntry | DesktopTask)[],
) {
  if (!branch) return;
  for (const row of rows) {
    if ("displayKey" in row) continue;
    const matches =
      "headBranch" in row
        ? row.state === "open" && row.headBranch === branch
        : row.__typename === "PullRequest" &&
          !row.closed &&
          !row.merged &&
          row.headRefName === branch;
    if (matches) {
      return { number: row.number, state: "open" as const, isDraft: !!row.isDraft };
    }
  }
}

export function currentPullRequest(
  git: VcsStatusResult,
  selected: Repository | undefined,
  open: ReturnType<typeof openBranchRequest>,
) {
  const pr = git.pr;
  if (!pr || pr.headRef !== git.refName) return open;
  if (selected) {
    const source = repositoryFromPr(pr.url);
    if (!source || !sameRepository(selected, source.host, source.repository)) return open;
  }
  return pr.state === "open" ? pr : (open ?? pr);
}
