import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { isElectron } from "~/env";
import { useEnvironments } from "~/state/environments";

import { isPacProduct, isPacWeb } from "../product";
import { usePacSnapshot } from "../account/pacAccountStore";
import { pacLocalDeviceName } from "./panelSurfaces";
import { buildPacComputers, isLocalPacComputer, type PacComputer } from "./computers.logic";

/** Every environment this client knows, as the PAC workspace shows computers. */
export function usePacComputers(): PacComputer[] {
  const { environments } = useEnvironments("all");
  const snapshot = usePacSnapshot();
  const localDeviceName = snapshot === null ? null : pacLocalDeviceName(snapshot.deviceNode);
  const pageHostname = typeof window === "undefined" ? null : window.location.hostname;
  // The address names exactly the ACO serving this page, even with other saved connections.
  const web = isPacWeb();
  const visible = web
    ? environments.filter(
        (environment) => environment.entry.target._tag === "PrimaryConnectionTarget",
      )
    : environments;
  return buildPacComputers(
    visible.map((environment) => {
      const isLocal =
        !web &&
        isLocalPacComputer({
          isPrimary: environment.entry.target._tag === "PrimaryConnectionTarget",
          isDesktopLocal: isDesktopLocalConnectionTarget(environment.entry.target),
          isDesktopApp: isElectron,
          pageHostname,
        });
      return {
        environmentId: environment.environmentId,
        label: (web ? pageHostname : isLocal ? localDeviceName : null) ?? environment.label,
        connection: environment.connection,
        serverConfig: environment.serverConfig,
        isLocal,
        localAppHost:
          isLocal && isPacProduct() && typeof window !== "undefined" && !window.desktopBridge?.pac,
      };
    }),
  );
}
