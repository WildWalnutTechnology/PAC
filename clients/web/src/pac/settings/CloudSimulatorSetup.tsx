import { CLOUD_SIMULATOR_NAME } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";
import { useId, useState } from "react";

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
import { Checkbox } from "~/components/ui/checkbox";
import { Spinner } from "~/components/ui/spinner";
import { formatBytes } from "~/lib/formatBytes";

import { isPacApiError } from "../api";
import { InlineError, PillButton } from "./ui";
import type { CloudSimulatorModel } from "./useCloudSimulator";

export function CloudSimulatorDetails({ computer }: { readonly computer: string }) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-2 text-sm leading-5.5 text-muted-foreground">
      <p>{gt`Installed on ${{ computer }}.`}</p>
      <p>
        {gt`Open the Device panel in a conversation on this cloud computer and choose ${{ name: CLOUD_SIMULATOR_NAME }}.`}
      </p>
      <p>
        <T>Enable the device hub if prompted.</T>
      </p>
    </div>
  );
}

export function CloudSimulatorSetup({ model }: { readonly model: CloudSimulatorModel }) {
  const gt = useGT();
  const { target, result, action } = model;
  const api = target?.api ?? null;
  const consentId = useId();
  const [accepted, setAccepted] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const status = result?.status;
  const state = status?.state;
  const canInstall = state === "ready" || state === "failed";
  const canRemove = state === "installed";
  const installing = state === "installing" || (action?.pending && action.kind === "install");
  const removing = action?.pending && action.kind === "remove";
  const showResources =
    status &&
    !canRemove &&
    !installing &&
    !removing &&
    (status.availableMemoryBytes !== null || status.availableDiskBytes !== null);

  const stateCopy = () => {
    if (!api) return gt`Connect to a cloud computer to check its available resources.`;
    if (installing) return gt`Installing the Android emulator. You can close this window.`;
    if (removing) return gt`Removing the Android emulator…`;
    if (result === null) return gt`Checking available memory and storage…`;
    if (isPacApiError(result.error) && result.error.status === 404) {
      return gt`Update ACO on this cloud computer to install an Android emulator.`;
    }
    if (result.error) return gt`Could not check the cloud computer. Try again.`;
    switch (state) {
      case "ready":
        return null;
      case "insufficient-memory":
        return gt`This cloud computer does not have enough available memory.`;
      case "insufficient-storage":
        return gt`This cloud computer does not have enough available storage.`;
      case "unsupported":
        return gt`This cloud computer does not support cloud emulators.`;
      case "no-kvm":
        return gt`This cloud computer cannot use KVM virtualization.`;
      case "missing-java":
        return gt`Java is required on this cloud computer.`;
      case "missing-tools":
        return gt`Required ACO components are missing on this cloud computer.`;
      case "resources-unavailable":
        return gt`Available memory or storage could not be measured.`;
      case "device-conflict":
        return gt`An existing Android SDK or emulator conflicts with this installation.`;
      case "installed":
        return null;
      case "failed":
        return gt`The Android emulator could not be installed.`;
      default:
        return gt`Could not check the cloud computer. Try again.`;
    }
  };

  const busy = installing || removing || (api !== null && result === null);
  const message = stateCopy();
  const actionError =
    action?.kind === "remove" &&
    isPacApiError(action.error) &&
    action.error.code === "simulator_running"
      ? gt`Stop the emulator in the Device panel, then try removing it again.`
      : action?.error;

  return (
    <>
      <div role="status" className="flex flex-col gap-2 text-sm leading-5.5 text-muted-foreground">
        {message ? (
          <p className="flex items-center gap-2">
            {busy ? <Spinner size="sm" /> : null}
            {message}
          </p>
        ) : null}
        {canRemove && !removing && target ? <CloudSimulatorDetails computer={target.name} /> : null}
        {showResources ? (
          <dl className="flex flex-col gap-1 rounded-lg bg-foreground/4 px-3 py-2 tabular-nums">
            {status.availableMemoryBytes === null ? null : (
              <div className="flex flex-wrap justify-between gap-x-3">
                <dt className="font-medium text-foreground">{gt`Available memory`}</dt>
                <dd>
                  {gt`${{ available: formatBytes(status.availableMemoryBytes) }} available · ${{ required: formatBytes(status.requiredMemoryBytes) }} required`}
                </dd>
              </div>
            )}
            {status.availableDiskBytes === null ? null : (
              <div className="flex flex-wrap justify-between gap-x-3">
                <dt className="font-medium text-foreground">{gt`Available storage`}</dt>
                <dd>
                  {gt`${{ available: formatBytes(status.availableDiskBytes) }} available · ${{ required: formatBytes(status.requiredDiskBytes) }} required`}
                </dd>
              </div>
            )}
          </dl>
        ) : null}
      </div>
      {actionError ? <InlineError error={actionError} /> : null}
      {target?.canManage && canInstall && !installing ? (
        <>
          <div className="flex items-center gap-2 text-sm leading-5.5 text-foreground">
            <Checkbox id={consentId} checked={accepted} onCheckedChange={setAccepted} />
            <label htmlFor={consentId}>
              <T>
                I accept the{" "}
                <a
                  className="underline underline-offset-2"
                  href="https://developer.android.com/studio/terms"
                  target="_blank"
                  rel="noreferrer"
                >
                  Android SDK License Agreement
                </a>
                .
              </T>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={!accepted}
              onClick={() => {
                if (!accepted) return;
                model.change("install");
                setAccepted(false);
              }}
            >
              <DownloadIcon />
              <T>Install emulator</T>
            </Button>
            {state === "failed" || actionError ? (
              <PillButton tone="ghost" onClick={model.recheck}>
                <T>Check again</T>
              </PillButton>
            ) : null}
          </div>
        </>
      ) : null}
      {target?.canManage && canRemove && !removing ? (
        <div>
          <PillButton tone="danger" onClick={() => setConfirmRemoval(true)}>
            <T>Remove emulator</T>
          </PillButton>
        </div>
      ) : null}
      {!target?.canManage && (canInstall || canRemove) ? (
        <p className="text-sm text-muted-foreground">
          <T>This connection cannot install or remove emulators.</T>
        </p>
      ) : null}
      {api && !busy && !canInstall && !canRemove ? (
        <div>
          <PillButton onClick={model.recheck}>
            <T>Check again</T>
          </PillButton>
        </div>
      ) : null}
      <AlertDialog
        open={confirmRemoval && canRemove && target?.canManage === true}
        onOpenChange={setConfirmRemoval}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Remove the cloud emulator?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Its apps and data on this cloud computer will be deleted.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                model.change("remove");
                setConfirmRemoval(false);
              }}
            >
              <T>Remove emulator</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
