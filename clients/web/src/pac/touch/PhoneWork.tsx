import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleCheckBigIcon,
  EllipsisIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  LayersIcon,
  ListFilterIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SquarePenIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, use, useImperativeHandle, useState } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironmentScope } from "~/state/session";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import type { Project } from "~/types";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { pacPagePath } from "../pages.logic";
import { PacProjectAddMenu } from "../shell/PacSidebarVisuals";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { pacHaptic } from "../shell/pacPhone";
import { useProjectOrganization } from "../shell/useProjectOrganization";
import { useWorkspaceTrees } from "../shell/useWorkspaceTrees";
import {
  buildPacSidebarModel,
  nextPacVisibleCount,
  pacThreadActivityMs,
  pacThreadKey,
} from "../shell/workspaceSidebar.logic";
import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import { PAC_SPACE_NAME, usePacSpaceEnabled } from "../spaceFeature";
import { selectPacComputer, usePacComputer } from "../usePacApi";
import type { PhoneProject } from "./PhoneProjectCard";
import { PhoneDrawerHeading } from "./PhoneDrawerHeading";
import { phoneDrawerGroups } from "./phoneDrawerGroups";
import { PhoneWorkspaceCard } from "./PhoneWorkspaceCard";
import { ProjectSessions, WorkSessions, type WorkPanel } from "./PhoneWorkActivity";
import { PhoneSearchField, PhoneWorkSearch } from "./PhoneWorkSearch";
import { PhoneTaskOverview } from "./PhoneTaskOverview";
import { PhoneLibraryBar } from "./TouchStatus";
import { DuoWorkOrigin, phoneWorkLocation, type PhoneWorkPosition } from "./phoneWorkNavigation";
import { PhoneDrawerContext, touchSectionPath } from "./navigation";
import { PhoneDetailHeader } from "./PhoneDetailHeader";
import { useDuoLayout } from "./useDuoLayout";

const ProjectFolder = lazy(() => import("../space/SpaceProjectFolder"));
const Review = lazy(() => import("./SpaceReview"));

type Tab = "projects" | "tasks" | "changes";

function WorkNameDialog(props: {
  readonly label: string;
  readonly field: string;
  readonly value: string;
  readonly submit: (value: string) => void;
  readonly cancel: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(props.value);
  return (
    <Dialog open onOpenChange={(open) => !open && props.cancel()}>
      <DialogPopup showCloseButton={false} data-phone-work-name="">
        <form
          className="px-5 pt-5 pb-10"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) props.submit(name.trim());
          }}
        >
          <header className="mb-8 flex items-center gap-3">
            <button
              type="button"
              aria-label={gt`Cancel`}
              data-pac-phone-circle=""
              onClick={props.cancel}
            >
              <XIcon size={19} />
            </button>
            <DialogTitle className="min-w-0 flex-1">
              <span className="block truncate text-center">{props.label}</span>
            </DialogTitle>
            <button
              type="submit"
              aria-label={gt`Done`}
              disabled={!name.trim()}
              data-pac-phone-circle="solid"
            >
              <CheckIcon size={20} />
            </button>
          </header>
          <label className="block text-sm text-muted-foreground">
            <span className="ms-3">{props.field}</span>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              data-work-body=""
              className="mt-2 block h-14 w-full rounded-2xl bg-(--pac-touch-sheet) px-4 text-(--pac-touch-ink) focus:outline-2 focus:outline-(--pac-touch-blue)"
            />
          </label>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function PhoneWork(panel: WorkPanel) {
  const { computer } = usePacComputer();
  const current = computer?.environmentId;
  const routeHash = useLocation({ select: (location) => location.hash });
  const companion = use(DuoWorkOrigin);
  const hash = companion?.origin?.hash ?? routeHash;
  const duo = useDuoLayout();
  // An unselected two-pane library already shows the task overview on the
  // detail side. Once a task is open, keep its source list beside it.
  if (hash === "task-overview" && (!duo?.split || companion?.origin)) {
    return <PhoneTaskOverview key={current} panel={panel} />;
  }
  return (
    <PhoneWorkLibrary
      key={current}
      current={current}
      panel={panel}
      currentTab={hash === "tasks" || hash === "changes" ? hash : "projects"}
    />
  );
}

// The phone unmounts its workspace list when pushing a thread. Keep only the
// last return point for this router, scoped to the same user, computer and group.
const cardReturns = new WeakMap<
  object,
  {
    scope: string;
    selector: string;
    offset: number;
    top: number;
    counts: Record<string, number>;
    collapsed: Record<string, boolean>;
  }
>();

function PhoneWorkLibrary({
  panel,
  currentTab,
  current,
}: {
  panel: WorkPanel;
  currentTab: Tab;
  current: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  const space = usePacSpaceEnabled();
  const drawer = use(PhoneDrawerContext);
  const userKey = usePacWorkspaceSidebarStore((store) => store.userKey);
  const { workOrder, projectByThread } = useProjectOrganization(userKey);
  // The same list also mounts off-screen behind a conversation. Only the
  // foreground Work route may consume its return position.
  const workRoute = useLocation({
    select: (location) => location.pathname === touchSectionPath("work"),
  });
  const routePosition = useLocation({ select: (location) => location.state.pacPhoneWork });
  const companion = use(DuoWorkOrigin);
  const position = companion?.origin?.position ?? routePosition;
  const here = position?.computer === current ? position : undefined;
  const show = (patch: Partial<PhoneWorkPosition>, tab = currentTab) => {
    if (!current) return;
    const position = { ...here, ...patch, computer: current };
    if (companion) {
      companion.change({ section: "work", computer: current, hash: tab, position });
      return;
    }
    void router.navigate({
      ...phoneWorkLocation(tab, position),
      replace: true,
    });
  };
  const setTab = (tab: Tab) => show({ project: undefined, review: undefined }, tab);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const groupId = here?.group;
  const setGroupId = (group: string) => show({ group });
  const [renameGroup, setRenameGroup] = useState<string | null>(null);
  const [renameProject, setRenameProject] = useState<string | null>(null);
  const [file, setFile] = useState<{ project: Project; path?: string } | null>(null);
  const selection = here?.changesProject;
  const select = (changesProject: string) => show({ changesProject }, "changes");
  const taskScope = here?.taskScope;
  const setTaskScope = (key: string | null) => show({ taskScope: key ?? undefined });
  const sessions = here?.project;
  const groups = panel.workGroups;
  const canOperate = useEnvironmentScope(current ?? null, AuthOrchestrationOperateScope);
  const scope = JSON.stringify([userKey, current, groupId]);
  const [saved] = useState(() => {
    const point = cardReturns.get(router);
    return point?.scope === scope ? point : undefined;
  });
  const [visibleCountByKey, setCounts] = useState<Record<string, number>>(saved?.counts ?? {});
  const [collapsedProjectKeys, setCollapsed] = useState<Record<string, boolean>>(
    saved?.collapsed ?? {},
  );
  const restore = useStableCallback((pane: HTMLDivElement | null) => {
    if (!pane) return;
    const point = cardReturns.get(router);
    if (!point || point.scope !== scope) return;
    pane.scrollTop = point.top;
    // Earlier groups can arrive after the first layout. Stop adjusting as soon
    // as the user takes over scrolling or navigates again.
    const align = () => {
      const row = pane.querySelector<HTMLElement>(point.selector);
      if (!row) return;
      pane.scrollTop +=
        row.getBoundingClientRect().top - pane.getBoundingClientRect().top - point.offset;
      if (document.activeElement === document.body) row.focus({ preventScroll: true });
    };
    const frame = requestAnimationFrame(align);
    const unobserve = observeResize(pane, align);
    const observer = new MutationObserver(align);
    observer.observe(pane, { childList: true, subtree: true });
    const controller = new AbortController();
    const cleanup = () => {
      cancelAnimationFrame(frame);
      unobserve();
      observer.disconnect();
      controller.abort();
      window.clearTimeout(timeout);
    };
    const stop = () => {
      if (cardReturns.get(router) === point) cardReturns.delete(router);
      cleanup();
    };
    const timeout = window.setTimeout(() => {
      if (router.latestLocation.pathname === touchSectionPath("work")) stop();
      else cleanup();
    }, 2500);
    for (const event of ["pointerdown", "wheel", "keydown"]) {
      pane.addEventListener(event, stop, { signal: controller.signal });
    }
    return cleanup;
  });
  const scopedProjects = panel.projects.filter(
    (project) => !current || project.environmentId === current,
  );
  const treeLayouts = useWorkspaceTrees(userKey, scopedProjects);
  const { projects } = buildPacSidebarModel({
    projects: scopedProjects,
    treeLayouts,
    threads: (panel.listedThreads ?? panel.threads).filter(
      (thread) =>
        (!current || thread.environmentId === current) &&
        thread.lineage.relationshipToParent !== "subagent",
    ),
    computers: panel.computers,
    scratchProjectKeys: panel.scratchProjectKeys,
    grouping: "project",
    selectedComputerIds: null,
    pinnedPlacement: "first",
    collapsedProjectKeys,
    projectByThread,
    projectOrder: workOrder,
    visibleCountByKey,
    activeThreadKey: panel.activeThreadKey,
  });
  const rename = projects.find(({ key }) => key === (panel.renamingProjectKey ?? renameProject));
  const editing = groups?.categories.find(({ id }) => id === renameGroup);
  const group = groups?.categories.find(({ id }) => id === groupId);
  const groupName = group?.name ?? gt`My projects`;
  const shown = group ? projects.filter(({ key }) => group.keys.includes(key)) : projects;
  const sections =
    drawer && currentTab === "projects" && !sessions
      ? phoneDrawerGroups(
          shown,
          (node) => !!node.project.pinnedAt,
          (node) =>
            node.allThreads.reduce(
              (last, thread) => Math.max(last, pacThreadActivityMs(thread)),
              Date.parse(node.project.createdAt) || 0,
            ),
        )
      : [{ key: null, rows: shown }];
  useImperativeHandle(panel.threadOrderRef, () =>
    (drawer ? sections.flatMap(({ rows }) => rows) : projects).flatMap((node) =>
      node.allThreads.map(pacThreadKey),
    ),
  );
  const selected = projects.find((node) => node.key === selection) ?? projects[0];
  const scoped = projects.find((node) => node.key === taskScope);
  const sessionNode = projects.find(({ key }) => key === sessions);
  const backFromProject = () => {
    if (here?.review === "project") show({ review: undefined });
    else if (query !== null) setQuery(null);
    else show({ project: undefined, review: undefined });
  };
  usePhonePageBack(
    file
      ? () => setFile(null)
      : search
        ? () => setSearch(false)
        : sessionNode
          ? backFromProject
          : currentTab !== "projects"
            ? () => setTab("projects")
            : null,
  );
  const workspace = gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`;
  const openProject = (node: PhoneProject, review = false) => {
    setSearch(false);
    setQuery(null);
    show({ project: node.key, review: review ? "projects" : undefined }, "projects");
  };
  const openProjectSpace = (node: PhoneProject) => {
    selectPacComputer(node.project.environmentId);
    void router.navigate({ to: pacPagePath("space"), search: { spaceProject: node.key } });
  };
  const openSpace = (join = false) => {
    void router.navigate({ to: pacPagePath("space"), search: join ? { spaceInvite: true } : {} });
  };
  const openFiles = (project: Project, path?: string) =>
    setFile({ project, ...(path ? { path } : {}) });
  const create = () => panel.onNewProject(group ? { id: group.id, kind: "custom" } : undefined);
  const tabs = [
    { id: "projects", name: gt`Projects`, Icon: FolderIcon },
    { id: "tasks", name: gt`Tasks`, Icon: CircleCheckBigIcon },
    {
      id: "changes",
      name: gt({ context: "iPhone workspace Git changes" })`Changes`,
      Icon: PullRequestGlyph.pullRequest,
    },
  ] as const;
  const add = (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-pac-phone-circle={projects.length ? "solid" : ""}
            aria-label={gt`Add`}
          />
        }
      >
        <PlusIcon size={23} />
      </MenuTrigger>
      <MenuPopup side="bottom" align="end">
        <MenuItem onClick={create}>
          {gt`New workspace`}
          <FolderPlusIcon className="ms-auto" />
        </MenuItem>
        {groups && (
          <MenuItem onClick={() => groups.startCreating()}>
            {gt`New group`}
            <LayersIcon className="ms-auto" />
          </MenuItem>
        )}
        <MenuItem
          onClick={() =>
            usePacNewProjectDialog
              .getState()
              .open({ initialMode: "folder", environmentId: current ?? null })
          }
        >
          {gt`Open existing folder`}
          <FolderOpenIcon className="ms-auto" />
        </MenuItem>
        <MenuItem
          onClick={() =>
            usePacNewProjectDialog
              .getState()
              .open({ initialMode: "clone", environmentId: current ?? null })
          }
        >
          {gt`Clone repository`}
          <GitBranchIcon className="ms-auto" />
        </MenuItem>
        {space && (
          <MenuItem onClick={() => openSpace(true)}>
            {gt`Join Space`}
            <UserPlusIcon className="ms-auto" />
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
  const empty = (
    <div className="mx-auto flex min-h-[45dvh] max-w-sm flex-col items-center justify-center gap-3 text-center">
      <FolderOpenIcon size={64} className="mb-3 text-muted-foreground" strokeWidth={1.4} />
      <h2 data-work-section="">{gt`No workspaces yet`}</h2>
      <p className="mb-5 text-base text-muted-foreground">{gt`Create a project on your cloud computer or open an existing folder.`}</p>
      <button
        type="button"
        data-work-body=""
        className="min-h-12 rounded-full bg-(--pac-touch-blue) px-10 font-medium text-white"
        onClick={create}
      >
        {gt`New workspace`}
      </button>
      {space && (
        <button
          type="button"
          data-work-body=""
          className="min-h-12 rounded-full bg-(--pac-touch-card) px-10 font-medium text-(--pac-touch-blue)"
          onClick={() => openSpace(true)}
        >{gt`Join Space`}</button>
      )}
    </div>
  );

  return (
    <div
      data-work-empty={!projects.length || sessionNode ? "" : undefined}
      data-phone-work={search ? "search" : sessionNode ? "project" : currentTab}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {search ? (
        <PhoneWorkSearch
          nodes={projects}
          panel={panel}
          onOpen={openProject}
          openFiles={openFiles}
          close={() => setSearch(false)}
        />
      ) : sessionNode ? (
        <>
          <PhoneDetailHeader
            title={sessionNode.project.title}
            subtitle={[
              panel.deviceByProjectKey?.get(sessionNode.key)?.name,
              sessionNode.project.workspaceRoot,
            ]
              .filter(Boolean)
              .join(" · ")}
            back={backFromProject}
            action={
              !here?.review &&
              canOperate &&
              panel.onNewThreadInProject && (
                <button
                  type="button"
                  data-pac-phone-circle=""
                  aria-label={gt`New thread`}
                  onClick={() => panel.onNewThreadInProject?.(sessionNode.project)}
                >
                  <SquarePenIcon size={20} strokeWidth={1.8} />
                </button>
              )
            }
          />
          {here?.review ? (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-(--work-inset) pb-6">
              <Suspense fallback={<p role="status" className="pt-8 text-center">{gt`Loading…`}</p>}>
                <Review
                  key={sessionNode.key}
                  environmentId={sessionNode.project.environmentId}
                  workspace={sessionNode.project.workspaceRoot}
                />
              </Suspense>
            </div>
          ) : (
            <>
              {query === null ? (
                <div data-work-project-actions="">
                  <button type="button" onClick={() => openFiles(sessionNode.project)}>
                    <FolderIcon size={17} />
                    <span className="truncate">{gt`Files`}</span>
                  </button>
                  <button type="button" onClick={() => show({ review: "project" })}>
                    <PullRequestGlyph.pullRequest size={17} />
                    <span className="truncate">{gt({
                      context: "iPhone workspace Git changes",
                    })`Changes`}</span>
                  </button>
                  <button type="button" aria-label={gt`Search`} onClick={() => setQuery("")}>
                    <SearchIcon size={19} />
                  </button>
                  {space && (
                    <Menu>
                      <MenuTrigger render={<button type="button" aria-label={gt`More`} />}>
                        <EllipsisIcon size={20} />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => openProjectSpace(sessionNode)}>
                          <LayersIcon />
                          {PAC_SPACE_NAME}
                        </MenuItem>
                        {canOperate && panel.onProjectRenameCommit && (
                          <MenuItem onClick={() => setRenameProject(sessionNode.key)}>
                            <PencilIcon />
                            {gt`Rename`}
                          </MenuItem>
                        )}
                      </MenuPopup>
                    </Menu>
                  )}
                </div>
              ) : (
                <PhoneSearchField
                  label={gt`Search conversations`}
                  value={query}
                  setValue={setQuery}
                  close={() => setQuery(null)}
                />
              )}
              <div
                data-work-safe=""
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-(--work-inset)"
              >
                <ProjectSessions
                  key={sessionNode.key}
                  panel={panel}
                  node={sessionNode}
                  query={query ?? ""}
                />
              </div>
            </>
          )}
        </>
      ) : (
        <>
          {currentTab !== "changes" || !selected ? (
            <PhoneLibraryBar>
              {currentTab === "tasks" ? (
                <>
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          data-pac-phone-circle=""
                          aria-label={gt`Filter by project`}
                        />
                      }
                    >
                      <ListFilterIcon size={21} />
                    </MenuTrigger>
                    <MenuPopup side="bottom" align="end">
                      <MenuItem onClick={() => setTaskScope(null)}>
                        {gt`All projects`}
                        {!scoped && <CheckIcon className="ms-auto" />}
                      </MenuItem>
                      {projects.map(({ key, project }) => (
                        <MenuItem key={key} onClick={() => setTaskScope(key)}>
                          {project.title}
                          {scoped?.key === key && <CheckIcon className="ms-auto" />}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                  {projects.length ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            data-pac-phone-circle=""
                            aria-label={gt`New thread`}
                            disabled={!canOperate || !panel.onNewThreadInProject}
                          />
                        }
                      >
                        <PlusIcon size={22} />
                      </MenuTrigger>
                      <MenuPopup align="end" side="bottom">
                        {projects.map(({ key, project }) => (
                          <MenuItem key={key} onClick={() => panel.onNewThreadInProject?.(project)}>
                            {project.title}
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  ) : (
                    add
                  )}
                </>
              ) : (
                <>
                  {projects.length > 0 && (
                    <Menu>
                      <MenuTrigger
                        render={
                          <button type="button" data-pac-phone-circle="" aria-label={gt`More`} />
                        }
                      >
                        <EllipsisIcon size={22} />
                      </MenuTrigger>
                      <MenuPopup align="end" side="bottom">
                        <MenuItem onClick={() => setSearch(true)}>{gt`Search projects`}</MenuItem>
                        <MenuItem onClick={() => setTab("tasks")}>{gt`Tasks`}</MenuItem>
                        {groups && (
                          <MenuItem
                            onClick={() => groups.startCreating()}
                          >{gt`New group`}</MenuItem>
                        )}
                        {group && groups && (
                          <>
                            <MenuItem
                              onClick={() => setRenameGroup(group.id)}
                            >{gt`Rename group`}</MenuItem>
                            <MenuItem
                              onClick={() => {
                                groups.setCategories((items) =>
                                  items.filter((item) => item.id !== group.id),
                                );
                                setGroupId("");
                              }}
                            >{gt`Delete group`}</MenuItem>
                          </>
                        )}
                      </MenuPopup>
                    </Menu>
                  )}
                  {add}
                </>
              )}
            </PhoneLibraryBar>
          ) : null}
          <div
            key={currentTab}
            ref={workRoute && currentTab === "projects" && !companion ? restore : undefined}
            onClickCapture={(event) => {
              if (currentTab !== "projects" || companion || !(event.target instanceof Element))
                return;
              const row = event.target.closest<HTMLElement>(
                "[data-pac-thread-key], [data-pac-project-key]",
              );
              if (!row) return;
              const attr = row.hasAttribute("data-pac-thread-key")
                ? "data-pac-thread-key"
                : "data-pac-project-key";
              cardReturns.set(router, {
                scope,
                selector: "[" + attr + '="' + CSS.escape(row.getAttribute(attr)!) + '"]',
                offset:
                  row.getBoundingClientRect().top - event.currentTarget.getBoundingClientRect().top,
                top: event.currentTarget.scrollTop,
                counts: visibleCountByKey,
                collapsed: collapsedProjectKeys,
              });
            }}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-(--work-inset) pb-(--work-overlay)"
          >
            {(currentTab !== "changes" || !selected) && (
              <h1 data-work-title="" className="ms-[3px] mt-[7px]">
                {currentTab === "projects"
                  ? workspace
                  : currentTab === "tasks"
                    ? gt`Tasks`
                    : gt({ context: "iPhone workspace Git changes" })`Changes`}
              </h1>
            )}
            {currentTab === "tasks" ? (
              <WorkSessions
                panel={panel}
                nodes={scoped ? [scoped] : projects}
                filter={here?.taskFilter}
                onFilter={(taskFilter) => show({ taskFilter })}
              />
            ) : currentTab === "changes" && selected ? (
              <Suspense fallback={<p role="status" className="pt-8 text-center">{gt`Loading…`}</p>}>
                <Review
                  key={selected.key}
                  environmentId={selected.project.environmentId}
                  workspace={selected.project.workspaceRoot}
                  work={{
                    name: selected.project.title,
                    projects: projects.map(({ key, project }) => ({ key, title: project.title })),
                    select,
                  }}
                />
              </Suspense>
            ) : !projects.length ? (
              empty
            ) : (
              <>
                <div
                  data-work-project-group=""
                  className="mx-0.5 mt-5 mb-3 flex min-h-11 items-center justify-between gap-3"
                >
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          data-work-body=""
                          className="flex min-h-11 min-w-0 items-center gap-2 font-semibold"
                        />
                      }
                    >
                      <span className="truncate">{groupName}</span>
                      <ChevronDownIcon size={15} />
                    </MenuTrigger>
                    <MenuPopup align="start" side="bottom">
                      <MenuItem onClick={() => setGroupId("")}>
                        {gt`My projects`}
                        {!group && <CheckIcon className="ms-auto" />}
                      </MenuItem>
                      {groups?.categories.map(({ id, name }) => (
                        <MenuItem key={id} onClick={() => setGroupId(id)}>
                          {name}
                          {group?.id === id && <CheckIcon className="ms-auto" />}
                        </MenuItem>
                      ))}
                      {groups && (
                        <MenuItem onClick={() => groups.startCreating()}>{gt`New group`}</MenuItem>
                      )}
                    </MenuPopup>
                  </Menu>
                  {space && !drawer && (
                    <button
                      className="min-h-11 shrink-0 text-base font-medium text-(--pac-touch-blue)"
                      type="button"
                      onClick={() => openSpace()}
                    >
                      {PAC_SPACE_NAME}
                    </button>
                  )}
                </div>
                {sections.map(({ key: section, rows }) => (
                  <div
                    className="grid gap-3.75"
                    key={section ?? "all"}
                    data-phone-drawer-group={section ?? undefined}
                  >
                    {section && <PhoneDrawerHeading group={section} />}
                    {rows.map((node) => {
                      const { project, key } = node;
                      return (
                        <PhoneWorkspaceCard
                          canOperate={canOperate}
                          node={node}
                          key={key}
                          panel={panel}
                          activeThreadKey={companion ? panel.activeThreadKey : null}
                          onOpen={() => openProject(node)}
                          visibleCount={visibleCountByKey[key]}
                          toggle={() => setCollapsed((old) => ({ ...old, [key]: node.expanded }))}
                          more={() =>
                            setCounts((old) => ({ ...old, [key]: nextPacVisibleCount(old[key]) }))
                          }
                        >
                          {(hasLead, manageLead) => (
                            <PacProjectAddMenu
                              hasLead={hasLead}
                              onLead={manageLead}
                              projectTitle={project.title}
                              threads={node.allThreads}
                              onNewConversation={
                                canOperate && panel.onNewThreadInProject
                                  ? () => panel.onNewThreadInProject?.(project)
                                  : undefined
                              }
                              onNewQuickChat={
                                canOperate && panel.onNewQuickChatInProject
                                  ? () => panel.onNewQuickChatInProject?.(project)
                                  : undefined
                              }
                              onNewBot={
                                canOperate &&
                                panel.workspaceBots &&
                                project.workspaceRoot &&
                                node.computer?.phase === "connected"
                                  ? () => panel.workspaceBots?.onCreate(project)
                                  : undefined
                              }
                              onFork={canOperate ? panel.onForkThread : undefined}
                              onMore={(point) => panel.onProjectMenu?.(project, point)}
                              phoneActions={
                                <>
                                  <MenuItem onClick={() => openFiles(project)}>
                                    <FolderIcon />
                                    {gt`Project files`}
                                  </MenuItem>
                                  <MenuItem
                                    onClick={() => openProject(node)}
                                  >{gt`Project conversations`}</MenuItem>
                                  <MenuItem
                                    onClick={() => openProject(node, true)}
                                  >{gt`Changes`}</MenuItem>
                                  {canOperate && panel.onProjectRenameCommit && (
                                    <MenuItem onClick={() => setRenameProject(key)}>
                                      <PencilIcon />
                                      {gt`Rename`}
                                    </MenuItem>
                                  )}
                                </>
                              }
                            />
                          )}
                        </PhoneWorkspaceCard>
                      );
                    })}
                  </div>
                ))}
                {!shown.length && empty}
              </>
            )}
          </div>
          {!drawer && (
            <div data-phone-dock="">
              <nav
                data-pac-phone-capsule=""
                className="flex min-w-0 flex-1 p-1.25"
                aria-label={workspace}
              >
                {tabs.map(({ id, name, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-current={currentTab === id ? "page" : undefined}
                    onClick={() => {
                      if (currentTab !== id) pacHaptic("selection");
                      setTab(id);
                    }}
                    data-work-tab=""
                    className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-full"
                  >
                    <Icon size={23} strokeWidth={1.9} />
                    <span className="w-full truncate">{name}</span>
                  </button>
                ))}
              </nav>
              <button
                type="button"
                data-pac-phone-capsule=""
                aria-label={gt`Search projects`}
                onClick={() => setSearch(true)}
                className="grid aspect-square h-full shrink-0 place-items-center"
              >
                <SearchIcon size={26} strokeWidth={2.2} />
              </button>
            </div>
          )}
        </>
      )}
      {file && (
        <Suspense
          fallback={
            <p
              role="status"
              className="absolute inset-0 grid place-items-center bg-(--pac-touch-canvas)"
            >{gt`Loading…`}</p>
          }
        >
          <ProjectFolder
            environmentId={file.project.environmentId}
            cwd={file.project.workspaceRoot}
            initialPath={file.path}
            onClose={() => setFile(null)}
          />
        </Suspense>
      )}
      {groups?.creating && (
        <WorkNameDialog
          label={gt`New group`}
          field={gt`Group name`}
          value=""
          submit={groups.finishCreating}
          cancel={() => groups.finishCreating("")}
        />
      )}
      {groups && editing && (
        <WorkNameDialog
          label={gt`Rename group`}
          field={gt`Group name`}
          value={editing.name}
          submit={(name) => {
            groups.setCategories((items) =>
              items.map((item) => (item.id === editing.id ? { ...item, name } : item)),
            );
            setRenameGroup(null);
          }}
          cancel={() => setRenameGroup(null)}
        />
      )}
      {canOperate && rename && (
        <WorkNameDialog
          label={gt`Rename`}
          field={gt`Workspace name`}
          value={rename.project.title}
          submit={(title) => {
            panel.onProjectRenameCommit?.(rename.project, title);
            setRenameProject(null);
          }}
          cancel={() => {
            panel.onProjectRenameCancel?.();
            setRenameProject(null);
          }}
        />
      )}
    </div>
  );
}
