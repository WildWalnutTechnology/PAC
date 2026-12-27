import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { SPACE, type SpaceSummary } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FolderIcon,
  PlusIcon,
  SearchIcon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react";
import { use, useState, type ReactNode } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { useNowMinute } from "~/hooks/useNowMinute";
import { buildThreadRouteParams } from "~/threadRoutes";
import { PAC_NAVIGATION_REUSE_MS, usePacCachedRead } from "../cache/pacCache";
import { selectPacComputer, usePacApiFor, usePacComputer } from "../usePacApi";
import { pacPagePath } from "../pages.logic";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { pacProjectKey, pacThreadActivityMs } from "../shell/workspaceSidebar.logic";
import { PAC_SPACE_COLLABORATION_ENABLED, PAC_SPACE_NAME } from "../spaceFeature";
import { PhoneProjectCard } from "../touch/PhoneProjectCard";
import { PhoneSearchField } from "../touch/PhoneWorkSearch";
import { PhoneDrawerHeading } from "../touch/PhoneDrawerHeading";
import { phoneDrawerGroups } from "../touch/phoneDrawerGroups";
import { PhoneDrawerContext, useTouchNavigation } from "../touch/navigation";
import type { PacComputer } from "../workspace/computers.logic";
import { SpaceAvatarStack } from "./SpaceAvatarStack";
import { useSpaceProjects } from "./projectSpace";
import { isReceivedSpace, spaceLibraryResults, visibleSpaces } from "./spaceLibrary.logic";
import { useSpaceProjectGroups } from "./useSpaceProjectGroups";

type Collection = "all" | "mine" | "shared";
type Projects = ReturnType<typeof useSpaceProjects>;

export function SpaceBack({ library = false }: { library?: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const nav = useTouchNavigation();
  return (
    <button
      type="button"
      data-pac-phone-circle=""
      aria-label={gt`Back`}
      onClick={() => {
        if (router.history.canGoBack()) router.history.back();
        else if (library) nav.home();
        else void router.navigate({ to: pacPagePath("space"), search: {}, replace: true });
      }}
    >
      <ChevronLeftIcon size={22} strokeWidth={2.2} />
    </button>
  );
}

function SpaceResults(props: {
  readonly computer: PacComputer;
  readonly projects: Projects;
  readonly spaces: readonly SpaceSummary[];
  readonly query: string;
  readonly shared: boolean;
  readonly open: (project: Projects[number]) => void;
}) {
  const router = useRouter();
  const gt = useGT();
  const drawer = use(PhoneDrawerContext);
  const { nodes } = useSpaceProjectGroups(props.computer, props.projects, props.spaces);
  const now = Date.parse(`${useNowMinute()}:00Z`) + 60_000;
  const byProject = new Map(nodes.map((node) => [node.project.id as string, node]));
  const rows = spaceLibraryResults(props.projects, props.spaces, props.query, props.shared).map(
    (item) => {
      const id = item.project?.id ?? item.space?.projectId;
      const node = id ? byProject.get(id) : undefined;
      const updated = Date.parse(item.space?.updatedAt ?? "") || 0;
      const last =
        node?.allThreads.reduce(
          (recent, thread) => Math.max(recent, pacThreadActivityMs(thread)),
          updated,
        ) ?? updated;
      return { ...item, node, last };
    },
  );
  const sections = drawer
    ? phoneDrawerGroups(
        rows,
        (item) => !!item.project?.pinnedAt,
        (item) => item.last || Date.parse(item.project?.createdAt ?? ""),
      )
    : [{ key: null, rows: rows.sort((a, b) => b.last - a.last) }];
  return sections.map(({ key, rows: items }) => (
    <div key={key ?? "all"} className="grid gap-3.75" data-phone-drawer-group={key ?? undefined}>
      {key && <PhoneDrawerHeading group={key} />}
      {items.map(({ node, name, project, space }) => {
        const open = () => {
          if (project) props.open(project);
          else if (space) void router.navigate({ to: pacPagePath("space", space.id), search: {} });
        };
        const view = (spaceView: "review" | "changes" | "issues") => {
          if (project)
            void router.navigate({
              to: pacPagePath("space"),
              search: { spaceProject: pacProjectKey(project), spaceView },
            });
          else if (space)
            void router.navigate({ to: pacPagePath("space", space.id), search: { spaceView } });
        };
        if (!node)
          return (
            <button
              type="button"
              data-phone-project=""
              key={space?.id ?? name}
              onClick={open}
              className="flex min-h-20 items-center gap-4 px-4 py-3 text-left"
            >
              <FolderIcon size={28} />
              <span data-work-lead="" className="min-w-0 flex-1 truncate">
                {name}
              </span>
              {space?.members && (
                <SpaceAvatarStack members={space.members} isShared={isReceivedSpace(space)} />
              )}
              <ChevronRightIcon size={17} />
            </button>
          );
        const openThread = (thread: (typeof node.allThreads)[number]) => {
          if (space && isReceivedSpace(space)) return open();
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
          });
        };
        const latest = drawer
          ? node.allThreads.reduce<(typeof node.allThreads)[number] | undefined>(
              (last, thread) =>
                !last || pacThreadActivityMs(thread) > pacThreadActivityMs(last) ? thread : last,
              undefined,
            )
          : undefined;
        const menu = (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`More`}
                  className="grid size-11 place-items-center rounded-full"
                />
              }
            >
              <EllipsisIcon size={22} />
            </MenuTrigger>
            <MenuPopup side="bottom" align="end">
              <MenuItem onClick={open}>{gt`Project overview`}</MenuItem>
              {latest && (
                <MenuItem onClick={() => openThread(latest)}>
                  <span className="max-w-52 truncate">{latest.title}</span>
                </MenuItem>
              )}
              <MenuItem onClick={() => view("review")}>{gt`Code review`}</MenuItem>
              <MenuItem onClick={() => view("changes")}>{gt`Change history`}</MenuItem>
              <MenuItem onClick={() => view("issues")}>{gt`Issues`}</MenuItem>
            </MenuPopup>
          </Menu>
        );
        if (drawer)
          return (
            <div key={space?.id ?? node.key} className="flex min-w-0 items-center">
              <button
                type="button"
                data-phone-drawer-space=""
                className="min-w-0 flex-1 truncate text-start"
                onClick={open}
              >
                {name}
              </button>
              {menu}
            </div>
          );
        return (
          <PhoneProjectCard
            key={space?.id ?? node.key}
            node={node}
            onOpen={open}
            now={now}
            onReview={() => view("review")}
            onOpenThread={openThread}
          >
            {menu}
          </PhoneProjectCard>
        );
      })}
    </div>
  ));
}

/** Browse Space in the Work drawer without leaving the current task. */
export function PhoneSpaceList() {
  const gt = useGT();
  const router = useRouter();
  const { computer } = usePacComputer();
  const scope = computer?.environmentId ?? null;
  const projects = useSpaceProjects();
  const listing = usePacCachedRead<{ spaces: SpaceSummary[] }>({
    api: usePacApiFor(scope),
    scope,
    path: SPACE.list,
    reportRefreshErrors: true,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    revalidateOnReuse: true,
    persist: false,
  });
  const spaces = visibleSpaces(listing.data?.spaces ?? [], PAC_SPACE_COLLABORATION_ENABLED);
  const [search, setSearch] = useState<string | null>(null);
  const query = search?.trim() ?? "";
  const results = spaceLibraryResults(projects, spaces, query, false);
  usePhonePageBack(search !== null ? () => setSearch(null) : null);
  return (
    <div data-phone-space="library" className="flex min-h-0 flex-1 flex-col">
      {search === null ? (
        <header className="flex shrink-0 items-center justify-between px-4.5 py-2">
          <button
            type="button"
            className="flex min-h-11 items-center gap-1 text-base font-semibold"
            onClick={() => void router.navigate({ to: pacPagePath("space"), search: {} })}
          >
            {PAC_SPACE_NAME}
            <ChevronRightIcon size={17} aria-hidden />
          </button>
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={gt`Search projects`}
            onClick={() => setSearch("")}
          >
            <SearchIcon size={20} aria-hidden />
          </button>
        </header>
      ) : (
        <PhoneSearchField
          value={search}
          label={gt`Search projects`}
          setValue={setSearch}
          close={() => setSearch(null)}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-(--work-inset) pb-6">
        {computer && results.length > 0 ? (
          <SpaceResults
            computer={computer}
            projects={projects}
            spaces={spaces}
            shared={false}
            query={query}
            open={(project) => {
              selectPacComputer(project.environmentId);
              void router.navigate({
                to: pacPagePath("space"),
                search: { spaceProject: pacProjectKey(project) },
              });
            }}
          />
        ) : (
          <div role="status" className="py-6 text-center text-sm text-muted-foreground">
            {listing.loading ? (
              gt`Loading…`
            ) : listing.error ? (
              <button
                type="button"
                className="min-h-11"
                onClick={listing.reload}
              >{gt`Retry`}</button>
            ) : query ? (
              gt`No projects found`
            ) : (
              gt`No projects yet`
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function PhoneSpaceLibrary(props: {
  readonly computer: PacComputer | null;
  readonly projects: Projects;
  readonly spaces: readonly SpaceSummary[];
  readonly collection: Collection;
  readonly query: string;
  readonly setQuery: (value: string) => void;
  readonly searching: boolean;
  readonly connected: boolean;
  readonly status: ReactNode;
  readonly open: (project: Projects[number]) => void;
  readonly join: () => void;
  readonly create: () => void;
  readonly settings: () => void;
  readonly settingsLabel: string;
}) {
  const router = useRouter();
  const gt = useGT();
  const { query, searching, collection } = props;
  const shared = collection === "shared";
  const show = (tab: Collection, focus = searching) => {
    if (!focus && searching) props.setQuery("");
    void router.navigate({
      to: pacPagePath("space"),
      search: { spaceCollection: tab, ...(focus && { spaceSearch: true }) },
      replace: true,
    });
  };
  const close = () => show(collection, false);
  usePhonePageBack(searching ? close : null);
  return (
    <div
      data-phone-space={searching ? "search" : "library"}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {searching ? (
        <PhoneSearchField
          value={query}
          label={gt`Search projects`}
          setValue={props.setQuery}
          close={close}
        />
      ) : (
        <header className="flex min-h-12.5 shrink-0 items-center gap-3 px-4.5">
          <SpaceBack library />
          <button
            type="button"
            className="ms-auto flex min-h-11 min-w-0 items-center gap-2 rounded-full bg-(--pac-touch-card) px-3.5 text-(length:--pac-phone-label) font-medium text-(--pac-touch-blue)"
            onClick={props.join}
            disabled={!props.connected}
          >
            <UserPlusIcon size={19} aria-hidden className="shrink-0" />
            <span className="wrap-anywhere">{gt`Join Space`}</span>
          </button>
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={gt`New project`}
            onClick={props.create}
            disabled={!props.connected}
          >
            <PlusIcon size={23} />
          </button>
        </header>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-(--work-inset) pb-(--work-overlay)">
        {!searching && (
          <h1 data-work-title="" className="ms-1 mt-2">
            {PAC_SPACE_NAME}
          </h1>
        )}
        <div data-phone-segments="" className="mt-6">
          {(["all", "mine", "shared"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              aria-pressed={tab === collection}
              onClick={() => show(tab)}
            >
              {tab === "all" ? gt`All` : tab === "mine" ? gt`Created by me` : gt`Shared with you`}
            </button>
          ))}
        </div>
        {!searching && (
          <h2 className="ms-1 mt-10 text-sm text-muted-foreground">
            {shared ? gt`Invited` : gt`Recently opened`}
          </h2>
        )}
        <div className={searching ? "mt-7" : "mt-3"}>
          {props.connected && props.computer && (
            <SpaceResults
              computer={props.computer}
              projects={props.projects}
              spaces={props.spaces}
              query={query}
              shared={shared}
              open={props.open}
            />
          )}
          {props.status && (
            <div
              role="status"
              className="flex min-h-24 flex-col items-center justify-center gap-4 text-center text-muted-foreground"
            >
              {props.status}
            </div>
          )}
        </div>
      </div>
      {!searching && (
        <div data-phone-dock="" className="justify-center">
          <nav
            aria-label={PAC_SPACE_NAME}
            data-pac-phone-capsule=""
            className="flex w-64 items-stretch"
          >
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className="grid flex-1 place-items-center"
                    aria-label={gt`Projects`}
                  />
                }
              >
                <FolderIcon size={23} />
              </MenuTrigger>
              <MenuPopup side="top" align="start">
                <MenuItem onClick={() => show("all")}>{gt`All projects`}</MenuItem>
                <MenuItem onClick={() => show("mine")}>{gt`Created by me`}</MenuItem>
                <MenuItem onClick={props.settings}>{props.settingsLabel}</MenuItem>
              </MenuPopup>
            </Menu>
            <button
              type="button"
              aria-label={gt`Shared with you`}
              className="grid flex-1 place-items-center"
              onClick={() => show(shared ? "all" : "shared")}
            >
              <UsersIcon size={23} />
            </button>
            <button
              type="button"
              aria-label={gt`Search projects`}
              className="grid flex-1 place-items-center"
              onClick={() => show(collection, true)}
            >
              <SearchIcon size={24} />
            </button>
          </nav>
        </div>
      )}
    </div>
  );
}
