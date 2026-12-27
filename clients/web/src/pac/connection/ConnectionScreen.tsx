import { type ReactNode, useState } from "react";
import { T, useGT, useLocale } from "gt-react";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleXIcon,
  RotateCwIcon,
} from "lucide-react";

import { useConnectionDiagnosis } from "~/components/settings/ConnectionDiagnosisDetails";
import { Button } from "~/components/ui/button";
import { environmentCatalog } from "~/connection/catalog";
import { useNowSecond } from "~/hooks/useNowSecond";
import { useAtomCommand } from "~/state/use-atom-command";
import type { EnvironmentPresentation } from "~/state/environments";

import { isPhoneGate, PhoneBoot } from "../account/PhoneGate";
import { leavePacComputer } from "../workspaceScope";
import { PhoneConnection } from "./PhoneConnection";
import { savedPacEnvironments } from "../account/PacAccountHost";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { RecoveryTimeline } from "./RecoveryTimeline";
import {
  type ComputerRecoveryParts,
  type RecoverySources,
  RecoveryActions,
  useComputerRecovery,
} from "./ComputerRecovery";
import { ConnectionLogDialog } from "./ConnectionLogDialog";
import { ProgressTrack } from "./ConnectionProgress";
import {
  connectionFailureHeadline,
  connectionFailureSummary,
  connectionSteps,
  currentConnectionStep,
} from "./connectionSteps.logic";
import { reconnectPercent } from "./disconnectDiagnosis.logic";
import { requestConnect } from "./computerActions";
import { deniedComputerGrant } from "./computerSync.logic";
import { recoveryLogText } from "./recoveryReport";
import { RecoveryScreen } from "./RecoveryScreen";
import { RecoveryHeader, type RecoveryTone } from "./RecoveryHeader";

/** Records only observations made while this computer's diagnostics are on screen. */
export function ConnectionLog({
  detail,
  event,
  showCurrent,
  compact = false,
  recovery = false,
  children,
  sources,
}: {
  detail: string;
  event?: string;
  showCurrent?: boolean;
  compact?: boolean;
  recovery?: boolean;
  children?: ReactNode;
  sources?: RecoverySources | undefined;
}) {
  const locale = useLocale();
  const safeDetail = recoveryLogText(detail);
  // Track sources separately. Localized labels may change while the same event is active.
  const current = [
    { event: event ?? safeDetail, text: safeDetail },
    ...(sources?.activity ?? []).map((line) => {
      if (line && typeof line !== "string")
        return { event: line.event, text: recoveryLogText(line.text) };
      const text = recoveryLogText(line ?? "");
      return { event: text, text };
    }),
  ];
  const [log, setLog] = useState(() => {
    const time = Date.now();
    return {
      current,
      rows: current.flatMap(({ text }, source) =>
        text ? [{ id: source, source, time, detail: text }] : [],
      ),
    };
  });
  const { rows } = log;
  if (
    current.length !== log.current.length ||
    current.some(
      (line, index) =>
        line.event !== log.current[index]?.event || line.text !== log.current[index]?.text,
    )
  ) {
    // oxlint-disable-next-line react/purity -- A new log entry records when the detail was observed.
    const time = Date.now();
    const next = rows.slice();
    current.forEach((line, source) => {
      if (!line.text) return;
      const previous = log.current[source];
      if (line.event !== previous?.event) {
        next.push({ id: (next.at(-1)?.id ?? -1) + 1, source, time, detail: line.text });
      } else if (line.text !== previous.text) {
        const index = next.findLastIndex((row) => row.source === source);
        if (index >= 0) next[index] = { ...next[index]!, detail: line.text };
      }
    });
    setLog({ current, rows: next.slice(-40) });
  }
  if (sources)
    return (
      <RecoveryTimeline
        computerId={sources.computerId}
        entries={sources.entries}
        events={sources.events}
        rows={rows}
      >
        {children}
      </RecoveryTimeline>
    );
  const dialog = (
    <ConnectionLogDialog compact={compact} recovery={recovery}>
      {children}
      <ol
        role="log"
        className="divide-y divide-pac-fg/6 text-left font-pac-mono text-sm leading-5.5"
      >
        {rows.toReversed().map((row) => (
          <li
            key={row.id}
            className="grid items-baseline gap-x-3 py-3 sm:grid-cols-[max-content_minmax(0,1fr)]"
          >
            <time className="text-xs text-pac-muted tabular-nums">
              {new Date(row.time).toLocaleString(locale)}
            </time>
            <span className="wrap-anywhere whitespace-pre-wrap">{row.detail}</span>
          </li>
        ))}
      </ol>
    </ConnectionLogDialog>
  );
  return (
    <div
      className={
        recovery
          ? "flex min-w-0 flex-col items-center gap-2"
          : "flex min-w-0 flex-col items-start gap-2"
      }
    >
      {showCurrent ? (
        <p role="status" className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">
          {safeDetail}
        </p>
      ) : null}
      {dialog}
    </div>
  );
}

const stepIcons = {
  done: { Icon: CircleCheckIcon, color: "text-pac-ok" },
  active: { Icon: CircleDotIcon, color: "text-pac-running-blue" },
  failed: { Icon: CircleXIcon, color: "text-pac-bad" },
  waiting: { Icon: CircleDashedIcon, color: "text-pac-muted" },
};

function useSteps(props: {
  readonly alias: string | null;
  readonly phase: string | null;
  readonly stage: "preparing" | "opening" | "storage" | "synchronizing" | null;
  readonly failure: string | null;
}) {
  const snapshot = usePacSnapshot();
  const computer =
    props.alias === null
      ? null
      : (snapshot?.computers.find((candidate) => candidate.target.alias === props.alias) ?? null);
  return connectionSteps({
    account:
      snapshot === null
        ? null
        : {
            status: snapshot.account.status,
            email: snapshot.account.user?.email ?? null,
            error: snapshot.account.error,
          },
    computers:
      snapshot === null
        ? null
        : { loaded: snapshot.computersLoaded, error: snapshot.computersError },
    computer: computer === null ? null : { mode: computer.connectionMode },
    node: snapshot?.deviceNode ?? null,
    phase: props.phase,
    stage: props.stage,
    failure: props.failure,
  });
}

/**
 * The steps to a cloud computer with where the connection is now, and under them every change
 * seen while this is on screen, in words.
 */
export function ConnectionProgress(props: {
  /** The computer's ssh alias, which the account's record of it is found by. */
  readonly alias: string | null;
  readonly phase: string | null;
  readonly stage: "preparing" | "opening" | "storage" | "synchronizing" | null;
  /** What the last attempt failed with, in words. */
  readonly failure: string | null;
  /** Codes of that failure, for support: cause, HTTP status, hop, trace. */
  readonly failureCodes?: string | null;
  readonly detail?: string | null;
  /** The transport message before the app substitutes a translated diagnosis. */
  readonly observedDetail?: string | null;
  readonly sources?: RecoverySources | undefined;
  readonly dialogOnly?: boolean;
  readonly recovery?:
    | ({ readonly label: string; readonly retry?: (() => void) | undefined } & Partial<
        Omit<ComputerRecoveryParts, "headline">
      >)
    | undefined;
  readonly attempt?: number;
  readonly retryAt?: number | null;
  readonly awaitingApproval?: boolean;
  readonly paused?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const steps = useSteps(props);
  const labels = {
    account: gt`Sign in to the account`,
    computer: gt`Find this computer in the account`,
    network: gt`Join the account's private network from this device`,
    tunnel: gt`Open the encrypted tunnel to the computer`,
    runtime: gt`Reach the runtime on the computer`,
    storage: gt`Storage`,
    sync: gt`Sync sessions and projects`,
  };
  const stateWords = {
    done: gt({ context: "connection step state" })`done`,
    active: gt({ context: "connection step state" })`in progress`,
    failed: gt({ context: "connection step state" })`failed`,
    waiting: gt({ context: "connection step state" })`not started`,
  };
  const current = currentConnectionStep(steps);
  const attempt = props.attempt ?? 0;
  const idleAvailable =
    props.phase === "available" &&
    current?.state === "waiting" &&
    !current.note &&
    !props.failure &&
    !props.failureCodes &&
    !props.awaitingApproval;
  const line =
    current === null
      ? gt`Connected`
      : idleAvailable
        ? props.paused
          ? gt`Connection paused on this device`
          : gt`Not connected`
        : [
            `${labels[current.id]}: ${stateWords[current.state]}`,
            current.note,
            props.failureCodes,
            props.awaitingApproval ? gt`Waiting for device approval` : null,
            attempt > 1 ? gt`Attempt ${{ count: attempt }}` : null,
            props.retryAt != null
              ? gt`Next try at ${{ time: new Date(props.retryAt).toLocaleTimeString(locale) }}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ");
  const checklist = (
    <ol
      aria-label={gt`Connection steps`}
      className={
        props.dialogOnly || props.recovery
          ? "grid gap-y-2.5 rounded-pac-card bg-pac-fg/4 p-4 text-pac-sm leading-5"
          : "grid gap-1.5 text-sm"
      }
    >
      {steps.map((step) => {
        const { Icon, color } = stepIcons[step.state];
        return (
          <li
            key={step.id}
            data-step={step.id}
            data-state={step.state}
            aria-current={step === current ? "step" : undefined}
            className={
              step.state === "waiting"
                ? "flex gap-2 text-pac-muted"
                : step.state === "failed"
                  ? "flex gap-2 text-pac-bad-text"
                  : "flex gap-2"
            }
          >
            <span role="img" aria-label={stateWords[step.state]} className="mt-0.5 shrink-0">
              <Icon aria-hidden className={color} size={16} />
            </span>
            <span className="min-w-0 wrap-anywhere">
              {labels[step.id]}
              {step.note ? (
                <span className="block text-xs break-words text-muted-foreground">
                  {recoveryLogText(step.note)}
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
  const detail = props.detail ?? props.failure;
  const observedDetail = props.observedDetail === undefined ? detail : props.observedDetail;
  const event = current
    ? JSON.stringify([
        current.id,
        current.state,
        current.note && current.note !== props.failure ? recoveryLogText(current.note) : null,
        props.failureCodes && recoveryLogText(props.failureCodes),
        props.awaitingApproval === true,
        Math.max(1, attempt),
        props.retryAt,
        observedDetail && recoveryLogText(observedDetail),
      ])
    : "connected";
  if (props.dialogOnly || props.recovery) {
    const log = (
      <ConnectionLog
        event={event}
        detail={detail && !line.includes(detail) ? line + "\n" + detail : line}
        recovery={Boolean(props.recovery)}
        sources={props.sources ?? props.recovery?.sources}
      >
        <div className="text-left">{checklist}</div>
      </ConnectionLog>
    );
    if (!props.recovery) return log;
    const { label, retry, sentence, lead, tools, details } = props.recovery;
    const dashboard = Boolean(props.recovery.sources);
    const reconnecting =
      !props.awaitingApproval &&
      current !== null &&
      (props.phase === "reconnecting" || props.retryAt != null);
    // While an attempt is under way there is nothing to press; between attempts, Reconnect
    // tries now instead of waiting.
    const trying =
      (props.phase === "connecting" || props.phase === "reconnecting") && props.retryAt == null;
    return (
      <>
        {!dashboard ? (
          <p className="text-sm wrap-anywhere text-muted-foreground">{sentence ?? label}</p>
        ) : null}
        {reconnecting ? (
          <ReconnectProgress
            percent={reconnectPercent(steps)}
            attempt={attempt}
            retryAt={props.retryAt ?? null}
          />
        ) : null}
        <RecoveryActions dashboard={dashboard}>
          {lead}
          {retry && !trying && props.recovery.allowReconnect !== false && (
            <Button
              size={dashboard ? "multiline" : "lg"}
              variant={lead ? "outline" : "default"}
              onClick={retry}
            >
              {dashboard && <RotateCwIcon aria-hidden />}
              <T>Reconnect</T>
            </Button>
          )}
          {tools}
        </RecoveryActions>
        {details}
        {log}
        {props.recovery.confirmation}
      </>
    );
  }
  return (
    <div className="grid w-full min-w-0 gap-3 text-left">
      {checklist}
      <ConnectionLog event={event} detail={line} />
    </div>
  );
}

/** 18.5 bar for the way back to the computer, with the attempt and when the next one starts. */
function ReconnectProgress(props: {
  readonly percent: number;
  readonly attempt: number;
  readonly retryAt: number | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const now = useNowSecond();
  const waiting = props.retryAt !== null && props.retryAt > now;
  const attempt = Math.max(1, props.attempt);
  const label =
    waiting && props.retryAt !== null
      ? gt`Reconnecting · attempt ${{ count: attempt }} · next at ${{ time: new Date(props.retryAt).toLocaleTimeString(locale) }}`
      : attempt > 1
        ? gt`Reconnecting · attempt ${{ count: attempt }}`
        : gt`Reconnecting`;
  return (
    <ProgressTrack
      className="w-full max-w-md"
      label={label}
      percent={props.percent}
      ariaLabel={gt`Reconnect progress`}
      aside={
        waiting && props.retryAt !== null
          ? gt`${{ seconds: Math.ceil((props.retryAt - now) / 1_000) }} s`
          : undefined
      }
    />
  );
}

export function ComputerLog({
  environment,
  sources,
  heading = true,
  detail = null,
  dialogOnly = false,
  recovery,
}: {
  environment: EnvironmentPresentation;
  sources?: RecoverySources | undefined;
  /** False where the screen around it already names the computer. */
  heading?: boolean;
  detail?: string | null;
  dialogOnly?: boolean;
  recovery?: { readonly retry?: (() => void) | undefined };
}) {
  const gt = useGT();
  const { diagnosis, state, observed } = useConnectionDiagnosis(environment);
  const failure = state.lastFailure;
  const headline = connectionFailureHeadline(failure, diagnosis?.headline);
  const snapshot = usePacSnapshot();
  const alias = savedPacEnvironments([environment])[0]?.alias ?? null;
  const computer =
    recovery && alias !== null
      ? (snapshot?.computers.find((candidate) => candidate.target.alias === alias) ?? null)
      : null;
  const steps = useSteps({
    alias,
    phase: environment.connection.phase,
    stage: observed ? state.stage : null,
    failure: failure?.detail ?? null,
  });
  const phaseLabel = {
    available:
      computer && !environment.entry.enabled
        ? gt`Connection paused on this device`
        : gt`Not connected`,
    offline: gt`Offline`,
    connected: gt`Connected`,
    connecting: gt`Connecting`,
    reconnecting: gt`Reconnecting`,
    error: gt`Connection failed`,
    unsupported: gt`Client not supported`,
  }[environment.connection.phase];
  const failureCodes =
    failure === null
      ? null
      : [
          failure.reason,
          failure.failureCause,
          failure.httpStatus && `HTTP ${failure.httpStatus}`,
          failure.hop && `hop ${failure.hop}`,
          failure.traceId && `trace ${failure.traceId}`,
        ]
          .filter(Boolean)
          .join(" · ");
  const retry =
    !environment.entry.enabled && computer && environment.connection.phase !== "unsupported"
      ? () => requestConnect(computer)
      : recovery?.retry;
  const step = currentConnectionStep(steps)?.id ?? null;
  const recoveryParts = useComputerRecovery({
    computerId: computer?.id ?? null,
    showControls: isPhoneGate(),
    accessDenied: isPhoneGate() && state.phase === "blocked" && deniedComputerGrant(failure),
    connectionState: computer?.connectionState,
    retry,
    label: computer?.label ?? environment.label,
    context: {
      phase: environment.connection.phase,
      paused: !environment.entry.enabled,
      stage: environment.connection.phase === "available" || step === "storage" ? null : step,
      node: snapshot?.deviceNode.state ?? null,
      mode: computer?.connectionMode ?? null,
      attempt: observed ? state.attempt : 0,
      failure: [
        failureCodes,
        failure?.detail,
        environment.connection.error,
        detail,
        computer?.connectionMode === "direct"
          ? snapshot?.deviceNode.error
          : snapshot?.deviceNode.gatewayLinks.find((link) => link.serverId === computer?.id)?.error,
      ]
        .filter(Boolean)
        .join(" "),
    },
  });
  const title = environment.connection.awaitingApproval
    ? gt`Waiting for approval`
    : (recoveryParts?.headline ??
      (computer && !environment.entry.enabled ? phaseLabel : recoveryParts && headline) ??
      (environment.connection.phase === "reconnecting"
        ? gt`Connection interrupted. Retrying…`
        : environment.connection.phase === "connecting"
          ? gt`Connecting to your computer…`
          : phaseLabel));
  const observedDetail = detail ?? failure?.detail ?? environment.connection.error ?? null;
  const isPending = Boolean(
    recoveryParts?.pending ||
    (!recoveryParts?.headline &&
      (environment.connection.phase === "connecting" ||
        environment.connection.phase === "reconnecting")),
  );
  const tone: RecoveryTone = isPending
    ? "pending"
    : !environment.entry.enabled && !recoveryParts?.headline
      ? "paused"
      : environment.connection.phase === "error"
        ? "error"
        : "warning";
  const phone = !!recovery && isPhoneGate();
  const progress = (
    <ConnectionProgress
      sources={sources ?? recoveryParts?.sources}
      dialogOnly={phone || dialogOnly}
      recovery={
        recovery && !phone
          ? {
              label: environment.label,
              retry,
              ...recoveryParts,
            }
          : undefined
      }
      observedDetail={observedDetail}
      detail={observedDetail ?? headline ?? null}
      alias={alias}
      phase={environment.connection.phase}
      stage={observed ? state.stage : null}
      failure={failure === null ? null : headline}
      failureCodes={failureCodes}
      attempt={observed ? state.attempt : 0}
      retryAt={observed ? state.retryAt : null}
      awaitingApproval={environment.connection.awaitingApproval === true}
      paused={Boolean(computer && !environment.entry.enabled)}
    />
  );
  if (phone) {
    const retryAt = observed ? state.retryAt : null;
    const pending =
      environment.connection.phase === "connecting" ||
      environment.connection.phase === "reconnecting";
    const stage = environment.connection.awaitingApproval
      ? "confirming"
      : retryAt != null || environment.connection.phase === "reconnecting"
        ? "retrying"
        : step === "sync" || step === "runtime" || step === "storage"
          ? step
          : step === "tunnel"
            ? "ssh"
            : "route";
    return (
      <PhoneConnection
        embedded
        name={computer?.label ?? environment.label}
        targetOs={
          environment.serverConfig?.environment.platform.os ??
          (computer?.id.startsWith("server-") ? "linux" : undefined)
        }
        reason={pending || environment.connection.awaitingApproval ? "connecting" : "failed"}
        stage={stage}
        stageLabel={phaseLabel}
        title={recoveryLogText(title)}
        explanation={environment.connection.awaitingApproval ? gt`Waiting for approval` : null}
        detail={observedDetail ? connectionFailureSummary(recoveryLogText(observedDetail)) : null}
        attempt={observed ? state.attempt : 0}
        retryAt={retryAt}
        recovery={recoveryParts}
        log={progress}
        onRetry={pending && retryAt == null ? undefined : retry}
        onCancel={leavePacComputer}
      />
    );
  }
  return (
    <section
      className={
        dialogOnly
          ? undefined
          : recoveryParts
            ? "@container/device grid w-full min-w-0 gap-4 text-left text-pac-fg"
            : recovery
              ? "grid w-full min-w-0 gap-2"
              : "grid w-full min-w-0 gap-3"
      }
    >
      {recoveryParts ? (
        <RecoveryHeader
          name={computer?.label ?? environment.label}
          status={recoveryLogText(title)}
          tone={tone}
          sentence={recoveryParts.sentence}
          menu={recoveryParts.menu}
        />
      ) : recovery ? (
        <h2 aria-live="polite" className="text-xl font-semibold tracking-pac-heading">
          {title}
        </h2>
      ) : heading ? (
        <h2 className="font-medium">
          {environment.label} ·{" "}
          {environment.connection.awaitingApproval ? gt`Waiting for approval` : phaseLabel}
        </h2>
      ) : null}
      {progress}
    </section>
  );
}

export function ConnectionScreen({
  environments,
}: {
  environments: readonly EnvironmentPresentation[];
}) {
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const snapshot = usePacSnapshot();
  const saved = savedPacEnvironments(environments);
  const dashboard = Boolean(
    pacBridge()?.getComputerStatus &&
    saved.some((item) =>
      snapshot?.computers.some((computer) => computer.target.alias === item.alias),
    ),
  );
  const logs = environments.map((environment) => (
    <ComputerLog
      key={JSON.stringify([
        environment.environmentId,
        saved.find((item) => item.environmentId === environment.environmentId)?.alias,
      ])}
      environment={environment}
      recovery={{
        retry:
          environment.entry.enabled &&
          environment.connection.phase !== "unsupported" &&
          environment.connection.phase !== "connected"
            ? () => void retryNow(environment.environmentId)
            : undefined,
      }}
    />
  ));
  if (isPhoneGate()) {
    return environments.length ? <div data-phone-recoveries="">{logs}</div> : <PhoneBoot />;
  }
  return (
    <RecoveryScreen dashboard={dashboard}>
      {environments.length === 0 ? (
        <h1 role="status" className="text-2xl font-semibold">
          <T>Loading your computers…</T>
        </h1>
      ) : null}
      {logs}
    </RecoveryScreen>
  );
}
