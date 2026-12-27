import { DESKTOP, type DesktopAgenda } from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import {
  Layers3Icon,
  MinusIcon,
  PencilLineIcon,
  PlusIcon,
  Repeat2Icon,
  SearchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { useDesktopConversations } from "../desktop/DesktopActivityWidgets";
import { useDesktopMinute, useDesktopWidget } from "../desktop/useDesktopWidget";
import { AGENDA_REFRESH_MS } from "../desktop/WidgetWeather";
import { agendaRows } from "../desktop/widgets.logic";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PhoneAccount } from "./PhoneAccount";
import type { PhoneApps } from "./PhoneApps";
import { CloudToolsWidget, RemoteDevicesWidget } from "./PhoneRemoteWidgets";
import {
  useWidgetTitles,
  RecentWidget,
  Widget,
  WorkWidget,
  type PhoneHomeProps,
  type PhoneWidget,
} from "./PhoneWidgets";
import { TodayGrid, type TodayItem } from "./PhoneTodayGrid";
import { TodayNetwork, TodayProcesses, TodayQuota } from "./PhoneTodayMeters";
import { TodayTasks, TodayWeek } from "./PhoneTodayTasks";
import {
  defaultWidgets,
  extraWidgets,
  todayCards,
  type PhoneHomeLayout,
  type TodayCard,
} from "./phoneHomeLayout";
import "./phoneToday.css";
import "./phoneTodayStatus.css";

type Mode = "live" | "editing" | "stack";

function Removable({
  title,
  remove,
  editing,
  children,
}: {
  title: string;
  remove: (() => void) | undefined;
  editing: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div data-today-tile="">
      <div inert={editing}>{children}</div>
      {editing && remove && (
        <button
          type="button"
          data-today-minus=""
          aria-label={gt`Remove ${{ name: title }}`}
          onClick={remove}
        >
          <MinusIcon size={18} />
        </button>
      )}
    </div>
  );
}

function AgendaCard({ home, open }: { home: PhoneHomeProps; open: () => void }) {
  const gt = useGT();
  const now = useDesktopMinute();
  const agenda = useDesktopWidget<DesktopAgenda>(home.api, DESKTOP.agenda, AGENDA_REFRESH_MS);
  const rows = agenda.value ? agendaRows(agenda.value.items, now) : [];
  return (
    <button type="button" data-today-agenda="" onClick={open}>
      <span className="flex items-center justify-between text-lg font-semibold">
        {gt`Upcoming`}
        <span className="rounded-lg bg-background px-2.5 py-1 text-base font-medium">
          {now.getDate()}
        </span>
      </span>
      {rows.map((row) => (
        <span key={row.id} data-phone-event="">
          <strong>{row.title}</strong>
          <span>{row.time ?? gt`All day`}</span>
        </span>
      ))}
      {rows.length === 0 && (
        <span className="text-sm opacity-70">
          {agenda.error
            ? gt`Calendar unavailable`
            : !agenda.value && home.api
              ? gt`Loading…`
              : gt`No upcoming events`}
        </span>
      )}
    </button>
  );
}

function useStackCard(home: PhoneHomeProps, cards: readonly TodayCard[], rotate: boolean) {
  const [choice, setChoice] = useState<TodayCard | null>(null);
  const { work } = useDesktopConversations(home.environmentId);
  const now = useDesktopMinute();
  const agenda = useDesktopWidget<DesktopAgenda>(home.api, DESKTOP.agenda, AGENDA_REFRESH_MS);
  const upcoming = agenda.value?.items.some((item) => {
    if (item.allDay) return false;
    const until = Date.parse(item.startsAt) - now.getTime();
    return until >= 0 && until <= 60 * 60 * 1000;
  });
  // A manual choice lasts until Today closes. Never rotate away from a pending decision.
  const priority = work.length ? "work" : upcoming ? "calendar" : null;
  const active =
    choice && cards.includes(choice)
      ? choice
      : rotate && priority && cards.includes(priority)
        ? priority
        : (cards[0] ?? "work");
  return { active, setChoice };
}

export function Today({
  home,
  apps,
  visible,
  search,
  open,
  layout,
  save,
}: {
  home: PhoneHomeProps;
  apps: PhoneApps;
  visible: boolean;
  search: () => void;
  open: (kind: PhoneWidget) => void;
  layout: PhoneHomeLayout;
  save: (change: Partial<PhoneHomeLayout>) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const now = useDesktopMinute();
  const [mode, setMode] = useState<Mode>("live");
  const [detail, setDetail] = useState<"quota" | "processes" | null>(null);
  const editing = mode !== "live";
  const stackEditor = mode === "stack";
  const done = () => setMode(stackEditor ? "editing" : "live");
  usePhonePageBack(editing && home.active ? done : null);
  const cards = layout.todayStack;
  const hidden = layout.todayHidden;
  const titles = {
    work: gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`,
    calendar: gt`Upcoming`,
    files: gt`Recents`,
  };
  const { active, setChoice } = useStackCard(
    home,
    cards,
    layout.todayRotate && !hidden.includes("work"),
  );
  const names = useWidgetTitles();
  const widgets = {
    ...names,
    work: gt`Smart Stack`,
    files: titles.files,
    devices: gt({ context: "PAC Today widget for controlling linked computers" })`Remote control`,
    cloud: gt`Cloud computer`,
    activity: gt`Task overview`,
    quota: gt`AI quota`,
    processes: gt`CPU & processes`,
    week: gt({ context: "Phone task overview" })`Last 7 days`,
    network: gt`Network management`,
  };
  const changeStack = (kind: TodayCard, add: boolean) => {
    const next = todayCards.filter((id) => (id === kind ? add : cards.includes(id)));
    if (next.length) save({ todayStack: next });
  };
  const remove = (id: string) => () => save({ todayHidden: [...hidden, id] });
  const renderCard = (card: TodayCard) => {
    if (card === "calendar") return <AgendaCard home={home} open={() => open("calendar")} />;
    if (card === "files") return <RecentWidget home={home} />;
    return <WorkWidget home={home} today={!editing} />;
  };
  const add = stackEditor
    ? todayCards
        .filter((id) => !cards.includes(id))
        .map((id) => ({ id, title: titles[id], show: () => changeStack(id, true) }))
    : [
        ...defaultWidgets
          .filter((id) => hidden.includes(id))
          .map((id) => ({
            id,
            title: widgets[id],
            show: () => save({ todayHidden: hidden.filter((kind) => kind !== id) }),
          })),
        ...extraWidgets
          .filter((id) => !layout.todayExtras.includes(id))
          .map((id) => ({
            id,
            title: widgets[id],
            show: () => save({ todayExtras: [...layout.todayExtras, id] }),
          })),
      ];
  const addButton = add.length ? (
    <Menu>
      <MenuTrigger data-pac-phone-capsule="">
        <PlusIcon size={19} />
        {gt`Add`}
      </MenuTrigger>
      <MenuPopup align="start">
        {add.map((item) => (
          <MenuItem key={item.id} onClick={item.show}>
            {item.title}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  ) : (
    <span />
  );
  const shown = editing || hidden.includes("work") ? null : active;
  const work = {
    home,
    visible,
    now: now.getTime(),
    open: () => apps.byId.get("pac.tasks")?.launch(),
  };
  const meter = (id: "quota" | "processes") => ({
    home,
    visible,
    title: widgets[id],
    expanded: detail === id && !editing,
    toggle: () => setDetail(detail === id ? null : id),
  });
  const items: TodayItem[] = [];
  for (const id of layout.todayOrder) {
    const extra = extraWidgets.find((value) => value === id);
    if (extra ? !layout.todayExtras.includes(extra) : hidden.includes(id)) continue;
    const addItem = (content: ReactNode, compact = false) =>
      items.push({
        id,
        content,
        compact,
        title: widgets[id],
        remove: extra
          ? () => save({ todayExtras: layout.todayExtras.filter((value) => value !== id) })
          : remove(id),
      });
    switch (id) {
      case "activity":
        addItem(<TodayTasks {...work} editing={editing} />);
        break;
      case "quota":
      case "processes": {
        const props = meter(id);
        addItem(
          id === "quota" ? <TodayQuota {...props} now={work.now} /> : <TodayProcesses {...props} />,
          !props.expanded,
        );
        break;
      }
      case "week":
        addItem(<TodayWeek {...work} />, true);
        break;
      case "network":
        addItem(<TodayNetwork home={home} title={widgets[id]} />, true);
        break;
      case "devices":
        addItem(
          <RemoteDevicesWidget
            key={home.environmentId}
            home={home}
            visible={visible}
            title={widgets.devices}
            openDevices={() => open("computer")}
          />,
        );
        break;
      case "cloud":
        addItem(<CloudToolsWidget home={home} apps={apps} visible={visible} />);
        break;
      case "work":
        addItem(
          editing ? (
            renderCard(cards[0] ?? "work")
          ) : (
            <div data-today-stack="">
              {renderCard(active)}
              {cards.length > 1 && (
                <div role="group" aria-label={gt`Smart Stack`}>
                  {cards.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={kind === active}
                      aria-label={titles[kind]}
                      onClick={() => setChoice(kind)}
                    >
                      <span />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ),
        );
        break;
      case "files":
        addItem(
          shown === "files" ? (
            <WorkWidget home={home} today={!editing} />
          ) : (
            <RecentWidget home={home} />
          ),
        );
        break;
      default: {
        if (id === "calendar" && shown === "calendar" && layout.todayExtras.includes("computer"))
          break;
        const kind = id === "calendar" && shown === "calendar" ? "computer" : id;
        addItem(<Widget kind={kind} home={home} open={() => open(kind)} />, true);
      }
    }
  }
  return (
    <div data-phone-today="" data-today-mode={mode}>
      {editing ? (
        <header data-today-edit="">
          {addButton}
          {stackEditor && <h2 className="text-lg font-semibold">{gt`Edit Stack`}</h2>}
          <button type="button" data-pac-phone-capsule="" onClick={done}>{gt`Done`}</button>
        </header>
      ) : (
        <header className="flex items-center justify-between">
          <div>
            <time className="text-base font-medium">
              {now.toLocaleDateString(locale, { month: "long", day: "numeric", weekday: "long" })}
            </time>
            <h1 className="mt-1 text-pac-mobile-heading font-bold tracking-tight">{gt`Today`}</h1>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              data-today-customize=""
              aria-label={gt`Edit widgets`}
              onClick={() => setMode("editing")}
            >
              <PencilLineIcon size={20} />
            </button>
            <PhoneAccount />
          </div>
        </header>
      )}
      {stackEditor ? (
        <>
          {cards.map((kind) => (
            <Removable
              key={kind}
              title={titles[kind]}
              editing
              remove={cards.length > 1 ? () => changeStack(kind, false) : undefined}
            >
              {renderCard(kind)}
            </Removable>
          ))}
          <label data-today-rotate="">
            <Repeat2Icon size={22} className="text-(--pac-touch-blue)" />
            <span className="flex-1">{gt`Smart Rotate`}</span>
            <Switch
              aria-label={gt`Smart Rotate`}
              checked={layout.todayRotate}
              onCheckedChange={(todayRotate) => save({ todayRotate })}
            />
          </label>
        </>
      ) : (
        <>
          <TodayGrid
            items={items}
            editing={editing}
            order={layout.todayOrder}
            onMove={(todayOrder) => save({ todayOrder })}
          />
          {editing ? (
            !hidden.includes("work") && (
              <button
                type="button"
                data-pac-phone-capsule=""
                data-today-layers=""
                onClick={() => setMode("stack")}
              >
                <Layers3Icon size={19} /> {gt`Edit Stack`}
              </button>
            )
          ) : (
            <>
              <button
                data-pac-phone-capsule=""
                className="mx-auto min-h-11 px-6 text-base font-semibold"
                type="button"
                onClick={() => setMode("editing")}
              >{gt`Edit`}</button>
              <button
                type="button"
                data-pac-phone-capsule=""
                className="mt-auto flex min-h-12 items-center gap-2 px-5 text-left text-base"
                onClick={search}
              >
                <SearchIcon size={21} />
                <span className="truncate">{gt`Search apps, files, and chats`}</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
