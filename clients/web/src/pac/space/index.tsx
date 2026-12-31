import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useProjects, useQuietThreadShells, useServerConfigs } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { factorySessions } from "./factorySessions.logic";
import { useFactoryPeople } from "./useFactoryPeople";
import { useFactoryTasks } from "./useFactoryTasks";
import FactoryBoard, { FactorySwitch } from "./FactoryBoard";
import { trackSubmission } from "../submissionAnalytics";
import { AuthSourceControlWriteScope } from "@t3tools/contracts";
import { Navigate, useRouter, useRouterState } from "@tanstack/react-router";
import {
  FILES,
  SPACE,
  type FileRoot,
  type SpaceActivity,
  type SpaceDetail,
  type SpaceSummary,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, FolderIcon, SearchIcon, Settings2Icon, PlusIcon, UserPlusIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";

import { PAC_SPACE_COLLABORATION_ENABLED, PAC_SPACE_NAME } from "../spaceFeature";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { PacSearchInput } from "../PacSearchInput";
import { usePacSnapshot } from "../account/pacAccountStore";
import { ChatLoadingLogo } from "../chat/ChatLoadingLogo";
import { PacLinkContext } from "../cache/PacLoading";
import { type CachedRead, PAC_NAVIGATION_REUSE_MS, usePacCachedRead } from "../cache/pacCache";
import { PacPageFrame, PacPageMessage } from "../PacPageFrame";
import { PacCardSkeleton } from "../PacSkeletons";
import { shownLocation, pacPagePath } from "../pages.logic";
import { pacProjectKey } from "../shell/workspaceSidebar.logic";
import { selectPacComputer, usePacApiFor, usePacComputer } from "../usePacApi";
import { findPacLinkedPlace } from "../workspace/computerLink.logic";
import type { PacComputer } from "../workspace/computers.logic";
import { usePacComputerLinks } from "../workspace/useComputerLink";
import { isPacPhoneDevice, usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { PacHistoryButtons } from "../shell/PacSidebarToolbar";

import { useProjectStatus } from "../touch/PhoneProjectCard";
import { SpaceActivityView } from "./SpaceActivityView";

import { isReceivedSpace, spaceLibraryResults, visibleSpaces } from "./spaceLibrary.logic";
import { SpaceProjectGroups } from "./SpaceProjectGroups";
import { SpaceAvatarStack } from "./SpaceAvatarStack";
import { initialSpaceProject, recentProjects, useSpaceProjects } from "./projectSpace";

// iPhone never loads the invitations or member management module.

const SpaceMembers = lazy(() =>
  import("./SpaceMembers").then((m) => ({ default: m.SpaceMembers })),
);
const JoinSpaceDialog = lazy(() =>
  import("./SpaceMembers").then((m) => ({ default: m.JoinSpaceDialog })),
);

// Keep the same container queries and title bar while resolving project ownership.
const projectFrameClass =
  "@container/space flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-pac-base";
const projectHeaderClass = cn(
  "pac-sidebar-titlebar flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b border-border px-2 @min-[700px]/space:gap-3 @min-[700px]/space:px-3",
  COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
);

export function SpacePage({ subpath }: { readonly subpath: string }) {
  const gt = useGT();
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const {
    pathname,
    search: { spaceProject: key, spaceCollection, spaceSearch },
  } = useRouterState({ select: shownLocation });
  const { computer } = usePacComputer();
  const allProjects = useSpaceProjects();
  const personal = isPacPhoneDevice();
  const scope = computer?.environmentId ?? null;
  const api = usePacApiFor(scope);
  const listing = usePacCachedRead<{ spaces: SpaceSummary[] }>({
    api,
    scope,
    path: SPACE.list,
    reportRefreshErrors: true,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    revalidateOnReuse: true,
    persist: false,
  });

  const projects = (allProjects);
  const project = key ? projects.find((candidate) => pacProjectKey(candidate) === key) : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain the selected project when returning from Work.
  useEffect(() => {
    if (project) recentProjects.set(project.environmentId, project.id);
  }, [project]);

  // Direct links without a project still need a default once the computer is ready.
  if (
    (pathname === pacPagePath("space")) &&
    !key &&
    !subpath &&
    !spaceSearch &&
    !spaceCollection &&
    computer?.status === "online" &&
    !PAC_SPACE_COLLABORATION_ENABLED
  ) {
    const initial = initialSpaceProject(projects, computer.environmentId);
    if (initial)
      return (
        <Navigate
          to={pacPagePath("space")}
          search={{ spaceProject: pacProjectKey(initial) }}
          replace
        />
      );
  }
  // Resolve ownership before following a saved project URL. A viewer on
  // this computer can have a regular project id with no remote prefix.

  if (
    pathname === pacPagePath("space", subpath) &&
    !PAC_SPACE_COLLABORATION_ENABLED &&
    subpath &&
    (subpath.startsWith("remote.") ||
      listing.data?.spaces.some(
        (space) => space.id === subpath && ((isReceivedSpace(space))),
      ))
  ) {
    return <Navigate to={pacPagePath("space")} search={{}} replace />;
  }
  if (
    computer?.status === "connecting" &&
    (!project || !api) &&
    !spaceCollection &&
    !spaceSearch &&
    subpath !== "library"
  ) {

    return (
      <PacPageFrame>

        <ChatLoadingLogo />
      </PacPageFrame>
    );
  }
  if (key && !project) {
    return (
      <PacPageFrame>

        <PacPageMessage title={gt`Choose a project`} />
      </PacPageFrame>
    );
  }
  return (
    <SpaceContent
      key={JSON.stringify([computer?.environmentId, key, subpath, (spaceCollection)])}
      computer={computer}
      api={api}
      listing={listing}
      projects={projects}
      project={project}
      subpath={subpath === "library" ? "" : subpath}
    />
  );
}

function ProjectFactory({
  environmentId,
  projectId,
  spaces,
  project,
  source,
  canWrite,
}: {
  environmentId: EnvironmentId;
  projectId: string;
  spaces: readonly SpaceSummary[];
  project: string;
  source: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = useState<string | null>(projectId);
  const { people, openBot } = useFactoryPeople(environmentId, target);
  const feed = useFactoryTasks(environmentId);
  const projects = useSpaceProjects()
    .filter((p) => p.environmentId === environmentId)
    .map((p) => {
      const membership = spaces.find((s) => s.projectId === p.id && !s.sharedFrom);
      return { id: p.id, name: p.title, writable: canWrite && membership?.role !== "viewer" };
    });
  const scratchRoot = useServerConfigs().get(environmentId)?.scratchWorkspaceRoot;
  const scratch = useProjects().find(
    (p) => p.environmentId === environmentId && isScratchProject(p, scratchRoot),
  );
  const sessions = factorySessions(useQuietThreadShells(), environmentId, scratch?.id).map((s) => {
    const agent = people.find((p) => p.id === s.owner);
    return {
      ...s,
      icon: agent?.icon,
      agent: agent?.name,
      open: () =>
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(environmentId, s.id)),
        }),
    };
  });
  return (
    <FactoryBoard
      project={project}
      source={source}
      feed={feed}
      canWrite={canWrite}
      sessions={sessions}
      assignees={people}
      projects={projects}
      projectId={projectId}
      onProjectChange={setTarget}
      openRun={(task) => {
        const id = task.run?.session;
        if (!id) return;
        if (task.run?.kind === "bot") openBot(task.owner, id);
        else
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(environmentId, ThreadId.make(id))),
          });
      }}
    />
  );
}

function SpaceContent({
  computer,
  api,
  listing,
  projects,
  project,
  subpath,
}: {
  readonly computer: PacComputer | null;
  readonly api: ReturnType<typeof usePacApiFor>;
  readonly listing: CachedRead<{ spaces: SpaceSummary[] }>;
  readonly projects: ReturnType<typeof useSpaceProjects>;
  readonly project: ReturnType<typeof useSpaceProjects>[number] | undefined;
  readonly subpath: string;
}) {
  const search = useRouterState({ select: (state) => shownLocation(state).search });
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const personal = isPacPhoneDevice();
  const invitations = (((PAC_SPACE_COLLABORATION_ENABLED)));
  const collection = ((search.spaceCollection ?? "all"));
  const library = !project && !subpath;
  const gt = useGT();
  const libraryName = (PAC_SPACE_NAME);
  const router = useRouter();
  const scope = computer?.environmentId ?? null;
  const links = usePacComputerLinks();
  const snapshot = usePacSnapshot();
  const account = snapshot?.account.user;

  const [joinOpen, setJoinOpen] = useState(false);
  const [createdSpace, setCreatedSpace] = useState<SpaceDetail | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [boardHeader, setBoardHeader] = useState<HTMLDivElement | null>(null);
  const [libraryQuery, setLibraryQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const activityPane = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Home can navigate to the same URL while the library shows local search results.
  useEffect(() => {
    if (!library) return;
    return router.subscribe("onBeforeNavigate", ({ toLocation }) => {
      if (
        toLocation.href === pacPagePath("space") ||
        toLocation.href === pacPagePath("space", "library")
      )
        setLibraryQuery("");
    });
  }, [library, router]);

  // Focus library search input when triggered from sidebar search button
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses search input when sidebar search action is triggered.
  useEffect(() => {
    if (library && search.spaceSearch) {
      searchInputRef.current?.focus();
    }
  }, [library, search.spaceSearch]);

  const spaces = visibleSpaces(listing.data?.spaces ?? [], !personal);
  const boundSpace = project
    ? spaces.find((item) => !item.sharedFrom && item.projectId === project.id)
    : subpath
      ? spaces.find((item) => item.id === subpath)
      : undefined;
  const spaceId = boundSpace?.id ?? createdSpace?.id ?? (subpath || null);

  const detail = usePacCachedRead<SpaceDetail>({
    api,
    scope,
    path: spaceId ? SPACE.item(spaceId) : null,
    persist: false,
  });

  // A project may create its Space during an invite. Keep its dialog and
  // pending request mounted while the first detail GET is in flight.
  const activeSpace =
    detail.data ?? (createdSpace?.id === spaceId && !detail.error ? createdSpace : undefined);
  const sharedFrom = activeSpace?.sharedFrom ?? boundSpace?.sharedFrom;
  const isShared = Boolean(spaceId?.startsWith("remote.") || sharedFrom);
  const spaceName = activeSpace?.name ?? project?.title ?? libraryName;
  const projectId =
    project?.id ??
    (isShared ? undefined : (activeSpace?.projectId ?? boundSpace?.projectId ?? undefined));
  const activeProject = project ?? projects.find((p) => p.id === projectId);
  const workspace = activeProject?.workspaceRoot;
  const hostMeta = sharedFrom
    ? [sharedFrom.computer, sharedFrom.owner].filter(Boolean).join(" · ")
    : computer?.label || gt`VPS`;
  const showProject = Boolean(scope && projectId && workspace);
  const showOverview = showProject && (search.spaceView ?? "overview") === "overview";
  const activity = usePacCachedRead<SpaceActivity>({
    api,
    scope,
    persist: false,
    ...(showProject && {
      query: { overview: "1" },
      reuseMs: PAC_NAVIGATION_REUSE_MS,
      revalidateOnReuse: true,
    }),
    path: library
      ? null
      : projectId
        ? SPACE.project(projectId) + "/activity"
        : spaceId
          ? SPACE.activity(spaceId)
          : null,
  });
  const missing =
    Boolean(projectId) &&
    activity.error?.status === 404 &&
    activity.error.originalMessage === "Space not found.";
  const needsInvite = false;
  const canWrite =
    ((activeSpace
      ? activeSpace.role !== "viewer"
      : Boolean(
          project &&
          !spaceId &&
          (true),
        )));
  const factoryKey = JSON.stringify([
    snapshot?.account.status === "signed-in" ? account?.email : null,
    scope,
    projectId,
  ]);
  const factoryWritable =
    canWrite &&
    !listing.loading &&
    !listing.error &&
    !detail.error &&
    !activity.error &&
    !activity.loading &&
    (!spaceId || !!activeSpace);
  const offerFactory = (showOverview) && !needsInvite;
  // Factory opens first. Links and history name the overview to stay in the Space view.
  const factoryActive = offerFactory && !search.spaceView && !search.spaceInvite;
  const canChangeBranch = useEnvironmentScope(
    (null),
    AuthSourceControlWriteScope,
  );
  const repositoryStatus = useProjectStatus(
    (undefined),
  );
  const branch = repositoryStatus.data?.refName;
  const ownerName = account?.name || account?.email || gt`Owner`;

  const openDevSettings = () => {
    if (scope) selectPacComputer(scope);
    void router.navigate({ to: pacPagePath("settings", "code") });
  };

  const joinDialog =
    invitations &&
    api &&
    (joinOpen || (false)) ? (
      <Suspense fallback={null}>
        <JoinSpaceDialog
          api={api}
          ownerName={ownerName}
          onJoined={listing.reload}
          onClose={() => {
            setJoinOpen(false);
            if (library && search.spaceInvite)
              void router.navigate({
                to: pacPagePath("space"),
                search: { ...search, spaceInvite: undefined },
                replace: true,
              });
          }}
        />
      </Suspense>
    ) : null;

  if (library) {
    const shared = invitations && collection === "shared";
    const owned = false;
    const visible = visibleSpaces(spaces, invitations).filter(
      (entry) =>
        PAC_SPACE_COLLABORATION_ENABLED || (!entry.sharedFrom && !entry.id.startsWith("remote.")),
    );
    const spacesForDisplay = (visible);
    const receivedIds = new Set(visible.filter(isReceivedSpace).map((entry) => entry.projectId));
    const displayedProjects = (projects);
    const needle = libraryQuery.trim();
    const showLibrary = !shared && !needle;
    const openProject = (item: (typeof projects)[number]) => {
      selectPacComputer(item.environmentId);
      void router.navigate({
        to: pacPagePath("space"),
        search: { spaceProject: pacProjectKey(item) },
      });
    };
    const openJoin = () => setJoinOpen(true);
    const devLabel = gt({
      context: "PAC settings section: source control, worktrees, projects and the browser",
    })`Dev environment`;
    const connected = Boolean(api && computer?.status === "online");
    const createProject = () =>
      usePacNewProjectDialog.getState().open({ environmentId: scope, onSpaceProject: openProject });
    const results =
      !showLibrary && connected
        ? spaceLibraryResults(displayedProjects, spacesForDisplay, needle, shared)
        : [];
    const status = () => {
      if (computer?.status === "connecting") return gt`Loading…`;
      if (!connected) return gt`Connect a computer to open ${{ name: libraryName }}`;
      if (listing.error) {
        return (
          <>
            {gt`Could not load projects`}
            <Button size="sm" variant="outline" onClick={listing.reload}>{gt`Retry`}</Button>
          </>
        );
      }
      if (listing.loading)
        return showLibrary ? (
          (null)
        ) : (
          <PacLinkContext value={computer?.status ?? "offline"}>
            <PacCardSkeleton />
          </PacLinkContext>
        );
      if (showLibrary)
        return displayedProjects.length || spacesForDisplay.length ? null : gt`No projects yet`;
      if (results.length) return null;
      return needle ? gt`No projects found` : gt`No projects yet`;
    };


    return (
      <PacPageFrame>
        <div
          data-pac-touch-space={(undefined)}
          className="@container/space flex min-h-0 flex-1 flex-col overflow-hidden bg-pac-base"
        >
          <header
            data-pac-section-header=""
            className={cn(
              "pac-sidebar-titlebar flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b border-border px-2 @min-[700px]/space:gap-2 @min-[700px]/space:px-3",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          >
            {(<PacHistoryButtons />)}
            <h1 className="shrink-0 text-sm font-medium">
              {(shared) ? gt`Shared with you` : PAC_SPACE_NAME}
            </h1>
            {(computer?.label) && (
              <span className="hidden min-w-0 max-w-1/3 truncate text-xs text-muted-foreground @min-[440px]/space:block">
                · {computer.label}
              </span>
            )}
            <div className="ml-auto flex min-w-0 items-center gap-2">

              <Button
                size="sm"
                variant="ghost"
                aria-label={devLabel}
                title={devLabel}
                onClick={openDevSettings}
              >
                <Settings2Icon size={14} />
                {(<span className="hidden @min-[640px]/space:inline">{devLabel}</span>)}
              </Button>

            </div>
            {((
              <PacSearchInput
                autoFocus={touch}
                className="w-28 min-w-16 @min-[700px]/space:w-44"
                ref={searchInputRef}
                type="search"
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                onClear={() => {
                  setLibraryQuery("");
                  searchInputRef.current?.focus();
                }}
                aria-label={gt`Search projects`}
              />
            ))}
          </header>

          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-6 @min-[540px]/space:px-8">
            <div className="mx-auto max-w-5xl space-y-6">
              {showLibrary ? (
                <>
                  {((
                    <div className="flex items-center justify-end gap-2">
                      {PAC_SPACE_COLLABORATION_ENABLED && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={openJoin}
                          disabled={!connected}
                        >{gt`Join Space`}</Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!connected}
                        onClick={createProject}
                      >
                        <PlusIcon size={15} />
                        {gt`New project`}
                      </Button>
                    </div>
                  ))}
                  {connected &&
                    computer &&
                    (displayedProjects.length > 0 || spacesForDisplay.length > 0) && (
                      <SpaceProjectGroups
                        computer={computer}
                        projects={displayedProjects}
                        spaces={spacesForDisplay}
                        onOpenProject={openProject}
                      />
                    )}
                </>
              ) : (
                <section>
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-sm font-medium">
                      {needle ? gt`Search results` : gt`${{ count: results.length }} total`}
                    </h2>
                    {(PAC_SPACE_COLLABORATION_ENABLED) && (
                      <Button size="sm" variant="outline" disabled={!connected} onClick={openJoin}>
                        <UserPlusIcon size={14} />
                        {gt`Join Space`}
                      </Button>
                    )}
                  </div>
                  {results.map(({ project: resultProject, name, space }) => (
                    <button
                      key={resultProject ? pacProjectKey(resultProject) : space.id}
                      type="button"
                      onClick={() =>
                        resultProject
                          ? openProject(resultProject)
                          : void router.navigate({
                              to: pacPagePath("space", space.id),
                              search: {},
                            })
                      }
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                    >
                      <FolderIcon size={16} className="shrink-0 text-pac-muted" />
                      <span className="truncate font-medium">{name}</span>
                      <span className="ml-auto truncate text-xs text-pac-dim">
                        {space?.sharedFrom
                          ? [space.sharedFrom.computer, space.sharedFrom.owner]
                              .filter(Boolean)
                              .join(" · ")
                          : computer?.label}
                      </span>
                      {space?.members?.length ? (
                        <SpaceAvatarStack
                          members={space.members}
                          isShared={isReceivedSpace(space)}
                          size="xs"
                          maxVisible={3}
                        />
                      ) : null}
                      <ChevronRightIcon size={14} className="shrink-0 text-pac-dim" />
                    </button>
                  ))}
                </section>
              )}
              <div
                role="status"
                className="flex items-center justify-center gap-2 text-sm text-pac-muted empty:hidden"
              >
                {status()}
              </div>
            </div>
          </div>
        </div>
        {joinDialog}
      </PacPageFrame>
    );
  }

  if (
    activeSpace &&
    ((!PAC_SPACE_COLLABORATION_ENABLED &&
        !project &&
        ((isReceivedSpace(activeSpace)))))
  ) {
    return <Navigate to={pacPagePath("space")} search={{}} replace />;
  }

  // Older hosts without the activity route can still show the local timeline.
  const activityUnavailable =
    activity.error?.status === 404 && activity.error.message.startsWith("No PAC route ");


  if (!api) {
    return (
      <PacPageFrame>

        <PacPageMessage title={gt`Connect a computer to open ${{ name: libraryName }}`} />
      </PacPageFrame>
    );
  }

  const ensureSpace = async (): Promise<SpaceDetail> => {
    if (activeSpace) return activeSpace;
    if (project) {
      const created = await trackSubmission(api, "space_create", () =>
        api.post<SpaceDetail>(SPACE.project(project.id), { ownerName }),
      );
      setCreatedSpace(created);
      listing.reload();
      detail.reload();
      return created;
    }
    throw new Error(gt`Space not initialized`);
  };

  function openProjectView(view: typeof search.spaceView) {
    if (activityPane.current) activityPane.current.scrollTop = 0;
    void router.navigate({
      to: pacPagePath("space", subpath),
      search: {
        ...(search.spaceProject ? { spaceProject: search.spaceProject } : {}),
        ...(search.projectOrigin ? { projectOrigin: search.projectOrigin } : {}),
        ...(view && { spaceView: view }),
      },
      replace: true,
    });
  }

  const setInviteOpen = (open: boolean) => {
    void router.navigate({
      to: pacPagePath("space", subpath),
      search: { ...search, spaceInvite: open || undefined },
      replace: true,
    });
  };

  const openFiles = async (homeRoot?: string) => {
    if (!scope || !projectId) return;
    const location = router.state.location;
    const linked = findPacLinkedPlace(links[scope], workspace);
    let target = linked?.remotePath ?? homeRoot;
    if (target == null) {
      try {
        const { roots } = await api.get<{ roots: FileRoot[] }>(FILES.roots);
        target = roots.find((root) => root.id === "project:" + projectId)?.path;
      } catch {
        // Files can still show this computer if its project listing is unavailable.
      }
    }
    if (router.state.location !== location) return;
    if (target == null) {
      toastManager.add({
        type: "error",
        title: gt`Could not complete the action`,
        description: gt`Project folder unavailable`,
      });
    }
    selectPacComputer(scope);
    await router.navigate({
      to: "/pac/$",
      params: {
        _splat: `files/:computer/${scope}${linked?.remotePath ? "/" + linked.device.slug : ""}`,
      },
      search: target == null ? {} : { target },
    });
  };

  return (
    <PacPageFrame className="relative">
      <div
        data-phone-space={(undefined)}
        data-pac-touch-space={(undefined)}
        className={projectFrameClass}
      >
        <header data-pac-section-header="" className={projectHeaderClass}>
          {((
            <div className="flex min-w-0 flex-1 items-center gap-1 @min-[700px]/space:gap-2">
              {((
                <PacHistoryButtons />
              ))}
              <h1 className="min-w-0 truncate text-sm font-medium">{spaceName}</h1>
            </div>
          ))}
          <div className="flex min-w-11 items-center gap-1">

            {offerFactory && (
              <FactorySwitch
                active={factoryActive}
                change={(on) => openProjectView(on ? undefined : "overview")}
              />
            )}
            {!factoryActive && !phone && showOverview && (
              <>
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  title={gt`Search`}
                  aria-label={gt`Search`}
                  onClick={() => setSearchOpen(true)}
                >
                  <SearchIcon />
                </Button>
                <div ref={setBoardHeader} className="flex items-center gap-1" />
              </>
            )}
            {(showProject) && !showOverview && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void router.navigate({
                    to: pacPagePath("space", subpath),
                    search: {
                      ...(search.spaceProject && { spaceProject: search.spaceProject }),
                      spaceView: "overview",
                    },
                  })
                }
              >
                {gt`Work timeline`}
              </Button>
            )}
            {!factoryActive &&
              invitations &&
              !needsInvite &&
              (activeSpace || (canWrite && project)) && (
                <Suspense fallback={null}>
                  <SpaceMembers
                    phone={phone}
                    hideTrigger={false}
                    touch={touch}
                    api={api}
                    space={activeSpace}
                    emptyProject={Boolean(project && !activeSpace)}
                    isShared={isShared}
                    ensureSpace={ensureSpace}
                    open={Boolean(search.spaceInvite)}
                    onOpenChange={setInviteOpen}
                    onChange={() => {
                      detail.reload();
                      listing.reload();
                    }}
                  />
                </Suspense>
              )}
          </div>
        </header>


        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto" ref={activityPane}>
          {factoryActive && scope && projectId ? (
            <ProjectFactory
              key={factoryKey}
              spaces={spaces}
              project={spaceName}
              environmentId={scope}
              projectId={projectId}
              source={hostMeta}
              canWrite={factoryWritable}
            />
          ) : (
            <SpaceActivityView
              key={JSON.stringify([scope, projectId ?? spaceId])}
              api={api}
              activity={activity}
              onJoin={(undefined)}
              detail={activeSpace}
              projectId={projectId}
              name={spaceName}
              computerName={hostMeta}
              onOpenFiles={(homeRoot) => void openFiles(homeRoot)}
              onReview={(undefined)}
              onOpenMembers={
                invitations && !needsInvite && (activeSpace || (canWrite && project))
                  ? () => setInviteOpen(true)
                  : undefined
              }
              phoneBranch={branch ?? undefined}
              onChangeBranch={branch && canChangeBranch ? () => setBranchOpen(true) : undefined}
              boardHeader={boardHeader}
              searchOpen={searchOpen}
              onSearchOpenChange={setSearchOpen}
              workspace={workspace}
              environmentId={scope}
              ensureSpace={ensureSpace}
              canWrite={canWrite}
            />
          )}
        </div>
      </div>


      {joinDialog}
    </PacPageFrame>
  );
}
