import type { PacComputerStatus, PacConnectionMode } from "@t3tools/pac-bridge";
import { useEffect, useRef, useState } from "react";

import { pacBridge } from "../account/pacAccountStore";
import { useRouteInfo } from "./useRouteInfo";
import { recoveryLogText } from "./recoveryLogText";
import {
  type RecoveryOperation,
  observeRecovery,
  recoveryPollMs,
  resumesComputer,
} from "./recoveryOperation.logic";

export const describeRecoveryError = (cause: unknown) =>
  recoveryLogText(
    cause instanceof Error
      ? cause.message
          .replace(/^Error invoking remote method '[^']+': /u, "")
          .replace("PAC_RECOVERY_REFUSED ", "")
      : String(cause),
  );

type Observer = (submitted?: RecoveryOperation, result?: PacComputerStatus) => void;

// The caller keys the recovery page by computer. All outstanding reads belong to that page.
export function useComputerStatus(
  computerId: string | null,
  mode: PacConnectionMode | "switching" | null,
  onBackUp: (() => void) | undefined,
) {
  const [status, setStatus] = useState<PacComputerStatus | null>(null);
  const [error, setError] = useState<{ readonly message: string; readonly at: number } | null>(
    null,
  );
  const { sample, refresh: refreshRoute } = useRouteInfo(computerId, mode, "passive");
  const [reading, setReading] = useState(false);
  const [rescue, setRescue] = useState(false);
  const [operation, setOperation] = useState<RecoveryOperation | null>(null);
  const wake = useRef<Observer>(() => undefined);
  const retry = useRef(onBackUp);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain the latest workspace retry without restarting polling
  useEffect(() => {
    retry.current = onBackUp;
  }, [onBackUp]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to control-plane status while the selected computer is visible
  useEffect(() => {
    const bridge = pacBridge();
    const read = bridge?.getComputerStatus;
    if (!computerId || !read) return;
    let timer: number | undefined;
    let round = 0;
    let failures = 0;
    let latest: PacComputerStatus | null = null;
    let op: RecoveryOperation | null = null;
    const accept = (next: PacComputerStatus) => {
      latest = next;
      failures = next.providerReachable ? 0 : failures + 1;
      // If the provider alone timed out the status endpoint may still return a
      // valid heartbeat with unknown power. Never switch a rescue terminal to
      // normal credentials on this signal. The desktop verifies rescue on launch.
      if (next.providerReachable || next.power !== "unknown") setRescue(next.power === "rescue");
      setStatus(next);
      setError(null);
      const previous = op;
      op = observeRecovery(op, next, Date.now());
      setOperation(op);
      if (
        previous?.state !== "succeeded" &&
        op?.state === "succeeded" &&
        op.local &&
        resumesComputer(op.action)
      )
        retry.current?.();
    };
    const poll: Observer = (submitted, result) => {
      window.clearTimeout(timer);
      round += 1;
      const mine = round;
      if (submitted) {
        op = submitted;
        setOperation(op);
        failures = 0;
      }
      if (result) accept(result);
      setReading(true);
      // The route hook reads on mount and on policy changes without resetting the operation.
      if (mine > 1) refreshRoute.current?.();
      void read(computerId)
        .then(
          (next) => {
            if (mine === round) accept(next);
          },
          (cause: unknown) => {
            if (mine !== round) return;
            failures += 1;
            setError({ message: describeRecoveryError(cause), at: Date.now() });
          },
        )
        .finally(() => {
          if (mine !== round) return;
          setReading(false);
          timer = window.setTimeout(
            poll,
            recoveryPollMs(latest, op, document.hidden, failures, Date.now()),
          );
        });
    };
    const visible = () => {
      window.clearTimeout(timer);
      if (!document.hidden) poll();
      else timer = window.setTimeout(poll, 90_000);
    };
    wake.current = poll;
    document.addEventListener("visibilitychange", visible);
    poll();
    return () => {
      round += 1;
      wake.current = () => undefined;
      document.removeEventListener("visibilitychange", visible);
      window.clearTimeout(timer);
    };
  }, [computerId, refreshRoute]);

  return {
    status,
    rescue,
    error,
    route: sample?.info ?? null,
    reading,
    operation,
    refresh: () => wake.current(),
    observe: (submitted: RecoveryOperation, result?: PacComputerStatus) =>
      wake.current(submitted, result),
  };
}
