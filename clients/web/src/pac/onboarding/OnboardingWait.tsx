import { isPhoneGate } from "../account/PhoneGate";
import { PhoneConnection } from "../connection/PhoneConnection";
import { usePacSnapshot } from "../account/pacAccountStore";
import { recoveryLogText } from "../connection/recoveryReport";
import { connectionFailureSummary } from "../connection/connectionSteps.logic";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, RotateCwIcon } from "lucide-react";
import { Button } from "~/components/ui/button";

import type { OnboardingGateView } from "./onboarding.logic";
import { CloudConnection } from "./CloudConnection";
import { ConnectionParticles, particleStep } from "./ConnectionParticles";
import { PacPillButton } from "./PacBackdrop";
import { transitionComputerList } from "../connection/transitionComputerList";
import { ComputerLog, ConnectionProgress } from "../connection/ConnectionScreen";
import { RecoveryActions, useComputerRecovery } from "../connection/ComputerRecovery";
import { RecoveryPreviewTarget } from "../connection/RecoveryTimeline";
import { useState } from "react";
import type { EnvironmentPresentation } from "~/state/environments";

export type OnboardingWaitReason = Exclude<OnboardingGateView, "app" | "guide">;

export interface OnboardingWaitProps {
  reason: OnboardingWaitReason;
  readonly fullScreen?: boolean;
  readonly computerId?: string | null;
  readonly attemptCount?: number | undefined;
  readonly environment?: EnvironmentPresentation | undefined;
  /** The computer's ssh alias, for the steps shown before it is a saved environment. */
  readonly alias?: string | null | undefined;
  readonly connectionStage?:
    | "route"
    | "ssh"
    | "storage"
    | "runtime"
    | "sync"
    | "gateway"
    | "retrying"
    /** The computer has not confirmed its connection settings yet; nothing is being tried. */
    | "confirming"
    | undefined;
  readonly computerLabel: string;
  readonly targetOs?: string | undefined;
  /** What the connection or the computer said, when it said something. */
  readonly detail?: string | null;
  readonly onRetry: () => void;
  readonly onChooseAnother: () => void;
}

export function OnboardingWait(props: OnboardingWaitProps) {
  const gt = useGT();
  const [previewTarget, setPreviewTarget] = useState<HTMLDivElement | null>(null);
  const name = props.computerLabel;
  const snapshot = usePacSnapshot();
  const computer = snapshot?.computers.find((item) => item.id === props.computerId);
  // A newly provisioned ACO server runs Linux before its first config arrives.
  const targetOs =
    props.targetOs ??
    props.environment?.serverConfig?.environment.platform.os ??
    (props.computerId?.startsWith("server-") ? "linux" : undefined);
  const localSaveFailed = props.connectionStage === "storage";
  // The picker and the saved environment presentation only carry the message.
  // The mobile host appends this status on an explicit control-plane refusal.
  const accessDenied =
    isPhoneGate() &&
    !localSaveFailed &&
    props.reason !== "connecting" &&
    (props.detail ?? props.environment?.connection.error)?.endsWith("(HTTP 403)") === true;
  const recovery = useComputerRecovery({
    computerId: props.computerId ?? null,
    connectionState: computer?.connectionState,
    retry: props.onRetry,
    label: name,
    showControls: true,
    localSaveFailed,
    accessDenied,
    context: {
      ...(props.environment ? { paused: !props.environment.entry.enabled } : {}),
      phase:
        props.environment?.connection.phase ??
        (props.reason === "connecting" ? "connecting" : "error"),
      stage:
        props.connectionStage === "runtime" || props.connectionStage === "sync"
          ? props.connectionStage
          : props.connectionStage === "ssh"
            ? "tunnel"
            : props.connectionStage === "gateway" || props.connectionStage === "route"
              ? "network"
              : null,
      mode: computer?.connectionMode ?? null,
      node: snapshot?.deviceNode?.state ?? null,
      attempt: props.attemptCount ?? 0,
      failure: props.detail ?? props.environment?.connection.error ?? null,
    },
  });
  const title = localSaveFailed
    ? gt`Could not save the connection on this device`
    : props.reason === "connecting"
      ? gt`Connecting…`
      : props.reason === "unreachable"
        ? gt`${{ name }} cannot be reached`
        : props.reason === "outdated"
          ? gt`${{ name }} is updating its runtime`
          : gt`${{ name }} did not answer`;
  const explanation = localSaveFailed
    ? gt`Restart PAC App. If prompted, allow PAC App to access secure storage on this device.`
    : props.reason === "connecting"
      ? gt`The App opens once this computer has answered.`
      : props.reason === "unreachable"
        ? gt`It may be asleep or off the network. The App opens once this device reaches it.`
        : props.reason === "outdated"
          ? gt`Setup starts here as soon as the update is done, usually within a few minutes. If it takes much longer, restart the computer from its page on the website.`
          : gt`The App opens once this computer says its setup is finished.`;
  const stageLabel =
    props.reason === "connecting" && props.connectionStage && props.connectionStage !== "storage"
      ? {
          route: gt`Preparing the connection`,
          ssh: gt`Open the encrypted tunnel to the computer`,
          runtime: gt`Reach the runtime on the computer`,
          sync: gt`Sync sessions and projects`,
          gateway: gt`Waiting for relay-only mode…`,
          retrying: gt`Connection interrupted. Retrying…`,
          confirming: gt`Waiting for the computer to confirm its connection settings…`,
        }[props.connectionStage]
      : null;
  // The one wait in which nothing is being tried: say why, and that it resolves by itself.
  const confirming =
    props.reason === "connecting" && props.connectionStage === "confirming"
      ? gt`A new computer needs a minute or two after it first starts, and so does a change of connection mode. This continues by itself.`
      : null;
  const log = props.environment ? (
    <ComputerLog
      environment={props.environment}
      heading={false}
      detail={props.detail ?? null}
      sources={recovery?.sources}
      dialogOnly
    />
  ) : (
    <ConnectionProgress
      sources={recovery?.sources}
      dialogOnly
      alias={props.alias ?? computer?.target.alias ?? null}
      phase={props.reason === "connecting" ? null : "error"}
      stage={
        localSaveFailed
          ? "storage"
          : props.connectionStage === "runtime"
            ? "opening"
            : props.connectionStage === "sync"
              ? "synchronizing"
              : null
      }
      attempt={props.attemptCount ?? 0}
      failure={props.detail ?? null}
    />
  );
  if (isPhoneGate()) {
    return (
      <PhoneConnection
        key={props.computerId ?? props.alias}
        name={name}
        targetOs={targetOs}
        reason={props.reason}
        attempt={props.attemptCount ?? 0}
        stage={props.connectionStage}
        stageLabel={stageLabel}
        title={title}
        explanation={confirming ?? explanation}
        detail={
          props.detail && !localSaveFailed
            ? connectionFailureSummary(recoveryLogText(props.detail))
            : null
        }
        recovery={recovery}
        log={log}
        onRetry={props.onRetry}
        onCancel={() => transitionComputerList(props.onChooseAnother)}
      />
    );
  }
  if (recovery) {
    const fullScreen = props.fullScreen && props.reason === "connecting" && !localSaveFailed;
    const details = (
      <div
        data-pac-gate={props.reason}
        className="@container/device grid w-full min-w-0 gap-4 pt-2 pb-5 text-left"
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="grid min-w-0 gap-1 wrap-anywhere">
            <h2 role="status" className="text-base font-semibold">
              {recovery.headline ?? stageLabel ?? title}
            </h2>
            {(recovery.sentence ||
              confirming ||
              ((localSaveFailed || props.reason !== "connecting") && !recovery.pending)) && (
              <p className="text-sm text-pac-muted">
                {recovery.sentence ?? confirming ?? explanation}
              </p>
            )}
            {props.detail && !localSaveFailed && (
              <p role="alert" className="truncate text-sm text-pac-bad-text">
                {connectionFailureSummary(recoveryLogText(props.detail))}
              </p>
            )}
          </div>
          {recovery.menu}
        </div>
        <RecoveryActions>
          {recovery.lead}
          {recovery.allowReconnect && (
            <Button
              size="multiline"
              variant={recovery.lead ? "outline" : "default"}
              onClick={props.onRetry}
            >
              <RotateCwIcon aria-hidden />
              <T>Try again</T>
            </Button>
          )}
          {recovery.tools}
        </RecoveryActions>
        {recovery.details}
        {fullScreen ? <div ref={setPreviewTarget} /> : log}
        <div>
          <Button
            variant="ghost-muted"
            onClick={() => transitionComputerList(props.onChooseAnother)}
          >
            <ArrowLeftIcon aria-hidden />
            <T>Choose another computer</T>
          </Button>
        </div>
        {!fullScreen && recovery.confirmation}
      </div>
    );
    if (!fullScreen) return details;
    return (
      <CloudConnection
        name={name}
        targetOs={targetOs}
        step={particleStep(props.connectionStage)}
        retrying={props.connectionStage === "retrying"}
        showStage={
          props.connectionStage === "confirming" ||
          props.connectionStage === "gateway" ||
          props.connectionStage === "retrying" ||
          props.connectionStage === "runtime"
        }
        stage={
          recovery.headline ??
          (props.connectionStage === "ssh"
            ? gt`Establishing a secure connection…`
            : (stageLabel ?? title))
        }
        explanation={confirming}
        recovery={recovery}
        log={<RecoveryPreviewTarget value={previewTarget}>{log}</RecoveryPreviewTarget>}
        onCancel={props.onChooseAnother}
      >
        {details}
      </CloudConnection>
    );
  }
  return (
    <div
      data-pac-gate={props.reason}
      className="flex w-full max-w-2xl min-w-0 flex-col items-center gap-4 pt-2 pb-5 text-center"
    >
      <h2 role="status" className="text-base font-medium">
        {title}
      </h2>
      {props.reason === "connecting" && !localSaveFailed && (
        <ConnectionParticles
          targetOs={targetOs}
          step={particleStep(props.connectionStage)}
          paused={!!confirming}
        />
      )}
      {stageLabel && (
        <p aria-live="polite" className="text-sm text-pac-muted">
          {stageLabel}
        </p>
      )}
      {(confirming || props.reason !== "connecting") && (
        <p className="max-w-md text-sm text-pac-muted">{confirming ?? explanation}</p>
      )}
      {props.detail && !localSaveFailed ? (
        <p role="alert" className="w-full max-w-md truncate text-sm text-pac-bad-text">
          {connectionFailureSummary(recoveryLogText(props.detail))}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        {log}
        <PacPillButton
          variant="outline"
          onClick={() => transitionComputerList(props.onChooseAnother)}
        >
          <T>Choose another computer</T>
        </PacPillButton>
        <PacPillButton variant="outline" onClick={props.onRetry}>
          <T>Try again</T>
        </PacPillButton>
      </div>
    </div>
  );
}
