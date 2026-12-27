import { SYSTEM, type PacSystemDetails } from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, CpuIcon, GaugeIcon, RadioIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { formatBytes } from "~/lib/formatBytes";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { useDesktopReading } from "../desktop/useDesktopWidget";
import { hudUsage } from "../notch/NotchPresenter.logic";
import { latencyLabel } from "../shell/accountMenu.logic";
import type { PhoneHomeProps } from "./PhoneWidgets";

type DetailProps = {
  home: Pick<PhoneHomeProps, "api" | "environmentId" | "readout" | "system" | "onSystem">;
  visible: boolean;
  title: string;
  expanded: boolean;
  toggle: () => void;
};

const percent = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

// An expanded half-width widget can move down a full row. Reveal its heading
// inside Today without scrolling the horizontal home pager.
function useExpandedCard(expanded: boolean) {
  const ref = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scroll only after the browser has laid out the newly expanded grid row.
  useLayoutEffect(() => {
    const card = ref.current;
    if (!expanded || !card) return;
    const pane = card.closest<HTMLElement>("[data-phone-page]");
    const today = card.closest<HTMLElement>("[data-phone-today]");
    if (!pane || !today) return;
    const area = pane.getBoundingClientRect();
    const bounds = card.getBoundingClientRect();
    const top = area.top + parseFloat(getComputedStyle(today).paddingTop);
    if (bounds.top >= top && bounds.bottom <= area.bottom - 46) return;
    pane.scrollTo({
      top: pane.scrollTop + bounds.top - top,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [expanded]);
  return ref;
}

export function TodayQuota({ home, title, expanded, toggle, now }: DetailProps & { now: number }) {
  const card = useExpandedCard(expanded);
  const gt = useGT();
  const locale = useLocale();
  const online = home.readout.tone === "online";
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt()
      .get(home.environmentId)
      ?.filter((p) => p.enabled) ?? [];
  const credits = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 });
  const compactCredits = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const periods = new Map([
    ["Session", gt`Session`],
    ["Weekly", gt`Weekly`],
    ["Monthly", gt`Monthly`],
    ["Overall", gt`Overall`],
  ]);
  const time = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  // As on the Island, keep distinct sign-ins separate and lead with the
  // tightest live window. Expired limits are never shown as fresh allowance.
  const accounts = providers
    .map((p) => {
      const info = hudUsage(p.usageLimits, now);
      const windows = info.windows
        .filter((window) => Number.isFinite(window.used))
        .map((window) => {
          const original = p.usageLimits?.windows.find((entry) => entry.id === window.id);
          const label =
            window.label === "Session" && original?.windowDurationMins === 300
              ? gt({ context: "PAC sidebar: the plan's 5-hour usage window" })`5-hour limit`
              : (periods.get(window.label) ?? window.label);
          return { ...window, label };
        })
        .toSorted((a, b) => b.used - a.used);
      const remaining = windows[0] ? percent(100 - windows[0].used) : undefined;
      // A provider can report both credits (sometimes a high precision decimal
      // string) and window percentages. Never use a credit total to label a % bar.
      const amount = info.balance === undefined ? NaN : Number(info.balance);
      const balance = Number.isFinite(amount) ? credits.format(amount) : info.balance;
      const left = remaining;
      const summary = Number.isFinite(amount) ? compactCredits.format(amount) : balance;
      return {
        id: p.instanceId,
        name: p.displayName || p.instanceId,
        windows,
        left,
        balance,
        display: left === undefined ? (expanded ? balance : summary) : left + "%",
      };
    })
    .toSorted((a, b) => Number(!!b.display) - Number(!!a.display));
  const shown = expanded ? accounts : accounts.slice(0, 3);
  return (
    <section ref={card} aria-label={title} data-today-meter="quota" data-expanded={expanded}>
      <button
        type="button"
        data-today-meter-toggle=""
        onClick={toggle}
        aria-label={title}
        aria-expanded={expanded}
      >
        <span data-today-meter-head="">
          <GaugeIcon size={18} aria-hidden />
          <strong>{title}</strong>
          <ChevronDownIcon size={15} aria-hidden />
        </span>
        {!online || !shown.length ? (
          <span data-meter-empty="">{online ? gt`Unavailable` : gt`Offline`}</span>
        ) : (
          <span data-provider-list="">
            {shown.map((item) => (
              <span data-provider-limit="" key={item.id}>
                <span data-meter-line="">
                  <span>{item.name}</span>
                  <b>{item.display ?? "–"}</b>
                </span>
                {item.left !== undefined && (
                  <span data-allowance="" data-low={item.left < 15}>
                    <i style={{ width: item.left + "%" }} />
                  </span>
                )}
                {expanded && item.left !== undefined && item.balance && (
                  <span data-credit-balance="">
                    <span>{gt`Credits`}</span>
                    <b>{item.balance}</b>
                  </span>
                )}
                {expanded &&
                  item.windows.map((window) => (
                    <span data-limit-window="" key={window.id}>
                      <span>
                        {window.label}
                        {window.reset && (
                          <time dateTime={window.reset}>{time.format(new Date(window.reset))}</time>
                        )}
                      </span>
                      <b>{percent(100 - window.used)}%</b>
                    </span>
                  ))}
                {expanded && !item.display && <span data-limit-window="">{gt`Unavailable`}</span>}
              </span>
            ))}
          </span>
        )}
      </button>
    </section>
  );
}

export function TodayProcesses({ home, visible, title, expanded, toggle }: DetailProps) {
  const card = useExpandedCard(expanded);
  const gt = useGT();
  const online = home.readout.tone === "online";
  // Names stay in this visible view only. No process controls or desktop preview cache.
  const details = useDesktopReading<PacSystemDetails>(
    online ? home.api : null,
    SYSTEM.details,
    10_000,
    { active: visible && online },
  );
  const cpuFormat = new Intl.NumberFormat(useLocale(), { maximumFractionDigits: 1 });
  const cpu = home.system?.cpu.percent;
  const processes = (details.error ? [] : (details.value?.topProcesses ?? []))
    .filter((p) => Number.isFinite(p.cpuPercent))
    .toSorted((a, b) => b.cpuPercent - a.cpuPercent);
  // The short-lived ps command collecting this reading can briefly top the list.
  // Keep it available in details without displacing persistent work in the preview.
  const rows = expanded ? processes : processes.filter((p) => p.name !== "ps").slice(0, 2);
  return (
    <section ref={card} aria-label={title} data-today-meter="processes" data-expanded={expanded}>
      <button
        type="button"
        data-today-meter-toggle=""
        aria-expanded={expanded}
        aria-label={title}
        onClick={toggle}
      >
        <span data-today-meter-head="">
          <CpuIcon size={17} aria-hidden />
          <strong>{title}</strong>
          <ChevronDownIcon size={15} aria-hidden />
        </span>
        <span data-cpu-value="">
          {online && cpu !== undefined && Number.isFinite(cpu) ? percent(cpu) + "%" : "–"}
          {expanded && !details.error && details.value?.processCount != null && (
            <span>
              {gt`Processes`} {details.value.processCount}
            </span>
          )}
        </span>
        <span data-processes="">
          {rows.map((p) => (
            <span data-meter-line="" key={p.pid}>
              <span>
                {p.name}
                {expanded && <small data-process-id="">#{p.pid}</small>}
              </span>
              {expanded && <span>{formatBytes(p.rssBytes)}</span>}
              <b>{cpuFormat.format(p.cpuPercent)}%</b>
            </span>
          ))}
          {!rows.length && (
            <span data-meter-empty="">
              {!online
                ? gt`Offline`
                : !details.value && !details.error && home.api
                  ? gt`Checking…`
                  : gt`Unavailable`}
            </span>
          )}
        </span>
      </button>
      {expanded && (
        <button
          type="button"
          data-today-detail=""
          onClick={details.error ? () => void details.reload() : home.onSystem}
        >
          {details.error ? gt`Try again` : gt`Work computer`}
          <ChevronRightIcon size={15} aria-hidden />
        </button>
      )}
    </section>
  );
}

export function TodayNetwork({ home, title }: { home: PhoneHomeProps; title: string }) {
  const gt = useGT();
  const { tone, path, latencyMs, relayRegion } = home.readout;
  const online = tone === "online";
  const status = !online
    ? tone === "connecting"
      ? gt`Connecting…`
      : gt`Offline`
    : path === "direct"
      ? gt({ context: "connection path, peer to peer" })`Direct`
      : path === "relay"
        ? gt({ context: "connection path through a relay server" })`Relay`
        : gt`Connected`;
  return (
    <button type="button" data-today-meter="network" onClick={home.onNetwork}>
      <span data-today-meter-head="">
        <RadioIcon size={18} aria-hidden />
        <strong>{title}</strong>
        <ChevronRightIcon size={15} aria-hidden />
      </span>
      <span data-cpu-value="">{online && latencyMs !== null ? latencyLabel(latencyMs) : "–"}</span>
      <span data-network-route="">
        {status}
        {online && path === "relay" && relayRegion && " · " + relayRegion}
      </span>
    </button>
  );
}
