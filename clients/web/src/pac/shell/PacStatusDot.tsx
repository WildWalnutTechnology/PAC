import { cn } from "~/lib/utils";

import type { PacThreadStatus } from "./workspaceSidebar.logic";
import "./pacThreadStatus.css";

const HOLLOW_MARK = "rounded-full border border-pac-dim";

const STATUS_MARKS = {
  waiting: HOLLOW_MARK,
  idle: HOLLOW_MARK,
  running:
    "relative isolate w-3 before:absolute before:left-0 before:top-0 before:size-2 before:rounded-full before:bg-pac-running-blue after:absolute after:right-0 after:top-0 after:size-2 after:rounded-full after:bg-pac-running-pink dark:after:mix-blend-screen",
  background: "pac-thread-background rounded-full bg-pac-running-blue",
  decision: "pac-thread-attention rounded-full bg-pac-warn",
  plan: "pac-thread-attention rounded-full bg-pac-warn",
  limited: "pac-thread-attention rounded-full bg-pac-warn",
  done: "rounded-full bg-pac-done",
  failed: "rounded-full border-2 border-pac-bad",
};

export function PacStatusDot({ status }: { readonly status: PacThreadStatus | "waiting" }) {
  return (
    <span
      aria-hidden
      className="flex h-3 w-3 shrink-0 items-center justify-center"
      data-pac-status={status}
    >
      <span className={cn("h-2 w-2", STATUS_MARKS[status])} />
    </span>
  );
}
