import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DESKTOP, type DesktopAgenda } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale, useMessages } from "gt-react";
import { ChevronLeftIcon, EllipsisIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { navigateToThread } from "./phoneThreadVisit";
import { useDesktopConversations } from "../desktop/DesktopActivityWidgets";
import { AGENDA_REFRESH_MS } from "../desktop/WidgetWeather";
import { useDesktopMinute, useDesktopWidget } from "../desktop/useDesktopWidget";
import { agendaRows } from "../desktop/widgets.logic";
import { pacPagePath } from "../pages.logic";
import { PAC_THREAD_STATUS_LABELS } from "../shell/PacThreadRow";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import { pacThreadActivityMs, resolvePacThreadStatus } from "../shell/workspaceSidebar.logic";
import type { PhoneApps, PhoneApp } from "./PhoneApps";
import type { PhoneHomeProps } from "./PhoneWidgets";

type Filter = "all" | "pending" | "done";

interface Notice {
  key: string;
  source: string;
  label: string;
  detail: string;
  time: string;
  state: Exclude<Filter, "all"> | null;
  open: () => void;
}

/** The same visible activities as Today and the Dock, scoped to the active computer.
 * Opening the list never acknowledges approvals or marks another thread as seen. */
export function PhoneNotifications({
  home,
  apps,
  close,
  run,
}: {
  home: PhoneHomeProps;
  apps: PhoneApps;
  close: () => void;
  run: (app: PhoneApp) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const locale = useLocale();
  const now = useDesktopMinute();
  const { visible } = useDesktopConversations(home.environmentId);
  const agenda = useDesktopWidget<DesktopAgenda>(home.api, DESKTOP.agenda, AGENDA_REFRESH_MS);
  const [filter, setFilter] = useState<Filter>("all");
  const filters = [
    ["all", gt`All`],
    ["pending", gt({ context: "notification needing a decision" })`Pending`],
    ["done", gt`Completed`],
  ] as const;
  const notices: Notice[] = [];
  const launch = (id: string) => {
    const app = apps.byId.get(id);
    if (app) run(app);
  };
  for (const thread of visible) {
    const status = resolvePacThreadStatus(thread);
    if (status === "idle") continue;
    const running = status === "running" || status === "background";
    const label = messages(PAC_THREAD_STATUS_LABELS[status]);
    notices.push({
      key: "thread-" + thread.id,
      source: "work",
      label: apps.byId.get("work")!.title,
      detail: thread.title ? label + " · " + thread.title : label,
      state: status === "done" ? "done" : running ? null : "pending",
      time: pacRelativeTimeLabel(
        pacThreadActivityMs(thread),
        now.getTime(),
        messages,
        locale,
        "relative",
      ),
      open: () => {
        close();
        void navigateToThread(router, scopeThreadRef(home.environmentId, thread.id));
      },
    });
  }
  for (const bot of home.bots ?? []) {
    if (!bot.unread && !bot.needsYou && !bot.running) continue;
    notices.push({
      key: "bot-" + bot.botId,
      source: "assistants",
      label: bot.name,
      detail: bot.needsYou
        ? gt({ context: "bot status" })`Needs you`
        : bot.unread
          ? gt`Unread`
          : gt`Running`,
      time: "",
      state: bot.needsYou || bot.unread ? "pending" : null,
      open: () => {
        close();
        void router.navigate({ to: pacPagePath("bots", bot.path ?? bot.botId) });
      },
    });
  }
  for (const row of agendaRows(agenda.value?.items ?? [], now, 8)) {
    if (row.dayOffset !== 0) continue;
    notices.push({
      key: "calendar-" + row.id,
      source: "pac.calendar",
      label: gt`Calendar`,
      detail: row.title,
      time: row.time ?? gt`All day`,
      state: null,
      open: () => launch("pac.calendar"),
    });
  }
  const rows = notices.filter((row) => filter === "all" || row.state === filter);
  return (
    <div data-phone-notifications="">
      <header className="flex items-center justify-between">
        <button type="button" aria-label={gt`Back`} onClick={close} data-pac-phone-circle="">
          <ChevronLeftIcon size={22} />
        </button>
        <Menu>
          <MenuTrigger data-pac-phone-circle="" aria-label={gt`More`}>
            <EllipsisIcon size={22} />
          </MenuTrigger>
          <MenuPopup align="end">
            {["work", "assistants", "pac.tasks"].map((id) => (
              <MenuItem key={id} onClick={() => launch(id)}>
                {apps.byId.get(id)?.title}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </header>
      <h1 className="text-pac-mobile-heading font-bold">{gt`Notifications`}</h1>
      <div role="group" aria-label={gt`Filter`}>
        {filters.map(([key, title]) => (
          <button
            type="button"
            key={key}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {title}
          </button>
        ))}
      </div>
      <div data-phone-notice-list="">
        {rows.map((row) => (
          <button key={row.key} type="button" onClick={row.open}>
            {apps.byId.get(row.source)?.icon(48)}
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <strong className="flex-1 truncate text-base">{row.label}</strong>
                <span className="shrink-0 text-sm text-(--pac-touch-quiet)">{row.time}</span>
              </span>
              <span className="mt-1 block truncate text-base">{row.detail}</span>
            </span>
          </button>
        ))}
        {!rows.length && (
          <p
            className="m-auto text-base text-(--pac-touch-quiet)"
            role="status"
          >{gt`No notifications`}</p>
        )}
      </div>
      <button
        type="button"
        data-pac-phone-capsule=""
        className="flex min-h-12 items-center justify-center gap-2 text-base font-semibold text-(--pac-touch-blue)"
        onClick={() => {
          close();
          void router.navigate({ to: pacPagePath("settings", "notifications") });
        }}
      >
        <SettingsIcon size={18} />
        {gt`Notification settings`}
      </button>
    </div>
  );
}
