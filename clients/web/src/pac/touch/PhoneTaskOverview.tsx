import { useGT, useLocale, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { PacApi } from "../api";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import { usePacApi, usePacComputer } from "../usePacApi";
import { type PhoneBot } from "./botActivity";
import { useTouchNavigation } from "./navigation";
import { TASK_GROUPS, type TaskGroup } from "./taskGroups";
import { TouchIcon } from "./TouchIcon";
import type { WorkPanel } from "./PhoneWorkActivity";
import "./phoneTaskOverview.css";

import {
  useMarkAllTasksRead,
  usePhoneBotActivity,
  usePhoneTaskFeed,
  type TaskSource,
  type TaskRow,
} from "./usePhoneTaskFeed";

function ResultRing({
  label,
  value,
  total,
  review,
}: {
  label: string;
  value: number | null;
  total: number;
  review: boolean;
}) {
  return (
    <div data-task-result={review ? "review" : "completed"}>
      <svg viewBox="0 0 100 100" fill="none" strokeWidth={10} aria-hidden>
        <circle cx={50} cy={50} r={43} stroke="var(--task-track)" />
        {!!value && total > 0 && (
          <circle
            cx={50}
            cy={50}
            r={43}
            transform="rotate(-90 50 50)"
            pathLength={270}
            stroke={review ? "#147aff" : "#139763"}
            strokeLinecap="round"
            strokeDasharray={(270 * value) / total + " 271"}
          />
        )}
      </svg>
      <span className="min-w-0">
        <strong className="block truncate tabular-nums">{value ?? "–"}</strong>
        <span className="mt-1.25 block truncate text-sm text-(--pac-touch-quiet)">{label}</span>
      </span>
    </div>
  );
}

function TaskSection({ group, rows, now }: { group: TaskGroup; rows: TaskRow[]; now: number }) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  if (!rows.length) return null;
  const title =
    group === "attention"
      ? gt`Needs your attention`
      : group === "running"
        ? gt({ context: "Phone task overview" })`In progress`
        : gt({ context: "Phone task results" })`Awaiting review`;
  const action =
    group === "attention"
      ? gt`View`
      : group === "review"
        ? gt({ context: "Review a task result" })`Review`
        : null;
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const time = (at: number) => {
    if (!at) return null;
    return now - at >= 60_000 && new Date(at).toDateString() === new Date(now).toDateString()
      ? clock.format(at)
      : pacRelativeTimeLabel(at, now, m, locale);
  };
  return (
    <section data-task-group={group} aria-label={title}>
      <header>
        <h2 data-work-section="">{title}</h2>
      </header>
      <ul>
        {rows.map((row) => (
          <li key={row.key}>
            <button type="button" onClick={row.open}>
              <TouchIcon name={row.icon} size={30} />
              <span className="min-w-0 flex-1">
                <span data-work-body="" className="block truncate">
                  {row.title}
                </span>
                <span className="mt-0.5 block truncate text-pac-sm text-(--pac-touch-quiet)">
                  {[row.source, time(row.time)].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-base text-(--pac-touch-quiet)">
                {action}
                <ChevronRightIcon size={16} className="opacity-60" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PhoneTaskOverview({ panel }: { panel: WorkPanel }) {
  const api = usePacApi();
  const bots = usePhoneBotActivity(api);
  return <PhoneTaskList panel={panel} bots={bots} api={api} />;
}

export function PhoneTaskList({
  panel,
  bots,
  companion = false,
  api,
}: {
  panel: TaskSource;
  companion?: boolean;
  bots: readonly PhoneBot[] | null;
  api?: PacApi | null;
}) {
  const gt = useGT();
  const nav = useTouchNavigation();
  usePhonePageBack(companion ? null : nav.home);
  const currentApi = usePacApi();
  const readApi = api === undefined ? currentApi : api;
  const { computer } = usePacComputer();
  const current = computer?.environmentId;
  const scroller = useRef<HTMLDivElement>(null);
  const [unreadPinned, setUnreadPinned] = useState(false);
  const { rows, week, available, unreadCount, unreadTargets } = usePhoneTaskFeed(
    panel,
    bots,
    current,
    !companion,
  );
  const { markAllRead, marking } = useMarkAllTasksRead(unreadTargets, readApi);
  const groups: readonly TaskGroup[] =
    unreadPinned && unreadCount > 0 ? ["review", "attention", "running"] : TASK_GROUPS;
  return (
    <div data-phone-task-overview="" className="flex min-h-0 flex-1 flex-col">
      {!companion && (
        <header className="flex h-12 shrink-0 items-center px-4.5">
          <button type="button" data-pac-phone-circle="" aria-label={gt`Back`} onClick={nav.home}>
            <ChevronLeftIcon size={21} />
          </button>
        </header>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
        <h1 data-work-title="">{gt`Task overview`}</h1>
        {unreadCount > 0 && (
          <div data-task-unread="">
            <button
              type="button"
              data-task-unread-count=""
              aria-pressed={unreadPinned}
              onClick={() => {
                setUnreadPinned(!unreadPinned);
                scroller.current?.scrollTo({ top: 0 });
              }}
            >
              {gt`${{ count: unreadCount }} unread`}
            </button>
            <button type="button" data-task-read-all="" disabled={marking} onClick={markAllRead}>
              {gt`Mark all as read`}
            </button>
          </div>
        )}
        <figure>
          <figcaption data-work-secondary="" className="font-medium text-(--pac-touch-quiet)">{gt({
            context: "Phone task overview",
          })`Last 7 days`}</figcaption>
          <div className="grid grid-cols-2">
            <ResultRing
              label={gt`Completed`}
              value={available ? week.completed : null}
              total={week.total}
              review={false}
            />
            <ResultRing
              label={gt({ context: "Phone task results" })`Awaiting review`}
              value={available ? week.review : null}
              total={week.total}
              review
            />
          </div>
        </figure>
        {groups.map((group) => (
          <TaskSection
            key={group}
            group={group}
            rows={rows.filter((row) => row.group === group)}
            now={panel.nowMs}
          />
        ))}
        {!rows.length && (
          <p role="status" className="py-10 text-center text-base text-(--pac-touch-quiet)">
            {!current ? gt`Unavailable` : week.total ? gt`No pending tasks` : gt`No tasks yet`}
          </p>
        )}
      </div>
    </div>
  );
}
