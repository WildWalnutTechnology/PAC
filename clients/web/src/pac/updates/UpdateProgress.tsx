/**
 * One update's progress for every place that runs one (一键更新, 系统版本, App Center): what it does
 * now, a bar (with a percentage once the size is known, moving otherwise), and while downloading
 * the bytes so far, the speed and the time left.
 */
import type { PacProgress } from "@t3tools/pac-contracts";
import { part, plural, useGT, useMessages } from "gt-react";


import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";

import { progressPercent, secondsLeft, type UpdateProgressView } from "./progress.logic";
import { systemUpdatePendingText } from "./systemUpdateCopy";
import "./updateProgress.css";

function usePhaseLabel(install = false): (progress: UpdateProgressView) => string {
  const gt = useGT();
  const resolve = useMessages();
  return ({ phase, awaitingReport }) => {
    if (awaitingReport) return systemUpdatePendingText(resolve);
    switch (phase) {
      case "preparing":
        return gt({ context: "update progress" })`Preparing…`;
      case "downloading":
        return gt({ context: "update progress" })`Downloading…`;
      case "verifying":
        return gt({ context: "update progress" })`Verifying…`;
      case "installing":
        return gt({ context: "update progress" })`Installing…`;
      case "backingUp":
        return gt({ context: "update progress" })`Backing up data…`;
      case "starting":
        return install
          ? gt({ context: "app state" })`Starting`
          : gt({ context: "update progress" })`Starting the new version…`;
      case "restarting":
        return gt({ context: "update progress" })`Restarting…`;
      case "rollingBack":
        return gt({ context: "update progress" })`Restoring the previous version…`;
      case "ready":
        return gt({ context: "update progress" })`Downloaded · waiting for idle to restart`;
    }
  };
}

function useTransferText(progress: UpdateProgressView) {
  const gt = useGT();
  const left = secondsLeft(progress);
  const size =
    progress.transferred === undefined
      ? null
      : progress.total
        ? gt`${{ transferred: formatBytes(progress.transferred) }} of ${{ total: formatBytes(progress.total) }}`
        : formatBytes(progress.transferred);
  const speed = progress.bytesPerSecond
    ? gt`${{ speed: formatBytes(progress.bytesPerSecond) }}/s`
    : null;
  const timeLeft =
    left === null
      ? null
      : left < 60
        ? gt`${plural({ count: left }, { other: part`about ${{ count: left }} s left` })}`
        : gt`${plural({ count: Math.ceil(left / 60) }, { other: part`about ${{ count: Math.ceil(left / 60) }} min left` })}`;
  return { size, speed, timeLeft };
}

export function ProgressBar(props: {
  readonly percent: number | null;
  readonly label: string;
  readonly install?: boolean;
  readonly className?: string;
}) {
  const { percent, install } = props;

  return (
    <div
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(percent !== null ? { "aria-valuenow": Math.floor(percent) } : {})}
      className={cn(
        "w-full overflow-hidden rounded-full forced-colors:outline forced-colors:-outline-offset-1",
        install ? "h-1 bg-white/12 light:bg-pac-fg/16" : "h-1.5 bg-foreground/12",
        install && percent !== null && "light:bg-pac-muted light:ring-1 light:ring-pac-muted",
        props.className,
      )}
    >
      {percent !== null ? (
        <div
          className={cn(
            "h-full rounded-full transition-transform motion-reduce:transition-none forced-colors:bg-[Highlight] forced-colors:forced-color-adjust-none",
            install ? "bg-white duration-200 ease-linear" : "bg-foreground duration-500 ease-out",
          )}
          style={{ transform: `translateX(${percent - 100}%)` }}
        />
      ) : (
        <div
          data-pac-progress-indeterminate={install ? "install" : ""}
          className={cn(
            "h-full rounded-full forced-colors:bg-[Highlight] forced-colors:forced-color-adjust-none",
            !install && "bg-foreground/65",
          )}
        />
      )}
    </div>
  );
}

interface UpdateProgressProps {
  readonly progress: UpdateProgressView;
  /** Prefixes the phase with the update being run, e.g. "Updating Sheets (1 of 3)". */
  readonly status?: string;
  readonly className?: string;
}

export function UpdateProgress(props: UpdateProgressProps) {
  return <ProgressReport {...props} />;
}

export function InstallProgress(props: {
  readonly title: string;
  readonly progress: PacProgress;
  readonly details?: boolean;
}) {
  return (
    <ProgressReport progress={props.progress} installTitle={props.title} compact={!props.details} />
  );
}

/** Occupy the same action slot from the first report through installation. */
export function PhoneAppProgress({
  title,
  progress,
  compact,
  install,
}: {
  readonly title: string;
  readonly progress: UpdateProgressView;
  readonly compact: boolean;
  readonly install: boolean;
}) {
  const phaseLabel = usePhaseLabel(install);
  const phase = phaseLabel(progress);
  const percent = progressPercent(progress);
  const amount = percent === null ? null : `${Math.floor(percent)}%`;
  const { size, speed, timeLeft } = useTransferText(progress);
  const transfer = !compact && progress.phase === "downloading" && !!(size || speed);
  return (
    <div
      data-pac-market-progress={compact ? "compact" : "detail"}
      role="progressbar"
      aria-label={`${title} · ${phase}`}
      aria-valuenow={percent === null ? undefined : Math.floor(percent)}
    >
      <div
        key={percent === null ? "pending" : "measured"}
        data-market-fill=""
        aria-hidden="true"
        style={percent === null ? undefined : { transform: `scaleX(${percent / 100})` }}
      />
      <div data-market-phase="">
        <span>{compact ? (amount ?? phase) : phase}</span>
        {!compact && amount && <span>{amount}</span>}
      </div>
      {transfer && (
        <div data-market-transfer="">
          {size && <span>{size}</span>}
          {speed && <span>{speed}</span>}
          {timeLeft && <span>{timeLeft}</span>}
        </div>
      )}
    </div>
  );
}

function ProgressReport(
  props: UpdateProgressProps & {
    readonly installTitle?: string;
    readonly compact?: boolean;
  },
) {
  const { progress, installTitle, compact } = props;
  const install = installTitle !== undefined;
  const phaseLabel = usePhaseLabel(install);
  const percent = progressPercent(progress);
  const phase = phaseLabel(progress);
  const { size, speed, timeLeft } = useTransferText(progress);
  const downloading = progress.phase === "downloading" && (size !== null || speed !== null);
  const amount =
    percent !== null ? `${Math.floor(percent)}%` : compact && downloading ? size : null;
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-1.5", compact ? "w-36" : "w-full", props.className)}
    >
      <div
        className={cn("flex items-baseline justify-between text-xs", compact ? "gap-1" : "gap-3")}
      >
        <span
          className="min-w-0 truncate text-foreground"
          aria-live={install ? "polite" : undefined}
        >

          {props.status ? `${props.status} · ${phase}` : phase}
        </span>
        {amount !== null ? (
          <span className="shrink-0 font-mono text-muted-foreground tabular-nums">{amount}</span>
        ) : null}
      </div>
      <ProgressBar
        install={install}
        percent={percent}
        label={install ? `${installTitle} · ${phase}` : (props.status ?? phase)}
      />
      {!compact && downloading ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 font-mono text-pac-sm leading-4.5 text-muted-foreground tabular-nums">
          <span>{size}</span>
          <span>
            {speed}
            {speed && timeLeft ? " · " : null}
            {timeLeft}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** One line for a card's button area: a short bar, then the percentage and speed or the phase. */
export function UpdateProgressInline(props: { readonly progress: UpdateProgressView }) {
  const phaseLabel = usePhaseLabel();
  const { progress } = props;
  const percent = progressPercent(progress);
  const phase = phaseLabel(progress);
  const { speed } = useTransferText(progress);
  const text =
    progress.phase === "downloading" && (percent !== null || speed !== null)
      ? [percent !== null ? `${Math.floor(percent)}%` : null, speed].filter(Boolean).join(" · ")
      : phase;
  return (
    <div className="flex w-36 flex-col gap-1">
      <ProgressBar percent={percent} label={phase} />
      <span className="truncate font-mono text-3xs leading-3.5 text-muted-foreground tabular-nums">

        {text}
      </span>
    </div>
  );
}
