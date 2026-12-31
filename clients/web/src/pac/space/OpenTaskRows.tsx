import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { IssueGlyph, issueStatePresentation } from "~/components/issue/issuePresentation";
import {
  PULL_REQUEST_STATE_PRESENTATION,
  PullRequestGlyph,
} from "~/components/pullRequest/pullRequestIcons";
import { resolvePullRequestState } from "~/components/pullRequest/pullRequestPresentation";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import type { Row, Tab } from "./ProjectTasks";
import { hostedRepository } from "./projectGit";
import { openProjectTasks } from "./projectTasksSurface";
import { useOpenTask, useOpenTasks } from "./useOpenTasks";

const MENU_ROWS = 20;

function TaskGlyph({ row }: { row: Row }) {
  const resolve = useMessages();
  const { Icon, toneClassName } =
    "displayKey" in row
      ? issueStatePresentation(row.state)
      : "closed" in row && row.__typename === "Issue"
        ? { ...PULL_REQUEST_STATE_PRESENTATION.open, Icon: IssueGlyph.issue }
        : resolvePullRequestState({ state: "open", isDraft: row.isDraft === true }, resolve);
  return <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", toneClassName)} />;
}

function OpenTaskRow({
  project,
  threadRef,
  tab,
}: {
  project: EnvironmentProject;
  threadRef: ScopedThreadRef;
  tab: Tab;
}) {
  const gt = useGT();
  const openTask = useOpenTask(threadRef);
  const tasks = useOpenTasks(project, tab);
  const { rows, failed, pending, more } = tasks;
  const Icon = tab === "prs" ? PullRequestGlyph.pullRequest : IssueGlyph.issue;
  const label = tab === "prs" ? gt`Pull requests` : gt`Issues`;

  return (
    <Menu onOpenChange={(isOpen) => isOpen && tasks.refreshIfStale()}>
      <MenuTrigger render={<ThreadDetailsControl part="select" />}>
        <Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
          {label}
        </span>
        {pending || failed ? null : (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {rows.length}
            {more ? "+" : ""}
          </span>
        )}
      </MenuTrigger>
      <MenuPopup align="start" className="w-80">
        {rows.slice(0, MENU_ROWS).map((row) => (
          <MenuItem key={row.url} className="items-start" onClick={(event) => openTask(event, row)}>
            <TaskGlyph row={row} />
            <span className="min-w-0 flex-1">
              <span dir={textDirection(row.title)} className="line-clamp-2 wrap-anywhere">
                {row.title}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {["displayKey" in row ? row.displayKey : `#${row.number}`, row.author?.login]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </MenuItem>
        ))}
        {rows.length === 0 ? (
          <p role="status" className="px-2 py-2 text-sm text-muted-foreground">
            {failed
              ? gt`Unavailable`
              : pending
                ? gt`Loading…`
                : tab === "prs"
                  ? gt`No open pull requests`
                  : gt`No open issues`}
          </p>
        ) : null}
        <MenuSeparator />
        <MenuItem
          onClick={() => openProjectTasks(threadRef, { tab, projectId: project.id, title: label })}
        >{gt`View all`}</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** The repository's open pull requests and issues, below the thread's branch. */
export function OpenTaskRows({
  project,
  threadRef,
}: {
  project: EnvironmentProject;
  threadRef: ScopedThreadRef;
}) {
  if (!hostedRepository(project.repositoryIdentity)) return null;
  return (
    <>
      <OpenTaskRow project={project} threadRef={threadRef} tab="prs" />
      <OpenTaskRow project={project} threadRef={threadRef} tab="issues" />
    </>
  );
}
