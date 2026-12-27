import type { AnalyticsAction } from "@pac/analytics";
import type { PacComputerStatus } from "../workspace/computers.logic";

export interface ConnectionHistory {
  readonly target: string;
  readonly grant: string;
  status: PacComputerStatus | null;
  pending: AnalyticsAction[];
}

// Do not infer a new attempt when the user opts in on an already connected computer.
// While ACO's policy is unknown, keep only a bounded in-memory history for this grant.
export function recordConnection(
  state: ConnectionHistory,
  next: PacComputerStatus,
  permitted: boolean,
): AnalyticsAction[] {
  const previous = state.status;
  if (previous !== next) {
    if (previous === "online") state.pending.push("connection_lost");
    if (next === "connecting") state.pending.push("connection_started");
    if (previous === "connecting")
      state.pending.push(next === "online" ? "connection_succeeded" : "connection_failed");
    state.status = next;
  }
  if (permitted) return state.pending.splice(0);
  if (state.pending.length > 12) state.pending.splice(0, state.pending.length - 12);
  return [];
}
