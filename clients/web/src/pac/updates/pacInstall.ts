import type { DesktopUpdateActionResult } from "@t3tools/contracts";
import { pacInstallReason } from "@t3tools/pac-bridge";
import { msg } from "gt-react";

import { getDesktopUpdateActionError } from "~/components/desktopUpdate.logic";
import { m } from "~/i18n/messages";

export function pacOfferChangedText() {
  return m(msg("The PAC App update changed. Review the available version before restarting."));
}

export function pacInstallError(result: DesktopUpdateActionResult, expected: string) {
  const reason = pacInstallReason(result.state?.message);
  if (reason === "busy")
    return m(msg("A cloud update is pending. Check its progress before restarting PAC App."));
  if (reason === "missing")
    return m(msg("The downloaded update is missing. Download it again before restarting."));
  if (reason === "unavailable")
    return m(msg("Could not verify this PAC App update. Check for updates again."));
  if (reason === "changed" || (result.completed && result.state?.downloadedVersion !== expected))
    return pacOfferChangedText();
  return getDesktopUpdateActionError(result);
}
