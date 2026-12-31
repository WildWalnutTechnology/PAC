import type { EnvironmentId } from "@t3tools/contracts";
import { isScreenTargetId, type PacLinkedDevice } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { HandHelpingIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { PillButton } from "../settings/ui";

const AssistanceDialog = lazy(() => import("./AssistanceDialog"));

/** Temporary assistance never grants the other account membership in this user's network. */
export function AssistanceButton(props: {
  readonly environmentId: EnvironmentId | null;
  readonly device: PacLinkedDevice | undefined;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const snapshot = usePacSnapshot();
  const bridge = pacBridge();
  const [open, setOpen] = useState(false);
  if (
    !bridge?.assistance ||
    !bridge.onAssistanceStop ||
    bridge.remoteScreen?.standaloneWindow ||
    snapshot?.account.status !== "signed-in" ||
    !snapshot.account.user ||
    typeof RTCPeerConnection !== "function"
  )
    return null;
  const node = snapshot.deviceNode;
  const local =
    node.state === "connected" &&
    node.cloudControl.enabled &&
    node.screenControl.supported &&
    node.screenControl.enabled &&
    node.screenControl.screenRecording !== false &&
    isScreenTargetId(node.deviceId) &&
    props.device?.id === node.deviceId &&
    props.device.screen !== null &&
    !remoteScreenBlocker(props.device, null, "view") &&
    typeof HTMLCanvasElement.prototype.captureStream === "function"
      ? props.device
      : undefined;
  const label = gt`Remote assistance`;
  return (
    <>
      <PillButton
        className={props.compact ? "size-9 px-0 pointer-coarse:size-11" : "w-full"}
        tone={props.compact ? "default" : "ghost"}
        title={label}
        aria-label={label}
        onClick={() => setOpen(true)}
      >
        <HandHelpingIcon />
        {!props.compact && label}
      </PillButton>
      {open && (
        <Suspense fallback={null}>
          <AssistanceDialog
            key={JSON.stringify([snapshot.account.user.email, props.environmentId, node.deviceId])}
            environmentId={props.environmentId}
            local={local}
            allowControl={
              node.screenControl.accessibility !== false && local?.screen?.accessibility !== false
            }
            call={bridge.assistance}
            settings={bridge.assistanceSettings}
            favorites={bridge.assistanceFavorites}
            deviceId={isScreenTargetId(node.deviceId) ? node.deviceId : undefined}
            onStop={bridge.onAssistanceStop}
            dismiss={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
