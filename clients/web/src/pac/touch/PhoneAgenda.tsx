import { DESKTOP, type DesktopAgenda } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  CalendarDaysIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronUpIcon,
  ListIcon,
  ClockIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useDesktopMinute, useDesktopWidget } from "../desktop/useDesktopWidget";
import { AGENDA_REFRESH_MS } from "../desktop/WidgetWeather";
import { pacPagePath } from "../pages.logic";
import type { PhoneHomeProps } from "./PhoneWidgets";
import "./phoneAgenda.css";

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();
const shift = (day: Date, by: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + by);
const monday = (date: Date) => shift(date, -((date.getDay() + 6) % 7));

/** A computer without the optional calendar app still has a clock and scheduled
 * tasks. Show only the actual next runs, never infer future recurrences. */
export function PhoneAgenda({
  home,
  close,
}: {
  readonly home: PhoneHomeProps;
  readonly close: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const router = useRouter();
  const now = useDesktopMinute();
  const [view, setView] = useState<"month" | "day" | "upcoming">("month");
  const [selected, setSelected] = useState(now);
  const online = home.readout.tone === "online" && !!home.api;
  const agenda = useDesktopWidget<DesktopAgenda>(
    online ? home.api : null,
    DESKTOP.agenda,
    AGENDA_REFRESH_MS,
  );
  const tasks = useEnvironmentQuery(
    online
      ? serverEnvironment.scheduledTasksLive({ environmentId: home.environmentId, input: {} })
      : null,
    useMessages(),
  );
  const calendar = (agenda.value?.items ?? []).map((item) => ({
    id: item.id,
    title: item.title,
    allDay: item.allDay,
    time: new Date(item.allDay ? item.startsAt + "T00:00:00" : item.startsAt),
    taskId: null,
  }));
  const runs = (tasks.data?.tasks ?? []).flatMap((task) =>
    task.enabled && task.nextRunAt
      ? [
          {
            id: "task:" + task.id,
            title: task.title,
            time: new Date(task.nextRunAt),
            allDay: false,
            taskId: task.id,
          },
        ]
      : [],
  );
  const entries = [...calendar, ...runs]
    .filter((row) => Number.isFinite(row.time.getTime()))
    .sort((a, b) => a.time.getTime() - b.time.getTime());
  const daily = view === "day";
  const upcoming = view === "upcoming";
  const year = selected.getFullYear();
  const month = selected.getMonth();
  const start = monday(daily ? selected : new Date(year, month, 1));
  const end = new Date(year, month + 1, 0);
  const days = Array.from(
    {
      length: daily
        ? 7
        : Math.ceil((Math.round((end.getTime() - start.getTime()) / 86400000) + 1) / 7) * 7,
    },
    (_, i) => shift(start, i),
  );
  const visible = entries.filter((entry) => upcoming || sameDay(entry.time, selected));
  const advance = (by: number) =>
    setSelected(
      daily
        ? shift(selected, 7)
        : new Date(
            year,
            month + by,
            Math.min(selected.getDate(), new Date(year, month + by + 1, 0).getDate()),
          ),
    );
  const openSchedules = (taskId?: string) => {
    close();
    void router.navigate({
      to: pacPagePath("settings", taskId ? "scheduled-tasks/" + taskId : "scheduled-tasks"),
    });
  };
  const views = [
    ["month", gt`Month`, CalendarDaysIcon],
    ["day", gt({ context: "single-day calendar tab" })`Day`, ClockIcon],
    ["upcoming", gt`Upcoming`, ListIcon],
  ] as const;
  const label = (day: Date) =>
    day.toLocaleDateString(locale, { month: "long", day: "numeric", weekday: "long" });
  return (
    <div data-phone-agenda="">
      <header>
        <button type="button" data-pac-phone-circle="" onClick={close} aria-label={gt`Back`}>
          <ChevronLeftIcon size={22} />
        </button>
        <strong>
          {upcoming ? gt`Calendar` : selected.toLocaleDateString(locale, { year: "numeric" })}
        </strong>
        <button
          type="button"
          data-pac-phone-capsule=""
          className="h-11 px-4 font-medium"
          onClick={() => {
            setSelected(now);
            if (upcoming) setView("month");
          }}
        >{gt`Today`}</button>
      </header>
      <div data-phone-agenda-content="">
        {!upcoming && (
          <>
            <div className="flex items-center gap-1">
              <h1 className="mr-auto text-pac-mobile-heading font-bold">
                {selected.toLocaleDateString(locale, { month: "long" })}
              </h1>
              <button
                type="button"
                aria-label={daily ? gt`Previous week` : gt`Previous month`}
                onClick={() => advance(-1)}
              >
                <ChevronUpIcon />
              </button>
              <button
                type="button"
                aria-label={daily ? gt`Next week` : gt`Next month`}
                onClick={() => advance(1)}
              >
                <ChevronDownIcon />
              </button>
            </div>
            <div data-phone-month="">
              {days.slice(0, 7).map((day) => (
                <span key={day.getDay()}>
                  {day.toLocaleDateString(locale, { weekday: "narrow" })}
                </span>
              ))}
              {days.map((day) => (
                <button
                  key={day.getTime()}
                  type="button"
                  aria-label={label(day)}
                  aria-pressed={sameDay(day, selected)}
                  data-muted={day.getMonth() !== month || undefined}
                  onClick={() => setSelected(day)}
                >
                  <span>{day.getDate()}</span>
                  {entries.some((entry) => sameDay(entry.time, day)) && <i />}
                </button>
              ))}
            </div>
          </>
        )}
        <h2 className="mt-5 mb-4 text-xl font-semibold">
          {upcoming ? gt`Upcoming` : label(selected)}
        </h2>
        {visible.map((entry) => {
          const row = (
            <>
              <strong className="truncate">{entry.title}</strong>
              <time className="shrink-0 text-sm">
                {upcoming &&
                  entry.time.toLocaleDateString(locale, { month: "short", day: "numeric" }) + " "}
                {entry.allDay
                  ? gt`All day`
                  : entry.time.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
              </time>
            </>
          );
          return entry.taskId ? (
            <button
              type="button"
              data-phone-agenda-row=""
              key={entry.id}
              onClick={() => openSchedules(entry.taskId ?? undefined)}
            >
              {row}
            </button>
          ) : (
            <div data-phone-agenda-row="" key={entry.id}>
              {row}
            </div>
          );
        })}
        {!visible.length && (
          <p className="py-6 text-center text-base text-(--pac-touch-quiet)" role="status">
            {!online
              ? gt`Offline`
              : !tasks.data && !tasks.error
                ? gt`Loading…`
                : tasks.error
                  ? gt`Could not load scheduled tasks`
                  : gt`No upcoming events`}
          </p>
        )}
        <button
          type="button"
          className="min-h-11 text-base text-(--pac-touch-blue)"
          onClick={() => openSchedules()}
        >{gt`Scheduled tasks`}</button>
      </div>
      <nav aria-label={gt`Calendar`} data-pac-phone-capsule="">
        {views.map(([id, name, Icon]) => (
          <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>
            <Icon size={22} />
            {name}
          </button>
        ))}
      </nav>
    </div>
  );
}
