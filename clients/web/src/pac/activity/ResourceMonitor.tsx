import { useGT } from "gt-react";
import { useState } from "react";

import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import type { PacApi } from "../api";
import { ResourceTrend, type TrendMetric } from "../desktop/ResourceTrend";
import { HISTORY_MS, useResourceReadings, type ResourceSample } from "../desktop/useLiveSystemInfo";

const capacity = (data: { usedBytes: number; totalBytes: number }) =>
  formatBytes(data.usedBytes) + " / " + formatBytes(data.totalBytes);

export function ResourceMonitor(props: {
  readonly api: PacApi | null;
  readonly sort: TrendMetric;
  readonly onSort: (metric: TrendMetric) => void;
  readonly cpu: number | undefined;
  readonly memory: { usedBytes: number; totalBytes: number } | undefined;
}) {
  const gt = useGT();
  const readings = useResourceReadings(props.api);
  const info = readings?.info;
  const history = readings?.history ?? [];
  const memory = info?.memory ?? props.memory;
  const disk = info?.disk;
  const cpu = info?.cpu.percent ?? props.cpu;
  const ram = memory?.totalBytes ? (memory.usedBytes / memory.totalBytes) * 100 : undefined;
  const labels = { cpu: gt`CPU`, memory: gt({ context: "RAM use" })`Memory`, disk: gt`Storage` };
  const values = { cpu, memory: info?.memory?.percent ?? ram, disk: disk?.percent };
  const value = values[props.sort];
  const percent = (n: number | undefined) => (n === undefined ? "–" : Math.round(n) + "%");
  const cores = info?.cpu.cores;
  const detail =
    props.sort === "cpu" ? cores && gt`${{ cores }} cores` : memory && capacity(memory);
  return (
    <div className="grid min-w-0 gap-3 rounded-pac-card bg-foreground/[0.035] p-2 tabular-nums @xl/window:grid-cols-[24%_1fr] @xl/window:gap-6">
      <div className="flex gap-1 @xl/window:flex-col">
        {(["cpu", "memory"] as const).map((metric) => {
          const active = metric === props.sort;
          return (
            <button
              key={metric}
              type="button"
              aria-pressed={active}
              onClick={() => props.onSort(metric)}
              className={cn(
                "flex min-w-0 flex-1 flex-col justify-between gap-2 rounded-lg p-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus @xl/window:p-3",
                active ? "bg-foreground/[0.075]" : "text-muted-foreground hover:bg-foreground/5",
              )}
            >
              <span className="flex w-full flex-wrap items-baseline justify-between gap-x-1 text-xs @xl/window:text-pac-sm">
                {labels[metric]}{" "}
                <strong className="font-semibold text-foreground @xl/window:text-base">
                  {percent(values[metric])}
                </strong>
              </span>
              <span className="block h-8 w-full border-b border-foreground/6 pr-1 @xl/window:h-12">
                <ResourceTrend history={history} metric={metric} highlight={active} />
              </span>
            </button>
          );
        })}
        {disk && (
          <div className="flex min-w-0 flex-1 flex-col justify-between gap-2 p-2 text-xs text-muted-foreground @xl/window:p-3">
            <span className="flex flex-wrap items-baseline justify-between gap-x-1 @xl/window:text-pac-sm">
              {labels.disk}{" "}
              <strong className="font-semibold text-foreground @xl/window:text-base">
                {percent(disk.percent)}
              </strong>
            </span>
            <div className="flex h-8 flex-col justify-center gap-2 @xl/window:h-12 @xl/window:justify-end">
              <div className="h-1 overflow-hidden rounded-full bg-foreground/10">
                <div
                  className="h-full rounded-full bg-foreground/60"
                  style={{ width: percent(disk.percent) }}
                />
              </div>
              <span className="hidden @xl/window:block">{capacity(disk)}</span>
            </div>
          </div>
        )}
      </div>
      <div className="min-w-0 px-2 pb-2 @xl/window:pt-3 @xl/window:pr-4 @xl/window:pl-0">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-medium">{labels[props.sort]}</h2>
            <p className="text-xs text-muted-foreground">{detail}</p>
          </div>
          <span className="text-3xl font-semibold">
            {value === undefined ? "–" : Math.round(value)}
            {value !== undefined && (
              <span className="ml-0.5 text-base font-normal text-muted-foreground">%</span>
            )}
          </span>
        </div>
        <HistoryChart history={history} metric={props.sort} />
      </div>
    </div>
  );
}

function HistoryChart({
  history,
  metric,
}: {
  readonly history: readonly ResourceSample[];
  readonly metric: TrendMetric;
}) {
  const gt = useGT();
  const [hover, setHover] = useState<number | null>(null);
  const values = history.map((sample) => sample[metric]).filter(Number.isFinite);
  const average = values.length
    ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) + "%"
    : "–";
  const peak = values.length ? Math.round(Math.max(...values)) + "%" : "–";
  const last = history.at(-1);
  const point =
    hover !== null && last
      ? history.find((sample) => Math.abs(last.time - sample.time - hover) < 2600)
      : null;
  return (
    <>
      <div
        className="relative mt-6 mr-8 mb-5 h-32 text-xs @xl/window:h-42"
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setHover((1 - (event.clientX - rect.left) / rect.width) * HISTORY_MS);
        }}
        onPointerLeave={() => setHover(null)}
      >
        {[100, 50, 0].map((mark) => (
          <div
            aria-hidden
            key={mark}
            className="absolute w-full border-t border-foreground/7"
            style={{ top: 100 - mark + "%" }}
          >
            <span className="absolute -right-8 -translate-y-1/2 text-muted-foreground">{mark}</span>
          </div>
        ))}
        {history.length < 2 && (
          <span className="absolute inset-x-0 top-1/3 text-center text-muted-foreground">
            {gt`Collecting process resource samples...`}
          </span>
        )}
        <ResourceTrend history={history} metric={metric} large />
        {point && last && (
          <div
            className="pointer-events-none absolute inset-y-0 border-l border-dashed border-foreground/30"
            style={{ right: ((last.time - point.time) / HISTORY_MS) * 100 + "%" }}
          >
            <span
              className={cn(
                "absolute top-1 rounded-md bg-popover px-2 py-1 whitespace-nowrap text-popover-foreground shadow-sm",
                (hover ?? 0) < HISTORY_MS / 2 ? "right-1" : "left-1",
              )}
            >
              {new Date(point.time).toLocaleTimeString()} · {Math.round(point[metric])}%
            </span>
          </div>
        )}
      </div>
      <div className="mr-8 flex justify-between text-xs text-muted-foreground">
        <span>{gt`5 minutes ago`}</span>
        <span>{gt`Now`}</span>
      </div>
      <div className="mt-4 flex gap-8 border-t border-foreground/7 pt-3 text-pac-sm">
        <span>
          <span className="mr-2 text-muted-foreground">{gt`Average`}</span>
          {average}
        </span>
        <span>
          <span className="mr-2 text-muted-foreground">{gt`Peak`}</span>
          {peak}
        </span>
      </div>
    </>
  );
}
