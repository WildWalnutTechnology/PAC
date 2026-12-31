import type { DesktopUpdateState } from "@t3tools/contracts";
import { PAC_INSTALL_REASON, pacInstallReason } from "@t3tools/pac-bridge";
import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";

import type { ElectronDialog } from "../electron/ElectronDialog.ts";
import { m } from "../i18n/messages.ts";
import type { DesktopUpdates } from "../updates/DesktopUpdates.ts";
import { PAC_PRODUCT } from "./product.ts";

export function pacInstallWarning(message: string | null) {
  switch (pacInstallReason(message)) {
    case "busy":
      return m(msg("A cloud update is pending. Check its progress before restarting PAC."));
    case "missing":
      return m(msg("The downloaded update is missing. Download it again before restarting."));
    case "unavailable":
      return m(msg("Could not verify this PAC update. Check for updates again."));
    case "changed":
      return m(msg("The PAC update changed. Review the available version before restarting."));
    default:
      return message ?? m(msg("Could not check for updates."));
  }
}

export function readablePacInstallState(state: DesktopUpdateState): DesktopUpdateState {
  return pacInstallReason(state.message)
    ? { ...state, message: pacInstallWarning(state.message) }
    : state;
}

export const runMenuUpdate = Effect.fn("desktop.pac.menuUpdate")(function* (
  updates: DesktopUpdates["Service"],
  dialog: ElectronDialog["Service"],
  action: "download" | "install",
  version: string | null,
) {
  if (!PAC_PRODUCT) {
    yield* updates[action];
    return;
  }
  let failure: string | null = PAC_INSTALL_REASON.changed;
  if (version && action === "install") {
    const result = yield* updates.installPrepared(version);
    if (result.accepted && !result.failed) return;
    failure = result.state.message;
  } else if (version && (yield* updates.getState).availableVersion === version) {
    const result = yield* updates.download;
    if (result.completed && result.state.downloadedVersion === version) return;
    if (!result.completed) failure = result.state.message;
  }
  yield* dialog.showMessageBox({
    type: "warning",
    title: m(msg("Update check failed")),
    message: pacInstallWarning(failure),
    buttons: [m(msg("OK"))],
  });
});
