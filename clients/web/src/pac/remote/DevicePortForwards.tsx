import { trackSubmission } from "../submissionAnalytics";

import { TouchLoading } from "../cache/PhoneLoading";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { NODES, NODES_V2, type DeviceDetail, type DeviceForward } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, NetworkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { MenuItem } from "~/components/ui/menu";
import { useEnvironmentScope } from "~/state/session";
import type { PacApi } from "../api";
import { clientId, currentPacApi, usePacCachedRead } from "../cache/pacCache";
import { CopyPillButton, InlineError, PillButton } from "../settings/ui";
import { usePacApiFor } from "../usePacApi";
import { canChangeForward, devicePortState, type DevicePortState } from "./deviceForwards.logic";

type Devices = { devices: DeviceDetail[] };
interface Target {
  readonly environmentId: EnvironmentId;
  readonly deviceId: string;
}

function useForwardApi(environmentId: EnvironmentId) {
  const api = usePacApiFor(environmentId);
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return read && operate ? api : null;
}

function useHardware(api: PacApi | null) {
  return usePacCachedRead<Devices>({
    api,
    path: NODES.list,
    scope: null,
    persist: false,
    timeoutMs: 10_000,
    reportRefreshErrors: true,
  });
}

function hasPorts(state: DevicePortState | null) {
  return state !== null && (state.ports.length > 0 || state.active.length > 0);
}

function approvedDevices(devices: readonly DeviceDetail[] | undefined) {
  if (!Array.isArray(devices)) return [];
  return devices
    .map((device: DeviceDetail) => devicePortState(devices, device?.deviceId))
    .filter((state): state is DevicePortState => hasPorts(state));
}

/** An SSH target and a hardware channel have separate identities. Only the ACO is shared. */
export function ForwardMenuItem(props: {
  readonly environmentId: EnvironmentId;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const api = useForwardApi(props.environmentId);
  const list = useHardware(api);
  if (!api || list.loading || list.error || !approvedDevices(list.data?.devices).length)
    return null;
  return (
    <MenuItem onClick={props.onClick}>
      <NetworkIcon />
      {gt`Port forwarding`}
    </MenuItem>
  );
}

export function HardwareForwardButton(
  props: Target & { readonly devices: readonly DeviceDetail[] },
) {
  const gt = useGT();
  const api = useForwardApi(props.environmentId);
  const [open, setOpen] = useState(false);
  if (!api || !hasPorts(devicePortState(props.devices, props.deviceId))) return null;
  return (
    <div>
      <PillButton onClick={() => setOpen(true)}>
        <NetworkIcon />
        {gt`Port forwarding`}
      </PillButton>
      {open && <DeviceForwardDialog {...props} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function DeviceForwardDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly deviceId?: string;
  readonly onClose: () => void;
}) {
  const api = useForwardApi(props.environmentId);
  if (!api) return null;
  return (
    <ForwardPanel
      key={JSON.stringify([props.environmentId, props.deviceId, clientId(api)])}
      api={api}
      initialDeviceId={props.deviceId}
      onClose={props.onClose}
    />
  );
}

function ForwardPanel({
  api,
  initialDeviceId,
  onClose,
}: {
  readonly api: PacApi;
  readonly initialDeviceId: string | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const list = useHardware(api);
  const [deviceId, setDeviceId] = useState(initialDeviceId);
  const state = deviceId ? devicePortState(list.data?.devices, deviceId) : null;
  const choices = deviceId ? [] : approvedDevices(list.data?.devices);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a closed dialog or replaced lease must cancel a pending device check
  useEffect(() => () => pending.current?.abort(), []);

  const change = async (action: number | DeviceForward) => {
    if (
      !deviceId ||
      pending.current ||
      list.loading ||
      list.error ||
      !canChangeForward(state, action)
    )
      return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    setConfirm(null);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    try {
      // Recheck the live grant and call ID. No name lookup, grant changes or custom bind address.
      const latest = await api.get<Devices>(NODES.list, { signal });
      if (!signal.aborted && currentPacApi(api) === api) {
        if (!canChangeForward(devicePortState(latest?.devices, deviceId), action)) {
          setError(gt`Check the device before trying again.`);
        } else if (typeof action === "number") {
          await trackSubmission(api, "device_forward_create", () =>
            api.post(NODES_V2.forwards, { deviceId, port: action }, { signal }),
          );
        } else {
          await trackSubmission(api, "device_forward_remove", () =>
            api.delete(NODES_V2.forward(action.callId), { signal }),
          );
        }
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause);
    }
    pending.current = null;
    setBusy(false);
    if (!controller.signal.aborted && currentPacApi(api) === api) list.reload();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{gt`Port forwarding`}</DialogTitle>
          <DialogDescription>
            {deviceId
              ? gt`ACO opens a local port on 127.0.0.1 for each device port you select.`
              : gt`Choose an authorized device on this cloud computer.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-sm">
            {list.loading ? (
              <p role="status">
                <TouchLoading />
              </p>
            ) : list.error ? (
              <InlineError error={list.error} />
            ) : !deviceId ? (
              choices.length ? (
                choices.map((choice) => (
                  <button
                    type="button"
                    className="flex items-center gap-3 rounded-xl bg-foreground/4 p-3 text-left hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    key={choice.deviceId}
                    onClick={() => setDeviceId(choice.deviceId)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{choice.name}</span>
                      <span className="block break-all font-mono text-xs text-muted-foreground">
                        {choice.deviceId}
                      </span>
                    </span>
                    <ChevronRightIcon className="size-4" />
                  </button>
                ))
              ) : (
                <p>{gt`No ports are approved for forwarding on this device.`}</p>
              )
            ) : !state ? (
              <p role="alert">{gt`Connection unverified`}</p>
            ) : (
              <>
                <div>
                  <p className="truncate font-semibold">{state.name}</p>
                  <p className="select-text break-all font-mono text-xs text-muted-foreground">
                    {state.deviceId}
                  </p>
                </div>
                {!hasPorts(state) && (
                  <p>{gt`No ports are approved for forwarding on this device.`}</p>
                )}
                {state.active.map((item) => {
                  const address = "127.0.0.1:" + item.localPort;
                  return (
                    <div
                      key={item.callId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-foreground/4 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
                        <span>{item.port}</span>
                        <span aria-hidden>→</span>
                        <span className="select-text">{address}</span>
                        <CopyPillButton compact text={address} ariaLabel={gt`Copy address`} />
                      </div>
                      {confirm === item.callId ? (
                        <div className="flex gap-1">
                          <PillButton tone="ghost" onClick={() => setConfirm(null)}>
                            {(gt`Cancel`)}
                          </PillButton>
                          <PillButton
                            tone="danger"
                            onClick={() => void change(item)}
                          >{gt`Confirm`}</PillButton>
                        </div>
                      ) : (
                        <PillButton
                          disabled={busy}
                          onClick={() => setConfirm(item.callId)}
                        >{gt`Stop forwarding`}</PillButton>
                      )}
                    </div>
                  );
                })}
                {state.ports.map((port) => (
                  <div
                    key={port}
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-foreground/10 pt-3"
                  >
                    <span className="font-mono text-sm tabular-nums">{port}</span>
                    <PillButton
                      disabled={busy}
                      onClick={() => void change(port)}
                    >{gt`Forward port`}</PillButton>
                  </div>
                ))}
              </>
            )}
            <InlineError error={error} />
          </div>
        </DialogPanel>
        <DialogFooter>
          {!initialDeviceId && deviceId && (
            <PillButton
              tone="ghost"
              disabled={busy}
              onClick={() => {
                setConfirm(null);
                setError(null);
                setDeviceId(undefined);
              }}
            >{gt`Back`}</PillButton>
          )}
          <PillButton
            tone="ghost"
            disabled={busy || list.loading}
            onClick={() => {
              setConfirm(null);
              setError(null);
              list.reload();
            }}
          >{gt`Refresh`}</PillButton>
          <PillButton disabled={busy} onClick={onClose}>{gt`Close`}</PillButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
