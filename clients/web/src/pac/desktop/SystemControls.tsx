import type { PacSystemDetails, PacSystemInfo } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ScanLineIcon, GaugeIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import type { PacApi } from "../api";
import { useCleanupTitles, type CleanupMode } from "./SystemCleanup";
import { OptimizationResult, useSystemOptimization } from "./SystemOptimization";
import { formatClockSpeed, type MemorySegments, usageLevel } from "./systemInfo.logic";
import cleanupDrive from "./cleanup-drive.svg";
import optimizeSpeed from "./optimize-speed.svg";

export const systemPanel =
  "min-w-0 rounded-pac-card border border-foreground/16 bg-card shadow-xs/5 dark:border-foreground/10 dark:shadow-none";

export function Meter(props: {
  readonly label: string;
  readonly percent?: number | undefined;
  readonly detail?: ReactNode;
  readonly color: string;
}) {
  const value =
    props.percent === undefined ? null : Math.min(100, Math.max(0, Math.round(props.percent)));
  const warn = value !== null && usageLevel(value) === "warn";
  return (
    <div className="min-w-0 tabular-nums">
      <div className="flex flex-wrap items-baseline justify-between gap-x-1 text-pac-sm">
        <span className="text-muted-foreground">{props.label}</span>
        <span className={cn("font-semibold", warn && "text-pac-warn-text")}>
          {value === null ? "–" : value + "%"}
        </span>
      </div>
      <div className="my-1.5 h-1.5 overflow-hidden rounded-full bg-foreground/9">
        <div
          className={cn(
            "h-full rounded-full motion-safe:transition-[width] motion-safe:duration-200",
            warn ? "bg-pac-warn" : props.color,
          )}
          style={{ width: (value ?? 0) + "%" }}
        />
      </div>
      <div className="text-xs wrap-anywhere text-muted-foreground">{props.detail}</div>
    </div>
  );
}

function CareCard(props: {
  readonly mode: CleanupMode;
  readonly title: string;
  readonly description: string;
  readonly action: string;
  readonly review: string;
  readonly optimization: ReturnType<typeof useSystemOptimization>;
  readonly disabled: boolean;
  readonly onCleanup: (mode: CleanupMode) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const performance = props.mode === "performance";
  const { optimization } = props;
  const running = optimization.running === props.mode;
  return (
    <section
      aria-label={props.title}
      className={cn(
        systemPanel,
        "flex flex-col gap-5 overflow-hidden bg-linear-to-bl p-4 @lg:p-5 @2xl:grid @2xl:grid-rows-subgrid",
        optimization.result ? "@2xl:row-span-3" : "@2xl:row-span-2",
        performance
          ? "from-pac-chart-cyan/12 via-card to-card"
          : "from-pac-chart-blue/15 via-card to-card",
      )}
    >
      <div className="relative flex flex-1 items-start">
        <div className="w-7/10 min-w-0 wrap-anywhere">
          <h3 className="text-lg font-semibold tracking-tight">{props.title}</h3>
          <p className="mt-1 mb-3 text-pac-sm text-muted-foreground">{props.description}</p>
          <div className="flex flex-wrap items-center gap-1">
            {!optimization.old && (
              <Button
                size="multiline"
                disabled={optimization.disabled}
                aria-busy={running}
                onClick={() => void optimization.start(props.mode)}
              >
                {running ? <Spinner size="sm" /> : performance ? <GaugeIcon /> : <ScanLineIcon />}
                <span aria-live="polite">{running ? optimization.phase : props.action}</span>
              </Button>
            )}
            <Button
              size="sm-multiline"
              variant={optimization.old ? "default" : "ghost-muted"}
              disabled={props.disabled || !!optimization.running}
              aria-haspopup="dialog"
              aria-label={optimization.old ? props.review : gt`Details` + " · " + props.review}
              onClick={() => props.onCleanup(props.mode)}
            >
              {optimization.old ? props.review : gt`Details`}
            </Button>
          </div>
        </div>
        <img
          src={performance ? optimizeSpeed : cleanupDrive}
          alt=""
          draggable={false}
          className="pointer-events-none absolute top-1/2 -right-[8%] w-[46%] max-w-52 -translate-y-1/2 select-none"
        />
      </div>
      {props.children}
      {optimization.result?.mode === props.mode && (
        <OptimizationResult operation={optimization.result} />
      )}
    </section>
  );
}

export function SystemControls(props: {
  readonly api: PacApi | null;
  readonly active: boolean;
  readonly terminalDenied: boolean;
  readonly onChanged: (mode: CleanupMode) => void;
  readonly info: PacSystemInfo | null;
  readonly details: PacSystemDetails | null;
  readonly mem: MemorySegments | null;
  readonly disabled: boolean;
  readonly onCleanup: (mode: CleanupMode) => void;
}) {
  const gt = useGT();
  const titles = useCleanupTitles();
  const optimization = useSystemOptimization({
    api: props.api,
    active: props.active,
    disabled: props.disabled || props.terminalDenied,
    onChanged: props.onChanged,
  });
  const cpu = props.info?.cpu;
  const disk = props.info?.disk;
  const mem = props.mem;
  const speed = formatClockSpeed(props.details?.hardware.cpuSpeedMHz);
  const free = disk ? (disk.availableBytes ?? Math.max(0, disk.totalBytes - disk.usedBytes)) : null;
  return (
    <div data-pac-resource-controls="" className="grid min-w-0 gap-4 @2xl:grid-cols-2">
      <CareCard
        mode="performance"
        title={titles.performance}
        description={gt`Stop idle tasks without interrupting active agents.`}
        action={gt`Optimize now`}
        review={gt`Review tasks`}
        optimization={optimization}
        onCleanup={props.onCleanup}
        disabled={props.disabled}
      >
        <div className="grid grid-cols-2 gap-4 @lg:gap-6">
          <Meter
            label="CPU"
            color="bg-pac-chart-blue"
            percent={cpu?.percent}
            detail={
              cpu
                ? speed
                  ? gt`${{ cores: cpu.cores }} cores · ${{ speed }}`
                  : gt`${{ cores: cpu.cores }} cores`
                : "–"
            }
          />
          <Meter
            label={gt({ context: "RAM use" })`Memory`}
            color="bg-pac-chart-cyan"
            percent={mem?.usedPercent}
            detail={mem ? formatBytes(mem.usedBytes) + " / " + formatBytes(mem.totalBytes) : "–"}
          />
        </div>
      </CareCard>
      <CareCard
        mode="junk"
        title={titles.junk}
        description={gt`Remove unused caches and temporary files.`}
        action={gt`Clean up now`}
        review={gt`Scan for junk`}
        optimization={optimization}
        onCleanup={props.onCleanup}
        disabled={props.disabled}
      >
        <Meter
          label={gt({ context: "disk use" })`Disk`}
          color="bg-pac-chart-blue"
          percent={disk?.percent}
          detail={
            disk && free !== null ? (
              <div className="flex flex-wrap justify-between gap-x-2">
                <span>
                  {formatBytes(disk.usedBytes)} / {formatBytes(disk.totalBytes)}
                </span>
                <span>{gt`${{ free: formatBytes(free) }} free`}</span>
              </div>
            ) : (
              gt`Disk stats unavailable`
            )
          }
        />
      </CareCard>
      {optimization.notice}
    </div>
  );
}

export function ProcessorDetails(props: {
  readonly info: PacSystemInfo;
  readonly details: PacSystemDetails | null;
}) {
  const gt = useGT();
  const cores = props.details?.hardware.perCore ?? [];
  return (
    <>
      <span>{props.info.cpu.model || gt`Unknown processor`}</span>
      {cores.length > 0 && (
        <div
          role="img"
          aria-label={gt`Per-core utilization`}
          className="ml-auto flex max-w-48 items-center gap-0.5"
        >
          {cores
            .slice(0, 32)
            .map((core, index) => ({ value: Math.round(core.percent), id: `CPU ${index + 1}` }))
            .map(({ value, id }) => (
              <Tooltip key={id}>
                <TooltipTrigger render={<span className="flex h-4 flex-1 items-center" />}>
                  <span className="block h-1 w-full overflow-hidden rounded-full bg-foreground/8">
                    <span
                      className={cn(
                        "block h-full rounded-full",
                        value >= 90 ? "bg-pac-warn" : "bg-pac-chart-blue",
                      )}
                      style={{ width: value + "%" }}
                    />
                  </span>
                </TooltipTrigger>
                <TooltipPopup>
                  {id} · {value}%
                </TooltipPopup>
              </Tooltip>
            ))}
        </div>
      )}
    </>
  );
}
