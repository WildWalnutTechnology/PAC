import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ProjectId, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, RefreshCwIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { ensureLocalApi } from "~/localApi";
import { useProject } from "~/state/entities";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { ProjectTasks, type Tab, useProjectTasks } from "./ProjectTasks";
import { openProjectTasks, projectTasksTarget } from "./projectTasksSurface";
import { projectRepository, repositoryTasksUrl, useOpenTask } from "./useOpenTasks";

function RepositoryTasks({
  project,
  repository,
  threadRef,
  tab,
}: {
  project: EnvironmentProject;
  repository: NonNullable<ReturnType<typeof projectRepository>>;
  threadRef: ScopedThreadRef;
  tab: Tab;
}) {
  const gt = useGT();
  const openTask = useOpenTask(threadRef);
  const { environmentId, id: projectId } = project;
  const { selected, readsServer, fork } = repository;
  const requests = useEnvironmentQuery(
    readsServer
      ? pullRequestEnvironment.list({
          environmentId,
          input: { projectId, state: "all", involvement: "all", limit: 50 },
        })
      : null,
  );
  const tasks = useProjectTasks({
    projectId,
    environmentId,
    selected,
    branch: null,
    list: requests.data,
    requestError: requests.error,
    preferLocal: fork,
    tracked: false,
    enabled: true,
    // The list continues the open rows of the thread details.
    defaultState: "open",
  });
  // The tab's target decides the list, so opening the other one from the thread details moves it.
  if (tasks.tab !== tab) tasks.selectTab(tab);
  const url = repositoryTasksUrl(selected, tab);
  return (
    <section aria-label={selected.repository} className="px-2 pb-4 text-sm text-pac-fg">
      <div className="flex min-h-10 items-center gap-1 pt-1 pl-2">
        <h3 className="min-w-0 flex-1 truncate text-pac-sm font-medium">{selected.repository}</h3>
        {url && (
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt`Open in browser`}
            title={gt`Open in browser`}
            onClick={() => void ensureLocalApi().shell.openExternal(url)}
          >
            <ArrowUpRightIcon />
          </Button>
        )}
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt`Refresh`}
          title={gt`Refresh`}
          onClick={() => {
            if (readsServer) requests.refresh();
            tasks.refresh();
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <ProjectTasks
        model={{
          ...tasks,
          selectTab: (next) =>
            openProjectTasks(threadRef, {
              tab: next,
              projectId,
              title: next === "prs" ? gt`Pull requests` : gt`Issues`,
            }),
        }}
        onOpen={openTask}
      />
    </section>
  );
}

/** Every pull request and issue of a project's repository, in a right panel tab. */
export function ProjectTasksPanel({
  threadRef,
  target,
  visible,
}: {
  threadRef: ScopedThreadRef;
  target: string | undefined;
  visible: boolean;
}) {
  const gt = useGT();
  const shown = projectTasksTarget(target);
  const project = useProject(
    shown && scopeProjectRef(threadRef.environmentId, ProjectId.make(shown.projectId)),
  );
  const repository = project && projectRepository(project);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-pac-base" hidden={!visible}>
      {shown && project && repository ? (
        <RepositoryTasks
          key={`${project.id} ${repository.selected.host} ${repository.selected.repository}`}
          project={project}
          repository={repository}
          threadRef={threadRef}
          tab={shown.tab}
        />
      ) : (
        <p role="status" className="px-4 py-3 text-xs text-pac-muted">
          {shown && !project ? gt`Loading…` : gt`Unavailable`}
        </p>
      )}
    </div>
  );
}
