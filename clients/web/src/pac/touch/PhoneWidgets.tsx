import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DESKTOP,
  FILES,
  type DesktopAgenda,
  type DesktopWeather,
  type FileListResponse,
  type PacSystemInfo,
} from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  CpuIcon,
  HardDriveIcon,
  MemoryStickIcon,
  MonitorIcon,
  MoonIcon,
  SunriseIcon,
} from "lucide-react";
import { useProjects, useServerConfigs } from "~/state/entities";
import { navigateToThread } from "./phoneThreadVisit";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { useDesktopConversations } from "../desktop/DesktopActivityWidgets";
import { DesktopGlyph } from "../desktop/glyphs";
import { clockParts, systemMeters } from "../desktop/desktop.logic";
import { useApiGet } from "../desktop/useApiGet";
import { useDesktopMinute, useDesktopWidget } from "../desktop/useDesktopWidget";
import { agendaRows, weatherKind } from "../desktop/widgets.logic";
import {
  WEATHER_REFRESH_MS,
  AGENDA_REFRESH_MS,
  useWeatherWord,
  WeatherGlyph,
} from "../desktop/WidgetWeather";
import { FileFormatIcon } from "../files/FileFormatIcon";
import { fileKind } from "../files/files.logic";
import type { NavigationCounts } from "../shell/PacNavigationBadges";
import { pacPagePath } from "../pages.logic";
import { MeterRing } from "../MeterRing";
import { PhoneTodayApproval } from "./PhoneTodayApproval";
import { TouchIcon } from "./TouchIcon";
import type { TouchBot } from "./botActivity";
import type { TouchHomeProps } from "./TouchHome";
import { useTouchNavigation } from "./navigation";

export interface PhoneHomeProps extends TouchHomeProps {
  readonly system: PacSystemInfo | null | undefined;
  readonly bots: readonly TouchBot[] | undefined;
  readonly counts: NavigationCounts;
}

export const widgets = ["clock", "computer", "bots", "calendar"] as const;
export type PhoneWidget = (typeof widgets)[number];

export function useWidgetTitles() {
  const gt = useGT();
  return { clock: gt`Clock`, computer: gt`Work computer`, bots: gt`BOTS`, calendar: gt`Calendar` };
}

export function useSystemMeters(info: PacSystemInfo | null | undefined) {
  const gt = useGT();
  const meters = info ? systemMeters(info) : [];
  return [
    { key: "cpu", label: "CPU", icon: CpuIcon },
    { key: "memory", label: gt`Memory`, icon: MemoryStickIcon },
    { key: "disk", label: gt`Disk`, icon: HardDriveIcon },
  ].map((entry) => {
    const value = meters.find((row) => row.key === entry.key)?.percent;
    return { ...entry, value, display: value === undefined ? "–" : value + "%" };
  });
}

export function PhoneRings({ info }: { info: PhoneHomeProps["system"] }) {
  const meters = useSystemMeters(info);
  return (
    <span data-phone-rings="">
      {meters.map(({ key, label, value, display }) => (
        <span key={key} data-phone-meter={key}>
          <span>
            <MeterRing kind={key} value={value} />
            <strong>{display}</strong>
          </span>
          <span>{label}</span>
        </span>
      ))}
    </span>
  );
}

function ComputerWidget({ home }: { home: PhoneHomeProps }) {
  const meters = useSystemMeters(home.system);
  return (
    <>
      <span className="flex w-full items-center gap-2">
        <MonitorIcon size={18} strokeWidth={1.8} className="shrink-0" />
        <strong className="min-w-0 flex-1 truncate font-semibold">{home.name}</strong>
        <i aria-hidden data-connection={home.readout.tone} />
      </span>
      {meters.map(({ key, icon: Icon, label, value, display }) => (
        <span key={key} data-phone-meter={key}>
          <span>
            <Icon aria-hidden size={15} strokeWidth={1.8} />
            <span className="mr-auto truncate">{label}</span>
            <span className="font-medium tabular-nums">{display}</span>
          </span>
          <span>
            <span style={{ width: (value ?? 0) + "%" }} />
          </span>
        </span>
      ))}
    </>
  );
}

function ClockWidget({ home }: { home: PhoneHomeProps }) {
  const locale = useLocale();
  const now = useDesktopMinute();
  const parts = clockParts(now, locale);
  const reading = useDesktopWidget<DesktopWeather>(home.api, DESKTOP.weather, WEATHER_REFRESH_MS);
  const weather = reading.value;
  const word = useWeatherWord();
  const dark = home.tone === "dark";
  const date = now.toLocaleDateString(locale, { month: "short", day: "numeric" });
  return (
    <>
      <span className="w-full truncate">
        {parts.weekday} · {date}
      </span>
      <time data-phone-time="" dateTime={parts.date + "T" + parts.time}>
        {parts.time.replace(/^0/, "")}
      </time>
      <span className="flex w-full items-center gap-2">
        {weather ? (
          <>
            {dark && weatherKind(weather.weatherCode) === "clear" ? (
              <MoonIcon size={19} />
            ) : (
              <WeatherGlyph kind={weatherKind(weather.weatherCode)} />
            )}
            {weather.city && <span className="truncate">{weather.city} ·</span>}
            <span className="shrink-0">
              {word(weatherKind(weather.weatherCode))} {weather.temperatureC}°
            </span>
          </>
        ) : (
          <>
            {dark ? <MoonIcon size={19} /> : <SunriseIcon size={19} />}
            <span className="truncate">
              {
                new Intl.DateTimeFormat(locale, { timeZoneName: "short" })
                  .formatToParts(now)
                  .find((part) => part.type === "timeZoneName")?.value
              }
            </span>
          </>
        )}
      </span>
    </>
  );
}

function CalendarWidget({ home }: { home: PhoneHomeProps }) {
  const gt = useGT();
  const now = useDesktopMinute();
  const locale = useLocale();
  const agenda = useDesktopWidget<DesktopAgenda>(home.api, DESKTOP.agenda, AGENDA_REFRESH_MS);
  const rows = agenda.value ? agendaRows(agenda.value.items, now) : [];
  return (
    <>
      <span className="text-sm font-semibold text-(--calendar-accent)">
        {now.toLocaleDateString(locale, { weekday: "long" })}
      </span>
      <span className="text-4xl/none font-light">{now.getDate()}</span>
      {rows.length ? (
        rows.map((row) => (
          <span key={row.id} data-phone-event="">
            <strong>{row.title}</strong>
            <span>{row.time ?? gt`All day`}</span>
          </span>
        ))
      ) : (
        <span className="mt-3 line-clamp-2 text-pac-sm opacity-70">
          {agenda.error
            ? gt`Calendar unavailable`
            : !agenda.value && home.api
              ? gt`Loading…`
              : gt`No upcoming events`}
        </span>
      )}
    </>
  );
}

function BotsWidget({ home }: { home: PhoneHomeProps }) {
  const gt = useGT();
  const list = home.bots ?? [];
  const active = list.filter((bot) => bot.running || bot.needsYou);
  const count = home.counts.bots || active.length;
  return (
    <>
      <span className="flex items-center gap-2 font-semibold">
        <TouchIcon name="assistants" size={25} />
        BOTS
      </span>
      <span className="grid aspect-square h-[34%] place-items-center rounded-full border-4 border-(--bots-accent) text-sm font-semibold">
        {count || list.length}
      </span>
      <span className="w-full">
        <strong className="block truncate text-base">
          {active[0]?.name ?? list[0]?.name ?? gt`BOTS`}
        </strong>
        <span className="block truncate text-pac-sm opacity-80">
          {active[0]?.needsYou
            ? gt({ context: "bot status" })`Needs you`
            : active[0]
              ? gt`Running`
              : home.counts.bots
                ? gt`Unread`
                : gt`View conversations`}
        </span>
      </span>
    </>
  );
}

export function Widget({
  kind,
  home,
  open,
}: {
  kind: PhoneWidget;
  home: PhoneHomeProps;
  open: () => void;
}) {
  return (
    <button type="button" data-phone-widget={kind} onClick={open}>
      {kind === "clock" ? (
        <ClockWidget home={home} />
      ) : kind === "computer" ? (
        <ComputerWidget home={home} />
      ) : kind === "calendar" ? (
        <CalendarWidget home={home} />
      ) : (
        <BotsWidget home={home} />
      )}
    </button>
  );
}

export function WorkWidget({ home, today = false }: { home: PhoneHomeProps; today?: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const { work, latest } = useDesktopConversations(home.environmentId);
  const pending = work.find((item) => item.status === "decision" || item.status === "plan");
  const active = pending ?? work[0];
  const thread = active?.thread ?? latest;
  const configs = useServerConfigs();
  const project = useProjects().find(
    (item) => item.environmentId === home.environmentId && item.id === thread?.projectId,
  );
  const workspace =
    project && !isScratchProject(project, configs.get(home.environmentId)?.scratchWorkspaceRoot);
  const open = () => {
    if (thread) void navigateToThread(router, scopeThreadRef(home.environmentId, thread.id));
    else void router.navigate({ to: pacPagePath("desktop", "work") });
  };
  const finished =
    today && !active && thread?.latestRun?.status === "completed" && thread.latestRun.completedAt;
  const action = (
    <button
      type="button"
      className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-(--pac-touch-blue) text-pac-md font-medium text-white"
      onClick={open}
    >
      {pending
        ? pending.status === "plan"
          ? gt`Review plan`
          : gt`View request`
        : thread
          ? gt`Open conversation`
          : gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`}
      <ArrowUpRightIcon size={16} />
    </button>
  );
  return (
    <section
      data-phone-work-widget=""
      data-today-finished={finished ? "" : undefined}
      data-pending={!!pending || undefined}
    >
      <button
        className="flex w-full flex-1 flex-col items-stretch gap-3 text-left"
        type="button"
        onClick={open}
      >
        <span className="flex items-center gap-3 text-pac-md font-semibold">
          <TouchIcon name={thread && !workspace ? "chats" : "work"} size={25} />
          <span className="min-w-0 flex-1 truncate">
            {workspace
              ? project.title
              : thread
                ? gt({ context: "PAC phone tab: conversations" })`Chats`
                : gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`}
          </span>
          <span className="max-w-[42%] truncate text-sm text-(--pac-touch-blue)">
            {pending
              ? gt({ context: "bot status" })`Needs you`
              : active
                ? gt`Running`
                : finished
                  ? gt`Completed`
                  : thread
                    ? gt`Recent`
                    : ""}
          </span>
        </span>
        <strong className="line-clamp-2 text-lg font-semibold">
          {thread?.title || gt`No active conversations`}
        </strong>
      </button>
      {today && thread?.hasPendingApprovals && pending ? (
        <PhoneTodayApproval thread={scopeThreadRef(home.environmentId, thread.id)}>
          {action}
        </PhoneTodayApproval>
      ) : today && !pending && (active || finished) ? (
        <progress
          aria-label={active ? gt`Running` : gt`Completed`}
          max={1}
          value={active ? undefined : 1}
        />
      ) : (
        action
      )}
    </section>
  );
}

export function RecentWidget({ home }: { home: PhoneHomeProps }) {
  const gt = useGT();
  const nav = useTouchNavigation();
  const locale = useLocale();
  const listing = useApiGet<FileListResponse>(
    home.api,
    FILES.list,
    { view: "recent", limit: 3 },
    { reuseMs: PAC_NAVIGATION_REUSE_MS },
  );
  const rows = listing.data?.entries?.slice(0, 3) ?? [];
  return (
    <section data-phone-recent-widget="">
      <button
        type="button"
        className="flex h-11 w-full items-center gap-2 text-base font-semibold"
        onClick={() => nav.section("files")}
      >
        <TouchIcon name="files" size={25} />
        <span className="mr-auto truncate">{gt`Recents`}</span>
        <ChevronRightIcon size={17} />
      </button>
      <div className="grid grid-cols-3 gap-4">
        {rows.map((entry) => {
          const ext = entry.name.split(".").at(-1)?.toLowerCase();
          const id = ["doc", "docx", "md", "txt"].includes(ext ?? "")
            ? "pac.docs"
            : ["xls", "xlsx", "csv"].includes(ext ?? "")
              ? "pac.sheets"
              : ["ppt", "pptx"].includes(ext ?? "")
                ? "pac.slides"
                : null;
          const date = new Date(entry.mtime);
          return (
            <button
              type="button"
              key={entry.path}
              className="flex min-w-0 flex-col items-start gap-1.5 text-start"
              onClick={() => home.onOpenFile(entry.path, entry.name)}
            >
              {id || fileKind(entry) === "folder" ? (
                <DesktopGlyph kind="app" appId={id ?? "pac.files"} size={44} />
              ) : (
                <FileFormatIcon entry={entry} size={44} />
              )}
              <span className="block w-full truncate text-pac-md font-semibold">{entry.name}</span>
              <span className="text-pac-sm text-(--pac-touch-quiet)">
                {Number.isFinite(date.getTime())
                  ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
                  : ""}
              </span>
            </button>
          );
        })}
      </div>
      {!rows.length && (
        <button
          type="button"
          onClick={listing.error ? listing.reload : () => nav.section("files")}
          className="min-h-12 text-sm text-(--pac-touch-quiet)"
        >
          {listing.error
            ? gt`Try again`
            : !home.api
              ? gt`Offline`
              : listing.data
                ? gt`No recent files`
                : gt`Loading…`}
        </button>
      )}
    </section>
  );
}
