import type { PacComputer, PacRuntimeMode } from "@t3tools/pac-bridge";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { runtimeModeConfig, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";

import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { changeConnectionMode } from "./computerActions";
import { PacDeviceNodeSection } from "./PacDeviceNodeSection";
import { confirmedConnectionMode, mainProcessErrorText } from "./computerSync.logic";
import { ConnectionModePicker } from "./ConnectionModePicker";
import { useConnectionModeChange } from "./useConnectionModeChange";
import { useRouteInfo } from "./useRouteInfo";

const NO_LIMIT = "none";

/**
 * 设置 → 网络: the account, this device's node in the account network, each computer's
 * connection mode, and its permission ceiling.
 */
export function PacNetworkSettings() {
  const gt = useGT();
  const snapshot = usePacSnapshot();
  const bridge = pacBridge();
  if (snapshot === null || bridge === null) return null;
  const { account, computers } = snapshot;
  const signedIn = account.status === "signed-in";

  return (
    <>
      <SettingsSection id="pac-account" title={gt`Account`}>
        <SettingsRow
          title={signedIn ? (account.user?.email ?? gt`Signed in`) : gt`Not signed in`}
          description={account.error ?? undefined}
          control={
            signedIn ? (
              <Button size="sm" variant="outline" onClick={() => void bridge.signOut()}>
                <T>Sign out</T>
              </Button>
            ) : (
              <Button size="sm" onClick={() => void bridge.signIn()}>
                <T>Sign in with browser</T>
              </Button>
            )
          }
        />
      </SettingsSection>
      {signedIn ? (
        <>
          <PacDeviceNodeSection node={snapshot.deviceNode} />
          <SettingsSection
            id="pac-network"
            title={gt`Network`}
            headerAction={
              <span className="text-xs text-muted-foreground">
                <T>Connection mode</T>
              </span>
            }
          >
            {computers.length === 0 ? (
              <SettingsRow title={gt`No cloud computer yet`} />
            ) : (
              computers.map((computer) => (
                <ConnectionModeRow key={computer.id} computer={computer} />
              ))
            )}
            <p className="px-4 pb-3 text-xs text-muted-foreground">
              <T>
                Relay only protects future connections. It cannot erase an IP address the cloud
                computer has already seen.
              </T>
            </p>
          </SettingsSection>
          {computers.length > 0 ? (
            <SettingsSection id="pac-permission-ceiling" title={gt`Permission ceiling`}>
              {computers.map((computer) => (
                <PermissionCeilingRow key={computer.id} computer={computer} />
              ))}
            </SettingsSection>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function RouteLabel({ computer }: { readonly computer: PacComputer }) {
  const gt = useGT();
  const mode = confirmedConnectionMode(computer);
  const info = useRouteInfo(computer.id, mode, "periodic").sample?.info;
  if (mode === "switching") return null;
  if (!info) return <>{gt`Not connected`}</>;
  if (info.path === "gateway" || info.path === "relay") {
    const region = info.relayRegion;
    if (!region) {
      return (
        <>
          {info.latencyMs === null
            ? gt`Through a relay`
            : gt`Relay · ${{ latency: info.latencyMs }} ms`}
        </>
      );
    }
    return (
      <>
        {info.latencyMs === null
          ? gt`Relay ${{ region }}`
          : gt`Relay ${{ region }} · ${{ latency: info.latencyMs }} ms`}
      </>
    );
  }
  if (info.path === "direct") {
    return (
      <>
        {info.latencyMs === null
          ? gt({ context: "connection path, peer to peer" })`Direct`
          : gt`Direct · ${{ latency: info.latencyMs }} ms`}
      </>
    );
  }
  return <>{gt`Connecting…`}</>;
}

/** The connection policy belongs to the cloud computer across all devices. */
export function ConnectionModeRow({
  computer,
  title,
  showRoute = true,
  phoneList = false,
}: {
  readonly computer: PacComputer;
  readonly title?: string;
  readonly showRoute?: boolean;
  readonly phoneList?: boolean;
}) {
  const gt = useGT();
  const mode = confirmedConnectionMode(computer);
  const change = useConnectionModeChange(mode, (next) => changeConnectionMode(computer.id, next));

  const description =
    mode === "switching"
      ? computer.connectionMode === "gateway"
        ? gt`Waiting for the cloud computer to close the direct connection.`
        : gt`Waiting for the cloud computer to confirm Auto mode.`
      : mode === "gateway"
        ? gt`PAC won’t try a direct connection, even if the relay is unavailable.`
        : (change.deviceNotice ??
          gt`Tries a direct connection first, then a relay. The cloud computer may see your public IP.`);

  const picker = (
    <ConnectionModePicker
      label={gt`Connection mode for ${{ computer: computer.label }}`}
      mode={change.submitting ? "switching" : mode}
      disabled={change.confirming}
      onChange={change.onChange}
      phoneList={phoneList}
    />
  );
  return (
    <>
      {phoneList ? (
        <>
          <h2>{title ?? computer.label}</h2>
          {picker}
          <p role={change.error ? "alert" : "status"}>{change.error ?? description}</p>
        </>
      ) : (
        <SettingsRow
          title={title ?? computer.label}
          description={change.error ?? description}
          status={showRoute && <RouteLabel computer={computer} />}
          control={picker}
        />
      )}
      <AlertDialog
        open={change.confirming}
        onOpenChange={(open) => {
          if (!open) change.cancel();
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Switch to Auto?`}</AlertDialogTitle>
            <AlertDialogDescription>{change.autoWarning}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose disabled={change.submitting} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" disabled={change.submitting} onClick={change.confirm}>
              {change.submitting ? <Spinner size="sm" /> : null}
              {gt`Use Auto`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** One computer's permission ceiling; `title` replaces the computer name (设置 · Harness CLI). */
export function PermissionCeilingRow({
  computer,
  title,
}: {
  readonly computer: PacComputer;
  readonly title?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: string; previous: string; next: string } | null>(
    null,
  );
  const current = computer.maxRuntimeMode ?? NO_LIMIT;
  const items = [
    { value: NO_LIMIT, label: gt`No limit` },
    ...runtimeModeOptions.map((mode) => ({ value: mode, label: m(runtimeModeConfig[mode].label) })),
  ];

  const request = pending?.id === computer.id && pending.previous === current ? pending : null;
  const change = async () => {
    if (!request || submitting) return;
    const next = runtimeModeOptions.find((mode) => mode === request.next);
    if (!next && request.next !== NO_LIMIT) return;
    const maxRuntimeMode: PacRuntimeMode | null = next ?? null;
    const bridge = pacBridge();
    if (!bridge) {
      setError(gt`Could not change the permission ceiling.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await bridge.setMaxRuntimeMode(request.id, maxRuntimeMode);
      setPending(null);
    } catch (cause) {
      setError(mainProcessErrorText(cause) ?? gt`Could not change the permission ceiling.`);
    }
    setSubmitting(false);
  };

  return (
    <>
      <SettingsRow
        title={title ?? computer.label}
        description={gt`The highest permission mode a session on this computer may use. The runtime restarts to apply it.`}
        control={
          <Select
            items={items}
            value={current}
            disabled={submitting}
            onValueChange={(value) => {
              if (value === null || value === current) return;
              setError(null);
              setPending({ id: computer.id, previous: current, next: value });
            }}
          >
            <SelectTrigger
              size="xs"
              className="w-40"
              aria-label={gt`Permission ceiling for ${{ computer: computer.label }}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {items.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <AlertDialog
        open={request !== null}
        onOpenChange={(open) => {
          if (!open && !submitting) setPending(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Change the permission ceiling for ${{ computer: computer.label }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`The limit will change from ${{ previous: items.find((item) => item.value === current)?.label ?? current }} to ${{ next: items.find((item) => item.value === request?.next)?.label ?? "" }}. The ACO server will restart and temporarily disconnect this computer. Check running tasks before continuing.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogClose disabled={submitting} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button onClick={() => void change()} disabled={submitting || !request}>
              {submitting && <Spinner />}
              <T>Apply and restart</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
