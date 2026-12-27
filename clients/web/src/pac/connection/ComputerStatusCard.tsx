import type {
  PacComputerChecks,
  PacComputerStatus,
  PacConnectionMode,
  PacRouteInfo,
} from "@t3tools/pac-bridge";
import { T, useGT, useLocale } from "gt-react";
import {
  ChevronDownIcon,
  CpuIcon,
  HeartPulseIcon,
  NetworkIcon,
  PowerIcon,
  RefreshCwIcon,
  ServerIcon,
  WaypointsIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { useNowSecond } from "~/hooks/useNowSecond";
import { cn } from "~/lib/utils";
import { PacSkeleton } from "../PacSkeletons";
import { ago, byteUnit, STALE_READING_MS, usage } from "./disconnectDiagnosis.logic";

const cardStyle =
  "@container min-w-0 overflow-hidden select-text rounded-pac-card border border-pac-fg/14 bg-pac-card text-sm shadow-xs/5 dark:border-pac-fg/10 dark:shadow-none";

function StatusPlaceholder() {
  return (
    <div role="status" data-pac-preload-motion="" className={cardStyle}>
      <div className="flex items-center justify-between border-b border-pac-fg/6 bg-pac-fg/[0.018] px-4 py-2.5 dark:bg-white/[0.02] @min-[26rem]:px-5">
        <span className="text-xs font-medium text-pac-muted">
          <T>Checking the computer…</T>
        </span>
        <PacSkeleton index={0} className="h-3 w-14" />
      </div>
      <div className="grid gap-3 px-4 py-3.5 @min-[24rem]:grid-cols-3 @min-[26rem]:px-5">
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="flex items-center justify-between gap-2 @min-[24rem]:grid @min-[24rem]:gap-1.5"
          >
            <PacSkeleton index={index} className="h-3 w-16 max-w-full" />
            <PacSkeleton index={index} className="h-4 w-20 max-w-full" />
          </div>
        ))}
      </div>
      <div className="grid gap-3 border-t border-pac-fg/6 px-4 py-3.5 @min-[22rem]:grid-cols-3 @min-[26rem]:px-5">
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex min-w-0 items-center gap-3">
            <PacSkeleton index={3 + index} className="size-11 shrink-0 rounded-full" />
            <div className="grid gap-1.5">
              <PacSkeleton index={3 + index} className="h-3 w-12" />
              <PacSkeleton index={3 + index} className="h-3 w-16" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Reading(props: {
  readonly label: string;
  readonly percent: number | null | undefined;
  readonly formatted: string | null;
  readonly detail: string | null;
  readonly stale: boolean;
  readonly stroke: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const value = props.percent == null ? null : Math.min(100, Math.max(0, props.percent));
  const warn = !props.stale && value !== null && value >= 90;
  return (
    <div className="flex min-w-0 items-center gap-2.5 @min-[28rem]:gap-3">
      <div
        role={value === null ? undefined : "meter"}
        aria-label={value === null ? undefined : props.label}
        aria-valuemin={value === null ? undefined : 0}
        aria-valuemax={value === null ? undefined : 100}
        aria-valuenow={value ?? undefined}
        aria-valuetext={value === null ? undefined : (props.formatted ?? undefined)}
        className="relative grid size-11 shrink-0 place-items-center text-xs @min-[28rem]:size-12"
      >
        <svg
          aria-hidden
          className="absolute inset-0 size-full -rotate-90"
          viewBox="0 0 64 64"
          fill="none"
        >
          <circle cx="32" cy="32" r="28" strokeWidth="5.5" className="stroke-pac-fg/8" />
          {value !== null && value > 0 && (
            <circle
              cx="32"
              cy="32"
              r="28"
              pathLength="100"
              stroke="currentColor"
              strokeWidth="5.5"
              strokeLinecap="round"
              strokeDasharray="100"
              strokeDashoffset={100 - value}
              className={cn(
                "motion-safe:transition-[stroke-dashoffset] motion-safe:duration-200",
                props.stale ? "stroke-pac-muted" : warn ? "stroke-pac-warn" : props.stroke,
              )}
            />
          )}
        </svg>
        <span
          className={cn("font-semibold tracking-tight tabular-nums", warn && "text-pac-warn-text")}
        >
          {value === null ? (
            "–"
          ) : (
            <>
              {value.toLocaleString(locale, { maximumFractionDigits: 1 })}
              <span className="text-2xs font-medium">%</span>
            </>
          )}
        </span>
      </div>
      <div className="grid min-w-0 gap-0.5">
        <span className="text-pac-sm leading-4.5 font-medium wrap-anywhere">{props.label}</span>
        <span className="text-xs leading-4 wrap-anywhere text-pac-muted tabular-nums">
          {props.detail ?? (value === null ? gt`None yet` : null)}
        </span>
      </div>
    </div>
  );
}

export function computerPowerLabel(
  gt: ReturnType<typeof useGT>,
  power: PacComputerStatus["power"],
) {
  return {
    running: gt({ context: "computer power state" })`Running`,
    stopped: gt({ context: "computer power state" })`Off`,
    rescue: gt({ context: "computer power state" })`Rescue mode`,
    busy: gt({ context: "computer power state" })`Changing`,
    error: gt({ context: "computer power state" })`Error`,
    unknown: gt({ context: "computer power state" })`Unknown`,
  }[power];
}

export function ComputerStatusCard(props: {
  readonly computerId: string;
  readonly route: PacRouteInfo | null;
  readonly checks: PacComputerChecks | null;
  readonly runtime: "ok" | "failed" | "unknown";
  readonly mode: PacConnectionMode | "switching" | null;
  readonly reading: boolean;
  readonly refresh: () => void;
  readonly status: PacComputerStatus | null;
  readonly error: { readonly message: string; readonly at: number } | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const now = useNowSecond();
  const { status, error } = props;
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const when = (at: number | null) => {
    const parts = ago(at, now);
    return parts === null ? null : relative.format(-parts.value, parts.unit);
  };
  const time = (at: number) => new Date(at).toLocaleTimeString(locale);
  const number = (value: number, digits = 1) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  const bytes = (value: number) => {
    const { value: amount, unit } = byteUnit(value);
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit,
      unitDisplay: "short",
      maximumFractionDigits: 1,
    }).format(amount);
  };

  const refresh = (
    <Button
      variant="ghost-muted"
      size="icon-sm"
      aria-label={gt`Refresh status`}
      title={gt`Refresh status`}
      disabled={props.reading}
      onClick={props.refresh}
    >
      {props.reading ? <Spinner size="sm" /> : <RefreshCwIcon aria-hidden />}
    </Button>
  );
  if (status === null) {
    if (!error) return <StatusPlaceholder />;
    return (
      <div className="flex items-center justify-between gap-2 wrap-anywhere rounded-pac-card border border-pac-fg/14 bg-pac-card px-4 py-3 text-left text-sm text-pac-muted shadow-xs/5 dark:border-pac-fg/10 dark:shadow-none">
        <span role="status">
          {gt`Computer status unavailable · ${{ reason: error.message }} · ${{ time: time(error.at) }}`}
        </span>
        {refresh}
      </div>
    );
  }

  const powerLabel = computerPowerLabel(gt, status.power);
  const monitor = status.monitor;
  const metrics = monitor?.metrics ?? null;
  const memory = usage(metrics?.memUsedBytes ?? null, metrics?.memTotalBytes ?? null);
  const disk = usage(metrics?.diskUsedBytes ?? null, metrics?.diskTotalBytes ?? null);
  const cpu =
    metrics?.cpuPercent != null
      ? metrics.cpuCount != null
        ? gt`${{ percent: number(metrics.cpuPercent) }}% · ${{ count: metrics.cpuCount }} cores`
        : `${number(metrics.cpuPercent)}%`
      : metrics?.load1 != null
        ? gt`Load ${{ load: number(metrics.load1, 2) }}`
        : null;
  const usageLine = (value: ReturnType<typeof usage>) =>
    value === null ? null : `${bytes(value.used)} / ${bytes(value.total)} · ${value.percent}%`;
  const capacity = (value: ReturnType<typeof usage>) => {
    if (!value) return null;
    const used = byteUnit(value.used);
    const amount =
      used.unit === byteUnit(value.total).unit ? number(used.value) : bytes(value.used);
    return `${amount}\u2009/\u2009${bytes(value.total).replaceAll(" ", "\u00A0")}`;
  };
  const readingAt = monitor?.metricsAt ?? null;
  const stale = readingAt === null || Math.abs(now - readingAt) > STALE_READING_MS;

  const info = status.details;
  const specs = status.specs;
  const managed =
    info?.managed ?? (status.provider === "contabo" || status.provider === "infrawire");
  // The infrastructure behind a PAC computer is not the user's concern.
  const provider = status.provider === "manual" ? gt`Manually added` : null;
  const route = props.route;
  // A route sample can still describe the previous connection during a mode change.
  const mode = props.mode ?? route?.mode;
  const modeLabel =
    mode === "switching"
      ? gt`Switching…`
      : mode === "gateway"
        ? gt`Relay only`
        : mode === "direct"
          ? gt`Auto`
          : null;
  const path = [
    route?.path === "direct"
      ? gt({ context: "connection path, peer to peer" })`Direct`
      : route?.path === "relay" && route.relayRegion
        ? gt`Relay ${{ region: route.relayRegion }}`
        : route?.path === "relay" || route?.path === "gateway"
          ? gt({ context: "connection path through a relay server" })`Relay`
          : null,
    route?.latencyMs != null ? number(route.latencyMs) + "\u00a0ms" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const identity = managed
    ? [provider, info?.productName, info?.regionName, status.simulated ? gt`Simulated` : null]
        .filter(Boolean)
        .join(" · ")
    : null;
  const rows: ReadonlyArray<readonly [string, ReactNode]> = [
    [
      gt`Provider`,
      [provider, info?.productName, status.simulated ? gt`Simulated` : null]
        .filter(Boolean)
        .join(" · "),
    ],
    [
      gt`Power`,
      managed && !error && status.providerReachable
        ? [powerLabel, status.providerStatus !== status.power ? status.providerStatus : null]
            .filter(Boolean)
            .join(" · ")
        : null,
    ],
    [gt`Region`, info?.regionName],
    [gt`Instance ID`, info?.instanceId],
    [gt`Hostname`, info?.hostname],
    [gt`Created`, info?.createdAt ? new Date(info.createdAt).toLocaleString(locale) : null],
    [
      gt`CPU`,
      [
        specs?.cpu ? specs.cpu + " vCPU" : null,
        metrics?.load1 != null && metrics.cpuPercent != null
          ? gt`Load ${{ load: number(metrics.load1, 2) }}`
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    [gt`Memory`, specs?.ramGb ? specs.ramGb + " GB" : null],
    [gt`Disk`, specs?.diskGb ? specs.diskGb + " GB" : null],
    [gt`ACO version`, info?.runtimeVersion],
    ["IPv4", [status.ipv4, ...(info?.extraIpv4 ?? [])].filter(Boolean).join(", ")],
    ["IPv6", info?.ipv6],
    [gt`Private IPv4`, info?.privateIpv4],
    [gt`Connection mode`, modeLabel],
    [gt`Connection route`, path || null],
    [gt`Received`, route?.path === "direct" && route.rxBytes != null ? bytes(route.rxBytes) : null],
    [gt`Sent`, route?.path === "direct" && route.txBytes != null ? bytes(route.txBytes) : null],
    [
      gt`Provider checked`,
      managed && status.providerCheckedAt
        ? new Date(status.providerCheckedAt).toLocaleString(locale)
        : null,
    ],
    [
      gt`ACO service`,
      status.softRecovery?.checkedAt
        ? new Date(status.softRecovery.checkedAt).toLocaleString(locale)
        : null,
    ],
    [gt`Computer ID`, props.computerId],
    [gt`Last heartbeat`, monitor?.lastSeen ? <time>{when(monitor.lastSeen)}</time> : gt`None yet`],
  ];
  const unknown = gt({ context: "computer power state" })`Unknown`;
  const service =
    props.checks && props.checks.runtime !== "unknown" ? props.checks.runtime : props.runtime;
  const serviceKnown =
    !error && status.power !== "stopped" && status.power !== "rescue" && service !== "unknown";
  const indicators = [
    managed
      ? {
          label: gt`Power`,
          Icon: PowerIcon,
          value: error || !status.providerReachable ? unknown : powerLabel,
          health:
            error || !status.providerReachable
              ? null
              : status.power === "running"
                ? true
                : status.power === "error"
                  ? false
                  : null,
        }
      : {
          label: gt`Provider`,
          value: provider ?? info?.productName ?? unknown,
          health: null,
          Icon: ServerIcon,
        },
    {
      label: gt`Last heartbeat`,
      Icon: HeartPulseIcon,
      value: monitor?.lastSeen ? when(monitor.lastSeen) : gt`None yet`,
      health:
        error || status.power === "stopped" || status.power === "rescue"
          ? null
          : monitor?.state === "ok" &&
              monitor.lastSeen !== null &&
              Math.abs(now - monitor.lastSeen) <= STALE_READING_MS
            ? true
            : monitor?.state === "offline"
              ? false
              : null,
    },
    serviceKnown
      ? {
          label: gt`ACO service`,
          Icon: CpuIcon,
          value:
            service === "ok" ? gt({ context: "cloud computer status" })`Online` : gt`No response`,
          health: service === "ok",
        }
      : {
          label: path ? gt`Connection route` : gt`Connection mode`,
          Icon: path ? WaypointsIcon : NetworkIcon,
          value: path || modeLabel || unknown,
          health: null,
        },
  ];
  const readings = [
    {
      label: gt`CPU`,
      formatted: cpu,
      detail:
        metrics?.cpuPercent == null
          ? cpu
          : metrics.cpuCount != null
            ? gt`${{ cores: metrics.cpuCount }} cores`
            : null,
      percent: metrics?.cpuPercent,
      stroke: "stroke-pac-chart-blue",
    },
    {
      label: gt`Memory`,
      formatted: usageLine(memory),
      detail: capacity(memory),
      percent: memory?.percent,
      stroke: "stroke-pac-chart-cyan",
    },
    {
      label: gt`Disk`,
      formatted: usageLine(disk),
      detail: capacity(disk),
      percent: disk?.percent,
      stroke: "stroke-pac-chart-neutral",
    },
  ];
  const showNotice = (managed && !status.providerReachable) || Boolean(error);
  return (
    <section aria-label={gt`Computer status`} className={cardStyle}>
      <div className="flex min-w-0 items-center justify-between gap-3 border-b border-pac-fg/6 bg-pac-fg/[0.018] px-4 py-2.5 dark:bg-white/[0.02] @min-[26rem]:px-5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h3 className="text-xs font-medium text-pac-muted">
            <T>Computer status</T>
          </h3>
          {identity && <p className="text-xs leading-4 wrap-anywhere text-pac-dim">· {identity}</p>}
        </div>
        <div className="-mr-1.5 flex shrink-0 items-center gap-1 text-xs text-pac-dim tabular-nums">
          {status.checkedAt ? <time>{time(status.checkedAt)}</time> : null}
          {refresh}
        </div>
      </div>
      <dl className="grid gap-2.5 px-4 py-3.5 @min-[24rem]:grid-cols-3 @min-[24rem]:gap-x-4 @min-[24rem]:gap-y-1 @min-[26rem]:px-5">
        {indicators.map(({ label, value, health, Icon }) => (
          <div
            key={label}
            className="flex min-w-0 items-center justify-between gap-2 @min-[24rem]:row-span-2 @min-[24rem]:grid @min-[24rem]:grid-rows-subgrid @min-[24rem]:items-start"
          >
            <dt className="flex items-center gap-1.5 text-xs wrap-anywhere text-pac-muted">
              <Icon aria-hidden size={13} className="shrink-0 text-pac-dim @max-[21rem]:hidden" />
              {label}
            </dt>
            <dd className="flex items-center gap-1.5 text-right text-sm font-medium wrap-anywhere tabular-nums @min-[24rem]:text-left">
              {health !== null && (
                <span
                  aria-hidden
                  className={
                    health
                      ? "size-2 shrink-0 rounded-full bg-pac-ok"
                      : "size-2 shrink-0 rounded-full bg-pac-warn"
                  }
                />
              )}
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {showNotice ? (
        <div className="grid gap-1 px-4 pb-3 text-xs leading-5 wrap-anywhere text-pac-muted @min-[26rem]:px-5">
          {managed && !status.providerReachable ? (
            <p role="status">{gt`Provider unavailable. Showing saved details. Power controls are unavailable.`}</p>
          ) : null}
          {error ? (
            <p
              role="status"
              className="text-destructive"
            >{gt`The last check failed · ${{ reason: error.message }} · ${{ time: time(error.at) }}`}</p>
          ) : null}
        </div>
      ) : null}
      {metrics ? (
        <div className="border-t border-pac-fg/6 px-4 py-3.5 @min-[26rem]:px-5">
          <div className="grid gap-3 @min-[22rem]:grid-cols-3 @min-[26rem]:gap-4">
            {readings.map((reading) => (
              <Reading key={reading.label} {...reading} stale={stale} />
            ))}
          </div>
          {stale && readingAt !== null ? (
            <p className="mt-2.5 text-xs text-pac-dim tabular-nums">
              {gt`Last sample ${{ time: new Date(readingAt).toLocaleString(locale) }}. Readings may be out of date.`}
            </p>
          ) : null}
        </div>
      ) : null}
      <details className="group border-t border-pac-fg/6">
        <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-xs font-medium text-pac-muted transition-colors hover:bg-pac-fg/[0.03] hover:text-pac-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pac-focus @min-[26rem]:px-5">
          <span>
            <T>Computer details</T>
          </span>
          <span className="flex items-center gap-2 font-normal text-pac-dim tabular-nums">
            {!stale && readingAt !== null ? (
              <span>
                <T>Last readings</T> · <time>{time(readingAt)}</time>
              </span>
            ) : null}
            <ChevronDownIcon
              aria-hidden
              size={15}
              className="shrink-0 text-pac-muted transition-transform duration-150 group-open:rotate-180"
            />
          </span>
        </summary>
        <dl className="grid gap-x-8 border-t border-pac-fg/6 bg-pac-fg/[0.012] px-4 py-2 text-xs @min-[26rem]:px-5 @min-[34rem]:grid-cols-2">
          {rows
            .filter(([, value]) => value != null && value !== "")
            .map(([label, value]) => (
              <div
                key={label}
                className="flex min-w-0 items-baseline justify-between gap-3 border-b border-pac-fg/5 py-2 last:border-b-0"
              >
                <dt className="max-w-[45%] shrink-0 wrap-anywhere text-pac-muted">{label}</dt>
                <dd className="min-w-0 text-right wrap-anywhere tabular-nums">{value}</dd>
              </div>
            ))}
        </dl>
      </details>
    </section>
  );
}
