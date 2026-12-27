import { T, useGT } from "gt-react";
import { CircleAlertIcon, CheckIcon } from "lucide-react";
import { Spinner } from "~/components/ui/spinner";
import { useNowSecond } from "~/hooks/useNowSecond";
import { ProgressBar } from "../updates/UpdateProgress";
import {
  isPending,
  recoveryLocked,
  resumesComputer,
  type RecoveryOperation,
} from "./recoveryOperation.logic";

export function operationNote(gt: ReturnType<typeof useGT>, op: RecoveryOperation) {
  switch (op.state) {
    case "expired":
    case "uncertain":
      return gt`No confirmation yet. Check the log before repeating this action.`;
    case "failed":
      return gt`Recovery failed. Check the log for details.`;
    case "queued":
      return gt`Waiting for the next check-in. This can take several minutes.`;
    case "running":
      return gt`The computer is applying the repair.`;
    case "pending":
      return gt`Request sent. Waiting for the provider.`;
    case "succeeded":
      return resumesComputer(op.action) && op.local
        ? gt`Action confirmed. Check the connection below.`
        : gt`Action confirmed`;
  }
}

export function RecoveryActivity({
  operation,
  label,
}: {
  readonly operation: RecoveryOperation;
  readonly label: string;
}) {
  const gt = useGT();
  const now = useNowSecond();
  const waiting = isPending(operation) && recoveryLocked(operation, now);
  const elapsed = Math.max(0, Math.floor((now - operation.startedAt) / 1000));
  const warning =
    operation.state === "uncertain" ||
    operation.state === "expired" ||
    operation.state === "failed";
  return (
    <div className="flex items-start gap-3 rounded-pac-card bg-pac-fg/5 p-3 text-sm">
      <span className="mt-0.5 shrink-0">
        {warning ? (
          <CircleAlertIcon size={16} className="text-pac-warn" />
        ) : waiting ? (
          <Spinner size="sm" />
        ) : (
          <CheckIcon size={16} />
        )}
      </span>
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex items-baseline justify-between gap-2">
          <b className="font-medium">{label}</b>
          {waiting && (
            <time className="text-xs text-pac-muted tabular-nums">
              {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
            </time>
          )}
        </div>
        <p role="status" className="text-xs leading-5 text-pac-muted">
          {operationNote(gt, operation)}
        </p>
        {waiting && <ProgressBar label={label} percent={null} className="mt-1 h-1" />}
        {waiting && elapsed >= 180 && (
          <p className="text-xs text-pac-muted">
            <T>PAC is still checking. The request will not be sent again.</T>
          </p>
        )}
      </div>
    </div>
  );
}
