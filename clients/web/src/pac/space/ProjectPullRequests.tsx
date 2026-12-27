import { useProjects } from "~/state/entities";
import { ProjectTasks, useProjectTasks } from "./ProjectTasks";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { ProjectId, type VcsStatusResult, type PullRequestListResult } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { GitBranchIcon, GitCommitHorizontalIcon, RefreshCwIcon, UploadIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { filesystemEnvironment } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { resolvePullRequestState } from "~/components/pullRequest/pullRequestPresentation";
import type { SpaceOverviewInput } from "./spaceOverview.types";
import { currentPullRequest } from "./projectGit";
import { useProjectRemote, type HistoryStatus } from "./useProjectRemote";
import { PhoneGitEmpty, PhoneProjectGit } from "../touch/PhoneProjectGit";

export { githubRepository } from "./projectGit";

export function ProjectPullRequests({
  environmentId,
  projectId,
  workspace,
  phoneProject,
}: Pick<SpaceOverviewInput, "environmentId" | "projectId" | "workspace"> &
  Pick<SummaryProps, "phoneProject">) {
  const gt = useGT();
  const projects = useProjects();
  const project = projects.find((p) => p.environmentId === environmentId && p.id === projectId);
  const [choice, setChoice] = useState<string>();
  const root = useEnvironmentQuery(
    vcsEnvironment.status({ environmentId, input: { cwd: workspace } }),
  );
  const tracked = !!project?.trackedFolders?.length;
  const folders = useEnvironmentQuery(
    tracked
      ? filesystemEnvironment.listFolders({
          environmentId,
          input: { projectId: project.id },
        })
      : null,
  );
  const checkouts = [
    ...(root.data?.isRepo ? [{ path: workspace, name: project?.title ?? gt`Project` }] : []),
    ...(folders.data?.folders ?? []).filter(
      (folder) => folder.state === "git" && folder.path !== workspace,
    ),
  ];
  const multiple = checkouts.length > 1 || (tracked && !!folders.error);
  const selected =
    checkouts.find((folder) => folder.path === choice) ??
    (root.data || root.error ? checkouts[0] : undefined);
  const cwd = selected?.path ?? workspace;
  const child = cwd !== workspace;
  const childStatus = useEnvironmentQuery(
    child ? vcsEnvironment.status({ environmentId, input: { cwd } }) : null,
  );
  const status = child ? childStatus : root;
  const git = status.data;
  const branches = useEnvironmentQuery(
    git?.isRepo
      ? vcsEnvironment.listRefs({ environmentId, input: { cwd, refKind: "local", limit: 1 } })
      : null,
  );
  const remote = git?.isRepo && git.hasPrimaryRemote;
  const requests = useEnvironmentQuery(
    remote
      ? pullRequestEnvironment.list({
          environmentId,
          input: {
            projectId: ProjectId.make(projectId),
            state: "all",
            involvement: "all",
            limit: 50,
          },
        })
      : null,
  );
  const identity = child
    ? projects.find((p) => p.environmentId === environmentId && p.workspaceRoot === cwd)
        ?.repositoryIdentity
    : project?.repositoryIdentity;
  const binding = useProjectRemote({
    environmentId,
    projectId,
    cwd,
    identity,
    git,
    list: requests.data,
    listError: requests.error,
    multiple,
  });
  function refresh() {
    root.refresh();
    if (child) childStatus.refresh();
    if (tracked) folders.refresh();
    if (git?.isRepo) branches.refresh();
    if (remote) requests.refresh();
    binding.refresh?.();
  }
  const error = status.error || folders.error;
  const loading = !error && (!git || (tracked && !folders.data));
  return (
    <>
      {checkouts.length > 1 && (
        <div
          data-phone-checkouts={phoneProject ? "" : undefined}
          className="mx-3 mb-1 flex items-center gap-2 text-pac-sm"
        >
          <GitBranchIcon size={15} className="shrink-0 text-pac-muted" />
          <select
            aria-label={gt`Folder`}
            value={cwd}
            onChange={(event) => setChoice(event.target.value)}
            className="min-w-0 flex-1 cursor-pointer truncate rounded-md bg-transparent py-1 text-pac-sm font-medium hover:bg-muted"
          >
            {checkouts.map((folder) => (
              <option key={folder.path} value={folder.path}>
                {checkouts.some((other) => other !== folder && other.name === folder.name)
                  ? folder.path
                  : folder.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {loading || !git?.isRepo ? (
        phoneProject ? (
          <PhoneGitEmpty
            title={phoneProject.name}
            computer={phoneProject.computerName}
            project={project}
            loading={loading}
            failed={!!error}
            refresh={refresh}
          />
        ) : (
          <div
            role="status"
            className="flex flex-col items-center gap-3 px-4 py-12 text-center text-sm text-pac-muted"
          >
            <GitBranchIcon size={22} />
            <p>{error ? gt`Unavailable` : loading ? gt`Loading…` : gt`Not a Git repository`}</p>
            {!loading && (
              <Button variant="ghost-muted" size="sm" onClick={refresh}>
                <RefreshCwIcon />
                {gt`Refresh`}
              </Button>
            )}
          </div>
        )
      ) : (
        <ProjectGitSummary
          key={cwd}
          phoneProject={phoneProject}
          environmentId={environmentId}
          repository={binding.remote?.repository}
          host={binding.remote?.host}
          origin={binding.remote?.origin}
          folderName={selected?.name}
          tracked={child}
          history={binding.history}
          projectId={projectId}
          git={git}
          list={requests.data}
          total={branches.data?.totalCount}
          branchError={branches.error ?? folders.error}
          requestError={requests.error}
          refresh={refresh}
        />
      )}
    </>
  );
}

interface SummaryProps {
  phoneProject?:
    | (Pick<SpaceOverviewInput, "name" | "computerName"> & { active: boolean })
    | undefined;
  environmentId?: SpaceOverviewInput["environmentId"];
  origin?: string | undefined;
  repository?: string | undefined;
  host?: string | undefined;
  folderName?: string | undefined;
  tracked?: boolean;
  history?: HistoryStatus | undefined;
  git: VcsStatusResult | null;
  list: PullRequestListResult | null;
  projectId: string;
  total?: number | undefined;
  branchError?: string | null;
  requestError?: string | null;
  refresh: () => void;
}

export function ProjectGitSummary(props: SummaryProps) {
  const [useUpstream, setUpstream] = useState(false);
  const { origin, repository: upstream, git } = props;
  if (!git?.isRepo) return null;
  const fork = !!origin && !!upstream && origin.toLowerCase() !== upstream.toLowerCase();
  const repository = fork && !useUpstream ? origin : (upstream ?? origin);
  return (
    <RepositorySummary
      key={JSON.stringify([props.environmentId, props.projectId, props.host, repository])}
      {...props}
      git={git}
      selectedName={repository}
      fork={fork}
      setUpstream={setUpstream}
    />
  );
}

function RepositorySummary({
  environmentId,
  repository: upstream,
  selectedName: repository,
  host = "github.com",
  origin,
  git,
  list,
  projectId,
  total,
  branchError,
  requestError,
  refresh,
  tracked = false,
  folderName,
  history,
  fork,
  setUpstream,
  phoneProject,
}: SummaryProps & {
  git: VcsStatusResult;
  selectedName: string | undefined;
  fork: boolean;
  setUpstream: (active: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const remote = git.hasPrimaryRemote;
  const selected = repository ? { host, repository } : undefined;
  const tasks = useProjectTasks({
    environmentId,
    projectId,
    branch: git.refName,
    selected,
    list,
    requestError,
    tracked,
    preferLocal: fork && repository === origin,
    enabled: remote && !history,
  });
  const current = history ? undefined : currentPullRequest(git, selected, tasks.branchPr);
  if (phoneProject) {
    return (
      <PhoneProjectGit
        active={phoneProject.active}
        git={git}
        tasks={tasks}
        total={total}
        current={current}
        history={history}
        branchError={branchError}
        name={repository ?? folderName ?? phoneProject.name}
        github={!!repository && host === "github.com"}
        fork={fork && origin && upstream ? { origin, upstream, setUpstream } : undefined}
        refresh={() => {
          refresh();
          tasks.refresh();
        }}
      />
    );
  }
  const steps = [
    { icon: GitBranchIcon, label: gt`Local branches`, value: git.refName ?? "HEAD", count: total },
    {
      icon: GitCommitHorizontalIcon,
      label: gt`Uncommitted`,
      value: "+" + git.workingTree.insertions + "  −" + git.workingTree.deletions,
      count: git.workingTree.fileCount ?? git.workingTree.files.length,
    },
    {
      icon: UploadIcon,
      label: gt`Push`,
      value: git.hasUpstream ? "↑ " + git.aheadCount + "  ↓ " + git.behindCount : gt`No upstream`,
    },
    {
      icon: PullRequestGlyph.pullRequest,
      label: (git.refName ?? "HEAD") + " · " + gt`Pull requests`,
      value: current
        ? "#" +
          current.number +
          " · " +
          resolvePullRequestState({ ...current, isDraft: !!current.isDraft }, resolve).label
        : tasks.basePending || history === "loading"
          ? gt`Loading…`
          : tasks.baseFailed || history === "unavailable"
            ? gt`Unavailable`
            : gt`None`,
    },
  ];
  return (
    <section
      data-project-git=""
      aria-label={gt`Git`}
      className="min-w-0 px-2 pb-4 text-sm text-pac-fg"
    >
      <div className="mb-2 flex min-h-9 items-center gap-2 pl-1.5">
        <GitCommitHorizontalIcon className="shrink-0 text-pac-muted" size={16} />
        {fork ? (
          <select
            aria-label={gt`Repository`}
            className="min-w-0 flex-1 cursor-pointer truncate rounded-md bg-transparent py-1 text-pac-sm font-medium hover:bg-muted"
            value={repository}
            onChange={(event) => setUpstream(event.target.value === upstream)}
          >
            <option value={origin}>{origin}</option>
            <option value={upstream}>{upstream}</option>
          </select>
        ) : (
          <h3 className="min-w-0 flex-1 truncate text-pac-sm font-medium">
            {repository ?? folderName ?? gt`Repository`}
          </h3>
        )}
        {git.headSha && (
          <span className="shrink-0 font-mono text-xs text-pac-muted">
            {git.headSha.slice(0, 7)}
          </span>
        )}
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt`Refresh`}
          onClick={() => {
            refresh();
            tasks.refresh();
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <dl className="mx-1 grid grid-cols-2 gap-x-3 gap-y-3 rounded-xl bg-muted/60 px-3 py-3">
        {steps.map(({ icon: Icon, label, value, count }) => (
          <div key={label} className="min-w-0">
            <dt className="flex items-center gap-1.5 text-xs text-pac-muted">
              <Icon size={14} className="shrink-0" />
              <span className="truncate">{label}</span>
              {count != null && (
                <span className="shrink-0 font-medium tabular-nums text-pac-fg">{count}</span>
              )}
            </dt>
            <dd className="mt-1 line-clamp-2 text-pac-sm font-medium wrap-anywhere tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {branchError && (
        <p role="status" className="mt-2 text-xs text-pac-muted">
          {branchError}
        </p>
      )}
      {history ? (
        <p role="status" className="mt-3 px-2 py-3 text-xs text-pac-muted">
          {history === "unavailable"
            ? gt`Pull requests unavailable`
            : history === "loading"
              ? gt`Loading…`
              : gt`No pull requests`}
        </p>
      ) : remote ? (
        <ProjectTasks model={tasks} />
      ) : null}
    </section>
  );
}
