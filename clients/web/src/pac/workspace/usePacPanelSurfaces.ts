import type { ScopedThreadRef } from "@t3tools/contracts";

import { usePacSnapshot } from "../account/pacAccountStore";
import { usePacWorkspaceId } from "../workspaceScope";
import { pacThreadAppComputer } from "./computers.logic";
import { pacLocalDeviceName } from "./panelSurfaces";
import type { PacPanelSurfaces } from "./panelSurfaces";
import { usePacComputers } from "./useComputers";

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
  return {
    desktop: threadRef && computer ? { threadRef, computer } : undefined,
    onReviewInSpace: input.onReviewInSpace,
    remoteControlAvailable: false,
    onOpenRemoteControl: undefined,
    pacBrowserAvailable: input.pacBrowserAvailable,
    onAddPacBrowser: input.onAddPacBrowser,
    localDeviceName: snapshot === null ? null : pacLocalDeviceName(snapshot.deviceNode),
  };
}
