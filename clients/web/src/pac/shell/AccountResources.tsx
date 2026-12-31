import type { PacSystemInfo } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { CpuIcon, HardDriveIcon, MemoryStickIcon } from "lucide-react";

import { formatBytes } from "~/lib/formatBytes";
import { ResourceTrend } from "../desktop/ResourceTrend";
import type { ResourceSample } from "../desktop/useLiveSystemInfo";
import { systemMeters } from "../desktop/desktop.logic";

// Leave the wider gap at 45° for the connection dot. A missing disk must not
// move the other arcs, or turn into a reading of zero.
const resources = [
  { key: "cpu", start: 289, Icon: CpuIcon },
  { key: "memory", start: 65, Icon: MemoryStickIcon },
  { key: "disk", start: 177, Icon: HardDriveIcon },
] as const;
const ARC_DEGREES = 96;

export function accountMeters(info: PacSystemInfo | null) {

  const meters = info?.cpu && info.memory ? systemMeters(info) : [];
  return resources.map((entry) => ({
    ...entry,
    sweep: ARC_DEGREES,
    display: undefined,
    percent: Number.isFinite(info?.[entry.key]?.percent)
      ? meters.find((meter) => meter.key === entry.key)?.percent
      : undefined,
  }));
}

type Meters = ReturnType<typeof accountMeters>;

export function AccountResourceRing({ meters }: { readonly meters: Meters }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 36 36"
      fill="none"
      strokeWidth="2.4"
      strokeLinecap="round"
      className="pointer-events-none absolute inset-0 size-full"
    >
      {meters.map(({ key, start, sweep, percent }) => (
        <g key={key} data-pac-resource={key} transform={`rotate(${start} 18 18)`}>
          <circle
            cx="18"
            cy="18"
            r="16.5"
            pathLength="360"
            strokeDasharray={`${sweep} 360`}
            stroke={percent === undefined ? "currentColor" : "var(--meter-color)"}
            opacity={percent === undefined ? 0.13 : 0.21}
          />
          {percent !== undefined && (
            <circle
              data-pac-fill=""
              cx="18"
              cy="18"
              r="16.5"
              pathLength="360"
              strokeDasharray={`${(sweep * percent) / 100} 360`}
              stroke="var(--meter-color)"
              opacity={percent === 0 ? 0 : 1}
              className="transition-[stroke-dasharray,opacity] duration-200 motion-reduce:transition-none"
            />
          )}
        </g>
      ))}
    </svg>
  );
}

function useResourceLabels() {
  const gt = useGT();
  return {
    cpu: gt`CPU`,
    memory: gt({ context: "RAM use" })`Memory`,
    disk: (gt`Storage`),
  };
}

const percentLabel = (percent: number | undefined) => (percent === undefined ? "–" : `${percent}%`);

/** Small live charts in the avatar menu, sharing samples with the full page. */
export function AccountResourceSummary({
  meters,
  history,
}: {
  readonly meters: Meters;
  readonly history: readonly ResourceSample[];
}) {
  const labels = useResourceLabels();
  return (
    <span data-pac-resource-summary="" className="flex gap-4 pt-3 pb-1 text-xs tabular-nums">
      {meters.map(({ key, percent, display }) => (
        <span key={key} className="min-w-0 flex-1">
          <span className="flex flex-wrap justify-between gap-x-1 text-muted-foreground">
            {labels[key]}{" "}
            <span className="font-medium text-foreground">{display ?? percentLabel(percent)}</span>
          </span>
          <span className="mt-2 flex h-6 items-center pr-1">
            {key === "disk" ? (
              <span className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
                <span
                  className="block h-full rounded-full bg-foreground/65"
                  style={{ width: (percent ?? 0) + "%" }}
                />
              </span>
            ) : (
              <ResourceTrend metric={key} history={history} highlight={false} />
            )}
          </span>
        </span>
      ))}
    </span>
  );
}

export function AccountResourceRows(props: {
  readonly info: PacSystemInfo | null;
  readonly meters: Meters;
}) {
  const gt = useGT();
  const labels = useResourceLabels();
  return (
    <div className="grid gap-3 py-3 tabular-nums">
      {props.meters.map(({ key, Icon, percent, display }) => {
        const data = props.info?.[key];
        const detail =
          !data || percent === undefined || (display !== undefined && key === "disk")
            ? null
            : "cores" in data
              ? gt`${{ cores: data.cores }} cores`
              : `${formatBytes(data.usedBytes)} / ${formatBytes(data.totalBytes)}`;
        return (
          <div key={key} data-pac-resource={key} className="grid min-w-0 gap-1">
            <div className="flex items-center gap-1.5">
              <Icon aria-hidden size={15} className="shrink-0 text-(--meter-color)" />
              <span className="text-pac-sm">{labels[key]}</span>
              <span className="ms-auto text-end text-xs text-muted-foreground">{detail}</span>
              <strong className="min-w-9 text-end text-pac-sm font-medium">
                {display ?? percentLabel(percent)}
              </strong>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-foreground/10">
              <div
                className="h-full rounded-full bg-(--meter-color) transition-[width] duration-200 motion-reduce:transition-none"
                style={{ width: `${percent ?? 0}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
