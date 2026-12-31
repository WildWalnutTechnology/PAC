import type { DesktopUpdateState } from "@t3tools/contracts";

import { APP_STAGE_LABEL, APP_VERSION } from "~/branding";

// The desktop updater is authoritative for both PAC builds. APP_VERSION also
// identifies the server protocol in development, so never use it for compatibility.
export function pacAppVersionLabel(desktop: DesktopUpdateState | null) {
  if (APP_STAGE_LABEL === "Dev" && typeof window !== "undefined" && window.desktopBridge?.pac) {
    return desktop ? `${desktop.currentVersion} (Dev)` : "…";
  }
  return desktop?.currentVersion ?? APP_VERSION;
}
