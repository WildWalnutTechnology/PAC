import type { PacComputer, PacConnectionMode } from "@t3tools/pac-bridge";

import { formatFixed } from "~/lib/formatBytes";
import { confirmedConnectionMode } from "../connection/computerSync.logic";
import type { ConnectionReadout } from "../desktop/desktop.logic";

export interface AccountMenuConnection {
  readonly tone: ConnectionReadout["tone"];
  /** How traffic reaches the computer now; null while not connected or not known. */
  readonly path: ConnectionReadout["path"];
  readonly relayRegion: string | null;
  readonly latencyMs: number | null;
  /** Null for a computer that is not one of the account's (this machine, a paired device). */
  readonly mode: PacConnectionMode | "switching" | null;
}

/** A relayed path alone does not tell us whether direct connections are allowed. */
export function accountMenuConnection(
  readout: ConnectionReadout,
  accountComputer: Pick<PacComputer, "connectionMode" | "connectionState"> | null,
): AccountMenuConnection {
  return {
    tone: readout.tone,
    path: readout.path,
    relayRegion: readout.relayRegion,
    latencyMs: readout.latencyMs,
    mode: accountComputer ? confirmedConnectionMode(accountComputer) : null,
  };
}

/** "266 ms" in the menu, "266ms" under the avatar where the rail is 80px wide. */
export const latencyLabel = (latencyMs: number, compact = false): string =>
  compact ? `${latencyMs}ms` : `${latencyMs} ms`;

export function formatPeerRate(bytes: number) {
  return bytes >= 1_000_000
    ? `${formatFixed(bytes / 1_000_000, 1)} MB/s`
    : bytes >= 1000
      ? `${Math.round(bytes / 1000)} KB/s`
      : `${Math.round(bytes)} B/s`;
}

export function formatPeerTraffic(speed: NonNullable<ConnectionReadout["traffic"]>) {
  return `↓ ${formatPeerRate(speed.down)} · ↑ ${formatPeerRate(speed.up)}`;
}
