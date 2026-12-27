import { BotAvatar } from "@pac/mascot";
import type { EnvironmentId } from "@t3tools/contracts";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { ChevronRightIcon, FolderIcon, FolderPlusIcon, MessageSquareTextIcon } from "lucide-react";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useProjects, useServerConfigs } from "~/state/entities";
import { navigateToThread } from "./phoneThreadVisit";
import { isBotProject } from "../bots/botProjects.logic";
import { useDesktopConversations } from "../desktop/DesktopActivityWidgets";
import { useDesktopMinute } from "../desktop/useDesktopWidget";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { pacPagePath } from "../pages.logic";
import { PacAccountMenu } from "../shell/PacAccountMenu";
import { usePacSidebarThreads } from "../shell/usePacSidebarThreads";
import { pacProjectKey, resolvePacThreadStatus } from "../shell/workspaceSidebar.logic";
import { usePacSpaceEnabled } from "../spaceFeature";
import { useTouchNavigation } from "./navigation";
import { TouchIcon } from "./TouchIcon";
import type { TouchBot } from "./botActivity";

export function HomeGreeting() {
  const gt = useGT();
  const locale = useLocale();
  const now = useDesktopMinute();
  const hours = now.getHours();
  return (
    <div data-pac-touch-greeting="">
      <p className="text-pac-sm font-medium opacity-80">
        {now.toLocaleDateString(locale, { month: "long", day: "numeric", weekday: "long" })}
      </p>
      <h1 className="mt-1 text-pac-mobile-heading leading-9 font-bold tracking-tight">
        {hours < 12 ? gt`Good morning` : hours < 18 ? gt`Good afternoon` : gt`Good evening`}
      </h1>
    </div>
  );
}

export function HomeProfile() {
  const router = useRouter();
  return (
    <div data-pac-touch-profile="">
      <PacAccountMenu
        popupSide="bottom"
        settingsActive={false}
        onOpenSettings={() => void router.navigate({ to: pacPagePath("settings") })}
      />
    </div>
  );
}

export function HomeProjects({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const router = useRouter();
  const nav = useTouchNavigation();
  const newThread = useNewThreadHandler();
  const space = usePacSpaceEnabled();
  const { visible } = useDesktopConversations(environmentId);
  const configs = useServerConfigs();
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.archivedAt &&
      !isBotProject(project) &&
      !isScratchProject(project, configs.get(environmentId)?.scratchWorkspaceRoot),
  );
  const projectIds = new Set(projects.map((project) => project.id));
  const ranked = new Map<
    string,
    { thread: (typeof visible)[number]; priority: number; index: number }
  >();
  let pending = 0;
  for (const [index, thread] of visible.entries()) {
    if (!projectIds.has(thread.projectId)) continue;
    const status = resolvePacThreadStatus(thread);
    const priority =
      status === "decision" || status === "plan"
        ? 2
        : status === "running" || status === "background"
          ? 1
          : 0;
    if (priority === 2) pending++;
    const row = ranked.get(thread.projectId);
    if (!row || row.priority < priority) ranked.set(thread.projectId, { thread, priority, index });
  }
  const rows = projects
    .map((project) => ({ project, activity: ranked.get(project.id) }))
    .toSorted(
      (a, b) =>
        (b.activity?.priority ?? 0) - (a.activity?.priority ?? 0) ||
        (a.activity?.index ?? Infinity) - (b.activity?.index ?? Infinity),
    )
    .slice(0, 3);
  const openProject = (row: (typeof rows)[number]) => {
    if (row.activity) {
      void navigateToThread(router, scopeThreadRef(environmentId, row.activity.thread.id));
    } else if (space) {
      void router.navigate({
        to: pacPagePath("space"),
        search: { spaceProject: pacProjectKey(row.project) },
      });
    } else {
      void newThread(scopeProjectRef(environmentId, row.project.id), { pacWorkEntry: true }).catch(
        () => nav.section("work"),
      );
    }
  };
  return (
    <section data-pac-touch-glass="" data-pac-touch-projects="">
      <button
        type="button"
        onClick={() => nav.section("work")}
        className="flex h-11 w-full min-w-0 items-center gap-2 text-left"
      >
        <TouchIcon name="work" size={26} />
        <span className="mr-auto truncate text-base font-semibold">{gt({
          context: "PAC phone tab: projects and their sessions",
        })`Workspace`}</span>
        {pending > 0 ? (
          <span className="truncate text-xs font-medium opacity-75">{gt`${{ count: pending }} need you`}</span>
        ) : rows.length && rows.every(({ activity }) => !activity?.priority) ? (
          <span className="truncate text-xs font-medium opacity-75">{gt`Ready`}</span>
        ) : null}
        <ChevronRightIcon size={15} className="shrink-0 opacity-70" />
      </button>
      {rows.length ? (
        rows.map((row) => (
          <button
            type="button"
            key={row.project.id}
            onClick={() => openProject(row)}
            className="flex h-11 w-full items-center gap-2.5 text-left text-sm font-medium"
            data-pac-touch-project={row.project.id}
          >
            <FolderIcon size={16} className="shrink-0 opacity-75" />
            <span className="min-w-0 flex-1 truncate">{row.project.title}</span>
            {row.activity?.priority ? (
              <span
                className="flex max-w-[47%] items-center gap-2 text-xs font-medium"
                data-priority={row.activity.priority}
              >
                <span className="size-1.5 shrink-0 rounded-full bg-current" />
                <span className="truncate">
                  {row.activity.priority === 2
                    ? gt({ context: "bot status" })`Needs you`
                    : gt`Running`}
                </span>
              </span>
            ) : (
              <ChevronRightIcon aria-hidden size={14} className="opacity-50" />
            )}
          </button>
        ))
      ) : (
        <button
          type="button"
          className="flex min-h-14 w-full items-center gap-2 text-sm font-medium"
          onClick={() => usePacNewProjectDialog.getState().open({ workspace: true })}
        >
          <FolderPlusIcon size={17} />
          {gt`New workspace`}
        </button>
      )}
    </section>
  );
}

export function HomeBots(props: {
  readonly bots: readonly TouchBot[] | undefined;
  readonly unread: number;
  readonly failed: boolean;
}) {
  const gt = useGT();
  const nav = useTouchNavigation();
  const running = props.bots?.filter((bot) => bot.running).length ?? 0;
  const waiting = props.bots?.filter((bot) => bot.needsYou).length ?? 0;
  const count = props.bots?.length;
  return (
    <button
      type="button"
      data-pac-touch-glass=""
      data-pac-touch-tile="bots"
      onClick={() => nav.section("assistants")}
    >
      <span className="flex items-center gap-2">
        <TouchIcon name="assistants" size={23} />
        <span className="mr-auto truncate">{gt`BOTS`}</span>
        <ChevronRightIcon size={14} className="opacity-60" />
      </span>
      <span className="flex h-11 items-center -space-x-2">
        {props.bots?.slice(0, 3).map((bot) => (
          <span
            key={bot.botId}
            className="grid aspect-square min-w-0 max-w-11 place-items-center overflow-hidden rounded-full bg-white/85 ring-2 ring-white/40 dark:bg-black/50"
          >
            <BotAvatar bot={bot} size={44} motion={false} idleTricks={false} />
          </span>
        ))}
        {!count && <TouchIcon name="assistants" size={40} />}
      </span>
      <span className="block min-w-0">
        <span className="block truncate">
          {waiting
            ? gt`${{ count: waiting }} need you`
            : running
              ? gt`${{ count: running }} running`
              : count === 1
                ? props.bots?.[0]?.name
                : count
                  ? gt`${{ count }} assistants`
                  : props.failed
                    ? gt`Unavailable`
                    : count === 0
                      ? gt`Create bot`
                      : gt`Loading…`}
        </span>
        <span className="mt-0.5 block truncate text-xs font-normal opacity-75">
          {props.unread
            ? gt`${{ count: props.unread }} unread`
            : count && !waiting && !running
              ? gt`Ready`
              : gt`Open Bots`}
        </span>
      </span>
    </button>
  );
}

export function HomeChats({
  environmentId,
  unread,
}: {
  readonly environmentId: EnvironmentId;
  readonly unread: number;
}) {
  const gt = useGT();
  const nav = useTouchNavigation();
  const { workspaceThreads, workspaceProjects, scratchProjectKeys, withVisit } =
    usePacSidebarThreads(false);
  const projects = new Set(
    workspaceProjects
      .filter(
        (project) =>
          project.environmentId === environmentId &&
          !project.archivedAt &&
          scratchProjectKeys.has(pacProjectKey(project)),
      )
      .map((project) => project.id),
  );
  const chats = workspaceThreads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.lineage.relationshipToParent !== "subagent" &&
      projects.has(thread.projectId),
  );
  const active = chats.filter((thread) => {
    const status = resolvePacThreadStatus(withVisit(thread));
    return status === "running" || status === "background";
  });
  return (
    <button
      type="button"
      data-pac-touch-glass=""
      data-pac-touch-tile="chats"
      onClick={() => nav.section("chats")}
    >
      <span className="flex items-center gap-2">
        <TouchIcon name="chats" size={23} />
        <span className="mr-auto truncate">{gt({
          context: "PAC phone tab: conversations",
        })`Explore`}</span>
        <ChevronRightIcon size={14} className="opacity-60" />
      </span>
      <span className="flex h-11 items-center gap-2 text-(--touch-blue)">
        {chats.length ? (
          <strong className="text-4xl font-semibold tracking-tight tabular-nums">
            {chats.length}
          </strong>
        ) : (
          <MessageSquareTextIcon size={35} strokeWidth={1.7} />
        )}
      </span>
      <span className="block min-w-0">
        <span className="block truncate">
          {unread
            ? gt`${{ count: unread }} need you`
            : active.length
              ? gt`${{ count: active.length }} running`
              : chats.length
                ? gt`All caught up`
                : gt`New chat`}
        </span>
        <span className="mt-0.5 block truncate text-xs font-normal opacity-75">
          {unread && active.length
            ? gt`${{ count: active.length }} running`
            : chats.length
              ? gt`View conversations`
              : gt`No conversations yet`}
        </span>
      </span>
    </button>
  );
}
