import type { PacDeviceNode } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import { Switch } from "~/components/ui/switch";

import { PillButton } from "../settings/ui";
import { bootOnlineBridge, bootOnlineState, type PacBootOnlineStatus } from "./bootOnline.logic";
import { mainProcessErrorText } from "./computerSync.logic";

interface RowProps {
  readonly title: string;
  readonly description?: ReactNode;
  readonly control?: ReactNode;
}

/**
 * 「开机即在线」 row for this device: installs or removes the system service via the desktop App
 * bridge so the device comes online after a restart before anyone signs in. Hidden in a browser,
 * an older desktop App, or on platforms where the App does not support it.
 */
export function BootOnlineRow({
  node,
  Row,
}: {
  readonly node: PacDeviceNode;
  readonly Row: (props: RowProps) => ReactNode;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<PacBootOnlineStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queries the desktop main process for the current system service state on mount
  useEffect(() => {
    const bridge = bootOnlineBridge();
    if (bridge === null) return;
    let active = true;
    void bridge
      .getBootOnline()
      .then((next) => {
        if (!active) return;
        setStatus(next);
        setError(next.error);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  if (status === null || !status.supported) return null;

  const toggle = (enabled: boolean) => {
    const bridge = bootOnlineBridge();
    if (bridge === null) return;
    setBusy(true);
    setError(null);
    bridge
      .setBootOnline(enabled)
      .then((next) => {
        setStatus(next);
        setError(next.error);
      })
      .catch((cause: unknown) => {
        setError(mainProcessErrorText(cause) ?? gt`Couldn't change this setting.`);
      })
      .finally(() => setBusy(false));
  };

  const state = bootOnlineState(status);
  const repairHint = gt`Turn this switch off and back on to repair it.`;
  const failureDetail = status.errorDetail ? status.errorDetail : null;
  const reason =
    status.errorCode === "settings_stale"
      ? gt`Service settings are out of date. Turn this switch off and back on.`
      : status.errorCode === "program_missing"
        ? gt`The device service no longer points to a PAC program.`
        : status.errorCode === "stale_program"
          ? gt`The device service points to an older copy of PAC.`
          : status.errorCode === "starting"
            ? gt`The device service is installed but the device node has not started yet.`
            : status.errorCode === "failed" && failureDetail
              ? gt`The device service could not start (${failureDetail}).`
              : status.errorCode === "not_running" && failureDetail
                ? gt`The device service is installed but is not running (${failureDetail}).`
                : status.errorCode === "not_running"
                  ? gt`The device service is installed but is not running.`
                  : null;
  // Older desktop bridges report these states as English/mixed-language strings.
  const message =
    reason !== null && status.errorCode !== "settings_stale"
      ? `${reason} ${repairHint}`
      : (reason ??
        (error === "The device service settings are out of date. Turn 开机即在线 off and on again."
          ? gt`Service settings are out of date. Turn this switch off and back on.`
          : error));
  const description = busy
    ? gt`Waiting for administrator approval…`
    : (message ??
      {
        unsupported: "",
        running: gt`On. This device stays online when you quit PAC. Turn this off to uninstall the background service.`,
        installed: gt`On. System service installed; waiting for it to start.`,
        off: gt`Off. This device goes offline when you quit PAC. Turn this on to install a background service with administrator approval.`,
      }[state]);
  const canRepair = status.enabled && (!status.running || status.error !== null);

  return (
    <Row
      title={gt`Stay online from startup`}
      description={description}
      control={
        <div className="flex items-center gap-2">
          {canRepair ? (
            <PillButton disabled={busy} onClick={() => toggle(true)}>
              {gt`Repair`}
            </PillButton>
          ) : null}
          <Switch
            size="pac"
            checked={status.enabled}
            disabled={busy || (!status.enabled && node.state === "off")}
            onCheckedChange={toggle}
            aria-label={gt`Stay online from startup`}
          />
        </div>
      }
    />
  );
}
