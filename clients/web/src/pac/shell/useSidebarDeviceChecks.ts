import type { EnvironmentId } from "@t3tools/contracts";
import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import { useEffect, useRef, useState } from "react";

import type { PacApi } from "../api";
import { deviceLinkStore, type DeviceLinkCheck } from "../settings/useVerifiedDeviceLinks";

type DevicePhase = "unverified" | "checking" | "check-failed" | "connected";

/** A device can be reached through any of the cloud computers that host its projects. */
export function deviceGroupPhase(current: DevicePhase, previous?: DevicePhase): DevicePhase {
  if (!previous) return current;
  if (previous === "connected" || current === "connected") return "connected";
  if (previous === "checking" || current === "checking") return "checking";
  if (previous === "check-failed" || current === "check-failed") return "check-failed";
  return "unverified";
}

export function useSidebarDeviceChecks(hosts: ReadonlyMap<EnvironmentId, PacApi>) {
  const watches = useRef(new Map<PacApi, () => void>());
  const [checks, setChecks] = useState(new Map<PacApi, DeviceLinkCheck | null>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe only to the current hosts without restarting unchanged probes.
  useEffect(() => {
    const clients = new Set(hosts.values());
    for (const [api, stop] of watches.current) {
      if (clients.has(api)) continue;
      stop();
      watches.current.delete(api);
      setChecks((current) => {
        const next = new Map(current);
        next.delete(api);
        return next;
      });
    }
    for (const api of clients) {
      if (watches.current.has(api)) continue;
      const store = deviceLinkStore(api);
      const update = () => {
        const check = store.getSnapshot();
        setChecks((current) => new Map(current).set(api, check));
      };
      watches.current.set(api, store.subscribe(update));
      update();
    }
  }, [hosts]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop SSH checks when the sidebar unmounts
  useEffect(() => {
    const active = watches.current;
    return () => {
      for (const stop of active.values()) stop();
      active.clear();
    };
  }, []);

  function snapshot(id: EnvironmentId): DeviceLinkCheck | null {
    const api = hosts.get(id);
    if (!api) return null;
    return checks.get(api) ?? deviceLinkStore(api).getSnapshot();
  }

  function device(id: EnvironmentId, deviceId: string): PacLinkedDevice | null {
    const state = snapshot(id)?.state;
    if (!state?.available) return null;
    return state.devices.find((candidate) => candidate.id === deviceId) ?? null;
  }

  function canPrepareScreen(id: EnvironmentId): boolean {
    return snapshot(id)?.state?.canPrepareScreen === true;
  }

  function phase(id: EnvironmentId, deviceId: string): DevicePhase {
    if (!hosts.has(id)) return "unverified";
    const check = snapshot(id);
    if (!check) return "checking";
    const { state } = check;
    const candidate = state?.available && state.devices.find((entry) => entry.id === deviceId);
    if (
      candidate &&
      candidate.node &&
      candidate.online &&
      candidate.ready &&
      candidate.controlEnabled
    ) {
      return "connected";
    }
    return check.retrying ? "checking" : "check-failed";
  }

  function retry(ids: ReadonlySet<EnvironmentId>) {
    for (const id of ids) {
      const api = hosts.get(id);
      if (api) deviceLinkStore(api).retry();
    }
  }
  return { phase, device, canPrepareScreen, retry };
}
