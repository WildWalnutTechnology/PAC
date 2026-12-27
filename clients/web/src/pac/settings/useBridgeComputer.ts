import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";
import type { PacComputer as PacBridgeComputer } from "@t3tools/pac-bridge";

import { useEnvironments } from "~/state/environments";

import { savedPacEnvironments } from "../account/PacAccountHost";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { requestConnect, usePacConnection } from "../connection/computerActions";
import { canConnectUnasked } from "../connection/computerSync.logic";
import { enterPacComputer, usePacComputer } from "../usePacApi";
import type { PacComputer, PacComputerStatus } from "../workspace/computers.logic";
import { bridgeComputerFor } from "./data.logic";

/**
 * The account's record of the computer chosen in the picker (connection mode, permission
 * ceiling, heartbeat), matched through its ssh alias. Null outside the desktop App and for
 * computers that are not the account's (e.g. this Mac).
 */
export function useBridgeComputer(): PacBridgeComputer | null {
  const { computer } = usePacComputer();
  const { environments } = useEnvironments("all");
  const snapshot = usePacSnapshot();
  if (computer === null || snapshot === null) return null;
  return bridgeComputerFor(
    computer.environmentId,
    savedPacEnvironments(environments),
    snapshot.computers,
  );
}

/** Include new purchases before registration has given them an environment. */
export function useCloudComputerChoices(computers: readonly PacComputer[]) {
  const snapshot = usePacSnapshot();
  const { environments } = useEnvironments("all");
  const current = usePacWorkspaceId();
  const acknowledged = usePacConnection((state) => state.acknowledged);
  const attempts = usePacConnection((state) => state.attempts);
  if (!snapshot) return pacBridge() ? [] : null;
  if (snapshot.account.status !== "signed-in") return [];
  const saved = savedPacEnvironments(environments);
  return snapshot.computers.map((cloud) => {
    const environmentId = saved.find((entry) => entry.alias === cloud.target.alias)?.environmentId;
    const machine = computers.find((entry) => entry.environmentId === environmentId);
    const pending = attempts[cloud.id]?.status;
    const enabled =
      snapshot.computersLoaded &&
      cloud.connectionState === "ready" &&
      pending !== "waiting-for-gateway";
    const status: PacComputerStatus =
      !enabled || pending === "connecting" ? "connecting" : (machine?.status ?? "offline");
    const canEnter = status === "online" && canConnectUnasked(cloud, acknowledged);
    return {
      id: cloud.id,
      label: cloud.label,
      environmentId,
      platform: machine?.platform,
      status,
      enabled,
      canEnter,
      choose() {
        if (!enabled) return;
        if (current !== environmentId) appUsage(current).action("computer_switch_requested");
        if (canEnter && environmentId) enterPacComputer(environmentId);
        else requestConnect(cloud);
      },
    };
  });
}
