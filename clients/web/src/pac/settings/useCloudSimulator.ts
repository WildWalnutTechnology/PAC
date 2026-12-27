import {
  CLOUD_SIMULATOR,
  type CloudSimulatorInstallRequest,
  type CloudSimulatorStatus,
} from "@t3tools/pac-contracts";
import { useEffect, useState } from "react";

import type { PacApi } from "../api";
import { DEVICE_RECHECK_MS, recentDeviceRead } from "./recentDeviceRead";

const simulatorStatus = recentDeviceRead(
  (api: PacApi) =>
    api.get<CloudSimulatorStatus>(CLOUD_SIMULATOR.status, { signal: AbortSignal.timeout(15_000) }),
  DEVICE_RECHECK_MS,
);

export interface CloudSimulatorTarget {
  readonly id: string;
  readonly name: string;
  readonly api: PacApi | null;
  readonly canManage: boolean;
}

type InstallAction = "install" | "remove";
type StatusRead =
  | { readonly status: CloudSimulatorStatus; readonly error?: never }
  | { readonly status?: never; readonly error: unknown };

export function useCloudSimulator(target: CloudSimulatorTarget | null) {
  const api = target?.api ?? null;
  const [checkId, setCheckId] = useState(0);
  const [reading, setReading] = useState<{
    readonly api: PacApi;
    readonly checkId: number;
    readonly result: StatusRead;
  } | null>(null);
  const [action, setAction] = useState<{
    readonly api: PacApi;
    readonly kind: InstallAction;
    readonly pending: boolean;
    readonly error: unknown;
  } | null>(null);
  const result = reading?.api === api && reading.checkId === checkId ? reading.result : null;
  const currentAction = action?.api === api ? action : null;
  const status = result?.status;
  const state = status?.state;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks the selected VPS and follows its install after the dialog has been reopened
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const check = () => {
      void simulatorStatus.read(api).then(
        (status) => {
          if (controller.signal.aborted) return;
          setReading({ api, checkId, result: { status } });
          if (status?.state === "installing") {
            simulatorStatus.invalidate(api);
            timer = window.setTimeout(check, 2_000);
          }
        },
        (error: unknown) => {
          if (!controller.signal.aborted) setReading({ api, checkId, result: { error } });
        },
      );
    };
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) check();
    });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, checkId]);

  const recheck = () => {
    if (currentAction?.pending) return;
    if (api) simulatorStatus.invalidate(api);
    setAction(null);
    setCheckId((previous) => previous + 1);
  };

  const change = (kind: InstallAction) => {
    if (!api || !target?.canManage || currentAction?.pending) return;
    if (kind === "install" && state !== "ready" && state !== "failed") return;
    if (kind === "remove" && state !== "installed") return;
    const pending = { api, kind, pending: true, error: null };
    simulatorStatus.invalidate(api);
    setAction(pending);
    const request =
      kind === "install"
        ? api.post<CloudSimulatorStatus>(CLOUD_SIMULATOR.install, {
            acceptSdkTerms: true,
          } satisfies CloudSimulatorInstallRequest)
        : api.delete<CloudSimulatorStatus>(CLOUD_SIMULATOR.remove);
    void request.then(
      () => {
        simulatorStatus.invalidate(api);
        setAction((previous) => (previous === pending ? null : previous));
        setCheckId((previous) => previous + 1);
      },
      (error: unknown) => {
        setAction((previous) =>
          previous === pending ? { ...pending, pending: false, error } : previous,
        );
      },
    );
  };

  return {
    target,
    result,
    action: currentAction,
    installed: reading?.api === api && reading.result.status?.state === "installed",
    recheck,
    change,
  };
}

export type CloudSimulatorModel = ReturnType<typeof useCloudSimulator>;
