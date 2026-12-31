import type { PacConnectionMode, PacRouteInfo } from "@t3tools/pac-bridge";
import { useEffect, useRef, useState } from "react";

import { getDocumentActivity } from "~/lib/documentActivity";
import { pacBridge } from "../account/pacAccountStore";
import type { ConnectionReadout } from "../desktop/desktop.logic";
import { useDocumentVisible } from "../useDocumentVisible";

const ROUTE_REFRESH_MS = 15_000;
const LIVE_READOUT_REFRESH_MS = 2_000;

type PeerTraffic = NonNullable<ConnectionReadout["traffic"]>;

// Auto can use a relay. A direct path can never belong to a relay-only session.
function currentRoute(
  info: PacRouteInfo | null | undefined,
  computerId: string | null,
  mode: PacConnectionMode | "switching" | null,
) {
  if (!info?.mode || info.computerId !== computerId || (mode && mode !== info.mode)) return null;
  if (info.mode === "gateway" && info.path === "direct") return null;
  return info;
}

/** Recovery requests passive reads on its own schedule. Live views also sample peer traffic. */
export function useRouteInfo(
  computerId: string | null,
  mode: PacConnectionMode | "switching" | null,
  sampling: "live" | "periodic" | "snapshot" | "passive",
) {
  const visible = useDocumentVisible();
  const active = visible || sampling === "snapshot" || sampling === "passive";
  const refresh = useRef<(() => void) | null>(null);
  const [sample, setSample] = useState<{ info: PacRouteInfo; traffic: PeerTraffic | null } | null>(
    null,
  );
  // Drop the previous reading immediately, even if the user switches back before the next reply.
  if (sample && !currentRoute(sample.info, computerId, mode)) setSample(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- samples route latency and peer counters from the desktop bridge
  useEffect(() => {
    const bridge = pacBridge();
    if (!active || !computerId || mode === "switching" || !bridge?.getRouteInfo) return;
    const liveReadout = sampling === "live";
    let round = 0;
    let timer: number | undefined;
    let lastPing = -Infinity;
    let previous: { at: number; rx: number; tx: number } | null = null;
    let lastInfo: PacRouteInfo | null = null;
    const liveGateway = () =>
      liveReadout &&
      (lastInfo?.path === "gateway" || lastInfo?.relayRegion === "PAC 443") &&
      getDocumentActivity().visible;
    const read = async () => {
      round += 1;
      const mine = round;
      const passive =
        sampling === "passive" ||
        (liveReadout && !liveGateway() && performance.now() - lastPing < ROUTE_REFRESH_MS);
      if (!passive) lastPing = performance.now();
      const result = await bridge.getRouteInfo(computerId, passive).catch(() => null);
      if (mine !== round) return;
      const info = currentRoute(result, computerId, mode);
      const at = performance.now();
      const current =
        info?.path === "direct" && info.rxBytes !== undefined && info.txBytes !== undefined
          ? { at, rx: info.rxBytes, tx: info.txBytes }
          : null;
      const seconds = previous ? (at - previous.at) / 1000 : 0;
      const traffic =
        current &&
        previous &&
        seconds > 0 &&
        seconds < 8 &&
        current.rx >= previous.rx &&
        current.tx >= previous.tx
          ? { down: (current.rx - previous.rx) / seconds, up: (current.tx - previous.tx) / seconds }
          : null;
      previous = current;
      if (
        info &&
        passive &&
        lastInfo?.path === info.path &&
        lastInfo.relayRegion === info.relayRegion
      ) {
        lastInfo = { ...info, latencyMs: lastInfo.latencyMs };
      } else lastInfo = info;
      setSample(lastInfo ? { info: lastInfo, traffic } : null);
      if (sampling === "snapshot" || sampling === "passive") return;
      timer = window.setTimeout(
        read,
        (liveReadout && info?.path === "direct") || liveGateway()
          ? LIVE_READOUT_REFRESH_MS
          : ROUTE_REFRESH_MS,
      );
    };
    if (sampling === "passive") refresh.current = () => void read();
    void read();
    return () => {
      round += 1;
      refresh.current = null;
      window.clearTimeout(timer);
    };
  }, [computerId, mode, sampling, active]);
  return { sample, refresh };
}
