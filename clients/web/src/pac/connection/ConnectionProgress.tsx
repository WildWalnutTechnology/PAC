import { useGT } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import {
  connectionProgress,
  type ConnectionProgress,
  type ConnectionProgressPhase,
} from "./connectionProgress.logic";

const TICK_MS = 1_000;
/** A wait remembered from longer ago than this is a different wait: the bar starts over. */
const STALE_MS = 10 * 60_000;

/** When each wait began, kept outside React so leaving the page does not start the bar over. */
const waits = new Map<
  string,
  { readonly phase: ConnectionProgressPhase; readonly since: number }
>();

/**
 * The estimated progress of one device's connection; null while it is not connecting. `key`
 * names the connection, so a bar drawn again later carries on where the last one was.
 */
export function useConnectionProgress(
  key: string,
  phase: ConnectionProgressPhase | null,
): ConnectionProgress | null {
  const [shown, setShown] = useState<{
    readonly phase: ConnectionProgressPhase;
    readonly progress: ConnectionProgress;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock for the estimate, with the wait's start kept in a store outside React
  useEffect(() => {
    if (phase === null) {
      waits.delete(key);
      return;
    }
    const now = Date.now();
    const known = waits.get(key);
    const since =
      known !== undefined && known.phase === phase && now - known.since < STALE_MS
        ? known.since
        : now;
    waits.set(key, { phase, since });
    const tick = () => {
      const next = connectionProgress(phase, Date.now() - since);
      setShown((previous) =>
        previous !== null &&
        previous.phase === phase &&
        previous.progress.percent === next.percent &&
        previous.progress.stage === next.stage
          ? previous
          : { phase, progress: next },
      );
    };
    tick();
    const timer = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(timer);
  }, [key, phase]);

  if (phase === null) return null;
  return shown !== null && shown.phase === phase ? shown.progress : connectionProgress(phase, 0);
}

/** 18.5 进度: what the connection is doing, how far along it is, and the 4 px bar. */
export function ConnectionProgressBar(props: {
  readonly progress: ConnectionProgress;
  /** Adds which step this is, and that the bar is an estimate. */
  readonly detail?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const { stage, step, total, percent } = props.progress;
  const label = {
    network: gt`Joining your account's private network…`,
    key: gt`Sending this device's key to the cloud computer…`,
    channel: gt`Opening the channel to the cloud computer…`,
    access: gt`The cloud computer is setting up access to this device…`,
  }[stage];

  return (
    <ProgressTrack
      label={label}
      percent={percent}
      ariaLabel={gt`Connection progress`}
      className={props.className}
      note={props.detail ? gt`Step ${{ step }} of ${{ total }} · estimated progress` : null}
    />
  );
}

/** The 18.5 bar itself: a line of what is happening, the percent, and the 4 px track. */
export function ProgressTrack(props: {
  readonly label: ReactNode;
  readonly percent: number;
  readonly ariaLabel: string;
  /** Shown instead of the percent, right of the label. */
  readonly aside?: ReactNode;
  readonly note?: ReactNode;
  readonly className?: string | undefined;
}) {
  const percent = Math.max(0, Math.min(100, Math.round(props.percent)));
  return (
    <div data-pac-connection-progress="" className={cn("flex flex-col gap-3", props.className)}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-left text-sm leading-5 text-foreground">{props.label}</span>
        <span className="shrink-0 font-mono text-pac-sm leading-4.5 text-muted-foreground tabular-nums">
          {props.aside ?? `${percent}%`}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={props.ariaLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={typeof props.label === "string" ? props.label : undefined}
        className="h-1 overflow-hidden rounded-xs bg-foreground/12"
      >
        <div
          className="h-full rounded-xs bg-foreground transition-transform duration-500 ease-out motion-reduce:transition-none"
          style={{ transform: `translateX(${percent - 100}%)` }}
        />
      </div>
      {props.note ? <p className="text-xs leading-4 text-muted-foreground">{props.note}</p> : null}
    </div>
  );
}
