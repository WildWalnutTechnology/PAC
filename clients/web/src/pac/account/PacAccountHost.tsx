import { EnvironmentId } from "@t3tools/contracts";
import { type PacComputer } from "@t3tools/pac-bridge";
import * as Option from "effect/Option";
import { T } from "gt-react";
import { useEffect } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { type EnvironmentPresentation, useEnvironments } from "~/state/environments";

import {
  connectComputer,
  connectDirect,
  dismissNotice,
  enableGatewayThenConnect,
  removeEnvironment,
  usePacConnection,
  syncRegistrations,
  wakeRegistrations,
} from "../connection/computerActions";
import {
  isPacComputerAlias,
  planComputerSync,
  type SavedPacEnvironment,
} from "../connection/computerSync.logic";
import { useRelayDeviceNotice } from "../connection/useConnectionModeChange";
import { pacBridge, usePacSnapshot } from "./pacAccountStore";

const REFRESH_ON_FOCUS_AFTER_MS = 30_000;

export function savedPacEnvironments(
  environments: ReadonlyArray<EnvironmentPresentation>,
): ReadonlyArray<SavedPacEnvironment> {
  return environments.flatMap((environment) => {
    const profile = Option.getOrNull(environment.entry.profile);
    if (profile?._tag !== "SshConnectionProfile") return [];
    const alias = profile.target.alias;
    return isPacComputerAlias(alias) ? [{ environmentId: environment.environmentId, alias }] : [];
  });
}

/**
 * Mounted once by the App-level gate (PacAppGate), behind the sign-in screens and the App alike.
 * Keeps the saved SSH environments equal to the account's computers and hosts the notice shown
 * before a first direct connection.
 */
export function PacAccountHost() {
  const snapshot = usePacSnapshot();
  const { environments, isReady } = useEnvironments();
  const acknowledged = usePacConnection((state) => state.acknowledged);
  const attempts = usePacConnection((state) => state.attempts);
  const saved = savedPacEnvironments(environments);
  const plan = isReady
    ? planComputerSync({
        snapshot,
        saved,
        acknowledged,
        settled: new Set(Object.keys(attempts)),
      })
    : { connect: [], remove: [] };
  const connectIds = plan.connect.map((computer) => computer.id).join(" ");
  const removeIds = plan.remove.join(" ");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels old-policy attempts and hands saved computers to the environment runtime
  useEffect(() => {
    syncRegistrations(snapshot, saved);
  }, [snapshot, saved]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the account's computers with the connection runtime and removes the ones it lost
  useEffect(() => {
    for (const computerId of connectIds.split(" ").filter(Boolean))
      void connectComputer(computerId);
  }, [connectIds]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes saved environments whose computer is no longer the account's
  useEffect(() => {
    for (const environmentId of removeIds.split(" ").filter(Boolean)) {
      void removeEnvironment(EnvironmentId.make(environmentId));
    }
  }, [removeIds]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a computer bought or removed on the website shows up when the window is focused again
  useEffect(() => {
    let refreshedAt = Date.now();
    const onVisible = () => {
      if (document.visibilityState === "visible") wakeRegistrations();
    };
    const onFocus = () => {
      const refreshingList = wakeRegistrations();
      if (refreshingList || Date.now() - refreshedAt < REFRESH_ON_FOCUS_AFTER_MS) return;
      refreshedAt = Date.now();
      void pacBridge()
        ?.refreshComputers()
        .catch(() => undefined);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", wakeRegistrations);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", wakeRegistrations);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return <DirectConnectionNotice computers={snapshot?.computers ?? []} />;
}

function DirectConnectionNotice({ computers }: { readonly computers: ReadonlyArray<PacComputer> }) {
  const deviceNotice = useRelayDeviceNotice();
  const noticeFor = usePacConnection((state) => state.noticeFor);
  const computer =
    computers.find((entry) => entry.id === noticeFor && entry.connectionMode === "direct") ?? null;
  return (
    <AlertDialog
      open={computer !== null}
      onOpenChange={(open) => {
        if (!open) dismissNotice();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Choose a connection mode</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {computer?.directConfirmationRequired ? (
              <strong className="block">{computer.label}</strong>
            ) : null}
            {deviceNotice ?? (
              <T>
                Auto tries a direct connection first and uses PAC Channel if needed. This can reveal
                your public IP to the cloud computer and agents with root access. PAC Channel skips
                direct connections and may be slower.
              </T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="ghost" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            variant="outline"
            onClick={() => {
              if (computer) void enableGatewayThenConnect(computer.id);
            }}
          >
            <T>PAC Channel</T>
          </Button>
          <Button
            onClick={() => {
              if (computer) void connectDirect(computer.id);
            }}
          >
            <T>Auto</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
