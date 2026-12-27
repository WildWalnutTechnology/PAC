import type { ReactNode } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { cn } from "~/lib/utils";

import type { PacComputer, PacComputerStatus } from "./computers.logic";

export function PacStatusDot({ status }: { readonly status: PacComputerStatus }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status === "online"
          ? "bg-success"
          : status === "connecting"
            ? "bg-warning"
            : "bg-muted-foreground/50",
      )}
    />
  );
}

export function PacComputerChip(props: {
  readonly computer: Pick<PacComputer, "label" | "machine" | "isLocal">;
  readonly className?: string;
  readonly trailing?: ReactNode;
}) {
  return (
    <span
      data-pac-computer-chip
      className={cn(
        "inline-flex h-7 min-w-0 items-center gap-1 rounded-full border border-border px-2 text-muted-foreground text-xs",
        props.computer.isLocal && "border-info/40 bg-info/8 text-info-foreground",
        props.className,
      )}
    >
      <EnvironmentMachineIcon kind={props.computer.machine} className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{props.computer.label}</span>
      {props.trailing}
    </span>
  );
}
