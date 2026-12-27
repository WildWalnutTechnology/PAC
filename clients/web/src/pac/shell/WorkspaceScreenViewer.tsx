import { useGT } from "gt-react";
import { ComputerWindow } from "../desktop/ComputerWindow";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { DeviceControlPanel } from "../workspace/DeviceControlPanel";
import { RemoteUnavailable } from "../remote/RemoteUnavailable";
import { usePacApiFor } from "../usePacApi";
import { PacAppSurface } from "../workspace/PacAppSurface";
import type { WorkspaceScreenTarget } from "./WorkspaceScreen";

export default function WorkspaceScreenViewer({
  target,
  onClose,
}: {
  target: WorkspaceScreenTarget;
  onClose: () => void;
}) {
  const gt = useGT();
  const api = usePacApiFor(target.environmentId);
  if (target.kind === "device")
    return (
      <DeviceControlPanel
        environmentId={target.environmentId}
        deviceId={target.deviceId}
        onClose={onClose}
      />
    );
  if (!api) return <RemoteUnavailable device={target.computer.label} reason="computer-offline" />;
  if (target.threadRef)
    return (
      <PacAppSurface
        threadRef={target.threadRef}
        visible
        onClose={onClose}
        surface={{
          kind: "pac-app",
          id: `pac-app:${PAC_APP_IDS.computer}`,
          appId: PAC_APP_IDS.computer,
          title: gt`Agent computer`,
        }}
      />
    );
  return <ComputerWindow visible compact api={api} environmentId={target.environmentId} />;
}
