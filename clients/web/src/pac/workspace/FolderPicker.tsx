import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { useFilesystemReadAccess } from "~/state/filesystem";
import type { PacApi } from "../api";
import { FileFolderIcon } from "../files/FileFolderIcon";
import type { PacWorkDevice } from "./computerLink.logic";
import { resolveNativeLocalFolderPicker } from "./folderPicker.logic";
import { PacMacFolderBrowser, type MacFolderBrowserTarget } from "./MacFolderBrowser";
import { usePacComputers } from "./useComputers";

interface PickerProps {
  initialPath: string;
  onPick: (path: string) => void;
  disabled?: boolean;
  panel?: boolean;
  children?: ReactNode;
}

export function PacComputerFolderButton({
  environmentId,
  ...props
}: PickerProps & {
  environmentId: EnvironmentId;
}) {
  const computer = usePacComputers().find((item) => item.environmentId === environmentId);
  const access = useFilesystemReadAccess(environmentId);
  if (!computer || !access.canReadFiles) return props.panel ? <UnavailableFolder /> : null;
  return (
    <FolderButton
      key={environmentId}
      {...props}
      disabled={props.disabled || computer.status !== "online"}
      local={computer.isLocal}
      target={{
        kind: "computer",
        environmentId,
        label: computer.label,
        os: computer.os ?? computer.platform,
      }}
    />
  );
}

export function PacDeviceFolderButton({
  api,
  device,
  ...props
}: PickerProps & {
  api: PacApi | null;
  device: PacWorkDevice | undefined;
}) {
  if (!device || !api) return props.panel ? <UnavailableFolder /> : null;
  return (
    <FolderButton
      key={device.id}
      {...props}
      disabled={props.disabled || device.blocker !== null}
      local={device.isLocal}
      target={{
        kind: "device",
        api,
        slug: device.slug,
        deviceId: device.id,
        label: device.name,
        os: device.os,
        projects: device.projects,
      }}
    />
  );
}

function UnavailableFolder() {
  const gt = useGT();
  return <p role="status" className="m-auto text-sm text-muted-foreground">{gt`Not connected`}</p>;
}

export function FolderSelectionPanel({
  placeName,
  usesNativePicker,
  busy,
  disabled,
  onClick,
}: {
  placeName: string;
  usesNativePicker: boolean;
  busy: boolean;
  disabled: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const gt = useGT();
  const actionId = useId();
  const descriptionId = useId();
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-labelledby={actionId}
      aria-describedby={descriptionId}
      data-pac-destination
      data-path=""
      className="flex min-h-fit min-w-0 flex-1 cursor-pointer disabled:cursor-default disabled:opacity-50 flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-foreground/18 bg-foreground/[0.015] px-6 py-8 text-center transition-colors enabled:hover:border-foreground/28 enabled:hover:bg-foreground/[0.03]"
    >
      <FileFolderIcon size={68} />
      <span id={descriptionId} className="flex max-w-full flex-col gap-1 wrap-anywhere sm:max-w-sm">
        <span className="text-sm font-semibold text-foreground">
          {usesNativePicker ? (
            <T>Choose a local folder</T>
          ) : (
            <T>
              Choose a folder on “<Var>{placeName}</Var>”
            </T>
          )}
        </span>
        <span className="text-xs leading-5 text-muted-foreground">
          {usesNativePicker ? (
            <T>Opens your system folder picker to select an existing directory.</T>
          ) : (
            <T>Browse directories in a Finder-style window and pick a project folder.</T>
          )}
        </span>
      </span>
      <Button id={actionId} variant="outline" render={<span />}>
        {busy ? gt`Opening…` : gt({ context: "verb, pick a folder" })`Choose`}
      </Button>
    </button>
  );
}

function FolderButton(props: PickerProps & { local: boolean; target: MacFolderBrowserTarget }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const native = resolveNativeLocalFolderPicker(
    props.target.kind,
    props.local,
    window.desktopBridge,
  );
  const browse = async (button: HTMLButtonElement) => {
    if (!native) {
      setOpen(true);
      return;
    }
    setBusy(true);
    try {
      const path = await native(props.initialPath.trim() || null);
      if (button.isConnected && path?.trim()) props.onPick(path);
    } catch (cause) {
      if (button.isConnected)
        toastManager.add({
          type: "error",
          title: gt`Could not open the folder picker.`,
          description: cause instanceof Error ? cause.message : String(cause),
        });
    } finally {
      setBusy(false);
      requestAnimationFrame(() => {
        if (button.isConnected && document.activeElement === document.body) button.focus();
      });
    }
  };
  const trigger = {
    disabled: Boolean(props.disabled || busy),
    onClick: (event: MouseEvent<HTMLButtonElement>) => void browse(event.currentTarget),
  };
  return (
    <>
      {props.panel ? (
        <FolderSelectionPanel
          {...trigger}
          busy={busy}
          placeName={props.target.label}
          usesNativePicker={native !== null}
        />
      ) : (
        <Button type="button" size="sm" variant="outline" {...trigger}>
          {props.children ?? <T>Browse</T>}
        </Button>
      )}
      {open && !props.disabled && (
        <Dialog open onOpenChange={(next) => setOpen(next)}>
          <DialogPopup
            data-pac-task-dialog=""
            data-pac-new-project-dialog=""
            showCloseButton={false}
            className="h-[min(37rem,100dvh)] overflow-hidden sm:h-[min(37rem,100dvh-3rem)] sm:max-w-[760px]"
          >
            <DialogTitle className="sr-only">
              <T>Choose a folder</T>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <T>Browse folders on the selected computer.</T>
            </DialogDescription>
            <PacMacFolderBrowser
              target={props.target}
              initialPath={props.initialPath.trim() || "~"}
              onCancel={() => setOpen(false)}
              onPick={(path) => {
                setOpen(false);
                props.onPick(path);
              }}
            />
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
