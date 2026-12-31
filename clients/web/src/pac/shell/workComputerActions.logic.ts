import type { ContextMenuItem } from "@t3tools/contracts";
import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import type { PacComputer } from "./workspaceSidebar.logic";

export type WorkComputerActionId =
  | "remote-control"
  | "view-only"
  | "transfer-files"
  | "remote-terminal"
  | "open-desktop"
  | "check-again"
  | "manage-devices";

export interface WorkComputerCapabilities {
  readonly canRemoteControl?: boolean | undefined;
  readonly canViewOnly?: boolean | undefined;
  readonly canTransferFiles?: boolean | undefined;
  readonly canRemoteTerminal?: boolean | undefined;
  readonly canOpenDesktop?: boolean | undefined;
  readonly canCheckAgain?: boolean | undefined;
  readonly canManageDevices?: boolean | undefined;
}

export interface WorkComputerCapabilityInput {
  readonly computer: PacComputer;
  readonly linkedDevice?:
    | {
        readonly device: Pick<
          PacLinkedDevice,
          "online" | "controlEnabled" | "ready" | "os" | "hostname" | "screen"
        >;
        readonly canOpenTerminal: boolean;
      }
    | null
    | undefined;
  readonly canOpenDesktop?: boolean | undefined;
  readonly canReconnect?: boolean | undefined;
  readonly canManageDevices?: boolean | undefined;
}

export function resolveWorkComputerCapabilities(
  input: WorkComputerCapabilityInput,
): WorkComputerCapabilities {
  const { computer, linkedDevice } = input;
  const canManageDevices = input.canManageDevices === true;
  if (linkedDevice != null) {
    const canRemote = !computer.isLocal && computer.phase === "connected";
    const { device, canOpenTerminal } = linkedDevice;
    return {
      canRemoteControl: canRemote && remoteScreenBlocker(device, null, "control") === null,
      canViewOnly: canRemote && remoteScreenBlocker(device, null, "view") === null,
      canTransferFiles: canRemote && remoteScreenBlocker(device, null, "files") === null,
      canRemoteTerminal:
        canRemote && canOpenTerminal && device.online && device.ready && device.controlEnabled,
      canCheckAgain: computer.phase === "check-failed" && input.canReconnect === true,
      canManageDevices,
    };
  }
  return {
    canOpenDesktop:
      !computer.isLocal && computer.phase === "connected" && input.canOpenDesktop === true,
    canManageDevices,
  };
}

export function buildWorkComputerActionItems(
  capabilities: WorkComputerCapabilities,
  resolve: MessageResolver = m,
): readonly ContextMenuItem<WorkComputerActionId>[] {
  const items: ContextMenuItem<WorkComputerActionId>[] = [];
  if (capabilities.canRemoteControl) {
    items.push({
      id: "remote-control",
      label: resolve(msg("Remote control")),
      icon: "monitor",
    });
  }
  if (capabilities.canViewOnly) {
    items.push({
      id: "view-only",
      label: resolve(msg("View only")),
      icon: "eye",
    });
  }
  if (capabilities.canTransferFiles) {
    items.push({
      id: "transfer-files",
      label: resolve(msg("Transfer files")),
      icon: "folder-sync",
    });
  }
  if (capabilities.canRemoteTerminal) {
    items.push({
      id: "remote-terminal",
      label: resolve(msg("Remote terminal")),
      icon: "terminal",
    });
  }
  if (capabilities.canOpenDesktop) {
    items.push({
      id: "open-desktop",
      label: resolve(msg("Open desktop")),
      icon: "monitor-up",
    });
  }
  if (capabilities.canCheckAgain) {
    items.push({
      id: "check-again",
      label: resolve(msg("Check again")),
      icon: "refresh-cw",
    });
  }
  if (capabilities.canManageDevices) {
    items.push({
      id: "manage-devices",
      label: resolve(msg("Manage devices")),
      icon: "settings",
      ...(items.length > 0 ? { separatorBefore: true } : {}),
    });
  }
  return items;
}
