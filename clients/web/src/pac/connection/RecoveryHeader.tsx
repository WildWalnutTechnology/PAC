import type { ReactNode } from "react";
import { MonitorIcon } from "lucide-react";
import { cn } from "~/lib/utils";

export type RecoveryTone = "pending" | "paused" | "warning" | "error";

const badgeTone: Record<RecoveryTone, string> = {
  pending: "bg-pac-running-blue/10 text-pac-chart-blue",
  paused: "bg-pac-fg/6 text-pac-muted",
  warning: "bg-pac-warn/12 text-pac-warn-text",
  error: "bg-pac-bad/10 text-pac-bad-text",
};

const dotTone: Record<RecoveryTone, string> = {
  pending: "bg-pac-running-blue",
  paused: "bg-pac-dim",
  warning: "bg-pac-warn",
  error: "bg-pac-bad",
};

function ComputerEmblem() {
  return (
    <div
      aria-hidden
      className="grid size-12 shrink-0 place-items-center rounded-pac-card border border-pac-fg/14 bg-pac-card shadow-xs/5 dark:border-pac-fg/10 dark:shadow-none"
    >
      <MonitorIcon size={22} className="text-pac-fg/80" />
    </div>
  );
}

export function RecoveryHeader(props: {
  readonly name: string;
  readonly status: string;
  readonly sentence: string | null;
  readonly tone: RecoveryTone;
  readonly menu: ReactNode;
}) {
  return (
    <header className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-2 @min-[28rem]/device:gap-x-4">
      <ComputerEmblem />
      <div className="grid min-w-0 gap-1 self-center">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="min-w-0 select-text text-xl leading-7 font-semibold tracking-pac-heading wrap-anywhere @min-[28rem]/device:text-2xl @min-[28rem]/device:leading-8">
            {props.name}
          </h2>
          <span
            role="status"
            className={cn(
              "inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs leading-5 font-medium wrap-anywhere",
              badgeTone[props.tone],
            )}
          >
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", dotTone[props.tone])}
            />
            {props.status}
          </span>
        </div>
        {props.sentence && (
          <p className="min-w-0 text-sm leading-5.5 wrap-anywhere text-pac-muted">
            {props.sentence}
          </p>
        )}
      </div>
      {props.menu && <div className="mt-0.5 shrink-0">{props.menu}</div>}
    </header>
  );
}
