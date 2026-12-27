import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  ActivityIcon,
  ChartNoAxesColumnIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { navigateToThread } from "./phoneThreadVisit";
import { PAC_THREAD_STATUS_LABELS } from "../shell/PacThreadRow";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import { usePacSidebarThreads } from "../shell/usePacSidebarThreads";
import { resolvePacThreadStatus } from "../shell/workspaceSidebar.logic";
import type { PhoneHomeProps } from "./PhoneWidgets";
import {
  useMarkAllTasksRead,
  usePhoneBotActivity,
  usePhoneTaskFeed,
  type TaskSource,
  type TaskRow,
} from "./usePhoneTaskFeed";
import { TouchIcon } from "./TouchIcon";

interface WorkProps {
  home: Pick<PhoneHomeProps, "api" | "environmentId" | "readout">;
  visible: boolean;
  open: () => void;
  now: number;
}

export function useTodayTaskSource(now: number): TaskSource {
  const router = useRouter();
  const { workspaceProjects, workspaceThreads, scratchProjectKeys, withVisit } =
    usePacSidebarThreads(true);
  return {
    projects: workspaceProjects,
    threads: workspaceThreads.filter(
      (thread) => thread.lineage.relationshipToParent !== "subagent",
    ),
    scratchProjectKeys,
    nowMs: now,
    resolveStatus: (thread) => resolvePacThreadStatus(withVisit(thread)),
    onOpenThread: (environmentId, threadId) =>
      void navigateToThread(router, scopeThreadRef(environmentId, threadId)),
  };
}

function useTodayWork({ home, visible, now }: WorkProps) {
  const panel = useTodayTaskSource(now);
  const bots = usePhoneBotActivity(visible && home.readout.tone === "online" ? home.api : null);
  return usePhoneTaskFeed(panel, bots, home.environmentId);
}

function TaskLine({ row, now, expanded }: { row: TaskRow; now: number; expanded: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const label =
    row.state === "attention"
      ? gt`Needs your attention`
      : row.state === "review" || row.state === "done"
        ? gt({ context: "Phone task results" })`Awaiting review`
        : row.state === "completed"
          ? gt`Completed`
          : m(PAC_THREAD_STATUS_LABELS[row.state]);
  return (
    <button type="button" data-today-task={row.group} onClick={row.open}>
      <TouchIcon name={row.icon} size={33} />
      <span data-task-lines="">
        <strong>{row.title}</strong>
        <span>
          {row.source}
          {row.time > 0 && Number.isFinite(new Date(row.time).getTime()) && (
            <time dateTime={new Date(row.time).toISOString()}>
              {pacRelativeTimeLabel(row.time, now, m, locale)}
            </time>
          )}
        </span>
        {(expanded ? row.background : row.background?.slice(0, 1))?.map((job) => (
          <span key={job.id} data-task-process="">
            {job.description}
          </span>
        ))}
      </span>
      <span data-task-state="">{label}</span>
    </button>
  );
}

type Source = "all" | TaskRow["icon"] | "recent";

export function TodayTasks(props: WorkProps & { editing?: boolean }) {
  const gt = useGT();
  const { rows, recent, unreadCount, unreadTargets } = useTodayWork(props);
  const { markAllRead, marking } = useMarkAllTasksRead(unreadTargets, props.home.api);
  const card = useRef<HTMLElement>(null);
  const [showList, setExpanded] = useState(false);
  const [unreadPinned, setUnreadPinned] = useState(false);
  const expanded = showList && !props.editing;
  const [filter, setFilter] = useState<Source>("all");
  const sources = [
    ["all", gt`All`],
    ["chats", gt({ context: "PAC phone tab: conversations" })`Chats`],
    ["assistants", gt`BOTS`],
    ["work", gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`],
    ["recent", gt`Recent`],
  ] as const;
  const online = props.home.readout.tone === "online";
  const live = rows.filter((row) => row.group === "running");
  const waiting = rows.filter((row) => row.group === "attention");
  const review = rows.filter((row) => row.group === "review");
  const pinned = unreadPinned && unreadCount > 0;
  const active = pinned ? [...review, ...waiting, ...live] : [...waiting, ...review, ...live];
  const needs = pinned ? [...review, ...waiting] : [...waiting, ...review];
  const showRecent = !!(active.length && recent.length);
  const source = expanded && (filter !== "recent" || showRecent) ? filter : "all";
  const current = active.length ? active : recent;
  const list =
    source === "recent"
      ? recent
      : source === "all"
        ? current
        : current.filter((row) => row.icon === source);
  // Keep the same widget in view when changing filters or collapsing a long history.
  const choose = (next: Source, open: boolean) => {
    const section = card.current;
    const pane = section?.closest<HTMLElement>("[data-phone-page]");
    const top = section?.querySelector("header")?.getBoundingClientRect().top;
    if (section && pane && top !== undefined) {
      const delta = section.getBoundingClientRect().top - top;
      if (delta < -8) pane.scrollTop += delta;
    }
    setFilter(next);
    setExpanded(open);
  };
  const canExpand = active.length + recent.length > 1 || (active[0]?.background?.length ?? 0) > 1;
  // A long queue of approvals should not push every running task out of the preview.
  const visible = expanded
    ? list
    : needs.length >= 3 && live[0]
      ? [...needs.slice(0, 2), live[0]]
      : list.slice(0, active.length ? 3 : 1);
  const title = gt`Task overview`;
  return (
    <section ref={card} data-today-activity="" aria-label={title}>
      <div data-today-heading="" data-expanded={expanded}>
        <header>
          <button type="button" onClick={props.open}>
            <ActivityIcon size={19} aria-hidden />
            <strong>{title}</strong>
            <ChevronRightIcon size={15} aria-hidden />
          </button>
          <span data-today-count="" data-live={online && !!live.length}>
            <i />
            {!online
              ? gt`Offline`
              : live.length > 0
                ? gt({ context: "Phone task overview" })`In progress`
                : gt`Online`}
            {online && live.length > 0 && <b>{live.length}</b>}
          </span>
          {expanded && (
            <button
              type="button"
              data-today-more=""
              aria-label={gt`Show less`}
              aria-expanded
              onClick={() => choose("all", false)}
            >
              <ChevronDownIcon size={17} aria-hidden />
            </button>
          )}
        </header>
        {expanded && (
          <div role="group" aria-label={gt`Filter`} data-today-sources="">
            {sources
              .filter(([id]) => id !== "recent" || showRecent)
              .map(([id, name]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={id === source}
                  onClick={() => choose(id, true)}
                >
                  {name}
                </button>
              ))}
          </div>
        )}
        {unreadCount > 0 && (
          <div data-today-unread="">
            <button
              type="button"
              data-today-unread-count=""
              aria-pressed={unreadPinned}
              onClick={() => setUnreadPinned(!unreadPinned)}
            >
              {gt`${{ count: unreadCount }} unread`}
            </button>
            <button type="button" data-today-read-all="" disabled={marking} onClick={markAllRead}>
              {gt`Mark all as read`}
            </button>
          </div>
        )}
      </div>
      {visible.map((row) => (
        <TaskLine key={row.key} row={row} now={props.now} expanded={expanded} />
      ))}
      {!visible.length && (
        <button type="button" data-empty-work="" onClick={props.open}>
          {props.home.readout.tone !== "online" ? gt`Offline` : gt`No pending tasks`}
        </button>
      )}
      {!expanded && canExpand && (
        <button
          type="button"
          data-today-more=""
          aria-expanded={false}
          onClick={() => choose("all", true)}
        >
          {gt`Show all`}
          {current.length > 1 && <span>{current.length}</span>}
          <ChevronDownIcon size={15} aria-hidden />
        </button>
      )}
    </section>
  );
}

export function TodayWeek(props: WorkProps) {
  const gt = useGT();
  const locale = useLocale();
  const { week, available } = useTodayWork(props);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  const max = Math.max(1, ...week.days.map((day) => day.count));
  return (
    <button type="button" data-today-meter="week" onClick={props.open}>
      <span data-today-meter-head="">
        <ChartNoAxesColumnIcon size={17} aria-hidden />
        <strong>{gt({ context: "Phone task overview" })`Last 7 days`}</strong>
      </span>
      <span data-week-result="">
        {gt`Completed`} <b>{available ? week.completed : "–"}</b>
      </span>
      <span data-week-bars="">
        {week.days.map((day) => (
          <span key={day.key}>
            <span
              aria-hidden
              data-current={day === week.days.at(-1)}
              style={{ height: Math.max(2, (30 * day.count) / max) }}
            />
            <span>
              {weekday.format(day.date)}
              <span className="sr-only"> {day.count}</span>
            </span>
          </span>
        ))}
      </span>
    </button>
  );
}
