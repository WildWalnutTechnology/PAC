import type { VcsStatusResult } from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  RefreshCwIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { GitHubIcon } from "~/components/Icons";
import { ProjectFavicon, type ProjectFaviconProject } from "~/components/ProjectFavicon";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { resolvePullRequestState } from "~/components/pullRequest/pullRequestPresentation";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import type { useProjectTasks } from "../space/ProjectTasks";
import type { currentPullRequest } from "../space/projectGit";
import type { HistoryStatus } from "../space/useProjectRemote";
import { TouchIcon } from "./TouchIcon";
import { PhoneGitTasks } from "./PhoneGitTasks";
import "./phoneGit.css";

type Fork = { origin: string; upstream: string; setUpstream: (active: boolean) => void };

function RepositoryGlyph({ github }: { github: boolean }) {
  return (
    <span data-phone-git-mark="">
      {github ? <GitHubIcon className="size-7" /> : <GitBranchIcon size={25} />}
    </span>
  );
}

function RepositoryPicker({
  fork,
  name,
  github,
  close,
}: {
  fork: Fork;
  name: string;
  github: boolean;
  close: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup data-phone-git-sheet="" showCloseButton={false}>
        <div data-work-safe="" className="px-5 pt-5">
          <header className="mb-8 grid grid-cols-[44px_1fr_44px] items-center">
            <button
              type="button"
              aria-label={gt`Close`}
              className="grid size-11 place-items-center rounded-full bg-black/5 dark:bg-white/10"
              onClick={close}
            >
              <XIcon size={21} />
            </button>
            <DialogTitle>
              <span className="block text-center text-lg">{gt`Choose repository`}</span>
            </DialogTitle>
          </header>
          {(["origin", "upstream"] as const).map((remote) => {
            const repo = fork[remote];
            return (
              <button
                type="button"
                key={remote}
                aria-pressed={repo === name}
                className="mb-3 flex min-h-[88px] w-full items-center gap-4 bg-(--pac-touch-card) px-4 text-left"
                onClick={() => {
                  close();
                  fork.setUpstream(remote === "upstream");
                }}
              >
                <RepositoryGlyph github={github} />
                <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span className="truncate font-semibold">{repo}</span>
                  <span className="truncate text-sm text-(--pac-touch-quiet)">
                    {remote} · {remote === "origin" ? gt`Personal fork` : gt`Upstream repository`}
                  </span>
                </span>
                {repo === name && <CheckIcon size={23} className="text-(--pac-touch-blue)" />}
              </button>
            );
          })}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

export function PhoneGitEmpty({
  title,
  computer,
  project,
  loading,
  failed,
  refresh,
}: {
  title: string;
  computer: string;
  project: ProjectFaviconProject | undefined;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
}) {
  const gt = useGT();
  return (
    <section data-phone-git="" aria-label={gt`Git`}>
      <div className="flex h-[54px] items-center gap-3">
        {project ? (
          <ProjectFavicon project={project} className="size-[42px] shrink-0 rounded-xl" />
        ) : (
          <TouchIcon name="work" size={42} />
        )}
        <div className="min-w-0">
          <h3 className="truncate font-semibold">{title}</h3>
          <div className="truncate text-pac-sm text-(--pac-touch-quiet)">{computer}</div>
        </div>
      </div>
      <div
        data-phone-git-empty=""
        role="status"
        className="flex flex-col items-center gap-8 text-center"
      >
        <span className="grid size-[94px] place-items-center bg-(--pac-touch-sheet) text-(--pac-touch-quiet)">
          <GitBranchIcon size={45} strokeWidth={1.7} />
        </span>
        <p className="leading-8 font-semibold">
          {failed
            ? gt`Unavailable`
            : loading
              ? gt`Loading…`
              : gt`This project isn’t a Git repository`}
        </p>
        {!loading && (
          <button
            type="button"
            className="flex h-[49px] min-w-[138px] items-center justify-center gap-2 rounded-full bg-(--pac-touch-ink) px-5 font-semibold text-(--pac-touch-canvas)"
            onClick={refresh}
          >
            <RefreshCwIcon size={18} />
            {gt`Refresh`}
          </button>
        )}
      </div>
    </section>
  );
}

export function PhoneProjectGit({
  active,
  git,
  tasks,
  total,
  current,
  history,
  branchError,
  name,
  github,
  fork,
  refresh,
}: {
  active: boolean;
  git: VcsStatusResult;
  tasks: ReturnType<typeof useProjectTasks>;
  total: number | undefined;
  current: ReturnType<typeof currentPullRequest>;
  history: HistoryStatus | undefined;
  branchError: string | null | undefined;
  name: string;
  github: boolean;
  fork: Fork | undefined;
  refresh: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [choosing, setChoosing] = useState(false);
  const tree = git.workingTree;
  const count = tree.fileCount ?? tree.files.length;
  const pr =
    current && resolvePullRequestState({ ...current, isDraft: !!current.isDraft }, resolve);
  return (
    <section data-phone-git="" data-project-git="" aria-label={gt`Git`}>
      <div className="mb-[13px] flex h-[54px] items-center gap-3">
        <RepositoryGlyph github={github} />
        {fork ? (
          <button
            type="button"
            aria-label={gt`Repository`}
            aria-haspopup="dialog"
            onClick={() => setChoosing(true)}
            className="flex h-11 min-w-0 flex-1 items-center gap-2 text-left font-semibold"
          >
            <span className="truncate">{name}</span>
            <ChevronsUpDownIcon size={16} className="ms-auto shrink-0 text-(--pac-touch-quiet)" />
          </button>
        ) : (
          <h3 className="min-w-0 flex-1 truncate font-semibold">{name}</h3>
        )}
        {git.headSha && (
          <span className="shrink-0 font-mono text-sm text-(--pac-touch-quiet)">
            {git.headSha.slice(0, 7)}
          </span>
        )}
        <button
          type="button"
          aria-label={gt`Refresh`}
          onClick={refresh}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-(--pac-touch-sheet)"
        >
          <RefreshCwIcon size={18} />
        </button>
      </div>
      {choosing && fork && (
        <RepositoryPicker
          fork={fork}
          name={name}
          github={github}
          close={() => setChoosing(false)}
        />
      )}
      <dl data-phone-git-stats="">
        <div>
          <dt>
            <GitBranchIcon />
            {gt`Local branches`}
            {total != null && " · " + total}
          </dt>
          <dd>{git.refName ?? "HEAD"}</dd>
        </div>
        <div>
          <dt>
            <GitCommitHorizontalIcon />
            {gt({ context: "Phone project Git" })`Uncommitted`} ·{" "}
            {gt`${plural({ count }, { "=1": "1 file", other: part`${{ count }} files` })}`}
          </dt>
          <dd>
            <span data-phone-git-tone="open">+{tree.insertions}</span>
            <span className="ms-5 text-destructive">−{tree.deletions}</span>
          </dd>
        </div>
        <div>
          <dt>
            <UploadIcon />
            {gt`Push`}
          </dt>
          <dd>
            {git.hasUpstream ? (
              <>
                <ArrowUpIcon />
                {git.aheadCount}
                <ArrowDownIcon className="ms-4" />
                {git.behindCount}
              </>
            ) : (
              gt`No upstream`
            )}
          </dd>
        </div>
        <div>
          <dt>
            <PullRequestGlyph.pullRequest />
            {gt`Current branch PR`}
          </dt>
          <dd data-phone-git-tone={current?.isDraft ? "draft" : current?.state}>
            {current && pr
              ? "#" + current.number + " · " + pr.label
              : tasks.basePending || history === "loading"
                ? gt`Loading…`
                : tasks.baseFailed || history === "unavailable"
                  ? gt`Unavailable`
                  : gt`None`}
          </dd>
        </div>
      </dl>
      {branchError && (
        <p role="status" className="pt-3 text-sm text-(--pac-touch-quiet)">
          {branchError}
        </p>
      )}
      {history ? (
        <p role="status" className="py-6 text-center text-sm text-(--pac-touch-quiet)">
          {history === "unavailable"
            ? gt({ context: "Phone project Git" })`Pull requests unavailable`
            : history === "loading"
              ? gt`Loading…`
              : gt({ context: "Phone project Git" })`No pull requests`}
        </p>
      ) : git.hasPrimaryRemote ? (
        <PhoneGitTasks model={tasks} active={active} />
      ) : null}
    </section>
  );
}
