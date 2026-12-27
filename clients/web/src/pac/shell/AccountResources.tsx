import type { PacSystemInfo } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { CpuIcon, HardDriveIcon, MemoryStickIcon } from "lucide-react";

import { formatBytes } from "~/lib/formatBytes";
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
      {meters.map(({ key, start, percent }) => (
        <g key={key} data-pac-resource={key} transform={`rotate(${start} 18 18)`}>
          <circle
            cx="18"
            cy="18"
            r="16.5"
            pathLength="360"
            strokeDasharray={`${ARC_DEGREES} 360`}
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
              strokeDasharray={`${(ARC_DEGREES * percent) / 100} 360`}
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

export function AccountResourceRows(props: {
  readonly info: PacSystemInfo | null;
  readonly meters: Meters;
}) {
  const gt = useGT();
  const labels = { cpu: gt`CPU`, memory: gt({ context: "RAM use" })`Memory`, disk: gt`Storage` };
  return (
    <div className="grid gap-3 py-3 tabular-nums">
      {props.meters.map(({ key, Icon, percent }) => {
        const data = props.info?.[key];
        const detail =
          !data || percent === undefined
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
                {percent === undefined ? "–" : `${percent}%`}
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
