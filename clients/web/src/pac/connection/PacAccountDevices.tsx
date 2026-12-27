import { isPhoneGate } from "../account/PhoneGate";
import type { PacAccountDevice } from "@t3tools/pac-bridge";
import { T, useGT, useLocale } from "gt-react";
import { type ReactNode, useState } from "react";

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
import { Spinner } from "~/components/ui/spinner";

import { pacBridge } from "../account/pacAccountStore";
import { type AccountDeviceRow, accountDeviceRows, lastSeenAgo } from "./accountDevices.logic";
import { mainProcessErrorText } from "./computerSync.logic";

export interface AccountDeviceLine extends AccountDeviceRow {
  readonly status?: string;
  /** Online or offline, when it was last seen, and what tells it from a device of the same name. */
  readonly description: string;
}

/** 「我的设备」 as both network settings pages list it: online first, each with its last-seen time. */
export function useAccountDeviceLines(
  devices: ReadonlyArray<PacAccountDevice>,
): ReadonlyArray<AccountDeviceLine> {
  const gt = useGT();
  const locale = useLocale();
  const [nowMs] = useState(() => Date.now());
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  return accountDeviceRows(devices).map((row) => {
    const ago = row.device.online ? null : lastSeenAgo(row.device.lastSeen, nowMs);
    const status = row.device.online
      ? gt`Online`
      : ago === null
        ? gt`Offline`
        : gt`Offline · last seen ${{ when: relative.format(-ago.value, ago.unit) }}`;
    return { ...row, status, description: [status, ...row.identity].join(" · ") };
  });
}

/**
 * Removing an offline device, with its confirmation. `children` draws the page's own button
 * and gets what opens the dialog.
 */
export function AccountDeviceRemoval({
  line,
  children,
}: {
  readonly line: AccountDeviceLine;
  readonly children: (open: () => void) => ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nodeId = line.device.nodeId;
  if (!line.removable || nodeId === null) return null;

  const remove = async () => {
    setRemoving(true);
    setError(null);
    try {
      await pacBridge()?.removeAccountDevice(nodeId);
      setOpen(false);
    } catch (cause) {
      setError(mainProcessErrorText(cause) ?? gt`Couldn't remove this device.`);
    }
    setRemoving(false);
  };

  return (
    <>
      {children(() => {
        setError(null);
        setOpen(true);
      })}
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!removing) setOpen(next);
        }}
      >
        <AlertDialogPopup
          data-pac-phone-alert={isPhoneGate() ? "remove" : undefined}
          bottomStickOnMobile={!isPhoneGate()}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ device: line.title }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {error ??
                gt`${{ device: line.title }} (${{ details: line.description }}) leaves your account's private network, and your cloud computers can no longer reach it. If PAC is still signed in there, it joins again the next time PAC starts on it.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose disabled={removing} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" disabled={removing} onClick={() => void remove()}>
              {removing ? <Spinner size="sm" /> : null}
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** Bulk-removes all offline removable devices (e.g. stale reinstalls) in one confirmation. */
export function BulkOfflineDeviceRemoval({
  lines,
  children,
}: {
  readonly lines: ReadonlyArray<AccountDeviceLine>;
  readonly children: (open: () => void, count: number) => ReactNode;
}) {
  const gt = useGT();
  const targets = lines.filter(
    (line): line is AccountDeviceLine & { readonly device: { readonly nodeId: string } } =>
      line.removable && line.device.nodeId !== null,
  );
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (targets.length < 2) return null;

  const removeAll = async () => {
    const bridge = pacBridge();
    if (bridge === null) return;
    setError(null);
    setProgress({ done: 0, total: targets.length });
    let done = 0;
    let firstError: string | null = null;
    for (const target of targets) {
      try {
        await bridge.removeAccountDevice(target.device.nodeId);
      } catch (cause) {
        if (firstError === null)
          firstError =
            mainProcessErrorText(cause) ?? gt`Some offline devices could not be removed.`;
      }
      done += 1;
      setProgress({ done, total: targets.length });
    }
    setProgress(null);
    if (firstError !== null) {
      setError(firstError);
    } else {
      setOpen(false);
    }
  };

  return (
    <>
      {children(() => {
        setError(null);
        setOpen(true);
      }, targets.length)}
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (progress === null) setOpen(next);
        }}
      >
        <AlertDialogPopup
          data-pac-phone-alert={isPhoneGate() ? "remove" : undefined}
          bottomStickOnMobile={!isPhoneGate()}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt`Remove ${{ count: targets.length }} offline devices?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {error ??
                gt`All ${{ count: targets.length }} offline devices leave your account's private network. If PAC is still signed in on any of them, it joins again the next time PAC starts.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {progress ? (
            <p className="px-6 text-xs text-muted-foreground">
              {gt`Removing ${{ done: progress.done }} of ${{ total: progress.total }}…`}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose disabled={progress !== null} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={progress !== null}
              onClick={() => void removeAll()}
            >
              {progress !== null ? <Spinner size="sm" /> : null}
              <T>Remove offline devices</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
