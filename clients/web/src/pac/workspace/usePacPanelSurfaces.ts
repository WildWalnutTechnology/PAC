import type { ScopedThreadRef } from "@t3tools/contracts";

import { usePacSnapshot } from "../account/pacAccountStore";
import { usePacWorkspaceId } from "../workspaceScope";
import { pacThreadAppComputer } from "./computers.logic";
import { localDeviceIdentity } from "./computerLink.logic";
import { openPacRemoteControlPicker } from "./pacRemoteControlPickerStore";
import { pacLocalDeviceName } from "./panelSurfaces";
import type { PacPanelSurfaces } from "./panelSurfaces";
import { buildRemoteControlTargets } from "./remoteControlTargets.logic";
import { usePacComputerLinks } from "./useComputerLink";
import { usePacComputers } from "./useComputers";

/**
 * PAC's own entries in a thread's right-panel chooser: the Pac browser running on the thread's
 * cloud computer, Remote control… for any connectable computer,
 * and this device's name for the local browser.
 */
export function usePacPanelSurfaces(input: {
  readonly onReviewInSpace?: (() => void) | undefined;
  readonly threadRef: ScopedThreadRef | null;
  readonly pacBrowserAvailable: boolean;
  readonly onAddPacBrowser: () => void;
}): PacPanelSurfaces {
  const { threadRef } = input;
  const computers = usePacComputers();
  const computer = pacThreadAppComputer(computers, threadRef?.environmentId, usePacWorkspaceId());
  const snapshot = usePacSnapshot();
  const links = usePacComputerLinks();
  const remoteTargets = buildRemoteControlTargets({
    computers,
    links,
    localDevice: localDeviceIdentity(snapshot?.deviceNode),
    currentEnvironmentId: threadRef?.environmentId ?? null,
  });
  const remoteControlAvailable = remoteTargets.length > 0;
  return {
    desktop: threadRef && computer ? { threadRef, computer } : undefined,
    onReviewInSpace: input.onReviewInSpace,
    remoteControlAvailable,
    onOpenRemoteControl:
      threadRef !== null && remoteControlAvailable
        ? () => openPacRemoteControlPicker(threadRef)
        : undefined,
    pacBrowserAvailable: input.pacBrowserAvailable,
    onAddPacBrowser: input.onAddPacBrowser,
    localDeviceName: snapshot === null ? null : pacLocalDeviceName(snapshot.deviceNode),
  };
}
