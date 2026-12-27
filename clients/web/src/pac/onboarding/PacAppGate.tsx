import { useEffect, type ReactNode } from "react";
import { DesktopSessions } from "../desktop/DesktopSessions";
import { isPacProduct } from "../product";
import { PacOfflineAlerts } from "../shell/PacOfflineAlerts";
import { trackPhoneTextSize, usePacCompact } from "../shell/pacPhone";
import { ThemeSkinProvider } from "../themes/ThemeSkinProvider";
import { WebGate } from "../web/WebGate";

/** The route authenticates the browser with this server before the workspace mounts. */
export function PacAppGate(props: {
  readonly children: ReactNode;
  readonly authenticated: boolean;
}) {
  if (!isPacProduct()) return props.children;
  return (
    <ThemeSkinProvider>
      <PhoneTextSize />
      {props.authenticated && <PacOfflineAlerts />}
      <WebGate authenticated={props.authenticated}>
        <DesktopSessions>{props.children}</DesktopSessions>
      </WebGate>
    </ThemeSkinProvider>
  );
}

function PhoneTextSize() {
  const compact = usePacCompact();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirror WKWebView Dynamic Type for gates, the shell and portals
  useEffect(() => {
    if (compact) return trackPhoneTextSize(document.documentElement);
  }, [compact]);
  return null;
}
