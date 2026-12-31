import {
  connectionErrorText,
  type EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import { T, useGT, useMessages } from "gt-react";
import { EyeIcon, MonitorOffIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogClose, DialogFooter, DialogPopup, DialogTitle } from "~/components/ui/dialog";

import { remoteScreenBridge, type RemoteScreenBlocker } from "../connection/remoteScreenAccess";


import { PillButton } from "../settings/ui";

/** Why a device's screen cannot open, or that the cloud computer is not there to reach it. */
export type RemoteUnavailableReason =
  | RemoteScreenBlocker
  | "missing"
  | "computer-offline"
  | "view-only";

/** A detached window cannot switch computers or repair the saved connection itself. */
export function RemoteComputerUnavailable(props: {
  readonly device: string;
  readonly connection: EnvironmentPresentation["connection"] | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const offline = props.connection?.phase === "offline";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- record a terminal stop before the viewer mounts, excluding temporary network loss
  useEffect(() => {
    if (!offline)
      void remoteScreenBridge()
        ?.startupStage?.("failed")
        .catch(() => undefined);
  }, [offline]);
  return (
    <div className="flex h-dvh flex-col bg-background">
      <RemoteUnavailable
        device={props.device}
        reason="computer-offline"
        detail={props.connection && connectionErrorText(props.connection, messages)}
        action={
          <PillButton onClick={() => window.close()}>
            {gt({ context: "leaves the remote screen" })`Back`}
          </PillButton>
        }
      />
    </div>
  );
}

export function remoteUnavailableText(
  gt: ReturnType<typeof useGT>,
  device: string,
  reason: RemoteUnavailableReason,
) {
  const text: Record<RemoteUnavailableReason, { title: string; detail: string }> = {
    "this-device": {
      title: gt`This is the device you are using`,
      detail: gt`A device cannot show its own screen. Open ${{ device }} from another device.`,
    },
    offline: {
      title: gt`${{ device }} is offline`,
      detail: gt`Turn ${{ device }} on and open PAC on it, signed in to this account. Its screen opens here once it is back online.`,
    },
    "control-off": {
      title: gt`Cloud control is off on ${{ device }}`,
      detail: gt`On ${{ device }}, open PAC, go to Settings › Devices and turn on “Let cloud computers control this device”. Only a person at that device can turn it on.`,
    },
    "not-set-up": {
      title: gt`${{ device }} is still connecting`,
      detail: gt`${{ device }} has not finished joining this cloud computer. Keep PAC open on it for a minute, then try again.`,
    },
    unsupported: {
      title: gt`Remote control is not available on ${{ device }}`,
      detail: gt`Its system cannot share the screen with PAC yet. Terminal and files still work for Agents.`,
    },
    "screen-off": {
      title: gt`Screen control is off on ${{ device }}`,
      detail: gt`On ${{ device }}, open PAC and enable remote screen access in Settings › Devices.`,
    },
    "desktop-unavailable": {
      title: gt`Remote control is not available on ${{ device }}`,
      detail: gt`Sign in to Windows, unlock the desktop and open PAC.`,
    },
    permissions: {
      title: gt`Remote control is not available on ${{ device }}`,
      detail: gt`On ${{ device }}, open Settings › Devices in PAC to see which screen and keyboard features are available.`,
    },
    "view-only": {
      title: gt`View screen of ${{ device }}`,
      detail: gt`To control this computer, allow PAC to use the keyboard and mouse on ${{ device }}, then retry.`,
    },
    "computer-offline": {
      title: gt`Connect your cloud computer first`,
      detail: gt`PAC reaches ${{ device }} through your cloud computer. Connect it, then open ${{ device }} again.`,
    },
    missing: {
      title: gt`This cloud computer does not know ${{ device }}`,
      detail: gt`Sign in to PAC on ${{ device }} with this account and turn on cloud control there. It shows up here a minute later.`,
    },
  };
  return text[reason];
}

/** What is missing and where to turn it on, in place of a greyed-out button. */
export function RemoteUnavailable(props: {
  readonly device: string;
  readonly reason: RemoteUnavailableReason;
  /** Optional extra detail from the device or cloud computer (e.g. Wayland reason). */
  readonly detail?: string | null;
  readonly action?: ReactNode;
}) {
  const { title, detail } = remoteUnavailableText(useGT(), props.device, props.reason);

  const Icon = props.reason === "view-only" ? EyeIcon : MonitorOffIcon;
  return (
    <div
      role="status"
      className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-3 overflow-y-auto p-8 text-center [overflow-wrap:anywhere]"
    >
      <Icon aria-hidden="true" className="size-8 text-muted-foreground" strokeWidth={1.75} />
      <h2 className="text-lg font-semibold leading-6.5 text-foreground">{title}</h2>
      <p className="max-w-md text-sm leading-5.5 text-muted-foreground">{detail}</p>
      {props.detail ? (
        <p className="max-w-md text-xs leading-5 text-muted-foreground/80">{props.detail}</p>
      ) : null}
      {props.action ? (
        <div className="mt-2 flex max-w-full flex-wrap justify-center gap-2">{props.action}</div>
      ) : null}
    </div>
  );
}

/** The explanation page in a dialog, for a device card clicked in a list. */
export function RemoteUnavailableDialog(props: {
  readonly target: { readonly device: string; readonly reason: RemoteUnavailableReason } | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const heading = gt`Remote control of ${{ device: props.target?.device ?? "" }}`;
  return (
    <Dialog
      open={props.target !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        {((
          <DialogTitle className="sr-only">{heading}</DialogTitle>
        ))}
        {props.target ? (
          <RemoteUnavailable device={props.target.device} reason={props.target.reason} />
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button />}>
            <T>OK</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
