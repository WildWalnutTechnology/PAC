import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { CommandDialog, CommandDialogPopup } from "~/components/ui/command";
import { useRightPanelStore } from "~/rightPanelStore";

import { usePacSnapshot } from "../account/pacAccountStore";
import { localDeviceIdentity } from "./computerLink.logic";
import {
  closePacRemoteControlPicker,
  usePacRemoteControlPickerStore,
} from "./pacRemoteControlPickerStore";
import { DEVICE_CONTROL_SURFACE } from "./panelSurfaces";
import {
  buildRemoteControlTargets,
  type PacRemoteControlTarget,
} from "./remoteControlTargets.logic";
import { reloadPacComputerLink, usePacComputerLinks } from "./useComputerLink";
import { usePacComputers } from "./useComputers";

import { RemoteTargetList } from "./RemoteTargetList";

/**
 * Lets the user choose any connectable computer (online cloud computers or linked devices) to
 * open in the thread's right panel for remote control.
 */
export function PacRemoteControlPicker(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const open = usePacRemoteControlPickerStore(
    (state) => state.threadKey === scopedThreadKey(props.threadRef),
  );
  const computers = usePacComputers();
  const links = usePacComputerLinks();
  const snapshot = usePacSnapshot();

  const onlineCloudIds = computers
    .filter((computer) => !computer.isLocal && computer.status === "online")
    .map((computer) => computer.environmentId)
    .join("\n");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes linked device lists from online cloud computers when the remote-control picker opens
  useEffect(() => {
    if (!open || onlineCloudIds === "") return;
    for (const id of onlineCloudIds.split("\n")) {
      if (id !== "") reloadPacComputerLink(id as EnvironmentId);
    }
  }, [open, onlineCloudIds]);

  const targets = buildRemoteControlTargets({
    computers,
    links,
    localDevice: localDeviceIdentity(snapshot?.deviceNode),
    currentEnvironmentId: props.threadRef.environmentId,
  });
  const openTarget = (target: PacRemoteControlTarget) => {
    useRightPanelStore.getState().openPacApp(props.threadRef, {
      appId: DEVICE_CONTROL_SURFACE,
      target: target.key,
      title: target.label,
    });
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closePacRemoteControlPicker();
      }}
    >
      {open ? (
        <CommandDialogPopup
          data-pac-task-dialog=""
          aria-label={gt`Remote control`}
          className="overflow-hidden"
        >
          <RemoteTargetList
            environmentId={props.threadRef.environmentId}
            targets={targets}
            links={links}
            onClose={closePacRemoteControlPicker}
            onSelect={openTarget}
          />
        </CommandDialogPopup>
      ) : null}
    </CommandDialog>
  );
}
