import { shownLocation } from "../pages.logic";
import { useRouterState } from "@tanstack/react-router";
import { trackSubmission } from "../submissionAnalytics";
import {
  SPACE,
  type SpaceActivity,
  type SpaceDetail,
  type SpaceIssue,
} from "@t3tools/pac-contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  CircleDotIcon,
  GitCommitHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  FolderIcon,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { usePacCompact } from "../shell/pacPhone";
import { PAC_SPACE_COLLABORATION_ENABLED } from "../spaceFeature";
import type { PacApi } from "../api";
import type { CachedRead } from "../cache/pacCache";
import { TouchHistory, TouchIssues } from "../touch/TouchActivity";
import { SpaceLoadingLogo } from "./SpaceLoadingLogo";
import { formatSpaceTime } from "./formatSpaceTime";

const Review = lazy(() => import("../touch/SpaceReview"));
const ProjectOverview = lazy(() => import("./SpaceProjectOverview"));

export function SpaceActivityView(props: {
  api: PacApi;
  activity: CachedRead<SpaceActivity>;
  needsInvite: boolean;
  onJoin: () => void;
  onReview: (() => void) | undefined;
  detail: SpaceDetail | undefined;
  projectId: string | undefined;
  name: string;
  computerName: string;
  onOpenFiles: (homeRoot?: string) => void;
  boardHeader: HTMLElement | null;
  phoneBranch?: string | undefined;
  onChangeBranch?: (() => void) | undefined;
  searchOpen: boolean;
  onSearchOpenChange: (value: boolean) => void;
  onOpenMembers: () => void;
  workspace: string | undefined;
  environmentId: EnvironmentId | null;
  ensureSpace: () => Promise<SpaceDetail>;
  canWrite: boolean;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const resolve = useMessages();
  const spaceView = useRouterState({ select: (state) => shownLocation(state).search.spaceView });
  const project =
    props.environmentId && props.projectId && props.workspace
      ? {
          environmentId: props.environmentId,
          projectId: props.projectId,
          workspace: props.workspace,
        }
      : null;
  const view = project ? (spaceView ?? "overview") : "shared";
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const activity = props.activity;
  const fail = (error: unknown) =>
    toastManager.add({
      type: "error",
      title: gt`Could not complete the action`,
      description: String(error),
    });
  const save = async (issue?: SpaceIssue) => {
    if (!props.canWrite || busy || (!issue && !title.trim())) return;
    setBusy(true);
    try {
      await trackSubmission(
        props.api,
        issue ? "space_issue_update" : "space_issue_create",
        async () => {
          const space = await props.ensureSpace();
          if (issue) {
            await props.api.patch(SPACE.issues(space.id), {
              number: issue.number,
              state: issue.state === "open" ? "closed" : "open",
            });
          } else {
            await props.api.post(SPACE.issues(space.id), {
              title: title.trim(),
              body: body.trim(),
            });
          }
        },
      );
      if (!issue) {
        setAdding(false);
        setTitle("");
        setBody("");
      }
      activity.reload();
    } catch (error) {
      fail(error);
    }
    setBusy(false);
  };
  const changes = [
    ...(activity.data?.commits ?? []).map((commit) => ({
      key: commit.hash,
      title: commit.message,
      author: commit.author,
      date: commit.date,
      detail: commit.shortHash,
      hash: commit.shortHash,
    })),
    ...(props.detail?.commits ?? []).map((commit) => ({
      key: commit.id,
      title: commit.title,
      author: commit.authorName,
      date: commit.createdAt,
      detail: commit.summary,
    })),
  ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const issues = activity.data?.issues ?? [];
  const activityRouteMissing =
    activity.error !== null &&
    activity.error.status === 404 &&
    activity.error.originalMessage.startsWith("No PAC route ");
  const activityError = activityRouteMissing ? null : activity.error;
  const historyUnavailable = Boolean(activity.data?.historyUnavailable || activityRouteMissing);

  const paths = activity.data?.changedFiles ?? [];
  const emptyHistory = historyUnavailable
    ? gt`Could not read project history`
    : activity.loading
      ? gt`Loading…`
      : gt`No changes recorded yet`;
  if (props.needsInvite && view !== "review") {
    return (
      <section className="m-4 space-y-3 rounded-pac-card border border-border bg-card p-4">
        <h2 className="text-base font-semibold">{gt`Join Space`}</h2>
        <p className="text-sm leading-relaxed text-pac-muted">{gt`Enter the invitation code shared by the space owner.`}</p>
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-11" onClick={props.onJoin}>{gt`Join Space`}</Button>
          <Button
            className="min-h-11"
            variant="ghost"
            onClick={activity.reload}
          >{gt`Retry`}</Button>
          <Button
            className="min-h-11"
            variant="ghost"
            onClick={() => props.onOpenFiles()}
          >{gt`Project files`}</Button>
        </div>
      </section>
    );
  }
  return (
    <main
      className={
        view === "overview"
          ? "h-full min-h-0 w-full"
          : "mx-auto w-full max-w-6xl space-y-5 px-4 pt-5 pb-8 sm:px-7"
      }
    >
      {!project && props.projectId && (
        <Button className="mt-4" size="sm" variant="outline" onClick={() => props.onOpenFiles()}>
          <FolderIcon size={14} />
          {gt`Project files`}
        </Button>
      )}
      {project && view === "overview" && (
        <Suspense fallback={<SpaceLoadingLogo />}>
          <ProjectOverview
            key={JSON.stringify([project.environmentId, project.projectId])}
            {...project}
            api={props.api}
            detail={props.detail}
            activity={activity.data}
            loading={activity.loading}
            error={activityError?.message}
            name={props.name}
            computerName={props.computerName}
            onRefresh={activity.reload}
            onOpenFiles={props.onOpenFiles}
            onOpenMembers={props.onOpenMembers}
            canWrite={props.canWrite}
            phoneBranch={props.phoneBranch}
            boardHeader={props.boardHeader}
            searchOpen={props.searchOpen}
            onSearchOpenChange={props.onSearchOpenChange}
          />
        </Suspense>
      )}
      {project && view === "review" && (
        <Suspense fallback={<SpaceLoadingLogo />}>
          <Review
            environmentId={project.environmentId}
            workspace={project.workspace}
            onChangeBranch={props.onChangeBranch}
          />
        </Suspense>
      )}
      {project && view === "changes" && props.onReview ? (
        <TouchHistory
          {...project}
          paths={paths}
          changes={changes}
          onReview={props.onReview}
          onRefresh={activity.reload}
          empty={activityError?.message ?? (paths.length || changes.length ? null : emptyHistory)}
        />
      ) : (
        (view === "changes" || view === "shared") && (
          <section>
            <div className="mb-3 flex items-center gap-2">
              <h2 className="mr-auto text-base font-semibold">{gt`Change history`}</h2>
              <Button size="sm" variant="ghost" aria-label={gt`Refresh`} onClick={activity.reload}>
                <RefreshCwIcon size={14} />
              </Button>
            </div>
            {activityError && (
              <p role="alert" className="mb-2 text-sm text-pac-muted">
                {activityError.message}
              </p>
            )}
            <ul className="divide-y divide-border rounded-pac-card border border-border bg-card px-4">
              {Boolean(activity.data?.changedFiles?.length) && (
                <li className="py-3">
                  <p className="mb-1 text-sm font-medium">{gt`Uncommitted changes`}</p>
                  {activity.data?.changedFiles.map((path) => (
                    <p key={path} className="break-all font-mono text-xs text-pac-muted">
                      {path}
                    </p>
                  ))}
                </li>
              )}
              {changes.map((row) => (
                <li key={row.key} className="flex items-start gap-3 py-3">
                  <GitCommitHorizontalIcon className="mt-1 shrink-0 text-pac-muted" size={16} />
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{row.title}</p>
                    <p className="break-words text-xs text-pac-muted">
                      {row.author} · {formatSpaceTime(row.date, resolve)} · {row.detail}
                    </p>
                  </div>
                </li>
              ))}
              {!changes.length && !activity.data?.changedFiles?.length && !activityError && (
                <li className="py-4 text-sm text-pac-muted">{emptyHistory}</li>
              )}
            </ul>
          </section>
        )
      )}

      {(view === "issues" || view === "shared") && (
        <section data-phone-issues={phone ? "" : undefined}>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold">
              {phone && adding ? gt`New issue` : gt`Issues`}
            </h2>
            {props.canWrite && !adding && !activityRouteMissing && (
              <Button size="sm" onClick={() => setAdding(true)}>
                <PlusIcon size={14} />
                {gt`New issue`}
              </Button>
            )}
          </div>
          {view === "issues" && activityError && <p role="alert">{activityError.message}</p>}
          {adding && props.canWrite && (
            <form
              data-phone-issue-form={phone ? "" : undefined}
              className="mb-3 space-y-3 rounded-pac-card border border-border bg-card p-4"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              {phone && (
                <>
                  <span className="block text-sm text-muted-foreground">{gt`Project`}</span>
                  <p
                    data-work-body=""
                    className="mb-8 flex min-h-14 items-center gap-3 rounded-2xl bg-(--pac-touch-card) px-4"
                  >
                    <FolderIcon size={21} className="shrink-0" />
                    <span className="truncate">{props.name}</span>
                  </p>
                  <span className="block text-sm text-muted-foreground">{gt`Title`}</span>
                </>
              )}
              <Input
                autoFocus
                aria-label={gt`Title`}
                placeholder={gt`Issue title`}
                maxLength={200}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              {phone && (
                <span className="mt-6 block text-sm text-muted-foreground">{gt`Description`}</span>
              )}
              <Textarea
                aria-label={gt`Description`}
                placeholder={gt`Description`}
                maxLength={8000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setAdding(false)}
                >{gt`Cancel`}</Button>
                <Button
                  size="sm"
                  type="submit"
                  disabled={busy || !title.trim()}
                >{gt`Create`}</Button>
              </div>
            </form>
          )}
          {phone && adding && props.canWrite ? null : props.onReview && issues.length ? (
            <TouchIssues
              issues={issues}
              canWrite={props.canWrite}
              busy={busy}
              onChange={(issue) => void save(issue)}
            />
          ) : (
            <ul className="divide-y divide-border rounded-pac-card border border-border bg-card px-4">
              {issues.map((issue) => (
                <li key={issue.number} className="flex items-start gap-3 py-3">
                  <CircleDotIcon size={16} className="mt-1 shrink-0 text-pac-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium">{issue.title}</p>
                    {issue.body && (
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-pac-muted">
                        {issue.body}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-pac-muted">
                      #{issue.number} ·{" "}
                      {issue.source &&
                        (PAC_SPACE_COLLABORATION_ENABLED || issue.source !== "human") && (
                          <>
                            {issue.source === "human"
                              ? gt`Member`
                              : issue.source === "agent"
                                ? gt`Agent`
                                : gt`Bot`}{" "}
                            ·{" "}
                          </>
                        )}
                      {issue.author} · {issue.state === "open" ? gt`Open issue` : gt`Closed issue`}
                    </p>
                  </div>
                  {props.canWrite && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void save(issue)}
                    >
                      {issue.state === "open" ? gt`Close issue` : gt`Reopen issue`}
                    </Button>
                  )}
                </li>
              ))}
              {!issues.length && !activityError && (
                <li className="py-4 text-sm text-pac-muted">
                  {activity.loading ? gt`Loading…` : gt`No issues yet`}
                </li>
              )}
            </ul>
          )}
          {phone && !adding && props.canWrite && !activityRouteMissing && (
            <button
              type="button"
              data-work-primary=""
              aria-label={gt`Create issue`}
              className="sticky bottom-0 mt-8 w-full"
              onClick={() => setAdding(true)}
            >
              <PlusIcon size={20} />
              {gt`New issue`}
            </button>
          )}
        </section>
      )}
    </main>
  );
}
