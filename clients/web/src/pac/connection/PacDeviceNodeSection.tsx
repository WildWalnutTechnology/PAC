import type { PacDeviceNode } from "@t3tools/pac-bridge";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";

import { pacBridge } from "../account/pacAccountStore";
import { PillButton } from "../settings/ui";
import { mainProcessErrorText } from "./computerSync.logic";
import {
  AccountDeviceRemoval,
  type AccountDeviceLine,
  useAccountDeviceLines,
} from "./PacAccountDevices";
import { CloudControlActivityList, GatewayControlRow, useCloudControl } from "./PacCloudControl";
import { ScreenControlRows } from "./PacScreenControl";

/** This device's node state in words, and the line under it (its name and address). */
export function useDeviceNodeText(node: PacDeviceNode): {
  readonly state: string;
  readonly detail: string | undefined;
} {
  const gt = useGT();
  const state = {
    off: gt`Off`,
    connecting: gt`Connecting…`,
    connected: gt`Joined private network`,
    offline: gt`Offline`,
  }[node.state];
  const detail =
    node.error ??
    (node.state === "connected"
      ? node.hostname && node.address
        ? `${node.hostname} · ${node.address}`
        : (node.hostname ?? undefined)
      : undefined);
  return { state, detail };
}

export function DeviceNodeRetry({ onReconnected }: { onReconnected?: (() => void) | undefined }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bridge = pacBridge();
  if (!bridge?.retryDeviceNode && !bridge?.refreshComputers) return null;

  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      const snapshot = await (bridge.retryDeviceNode
        ? bridge.retryDeviceNode()
        : bridge.refreshComputers());
      if (snapshot.deviceNode.state === "connected") {
        onReconnected?.();
      } else if (snapshot.deviceNode.state === "offline" && !snapshot.deviceNode.error) {
        setError(gt`This device is offline`);
      }
    } catch (cause) {
      setError(mainProcessErrorText(cause) ?? gt`Something went wrong.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error ? (
        <span role="alert" className="text-xs wrap-anywhere text-destructive">
          {error}
        </span>
      ) : null}
      <PillButton disabled={busy} onClick={() => void retry()}>
        {busy ? gt`Retrying…` : gt`Retry`}
      </PillButton>
    </>
  );
}

/**
 * 设置 → 网络 · 这台设备: its node in the account network (01 · 1.5 设备节点), the switch that
 * lets the account's cloud computers work here over SSH, and what they did. The PAC settings
 * page (settings/NetworkPage) shows the same in the PAC page style.
 */
export function PacDeviceNodeSection({ node }: { readonly node: PacDeviceNode }) {
  const gt = useGT();
  const { state, detail } = useDeviceNodeText(node);
  const devices = useAccountDeviceLines(node.devices);

  return (
    <SettingsSection id="pac-device-node" title={gt`This device`}>
      <SettingsRow
        title={gt`Private network`}
        description={detail}
        control={
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={
                node.state === "connected"
                  ? "text-xs text-success"
                  : "text-xs text-muted-foreground"
              }
            >
              {state}
            </span>
            {node.state === "offline" ? <DeviceNodeRetry /> : null}
          </div>
        }
      />
      <DeviceControlRows node={node} />
      <div className="px-4">
        <GatewayControlRow node={node} />
        <CloudControlActivityList node={node} />
      </div>
      {devices.map((line) => (
        <AccountDeviceRow key={line.key} line={line} />
      ))}
      {node.state === "connected" && node.devices.length === 0 ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          <T>
            Install Pac on another computer and sign in: your cloud computer's Agent can then work
            there too.
          </T>
        </p>
      ) : null}
    </SettingsSection>
  );
}

export function DeviceControlRows({ node }: { readonly node: PacDeviceNode }) {
  const gt = useGT();
  const control = useCloudControl(node);
  return (
    <>
      <SettingsRow
        title={gt`Let cloud computers control this device`}
        description={control.status}
        control={
          <Switch
            checked={control.enabled}
            disabled={control.busy || !control.available}
            onCheckedChange={control.set}
            aria-label={gt`Let cloud computers control this device`}
          />
        }
      />
      <ScreenControlRows node={node} Row={SettingsRow} />
    </>
  );
}

function AccountDeviceRow({ line }: { readonly line: AccountDeviceLine }) {
  const gt = useGT();
  return (
    <SettingsRow
      title={line.title}
      description={line.description}
      control={
        <AccountDeviceRemoval line={line}>
          {(open) => (
            <Button
              size="xs"
              variant="outline"
              onClick={open}
              aria-label={gt`Remove ${{ device: line.title }}`}
            >
              <T>Remove</T>
            </Button>
          )}
        </AccountDeviceRemoval>
      }
    />
  );
}
