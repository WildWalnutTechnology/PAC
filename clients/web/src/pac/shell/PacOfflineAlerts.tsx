import { NOTIFICATIONS, type PacNotificationPrefsInfo } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { useEnvironments } from "~/state/environments";

import { savedPacEnvironments } from "../account/PacAccountHost";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import type { PacApi } from "../api";
import { pacCache } from "../cache/pacCache";
import { bridgeComputerFor } from "../settings/data.logic";
import { notificationPrefsKey, showPacSystemNotification } from "../settings/notificationPrefs";
import { OFFLINE_ALERT_MS } from "../settings/notificationPrefs.logic";
import { usePacApisFor, usePacComputer } from "../usePacApi";
import type { PacComputer } from "../workspace/computers.logic";

/** Keep each timer alive across workspace switches, but only while the account owns the computer. */
export function PacOfflineAlerts() {
  const { computer: active, computers } = usePacComputer();
  const snapshot = usePacSnapshot();
  const { environments } = useEnvironments("all");
  const desktop = pacBridge() !== null;
  const saved = savedPacEnvironments(environments);
  // An unbound browser can run PAC on localhost. It needs preferences too.
  const sources = computers.filter(
    (computer) =>
      !desktop ||
      (!computer.isLocal &&
        snapshot?.account.status === "signed-in" &&
        snapshot.computersLoaded &&
        bridgeComputerFor(computer.environmentId, saved, snapshot.computers) !== null),
  );
  const apis = usePacApisFor(sources.map((computer) => computer.environmentId));
  return sources.map((computer) => (
    <PacOfflineAlert
      key={computer.environmentId}
      computer={computer}
      api={apis.get(computer.environmentId) ?? null}
      active={active?.environmentId === computer.environmentId}
    />
  ));
}

export function PacOfflineAlert({
  computer,
  api,
  active,
}: {
  readonly computer: PacComputer;
  readonly api: PacApi | null;
  readonly active: boolean;
}) {
  const gt = useGT();
  const online = computer.status === "online";
  const seenOnline = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const prefsKey = notificationPrefsKey(computer.environmentId);
  const refresh = useEffectEvent((client: PacApi, key: string) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const before = pacCache.read(key);
    void client
      .get<PacNotificationPrefsInfo>(NOTIFICATIONS.preferences, { signal: controller.signal })
      .then((prefs) => {
        // A settings save or a newer read wins over this background request.
        if (!controller.signal.aborted && pacCache.read(key) === before) pacCache.write(key, prefs);
      })
      .catch(() => {
        // Keep the last known preferences while the computer is unreachable.
      })
      .finally(() => {
        if (pending.current === controller) pending.current = null;
      });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each connection refreshes its own preferences, even when the workspace is in the background.
  useEffect(() => {
    if (!online || !api) return;
    refresh(api, prefsKey);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [api, prefsKey, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returning asks again, but leaving the workspace must not cancel a refresh in flight.
  useEffect(() => {
    if (active && online && api) refresh(api, prefsKey);
  }, [active, api, prefsKey, online]);

  const notify = useEffectEvent(() => {
    showPacSystemNotification(
      { event: "computer-offline", environmentId: computer.environmentId },
      gt`Computer offline`,
      gt`${{ name: computer.label }} has been unreachable for 5 minutes.`,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- alert once per uninterrupted outage, cancelling on reconnection, removal or sign-out.
  useEffect(() => {
    if (computer.isLocal) return;
    if (online) {
      seenOnline.current = true;
      return;
    }
    if (!seenOnline.current) return;
    const timer = setTimeout(notify, OFFLINE_ALERT_MS);
    return () => clearTimeout(timer);
  }, [computer.isLocal, online]);
  return null;
}
