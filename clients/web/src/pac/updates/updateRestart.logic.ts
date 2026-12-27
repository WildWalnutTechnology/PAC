import type { PacProgressPhase } from "@t3tools/pac-contracts";

import type { SystemUpdatePhase } from "../settings/systemUpdate";

/** The steps the restart overlay walks through, in order. */
export const RESTART_STEPS = ["save", "restart", "start", "reconnect"] as const;
export type RestartStep = (typeof RESTART_STEPS)[number];

export type UpdateRestartView =
  | {
      readonly kind: "restarting";
      readonly target: string | null;
      /** Index into `RESTART_STEPS`. */
      readonly step: number;
    }
  | { readonly kind: "rollingBack"; readonly target: string | null };

// The ACO Update Service drains running work before `backingUp`, so from there on the
// service is about to stop (aco/image/bootstrap.sh `reconcile_service`). Downloading,
// installing and waiting for idle leave the running service untouched.
const STEP_OF: Partial<Record<PacProgressPhase, number>> = {
  backingUp: 0,
  restarting: 1,
  starting: 2,
};

/**
 * Whether the active computer's ACO service is down or about to go down because the ACO Update
 * Service is switching releases. A disconnect during a download is not attributed to the update.
 */
export function updateRestartView(
  phase: SystemUpdatePhase,
  online: boolean,
): UpdateRestartView | null {
  if (phase.kind !== "waiting") return null;
  const { target } = phase;
  if (phase.progress.phase === "rollingBack") return { kind: "rollingBack", target };
  const reported = STEP_OF[phase.progress.phase];
  if (reported === undefined && !phase.confirmed) return null;
  // The new release answered the updater but this App has not reached it yet.
  if (phase.confirmed || (!online && reported === STEP_OF.starting))
    return { kind: "restarting", target, step: RESTART_STEPS.indexOf("reconnect") };
  // A lost connection means the old service has already stopped.
  const step = Math.max(reported ?? 0, online ? 0 : STEP_OF.restarting!);
  return { kind: "restarting", target, step };
}
