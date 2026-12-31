import { HISTORY_MS, type ResourceSample } from "./useLiveSystemInfo";

export type TrendMetric = "cpu" | "memory";

export function ResourceTrend({
  history,
  metric,
  large = false,
  highlight = true,
}: {
  readonly history: readonly ResourceSample[];
  readonly metric: TrendMetric;
  readonly large?: boolean;
  readonly highlight?: boolean;
}) {
  const last = history.at(-1);
  if (!last) return null;
  // Keep the same time scale while the first five minutes fill in. Never connect a long gap.
  const x = (point: ResourceSample) => 100 * (1 - (last.time - point.time) / HISTORY_MS);
  const y = (point: ResourceSample) => 100 - Math.max(0, Math.min(100, point[metric]));
  const path = history
    .map((point, index) => {
      const prev = history[index - 1];
      if (!Number.isFinite(point[metric])) return "";
      const move = !prev || !Number.isFinite(prev[metric]) || point.time - prev.time > 12_000;
      return `${move ? "M" : "L"}${x(point)},${y(point)}`;
    })
    .join(" ");
  return (
    <span className="relative block size-full" aria-hidden>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="size-full overflow-visible">
        <path
          d={path}
          fill="none"
          stroke="currentColor"
          strokeWidth={large ? 2 : 1.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {Number.isFinite(last[metric]) && (
        <span
          style={{ top: y(last) + "%" }}
          className={`absolute right-0 translate-x-1/2 -translate-y-1/2 rounded-full ${highlight ? "bg-pac-chart-blue" : "bg-current"} ${large ? "size-2 ring-4 ring-pac-chart-blue/20" : "size-1.5"}`}
        />
      )}
    </span>
  );
}
