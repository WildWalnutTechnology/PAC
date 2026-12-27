import { toServerClock } from "@t3tools/client-runtime/clock";
import { stripInlineContextReferences } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { presentThreadShell, type EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { sortPinnedThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { T, useGT, useLocale, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleXIcon,
  CommandIcon,
  EllipsisIcon,
  FolderIcon,
  GitBranchIcon,
  LinkIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  PinIcon,
  SearchIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-react";
import { use, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { openCommandPalette } from "~/commandPaletteBus";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { stackedThreadToast } from "~/components/ui/toast";
import { useThreadActions } from "~/hooks/useThreadActions";
import { configuredHostedAppUrl } from "~/hostedPairing";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { copyThreadReference } from "~/lib/copyThreadReference";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { useThreadTodoStore } from "~/threadTodoStore";
import type { SidebarThreadSummary } from "~/types";
import { isBotProject, isBotThread } from "../bots/botProjects.logic";
import { pacPagePath } from "../pages.logic";
import { PAC_THREAD_STATUS_LABELS, PacThreadRenameInput } from "../shell/PacThreadRow";
import type { PacWorkspacePanelProps } from "../shell/PacWorkspacePanel";
import { PhoneCompanion, usePhonePageBack } from "../shell/PhoneNavigation";
import { usePhoneSwipeRow } from "../shell/PhoneSwipeActions";
import { type SidebarHistory, useSidebarVisit } from "../shell/SidebarRows";
import { pacHaptic } from "../shell/pacPhone";
import {
  pacProjectKey,
  pacThreadActivityMs,
  pacThreadKey,
  sortPacThreadsByActivity,
  type PacThreadStatus,
} from "../shell/workspaceSidebar.logic";
import { usePacSpaceEnabled } from "../spaceFeature";
import { captureThreadWorkspace } from "../workspace/threadUndo";
import { addWorkspaceToast } from "../workspace/workspaceToast";
import { usePacWorkspaceId } from "../workspaceScope";
import { PhoneDrawerContext } from "./navigation";
import { taskGroup } from "./taskGroups";
import { useItemMenuGesture } from "./useItemMenuGesture";
import { PhoneDictation } from "./PhoneDictation";
import "./phoneChats.css";

type ChatsProps = PacWorkspacePanelProps<EnvironmentProject, SidebarThreadSummary>;
type ChatFilter = "all" | "running" | "attention" | "archive";
type SearchFilter = "all" | "threads" | "projects" | "commands";

// Restore the list only when returning from a result. Sidebar histories belong
// to one window, account and computer. Keep queries out of URLs and storage.
const returningChats = new WeakMap<
  SidebarHistory,
  { filter: ChatFilter; query: string; search: SearchFilter | null }
>();

function chatPreview(thread: SidebarThreadSummary) {
  const text = thread.source?.latestVisibleMessage?.text;
  return text ? stripInlineContextReferences(text).trim().replace(/\s+/g, " ") : "";
}

function chatTimeLabels(now: number, locale: string, yesterday: string) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const morning = today.getTime();
  const earlier = today.setDate(today.getDate() - 1);
  const week = today.setDate(today.getDate() - 5);
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const date = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" });
  return (thread: SidebarThreadSummary) => {
    const at = pacThreadActivityMs(thread) - toServerClock(thread.environmentId, 0);
    if (!Number.isFinite(at) || at <= 0) return "";
    if (at >= morning) return time.format(at);
    if (at >= earlier) return yesterday;
    return at >= week ? weekday.format(at) : date.format(at);
  };
}

function ChatSections<Key extends string>(props: {
  readonly options: ReadonlyArray<readonly [Key, string]>;
  readonly selected: Key;
  readonly onSelect: (key: Key) => void;
}) {
  return (
    <div data-phone-chat-filters="">
      {props.options.map(([key, label]) => (
        <button
          type="button"
          key={key}
          aria-pressed={key === props.selected}
          onClick={() => {
            if (props.selected !== key) pacHaptic("selection");
            props.onSelect(key);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function ChatLabel(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly text: string;
  readonly trailing?: ReactNode;
  readonly pending?: number;
}) {
  return (
    <>
      <span aria-hidden className="grid h-11 w-7 shrink-0 place-items-center">
        {props.icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span
            dir="auto"
            data-phone-chat-title=""
            className="truncate font-medium text-(--pac-touch-ink)"
          >
            {props.title}
          </span>
          <span className="ms-auto shrink-0 text-pac-sm leading-4.5 tabular-nums">
            {props.trailing}
          </span>
        </span>
        <span className="flex min-w-0 gap-2 text-sm leading-4.75">
          <span dir="auto" className="truncate">
            {props.text}
          </span>
          {props.pending ? (
            <span className="ms-auto shrink-0 font-semibold text-(--pac-touch-blue)">
              {props.pending}
            </span>
          ) : null}
        </span>
      </span>
    </>
  );
}

function ChatRow({
  thread,
  panel,
  onOpen,
  project,
  status,
  todo,
  time,
  gesture,
}: {
  readonly thread: SidebarThreadSummary;
  readonly panel: ChatsProps;
  readonly onOpen: () => void;
  readonly project: string | undefined;
  readonly status: PacThreadStatus;
  readonly todo: boolean;
  readonly time: string;
  readonly gesture: ReturnType<typeof useItemMenuGesture<SidebarThreadSummary>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, id } = thread;
  const drawer = use(PhoneDrawerContext);
  const key = pacThreadKey(thread);
  const fork = panel.onForkThread;
  const swipe = usePhoneSwipeRow([
    ...(fork
      ? [
          {
            label: gt({ context: "PAC phone: swipe action that forks a session" })`Fork`,
            icon: <GitBranchIcon aria-hidden />,
            tone: "accent" as const,
            run: () => fork(thread),
          },
        ]
      : []),
    {
      label: gt({ context: "PAC phone: swipe action that opens a session's menu" })`More`,
      icon: <EllipsisIcon aria-hidden />,
      run: (point) => panel.onThreadMenu(environmentId, id, point),
    },
  ]);
  const group = taskGroup(status);
  const pending = group === "attention" || group === "review" || todo;
  const statusText = thread.hasPendingApprovals
    ? gt`Waiting for approval`
    : todo && status === "idle"
      ? gt({ context: "PAC thread marked as to-do" })`To-do`
      : status === "idle"
        ? chatPreview(thread) ||
          (thread.latestRun?.status === "completed"
            ? gt`Completed`
            : m(PAC_THREAD_STATUS_LABELS[status]))
        : m(PAC_THREAD_STATUS_LABELS[status]);
  const icon = thread.pinnedAt ? (
    <PinIcon size={20} className={pending ? "text-pac-warn" : undefined} />
  ) : group === "running" ? (
    <LoaderCircleIcon size={22} className="text-(--pac-touch-blue) motion-safe:animate-spin" />
  ) : pending ? (
    <span className="size-2.5 rounded-full bg-(--pac-touch-blue)" />
  ) : (
    <MessageCircleIcon size={20} />
  );
  return (
    <li data-pac-thread-id={id} data-pac-environment-id={environmentId} {...swipe.rowProps}>
      {panel.renamingThreadKey === key ? (
        <div data-phone-chat-row="">
          {icon}
          <PacThreadRenameInput
            initialTitle={thread.title}
            onCommit={(title) => panel.onRenameCommit(environmentId, id, title)}
            onCancel={panel.onRenameCancel}
          />
        </div>
      ) : (
        <button
          type="button"
          data-phone-chat-row=""
          data-pac-thread-key={key}
          {...gesture.bind(thread, !swipe.open)}
          aria-current={panel.activeThreadKey === key ? "page" : undefined}
          onClick={onOpen}
        >
          {drawer ? (
            <>
              <span data-phone-chat-title="" dir="auto" className="min-w-0 flex-1 truncate">
                {thread.title}
              </span>
              {(pending || group === "running") && (
                <span role="img" aria-label={statusText} data-phone-drawer-status={group}>
                  {group === "running" ? (
                    <LoaderCircleIcon size={15} aria-hidden className="motion-safe:animate-spin" />
                  ) : null}
                </span>
              )}
            </>
          ) : (
            <ChatLabel
              icon={icon}
              title={thread.title}
              text={project ? project + "  ·  " + statusText : statusText}
              trailing={time}
              pending={pending ? Math.max(1, thread.pendingGuestMessageCount ?? 0) : 0}
            />
          )}
        </button>
      )}
      {swipe.tray}
    </li>
  );
}

function ArchiveChats({
  environmentId,
  query,
}: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { snapshots, isLoading, error, refresh } = useArchivedThreadSnapshots([environmentId]);
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const [busy, setBusy] = useState<string | null>(null);
  const [count, setCount] = useState(40);
  const archived = snapshots
    .flatMap(({ environmentId: host, snapshot }) => {
      const names = new Map(
        snapshot.projects
          .filter((project) => !isBotProject(project))
          .map((project) => [project.id, project.title]),
      );
      return snapshot.threads.flatMap((entry) => {
        const project = names.get(entry.projectId);
        if (!project || !entry.archivedAt) return [];
        const thread = presentThreadShell(host, entry);
        if (
          isBotThread(thread) ||
          thread.lineage.sideChat ||
          ![thread.title, project].some((text) => text.toLocaleLowerCase().includes(query))
        )
          return [];
        return [{ thread, project, at: thread.archivedAt ?? thread.updatedAt }];
      });
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  const act = async (thread: SidebarThreadSummary, action: "unarchive" | "delete") => {
    const inWorkspace = captureThreadWorkspace();
    if (busy || !inWorkspace(thread)) return;
    setBusy(pacThreadKey(thread));
    const target = scopeThreadRef(environmentId, thread.id);
    const result = await (
      action === "unarchive"
        ? unarchiveThread(target)
        : confirmAndDeleteThread(target, thread.title)
    ).finally(() => setBusy(null));
    if (!inWorkspace(thread)) return;
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      addWorkspaceToast(
        stackedThreadToast({
          type: "error",
          title:
            action === "unarchive" ? gt`Failed to unarchive thread` : gt`Failed to delete thread`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
        }),
      );
    } else if (result?._tag === "Success" && action === "delete") refresh();
  };
  if (isLoading && !archived.length) return <p role="status">{gt`Loading…`}</p>;
  return (
    <>
      {error ? (
        <p role="alert">
          {error}{" "}
          <button
            type="button"
            className="min-h-11 text-(--pac-touch-blue)"
            onClick={refresh}
          >{gt`Retry`}</button>
        </p>
      ) : null}
      {!error && !archived.length ? (
        <p role="status">{query ? gt`No results` : gt`No archived chats`}</p>
      ) : null}
      <ul>
        {archived.slice(0, count).map(({ thread, project, at }) => {
          const key = pacThreadKey(thread);
          const date = new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric" });
          return (
            <li key={key}>
              <Menu>
                <MenuTrigger
                  render={<button type="button" data-phone-chat-row="" disabled={busy !== null} />}
                >
                  <ChatLabel
                    icon={<ArchiveIcon size={20} />}
                    title={thread.title}
                    text={project + "  ·  " + gt`Archived ${{ date }}`}
                    trailing={
                      key === busy ? (
                        <LoaderCircleIcon className="motion-safe:animate-spin" size={18} />
                      ) : (
                        date
                      )
                    }
                  />
                </MenuTrigger>
                <MenuPopup align="end">
                  {canOperate && (
                    <MenuItem onClick={() => void act(thread, "unarchive")}>
                      <ArchiveRestoreIcon />
                      {gt`Unarchive`}
                    </MenuItem>
                  )}
                  <MenuItem
                    onClick={() =>
                      void copyThreadReference(
                        threadChipCopyTarget(
                          scopeThreadRef(environmentId, thread.id),
                          thread.title,
                          configuredHostedAppUrl(),
                          m,
                        ),
                        { notifySuccess: true },
                      )
                    }
                  >
                    <LinkIcon />
                    {gt`Copy link`}
                  </MenuItem>
                  {canOperate && (
                    <MenuItem variant="destructive" onClick={() => void act(thread, "delete")}>
                      <Trash2Icon />
                      {gt`Delete`}
                    </MenuItem>
                  )}
                </MenuPopup>
              </Menu>
            </li>
          );
        })}
      </ul>
      {count < archived.length && (
        <button
          type="button"
          className="min-h-11 w-full text-(--pac-touch-blue)"
          onClick={() => setCount(count + 40)}
        >{gt`Show more`}</button>
      )}
    </>
  );
}

function PhoneChatSearch({
  text,
  onChange,
  onFocus,
  onCancel,
  active,
  archive,
}: {
  readonly text: string;
  readonly onChange: (value: string) => void;
  readonly onFocus: () => void;
  readonly onCancel: () => void;
  readonly active: boolean;
  readonly archive: boolean;
}) {
  const gt = useGT();
  const ref = useRef<HTMLInputElement>(null);
  const label = gt`Search chats`;
  const companion = use(PhoneCompanion);
  const stop = () => {
    ref.current?.blur();
    onCancel();
  };
  // The shortcut enters search after mount. Restoring a list should not show
  // the software keyboard on top of the result the user was reading.
  const wasActive = useRef(active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the mounted input when a Home Screen shortcut activates search.
  useEffect(() => {
    if (active && !wasActive.current && !companion) ref.current?.focus({ preventScroll: true });
    wasActive.current = active;
  }, [active, companion]);
  return (
    <>
      <div data-phone-chat-search="">
        <SearchIcon aria-hidden size={21} className="shrink-0" />
        <input
          ref={ref}
          role="searchbox"
          enterKeyHint="search"
          placeholder={label}
          aria-label={label}
          value={text}
          onFocus={onFocus}
          onChange={(event) => onChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") stop();
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          className="h-6 min-w-0 flex-1 resize-none overflow-hidden bg-transparent text-base leading-6 whitespace-nowrap text-(--pac-touch-ink) outline-none placeholder:text-(--pac-touch-quiet)"
        />
        {text ? (
          <button
            type="button"
            aria-label={gt`Clear search`}
            className="grid size-11 shrink-0 place-items-center"
            onClick={() => {
              onChange("");
              ref.current?.focus();
            }}
          >
            <CircleXIcon size={19} />
          </button>
        ) : (
          <PhoneDictation
            key={String(active)}
            onText={(value) => {
              onFocus();
              onChange(value.replaceAll("\n", " "));
            }}
          />
        )}
      </div>
      {active && (
        <button
          type="button"
          className="min-h-11 shrink-0 px-1 text-base font-medium text-(--pac-touch-blue)"
          onClick={stop}
        >{gt`Cancel`}</button>
      )}
      {archive && !active && (
        <button
          type="button"
          data-pac-phone-circle=""
          aria-label={label}
          onClick={() => {
            flushSync(onFocus);
            ref.current?.focus();
          }}
        >
          <SearchIcon size={20} />
        </button>
      )}
    </>
  );
}

export function PhoneChats(panel: ChatsProps) {
  const gt = useGT();
  const router = useRouter();
  const drawer = use(PhoneDrawerContext);
  const shortcut = useLocation({ select: (location) => (drawer ? "" : location.hash) });
  const onList = useLocation({
    select: (location) => location.pathname === pacPagePath("desktop", "chats"),
  });
  const consumed = useRef("");
  const space = usePacSpaceEnabled();
  const locale = useLocale();
  const workspace = usePacWorkspaceId();
  const primary = usePrimaryEnvironmentId();
  const environmentId = workspace ?? panel.appComputer?.environmentId ?? primary;
  const todos = useThreadTodoStore((state) => state.todoThreadKeys);
  // A thread also mounts a hidden sidebar. It must not consume the list's
  // search, keyboard focus or scroll position during the navigation.
  const history = onList && !drawer ? panel.sidebarHistory : undefined;
  const [resume] = useState(() => (history && !shortcut ? returningChats.get(history) : undefined));
  const [filter, setFilter] = useState<ChatFilter>(resume?.filter ?? "all");
  const [query, setQuery] = useState(resume?.query ?? "");
  const [search, setSearch] = useState<SearchFilter | null>(resume?.search ?? null);
  const { onNewThread } = panel;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the one-shot list return and Home Screen shortcut after the route commits.
  useEffect(() => {
    if (history && (shortcut || (resume && returningChats.get(history) === resume))) {
      returningChats.delete(history);
    }
    if (shortcut !== "new" && shortcut !== "search") {
      consumed.current = "";
      return;
    }
    if (!environmentId || consumed.current === shortcut) return;
    consumed.current = shortcut;
    const cleared = router.navigate({ hash: "", replace: true, search: true, resetScroll: false });
    void cleared.then(() => {
      if (shortcut === "new") onNewThread();
      else setSearch("all");
    });
  }, [environmentId, history, onNewThread, resume, router, shortcut]);
  const archive = filter === "archive";
  const searching = search !== null;
  const needle = query.trim().toLocaleLowerCase();
  const { scrollRef, visibleCountByKey, setVisibleCountByKey } = useSidebarVisit(
    history,
    "chats",
    panel.activeThreadKey,
  );
  const countKey = search ?? filter;
  const count = visibleCountByKey[countKey] ?? 40;
  const cancel = () => {
    setQuery("");
    setSearch(null);
  };
  usePhonePageBack(searching ? cancel : archive ? () => setFilter("all") : null);
  const gesture = useItemMenuGesture<SidebarThreadSummary>(
    "data-pac-thread-key",
    (thread, point) => {
      panel.onThreadMenu(thread.environmentId, thread.id, point);
    },
  );
  const projects = new Map(
    panel.projects
      .filter((project) => !project.archivedAt && project.environmentId === environmentId)
      .map((project) => [project.id, project]),
  );
  const visible =
    archive || search === "projects" || search === "commands"
      ? []
      : (panel.listedThreads ?? panel.threads).filter((thread) => {
          if (
            thread.environmentId !== environmentId ||
            thread.archivedAt ||
            thread.lineage?.sideChat
          )
            return false;
          const project = projects.get(thread.projectId);
          if (!project) return false;
          if (searching)
            return [thread.title, thread.branch, project.title, chatPreview(thread)].some((label) =>
              label?.toLocaleLowerCase().includes(needle),
            );
          if (filter === "all") return true;
          return (
            taskGroup(panel.resolveStatus(thread)) === filter ||
            (filter === "attention" && todos[pacThreadKey(thread)])
          );
        });
  const pinned = searching
    ? []
    : sortPinnedThreadsByOrderKey(visible.filter((thread) => thread.pinnedAt != null));
  const recent = sortPacThreadsByActivity(
    searching ? visible : visible.filter((thread) => thread.pinnedAt == null),
  );
  const projectMatches =
    !archive && (search === "all" || search === "projects")
      ? Array.from(projects.values()).filter(
          (project) =>
            !panel.scratchProjectKeys.has(pacProjectKey(project)) &&
            [project.title, project.workspaceRoot].some((label) =>
              label?.toLocaleLowerCase().includes(needle),
            ),
        )
      : [];
  useImperativeHandle(panel.threadOrderRef, () =>
    [...pinned, ...recent].slice(0, count).map(pacThreadKey),
  );
  const time = chatTimeLabels(panel.nowMs, locale, gt`Yesterday`);
  const section = (title: ReactNode, threads: readonly SidebarThreadSummary[]) =>
    !threads.length ? null : (
      <section>
        <h2>{title}</h2>
        <ul>
          {threads.map((thread) => {
            const key = pacThreadKey(thread);
            const project = projects.get(thread.projectId);
            return (
              <ChatRow
                key={key}
                panel={panel}
                onOpen={() => {
                  if (history) returningChats.set(history, { filter, query, search });
                  panel.onOpenThread(thread.environmentId, thread.id);
                }}
                thread={thread}
                gesture={gesture}
                project={
                  project && !panel.scratchProjectKeys.has(pacProjectKey(project))
                    ? project.title
                    : undefined
                }
                time={time(thread)}
                status={panel.resolveStatus(thread)}
                todo={!!todos[key]}
              />
            );
          })}
        </ul>
      </section>
    );
  const commands = () => openCommandPalette({ query });
  const newChat = gt({ context: "PAC workspace sidebar button: start a conversation" })`New chat`;
  return (
    <div
      data-pac-phone-chats={archive ? "archive" : "list"}
      data-searching={searching || undefined}
    >
      {!drawer && !searching && (
        <h1>{archive ? gt`Archived` : gt({ context: "PAC phone tab: conversations" })`Chats`}</h1>
      )}
      {!drawer &&
        !archive &&
        (searching ? (
          <ChatSections<SearchFilter>
            options={[
              ["all", gt`All`],
              ["threads", gt`Sessions`],
              ["projects", gt`Projects`],
              ["commands", gt`Commands`],
            ]}
            selected={search}
            onSelect={setSearch}
          />
        ) : (
          <ChatSections<ChatFilter>
            options={[
              ["all", gt`All`],
              ["running", gt({ context: "PAC phone chat filter" })`Running`],
              ["attention", gt({ context: "PAC phone chat filter" })`Pending`],
              ["archive", gt`Archived`],
            ]}
            selected={filter}
            onSelect={setFilter}
          />
        ))}
      <div
        data-phone-chat-results=""
        ref={scrollRef}
        key={search ?? filter}
        onScroll={gesture.cancelHold}
      >
        {archive && environmentId ? (
          <ArchiveChats environmentId={environmentId} query={needle} />
        ) : (
          <>
            {section(gt({ context: "PAC phone chat list" })`Pinned`, pinned.slice(0, count))}
            {section(
              searching ? (
                gt`Sessions`
              ) : drawer ? (
                <T>Recently used</T>
              ) : (
                gt({ context: "PAC phone chat list" })`Recent`
              ),
              recent.slice(0, Math.max(0, count - pinned.length)),
            )}
            {visible.length > count && (
              <button
                type="button"
                className="min-h-11 w-full text-(--pac-touch-blue)"
                onClick={() =>
                  setVisibleCountByKey({ ...visibleCountByKey, [countKey]: count + 40 })
                }
              >{gt`Show more`}</button>
            )}
            {projectMatches.length > 0 && (
              <section>
                <h2>{gt`Projects`}</h2>
                <ul>
                  {projectMatches.map((project) => (
                    <li key={pacProjectKey(project)}>
                      <button
                        type="button"
                        data-phone-chat-row=""
                        onClick={() => {
                          if (space)
                            void router.navigate({
                              to: pacPagePath("space"),
                              search: { spaceProject: pacProjectKey(project) },
                            });
                          else panel.onNewThreadInProject?.(project);
                        }}
                      >
                        <ChatLabel
                          icon={<FolderIcon className="text-(--pac-touch-blue)" size={20} />}
                          title={project.title}
                          text={project.workspaceRoot}
                          trailing={<ChevronRightIcon size={17} />}
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {(search === "commands" || (search === "all" && needle)) && (
              <section>
                <h2>{gt`Commands`}</h2>
                <button type="button" data-phone-chat-row="" onClick={commands}>
                  <ChatLabel
                    icon={<CommandIcon size={20} />}
                    title={gt`Search commands`}
                    text={query || gt`Command palette`}
                    trailing={<ChevronRightIcon size={17} />}
                  />
                </button>
              </section>
            )}
            {!visible.length && !projectMatches.length && search !== "commands" && (
              <p role="status">
                {!searching && filter === "all" ? gt`No chats yet` : gt`No results`}
              </p>
            )}
          </>
        )}
      </div>
      {!drawer && (
        <div data-phone-chat-actions="">
          {archive && !searching && (
            <button
              type="button"
              aria-label={gt`Go back`}
              data-pac-phone-circle=""
              onClick={() => setFilter("all")}
            >
              <ChevronLeftIcon size={20} />
            </button>
          )}
          {environmentId && (
            <PhoneChatSearch
              active={searching}
              archive={archive}
              text={query}
              onChange={setQuery}
              onFocus={() => setSearch((current) => current ?? "all")}
              onCancel={cancel}
            />
          )}
          {!searching && !archive && (
            <button
              type="button"
              data-phone-compose=""
              aria-label={newChat}
              onClick={panel.onNewThread}
            >
              <SquarePenIcon size={26} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
