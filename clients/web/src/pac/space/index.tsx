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
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  SearchIcon,
  Settings2Icon,
  PlusIcon,
  UserPlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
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
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { PacHistoryButtons } from "../shell/PacSidebarToolbar";
import "../touch/touchSpace.css";
import { PhoneSpaceLibrary, SpaceBack } from "./PhoneSpaceLibrary";
import { PhoneProjectBranch } from "../touch/PhoneProjectBranch";
import { useProjectStatus } from "../touch/PhoneProjectCard";
import { SpaceActivityView } from "./SpaceActivityView";
import { isReceivedSpace, spaceLibraryResults, visibleSpaces } from "./spaceLibrary.logic";
import { SpaceProjectGroups } from "./SpaceProjectGroups";
import { SpaceAvatarStack } from "./SpaceAvatarStack";
import { SpaceMembers } from "./SpaceMembers";
import { initialSpaceProject, recentProjects, useSpaceProjects } from "./projectSpace";

export function SpacePage({ subpath }: { readonly subpath: string }) {
  const gt = useGT();
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const {
    pathname,
    search: { spaceProject: key, spaceCollection, spaceSearch },
  } = useRouterState({ select: shownLocation });
  const { computer } = usePacComputer();
  const projects = useSpaceProjects();
  const project = key ? projects.find((candidate) => pacProjectKey(candidate) === key) : undefined;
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain the selected project when returning from Work.
  useEffect(() => {
    if (project) recentProjects.set(project.environmentId, project.id);
  }, [project]);

  // Direct links without a project still need a default once the computer is ready.
  if (
    !touch &&
    pathname === pacPagePath("space") &&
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
  if (
    pathname === pacPagePath("space", subpath) &&
    !PAC_SPACE_COLLABORATION_ENABLED &&
    subpath &&
    (subpath.startsWith("remote.") ||
      listing.data?.spaces.some(
        (space) => space.id === subpath && (touch ? space.sharedFrom : isReceivedSpace(space)),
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
        {phone && (
          <div className="px-4 py-1">
            <SpaceBack library />
          </div>
        )}
        <ChatLoadingLogo />
      </PacPageFrame>
    );
  }
  if (key && !project) {
    return (
      <PacPageFrame>
        {phone && (
          <div className="px-4 py-1">
            <SpaceBack />
          </div>
        )}
        <PacPageMessage title={gt`Choose a project`} />
      </PacPageFrame>
    );
  }
  return (
    <SpaceContent
      key={JSON.stringify([computer?.environmentId, key, subpath, phone ? null : spaceCollection])}
      computer={computer}
      api={api}
      listing={listing}
      projects={projects}
      project={project}
      subpath={subpath === "library" ? "" : subpath}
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
  // Pa1 uses the current computer's one-time invitation API. Remote federation
  // and team memory retain the desktop feature flag.
  const invitations = touch || PAC_SPACE_COLLABORATION_ENABLED;
  const collection = search.spaceCollection ?? "all";
  const library = !project && !subpath;
  const gt = useGT();
  const router = useRouter();
  const scope = computer?.environmentId ?? null;
  const links = usePacComputerLinks();
  const account = usePacSnapshot()?.account.user;

  const [joinOpen, setJoinOpen] = useState(false);
  const [inviteCodeInput, setInviteCodeInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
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

  const spaces = listing.data?.spaces ?? [];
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
  const spaceName = activeSpace?.name ?? project?.title ?? PAC_SPACE_NAME;
  const projectId =
    project?.id ??
    (isShared ? undefined : (activeSpace?.projectId ?? boundSpace?.projectId ?? undefined));
  const activeProject = project ?? projects.find((p) => p.id === projectId);
  const workspace = activeProject?.workspaceRoot;
  const hostMeta = sharedFrom
    ? [sharedFrom.computer, sharedFrom.owner].filter(Boolean).join(" · ")
    : computer?.label || gt`VPS`;
  const showProject = Boolean(scope && projectId && workspace);
  const showOverview = showProject && !search.spaceView;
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
  const needsInvite =
    touch &&
    Boolean(projectId) &&
    activity.error?.status === 404 &&
    activity.error.originalMessage === "Space not found.";
  const canWrite =
    !needsInvite &&
    (activeSpace
      ? activeSpace.role !== "viewer"
      : Boolean(
          project &&
          !spaceId &&
          (!touch || (!listing.loading && !listing.error && !activity.loading && !activity.error)),
        ));
  const canChangeBranch = useEnvironmentScope(
    phone && canWrite ? scope : null,
    AuthSourceControlWriteScope,
  );
  const repositoryStatus = useProjectStatus(
    phone && showProject && !needsInvite && !activity.loading && !activity.error
      ? activeProject
      : undefined,
  );
  const branch = repositoryStatus.data?.refName;
  const ownerName = account?.name || account?.email || gt`Owner`;

  const openDevSettings = () => {
    if (scope) selectPacComputer(scope);
    void router.navigate({ to: pacPagePath("settings", "code") });
  };

  const handleJoin = async () => {
    const value = inviteCodeInput.trim();
    if (!api || !value || submitting) return;
    const location = router.state.location;
    setSubmitting(true);
    try {
      const joined = await trackSubmission(api, "space_join", () =>
        api.post<SpaceDetail>(SPACE.join, {
          code: value,
          memberName: ownerName,
        }),
      );
      if (router.state.location === location) {
        listing.reload();
        setJoinOpen(false);
        setInviteCodeInput("");
        void router.navigate({ to: pacPagePath("space", joined.id), search: {} });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not join Space`,
        description: error instanceof Error ? error.message : String(error),
      });
    }
    setSubmitting(false);
  };

  if (library) {
    const shared = invitations && collection === "shared";
    const owned = touch && collection === "mine";
    const visible = visibleSpaces(spaces, invitations).filter(
      (entry) =>
        PAC_SPACE_COLLABORATION_ENABLED || (!entry.sharedFrom && !entry.id.startsWith("remote.")),
    );
    const spacesForDisplay = owned ? visible.filter((entry) => !isReceivedSpace(entry)) : visible;
    const receivedIds = new Set(visible.filter(isReceivedSpace).map((entry) => entry.projectId));
    const displayedProjects = owned
      ? projects.filter((item) => !receivedIds.has(item.id))
      : projects;
    const needle = libraryQuery.trim();
    const showLibrary = !shared && !needle;
    const openProject = (item: (typeof projects)[number]) => {
      selectPacComputer(item.environmentId);
      void router.navigate({
        to: pacPagePath("space"),
        search: { spaceProject: pacProjectKey(item) },
      });
    };
    const openJoin = () => {
      setInviteCodeInput("");
      setJoinOpen(true);
    };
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
      if (!connected) return gt`Connect a computer to open ${{ name: PAC_SPACE_NAME }}`;
      if (listing.error) {
        return (
          <>
            {gt`Could not load projects`}
            <Button size="sm" variant="outline" onClick={listing.reload}>{gt`Retry`}</Button>
          </>
        );
      }
      if (listing.loading)
        return showLibrary ? null : (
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
        {phone ? (
          <PhoneSpaceLibrary
            key={computer?.environmentId}
            computer={computer}
            projects={displayedProjects}
            spaces={spacesForDisplay}
            collection={collection}
            query={libraryQuery}
            setQuery={setLibraryQuery}
            searching={Boolean(search.spaceSearch)}
            connected={connected}
            status={status()}
            open={openProject}
            join={openJoin}
            create={createProject}
            settings={openDevSettings}
            settingsLabel={devLabel}
          />
        ) : (
          <div
            data-pac-touch-space={touch ? "library" : undefined}
            className="@container/space flex min-h-0 flex-1 flex-col overflow-hidden bg-pac-base"
          >
            <header
              data-pac-section-header=""
              className={cn(
                "pac-sidebar-titlebar flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b border-border px-2 @min-[700px]/space:gap-2 @min-[700px]/space:px-3",
                COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
              )}
            >
              {!touch && <PacHistoryButtons />}
              <h1 className="shrink-0 text-sm font-medium">
                {!touch && shared ? gt`Shared with you` : PAC_SPACE_NAME}
              </h1>
              {!touch && computer?.label && (
                <span className="hidden min-w-0 max-w-1/3 truncate text-xs text-muted-foreground @min-[440px]/space:block">
                  · {computer.label}
                </span>
              )}
              <div className="ml-auto flex min-w-0 items-center gap-2">
                {touch && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`New project`}
                    disabled={!connected}
                    onClick={createProject}
                  >
                    <PlusIcon />
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={devLabel}
                  title={devLabel}
                  onClick={openDevSettings}
                >
                  <Settings2Icon size={14} />
                  {!touch && <span className="hidden @min-[640px]/space:inline">{devLabel}</span>}
                </Button>
                {touch && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Search projects`}
                    aria-expanded={Boolean(searchOpen || search.spaceSearch)}
                    onClick={() => {
                      if (search.spaceSearch)
                        void router.navigate({
                          to: pacPagePath("space"),
                          search: { spaceCollection: collection },
                          replace: true,
                        });
                      setSearchOpen(!searchOpen && !search.spaceSearch);
                      setLibraryQuery("");
                    }}
                  >
                    <SearchIcon />
                  </Button>
                )}
              </div>
              {(!touch || searchOpen || search.spaceSearch) && (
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
              )}
            </header>
            {touch && (
              <div className="flex min-w-0 shrink-0 items-center gap-2 px-4 py-1">
                <div data-pac-touch-segments="" className="min-w-0" data-pac-space-collections="">
                  {(["all", "mine", "shared"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      aria-pressed={tab === (shared ? "shared" : owned ? "mine" : "all")}
                      onClick={() => {
                        void router.navigate({
                          to: pacPagePath("space"),
                          search: { spaceCollection: tab },
                          replace: true,
                        });
                      }}
                    >
                      {tab === "all"
                        ? gt`All`
                        : tab === "mine"
                          ? gt`Created by me`
                          : gt`Shared with you`}
                    </button>
                  ))}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ms-auto min-h-11"
                  onClick={openJoin}
                  disabled={!connected}
                >{gt`Join Space`}</Button>
              </div>
            )}
            <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-6 @min-[540px]/space:px-8">
              <div className="mx-auto max-w-5xl space-y-6">
                {showLibrary ? (
                  <>
                    {!touch && (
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
                    )}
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
                      {!touch && PAC_SPACE_COLLABORATION_ENABLED && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!connected}
                          onClick={openJoin}
                        >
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
        )}

        {invitations && (
          <JoinSpaceDialog
            open={joinOpen || (phone && connected && Boolean(search.spaceInvite))}
            value={inviteCodeInput}
            submitting={submitting}
            onChange={setInviteCodeInput}
            onClose={() => {
              setJoinOpen(false);
              if (phone && search.spaceInvite)
                void router.navigate({
                  to: pacPagePath("space"),
                  search: { ...search, spaceInvite: undefined },
                  replace: true,
                });
            }}
            onSubmit={() => void handleJoin()}
          />
        )}
      </PacPageFrame>
    );
  }

  if (
    !PAC_SPACE_COLLABORATION_ENABLED &&
    !project &&
    activeSpace &&
    (touch ? isShared : isReceivedSpace(activeSpace))
  ) {
    return <Navigate to={pacPagePath("space")} search={{}} replace />;
  }

  if (!api) {
    return (
      <PacPageFrame>
        {phone && (
          <div className="px-4 py-1">
            <SpaceBack />
          </div>
        )}
        <PacPageMessage title={gt`Connect a computer to open ${{ name: PAC_SPACE_NAME }}`} />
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

  function openProjectView(tab: "overview" | "review" | "changes" | "issues") {
    if (activityPane.current) activityPane.current.scrollTop = 0;
    void router.navigate({
      to: pacPagePath("space", subpath),
      search: {
        ...(search.spaceProject ? { spaceProject: search.spaceProject } : {}),
        ...(tab === "overview" ? {} : { spaceView: tab }),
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
        data-phone-space={phone ? (search.spaceView ?? "overview") : undefined}
        data-pac-touch-space={touch ? "project" : undefined}
        className="@container/space flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-pac-base"
      >
        <header
          data-pac-section-header=""
          className={cn(
            "pac-sidebar-titlebar flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b border-border px-2 @min-[700px]/space:gap-3 @min-[700px]/space:px-3",
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          {phone ? (
            <>
              <SpaceBack />
              <div className="min-w-0 flex-1 text-center">
                <h1 className="truncate">{spaceName}</h1>
                {showProject && (
                  <div data-work-time="" className="truncate text-muted-foreground">
                    {branch && canChangeBranch ? (
                      <button
                        type="button"
                        data-phone-branch-trigger=""
                        aria-label={gt`Switch branch`}
                        onClick={() => setBranchOpen(true)}
                      >
                        {branch}
                      </button>
                    ) : (
                      branch || hostMeta
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-1 @min-[700px]/space:gap-2">
              {touch ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={PAC_SPACE_NAME}
                  onClick={() =>
                    void router.navigate({
                      to: pacPagePath("space"),
                      search: { spaceCollection: "all" },
                    })
                  }
                >
                  <ChevronLeftIcon />
                </Button>
              ) : (
                <PacHistoryButtons />
              )}
              <h1 className="min-w-0 truncate text-sm font-medium">{spaceName}</h1>
            </div>
          )}
          <div className="flex min-w-11 items-center gap-1">
            {!phone && showOverview && (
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
            {!touch && showProject && !showOverview && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void router.navigate({
                    to: pacPagePath("space", subpath),
                    search: search.spaceProject ? { spaceProject: search.spaceProject } : {},
                  })
                }
              >
                {gt`Work timeline`}
              </Button>
            )}
            {invitations && !needsInvite && (activeSpace || (canWrite && project)) && (
              <SpaceMembers
                phone={phone}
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
            )}
          </div>
        </header>

        {touch && showProject && (
          <nav
            data-phone-segments={phone ? "" : undefined}
            data-pac-touch-segments={phone ? undefined : ""}
            className="mx-4 mb-1"
            aria-label={spaceName}
          >
            {(
              [
                ["overview", phone ? gt`Overview` : gt`Project overview`],
                ["review", gt`Code review`],
                ["changes", gt`Change history`],
                ["issues", gt`Issues`],
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                data-space-view={tab}
                type="button"
                aria-current={tab === (search.spaceView ?? "overview") ? "page" : undefined}
                onClick={(event) => {
                  event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                  openProjectView(tab);
                }}
              >
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto" ref={activityPane}>
          <SpaceActivityView
            key={JSON.stringify([scope, projectId ?? spaceId])}
            api={api}
            activity={activity}
            needsInvite={needsInvite}
            onJoin={() => {
              setInviteCodeInput("");
              setJoinOpen(true);
            }}
            detail={activeSpace}
            projectId={projectId}
            name={spaceName}
            computerName={hostMeta}
            onOpenFiles={(homeRoot) => void openFiles(homeRoot)}
            onReview={touch && showProject ? () => openProjectView("review") : undefined}
            onOpenMembers={() => setInviteOpen(true)}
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
        </div>
      </div>

      {canChangeBranch && branch && branchOpen && workspace && scope && (
        <PhoneProjectBranch
          environmentId={scope}
          cwd={workspace}
          current={branch}
          close={() => setBranchOpen(false)}
          onChanged={() => {
            repositoryStatus.refresh();
            activity.reload();
          }}
        />
      )}
      {touch && (
        <JoinSpaceDialog
          open={joinOpen}
          value={inviteCodeInput}
          submitting={submitting}
          onChange={setInviteCodeInput}
          onClose={() => {
            setInviteCodeInput("");
            setJoinOpen(false);
          }}
          onSubmit={() => void handleJoin()}
        />
      )}
    </PacPageFrame>
  );
}

function JoinSpaceDialog(props: {
  readonly open: boolean;
  readonly value: string;
  readonly submitting: boolean;
  readonly onChange: (value: string) => void;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup data-pac-join="" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Join Space`}</DialogTitle>
          <DialogDescription>
            {gt`Enter the invitation code shared by the space owner.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            value={props.value}
            onChange={(e) => props.onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                props.onSubmit();
              }
            }}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label={gt`Invite code`}
            placeholder={gt`Invite code`}
          />
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.onClose}>
            {gt`Cancel`}
          </Button>
          <Button
            type="button"
            disabled={props.submitting || !props.value.trim()}
            onClick={props.onSubmit}
          >
            {gt`Join`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
