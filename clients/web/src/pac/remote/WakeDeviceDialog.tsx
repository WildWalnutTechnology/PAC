
import { trackScopedSubmission } from "../submissionAnalytics";

import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  PAC_WAKE_RESULTS,
  isScreenTargetId,
  normalizeWakeMac,
  type PacLinkedDevice,
  type PacWakeHelperState,
  type PacWakeResult,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useEffect, useId, useState } from "react";

import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useEnvironmentScope } from "~/state/session";

import { currentPacApi } from "../cache/pacCache";
import { remoteScreenBridge } from "../connection/remoteScreenAccess";
import { InlineError, PacSelect, PillButton } from "../settings/ui";
import { usePacApiFor } from "../usePacApi";
import { pacLinkPath } from "../workspace/computerLink.logic";
import { useRemoteHistoryKey } from "../workspace/remoteHistory";

export function canWakeDevice(device: Pick<PacLinkedDevice, "id">) {
  const bridge = remoteScreenBridge();
  return (
    isScreenTargetId(device.id) &&
    !bridge?.standaloneWindow &&
    typeof bridge?.wakeDevice === "function"
  );
}

function savedAddress(key: string | null) {
  try {
    return key && normalizeWakeMac(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

interface WakeProps {
  readonly device: PacLinkedDevice;
  readonly environmentId: EnvironmentId;
  readonly helpers?: readonly PacLinkedDevice[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function WakeDeviceDialog(props: WakeProps) {
  const user = useRemoteHistoryKey(props.environmentId);
  if (!props.open || !canWakeDevice(props.device)) return null;
  const key = JSON.stringify([user, props.environmentId, props.device.id]);
  return <WakeForm key={key} {...props} storageKey={user ? `pac:wake-mac:v1:${key}` : null} />;
}

function WakeForm({
  device,
  environmentId,
  helpers = [],
  open,
  onOpenChange,
  storageKey,
}: WakeProps & { readonly storageKey: string | null }) {
  const gt = useGT();
  const api = usePacApiFor(environmentId);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const options =
    api && operate && !device.online
      ? helpers.filter(
          (helper) =>
            helper.online &&
            helper.ready &&
            helper.controlEnabled &&
            helper.id !== device.id &&
            isScreenTargetId(helper.id) &&
            helpers.filter((other) => other.id === helper.id).length === 1,
        )
      : [];
  const [via, setVia] = useState("");
  const chosen = options.find((helper) => helper.id === via);
  const [grant, setGrant] = useState<PacWakeHelperState | null>(null);
  const field = useId();
  const [saved, setSaved] = useState(() => savedAddress(storageKey));
  const [address, setAddress] = useState(saved ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PacWakeResult | "storage" | "grant" | null>(null);
  const mac = normalizeWakeMac(address);
  const invalid = !via && address.trim() !== "" && !mac;
  const forget = saved !== null && mac === saved;
  const configure = storageKey ? remoteScreenBridge()?.wakeHelper : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the local node's grant when this device dialog opens
  useEffect(() => {
    if (!configure) return;
    let active = true;
    void configure(device.id, "read").then(
      (value) => {
        if (active) setGrant(value);
      },
      () => {
        if (active) setGrant({ status: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [configure, device.id]);
  const changeGrant = async () => {
    if (!configure || busy || !grant) return;
    const revoke = grant.status === "enabled";
    if (!revoke && !mac) return;
    setBusy(true);
    setResult(null);
    try {
      const state = await configure(
        device.id,
        revoke ? "forget" : "allow",
        revoke ? undefined : mac!,
      );
      if (state.status === "disabled" || state.status === "enabled") setGrant(state);
      else setResult("grant");
    } catch {
      setResult("grant");
    }
    setBusy(false);
  };
  const helperError = gt`Check cloud control and Wake-on-LAN permission on the helper. Update its PAC device node if needed.`;
  const errors = {
    invalid: gt`Enter a valid unicast MAC address.`,
    grant: helperError,
    unavailable: via
      ? helperError
      : gt`Could not verify this device in your account. Refresh the device list and try again.`,
    online: gt`This computer is already online.`,
    "rate-limited": gt`Wait five seconds before sending another wake request.`,
    failed: gt`Could not send the wake request. Check your local network and try again.`,
    storage: gt`Could not update the saved MAC address on this computer.`,
  };
  const save = () => {
    if (!storageKey || !mac || busy) return;
    try {
      if (forget) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, mac);
      setSaved(forget ? null : mac);
      setAddress(forget ? "" : mac);
      setResult((current) => (current === "sent" && !forget ? current : null));
      if (device.online && !forget) onOpenChange(false);
    } catch {
      setResult("storage");
    }
  };
  const wake = async () => {
    const bridge = remoteScreenBridge();
    if (!bridge?.wakeDevice || !storageKey || device.online || busy) return;
    setBusy(true);
    setResult(null);
    try {
      if (via) {
        if (!chosen || !api || currentPacApi(api) !== api) {
          setResult("unavailable");
        } else {
          const answer = await trackScopedSubmission(
            environmentId,
            "device_wake_request",
            () =>
              api.post<{ result: PacWakeResult }>(
                pacLinkPath(COMPUTER_LINK.wake, { slug: chosen.slug }),
                { deviceId: chosen.id, targetId: device.id },
              ),
            (value) => value?.result === "sent",
          );
          setResult(PAC_WAKE_RESULTS.includes(answer?.result) ? answer.result : "failed");
        }
      } else if (mac) {
        const send = bridge.wakeDevice;
        setResult(
          await trackScopedSubmission(
            environmentId,
            "device_wake_request",
            () => send(device.id, mac),
            (value) => value === "sent",
          ),
        );
      }
    } catch {
      setResult("failed");
    }
    setBusy(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>

            {device.online ? gt`Set up Wake-on-LAN` : gt`Wake computer`}
          </DialogTitle>
          {(<DialogDescription>{device.name}</DialogDescription>)}
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {(options.length > 0 || via) && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{gt`Send from`}</span>
                <PacSelect
                  label={gt`Send from`}
                  value={via}
                  disabled={busy}
                  width={220}
                  options={[
                    { value: "", label: gt`This computer` },
                    ...options.map((helper) => ({
                      value: helper.id,
                      label: (
                        <span className="truncate">
                          {helper.name} · {helper.id.slice(-6)}
                        </span>
                      ),
                    })),
                    ...(via && !chosen ? [{ value: via, label: gt`Offline` }] : []),
                  ]}
                  onChange={(value) => {
                    setVia(value);
                    setResult(null);
                  }}
                />
              </div>
            )}
            {via ? (
              <div className="space-y-2 text-sm">
                <p className="select-text break-all font-mono text-xs text-muted-foreground">
                  {via}
                </p>
                <p>{gt`Choose a helper on the target's local network. First authorize it to send wake requests for this computer.`}</p>
                {!chosen && <InlineError error={helperError} />}
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <label
                    htmlFor={field}
                    className="text-sm font-medium"
                  >{gt`Network adapter MAC address`}</label>
                  <Input
                    id={field}
                    font="mono"
                    size="lg"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={24}
                    placeholder="00:11:22:33:44:55"
                    value={address}
                    disabled={busy}
                    aria-invalid={invalid}
                    onChange={(event) => {
                      setAddress(event.currentTarget.value);
                      setResult(null);
                    }}
                  />
                </div>
                <p className="text-sm leading-5 text-muted-foreground">
                  {gt`Both computers must be on the same local network. Enable Wake-on-LAN on the target computer and check its MAC address. PAC cannot verify the address.`}
                </p>
                {configure &&
                  grant &&
                  (grant.status === "enabled" || grant.status === "disabled") && (
                    <div className="space-y-2 border-t border-border pt-3 text-sm">
                      <p>{gt`Let your authorized cloud computers ask this computer to wake the target. The MAC address stays here.`}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {grant.status === "enabled" && (
                          <span className="font-mono text-xs">{grant.mac}</span>
                        )}
                        <PillButton
                          disabled={busy || (grant.status !== "enabled" && !mac)}
                          onClick={() => void changeGrant()}
                        >
                          {grant.status === "enabled"
                            ? gt`Stop forwarding wake requests`
                            : gt`Allow wake requests`}
                        </PillButton>
                      </div>
                    </div>
                  )}
              </>
            )}
            {result === "sent" ? (
              <p
                role="status"
                className="text-sm text-pac-ok-text"
              >{gt`Wake request sent. Check the device list to see when the computer comes online.`}</p>
            ) : (
              <InlineError
                error={
                  !storageKey
                    ? errors.unavailable
                    : invalid
                      ? errors.invalid
                      : result && errors[result]
                }
              />
            )}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <PillButton tone="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {result === "sent" ? gt`Done` : (gt`Cancel`)}
          </PillButton>
          {storageKey && !via && (
            <PillButton
              tone={device.online && !forget ? "primary" : "default"}
              disabled={!mac || busy}
              onClick={save}
            >
              {forget ? gt`Forget address` : gt`Save on this computer`}
            </PillButton>
          )}
          {!device.online && result !== "sent" && (
            <PillButton
              tone="primary"
              disabled={!storageKey || (via ? !chosen : !mac) || busy}
              onClick={() => void wake()}
            >
              {busy ? gt`Sending…` : gt`Send wake request`}
            </PillButton>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
