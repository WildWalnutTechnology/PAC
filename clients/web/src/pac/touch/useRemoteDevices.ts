import { COMPUTER, type ComputerStatus } from "@t3tools/pac-contracts";

import { usePacSnapshot } from "../account/pacAccountStore";
import type { PacApi } from "../api";
import { useDesktopWidget } from "../desktop/useDesktopWidget";
import { deviceLinkStore, useDeviceLinkCheck } from "../settings/useVerifiedDeviceLinks";
import {
  buildPacWorkDevices,
  localDeviceIdentity,
  withMobilePeers,
} from "../workspace/computerLink.logic";

/** Both Today and Device Control use the same verified links. A hidden pane passes null. */
export function useRemoteDevices(api: PacApi | null) {
  const check = useDeviceLinkCheck(api);
  const localNode = usePacSnapshot()?.deviceNode;
  const state = withMobilePeers(check?.state ?? null, localNode?.devices);
  const devices = state?.available
    ? buildPacWorkDevices(state, localDeviceIdentity(localNode)).filter((device) => !device.isLocal)
    : [];
  const loading = Boolean(api && (!check || check.retrying));
  const error = Boolean(api && check && !check.state && !check.retrying);
  const live = Boolean(api && !error && !loading);
  const retry = () => {
    if (api) deviceLinkStore(api).retry();
  };
  return { devices, loading, error, live, retry, canTransfer: state?.canPinDeviceFiles === true };
}

export function useCloudDesktop(api: PacApi | null) {
  const desktop = useDesktopWidget<ComputerStatus>(api, COMPUTER.status, 30_000);
  const cloudReady = Boolean(
    api &&
    !desktop.error &&
    (desktop.value?.state === "idle" ||
      desktop.value?.state === "starting" ||
      desktop.value?.state === "running"),
  );
  return { desktop, cloudReady };
}
