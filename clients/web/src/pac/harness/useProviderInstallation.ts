import { appUsage } from "../analytics";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ProviderInstallState,
  ServerProvider,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { isInstallRunning } from "~/onboarding/welcomeSetup.logic";

type Action = "start" | "cancel" | "remove";
export type InstallCheck = "installed" | "missing" | "unconfirmed";

export function useCheckInstallation(environmentId: EnvironmentId, instanceId: ProviderInstanceId) {
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (): Promise<InstallCheck> => {
    const result = await settlePromise(() =>
      refresh({ environmentId, input: { instanceId, fresh: true } }),
    );
    if (result._tag === "Failure" || result.value._tag === "Failure") return "unconfirmed";
    const response = result.value.value;
    const checked = response.checkedInstallation;
    if (checked && checked.instanceId !== instanceId) return "unconfirmed";
    // Older servers may only publish detections via the provider subscription.
    const detected = checked ?? response.providers.find((entry) => entry.instanceId === instanceId);
    if (!detected) return "unconfirmed";
    return detected.installed ? "installed" : "missing";
  };
}

// Older servers share an unlabelled stream. Only a start reply ties its operation to this row.
export function ownsInstallation(
  state: ProviderInstallState | null,
  instanceId: ProviderInstanceId,
  startedId: string | null | undefined,
) {
  return state?.ownerInstanceId === undefined
    ? !!state?.operationId && state.operationId === startedId
    : state.ownerInstanceId === instanceId;
}

export function useProviderInstallation(
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
  provider: ServerProvider,
) {
  const gt = useGT();
  const messages = useMessages();
  const target = { environmentId, input: { instanceId } };
  const query = useEnvironmentQuery(serverEnvironment.providerInstallState(target), messages);
  const options = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderInstall, options);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderInstall, options);
  const remove = useAtomCommand(serverEnvironment.removeProviderInstallation, options);
  const verify = useCheckInstallation(environmentId, instanceId);
  const check = useEffectEvent(async () => ({
    checkedAt: provider.checkedAt,
    outcome: await verify(),
  }));
  const busy = useRef(false);
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bridge the gap until the subscription advances, without overwriting a newer status.
  const [reply, setReply] = useState<{
    readonly action: Action;
    readonly before: ProviderInstallState;
    readonly result: ProviderInstallState;
  } | null>(null);
  const current = reply && reply.before === query.data ? reply.result : query.data;
  const active = isInstallRunning(current);
  const owned = ownsInstallation(
    current,
    instanceId,
    reply?.action === "start" ? reply.result.operationId : null,
  );
  const canCancel = active && owned && !!current?.operationId;
  const other = current?.ownerInstanceId !== undefined && !owned;

  // A script finishing does not tell us whether this instance can resolve the CLI on its PATH.
  const [checked, setChecked] = useState<{
    id: string;
    outcome: InstallCheck;
    checkedAt: ServerProvider["checkedAt"];
  } | null>(null);
  const checkId =
    owned && current?.phase === "succeeded" && provider.enabled && !provider.installed
      ? current.operationId
      : null;
  const verifying = checkId !== null && checked?.id !== checkId;
  const outcome =
    checked?.id === checkId && checked.checkedAt === provider.checkedAt ? checked.outcome : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-probe this instance when its installation stream reports success
  useEffect(() => {
    if (!verifying) return;
    let stale = false;
    void check().then((result) => {
      if (!stale) setChecked({ id: checkId, ...result });
    });
    return () => {
      stale = true;
    };
  }, [checkId, verifying]);
  const installation: ProviderInstallState | null =
    current && verifying
      ? { ...current, phase: "verifying" }
      : current && other && !active && current.phase !== "idle"
        ? { ...current, phase: "idle", message: null }
        : current;

  async function run(action: Action) {
    const before = query.data;
    if (busy.current || !before || query.error) return;
    const operationId = current?.operationId;
    let request;
    if (action === "cancel") {
      if (!canCancel || !operationId) return;
      request = () => cancel({ environmentId, input: { instanceId, operationId } });
    } else {
      if (active || verifying || (action === "start" && outcome === "installed")) return;
      request = action === "remove" ? () => remove(target) : () => start(target);
    }

    busy.current = true;
    if (action === "start") appUsage(environmentId).action("agent_install_requested");
    setPending(action);
    setError(null);
    const settled = await settlePromise(request);
    busy.current = false;
    setPending(null);
    if (settled._tag === "Failure") {
      setError(gt`Provider setup failed. Try again.`);
      return;
    }
    const result = settled.value;
    if (result._tag === "Success") {
      setReply({ action, before, result: result.value });
    } else if (!isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(thrownErrorMessage(cause, messages) || gt`Provider setup failed.`);
    }
  }

  return {
    query,
    installation,
    pending,
    error:
      error ??
      (outcome === "unconfirmed" ? gt`Could not check the cloud computer. Try again.` : null),
    run,
    confirmed: outcome === "installed",
    recheck: () => setChecked(null),
    canCancel,
    waiting: other && active,
    installActive: pending === "start" || pending === "cancel" || active || verifying,
  };
}
