import { useGT, useLocale } from "gt-react";
import {
  ActivityIcon,
  ChevronRightIcon,
  Clock3Icon,
  EllipsisIcon,
  PowerIcon,
  RadioIcon,
  RotateCwIcon,
  ScrollTextIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { useNowSecond } from "~/hooks/useNowSecond";
import { MeterRing } from "../MeterRing";
import { PhoneCloudIcon, PhoneEntryHeader } from "../account/PhoneGate";
import { accountComputerById, useAccountDetails } from "../account/useAccountDetails";
import { ConnectionParticles, particleStep } from "../onboarding/ConnectionParticles";
import type { OnboardingWaitProps } from "../onboarding/OnboardingWait";
import type { ComputerRecoveryParts } from "./ComputerRecovery";
import { RecoveryPreviewTarget } from "./RecoveryTimeline";
import { PhoneConnectionContext } from "./phoneConnectionContext";
import { useConnectionReadings } from "./useConnectionReadings";
import "./phoneConnection.css";

interface PhoneConnectionProps {
  readonly embedded?: boolean;
  readonly name: string;
  readonly targetOs?: string | undefined;
  readonly reason: OnboardingWaitProps["reason"];
  readonly stage: OnboardingWaitProps["connectionStage"];
  readonly attempt: number;
  readonly retryAt?: number | null;
  readonly stageLabel: string | null;
  readonly title: string;
  readonly explanation: string | null;
  readonly detail: string | null;
  readonly recovery: ComputerRecoveryParts | null;
  readonly log: ReactNode;
  readonly onRetry: (() => void) | undefined;
  readonly onCancel: () => void;
}

function usePhoneReadings(recovery: ComputerRecoveryParts | null) {
  const gt = useGT();
  const locale = useLocale();
  const formatTime = (at: number | null | undefined) =>
    at == null ? "–" : new Date(at).toLocaleTimeString(locale, { hour12: false });
  const route = recovery?.route;
  const path =
    route?.path === "direct"
      ? gt({ context: "connection path, peer to peer" })`Direct`
      : route?.path === "relay" || route?.path === "gateway"
        ? gt({ context: "connection path through a relay server" })`Relay`
        : null;
  const latency = route?.latencyMs != null ? Math.round(route.latencyMs) + " ms" : null;
  return {
    ...useConnectionReadings(recovery),
    link: [path, latency].filter(Boolean).join(" · "),
    routeLabel: [path, route?.path === "relay" && route.relayRegion].filter(Boolean).join(" · "),
    lastSeen: formatTime(recovery?.status?.monitor?.lastSeen),
    checked: formatTime(recovery?.status?.checkedAt),
  };
}

type PhoneReadings = ReturnType<typeof usePhoneReadings>;

function StatusCard({ data }: { readonly data: PhoneReadings }) {
  const gt = useGT();
  return (
    <span data-phone-readings="">
      <span className="flex items-center justify-between gap-2">
        <strong className="text-lg font-semibold">{gt`Device status`}</strong>
        <span data-phone-power={data.power}>{data.powerLabel}</span>
      </span>
      <span data-phone-meters="">
        {data.meters.map(({ kind, label, value }) => (
          <span key={kind}>
            <span data-phone-meter="">
              <MeterRing kind={kind} value={value} />
              <strong>{value == null ? "–" : value + "%"}</strong>
            </span>
            {label}
          </span>
        ))}
      </span>
      <span data-phone-heartbeat="">
        <span>
          {gt`Last heartbeat`}  {data.lastSeen}
        </span>
        <span>{data.sample != null && !data.recent ? gt`Outdated` : data.link}</span>
      </span>
    </span>
  );
}

function ConnectionProgress(
  props: Pick<PhoneConnectionProps, "stage" | "attempt" | "retryAt" | "stageLabel">,
) {
  const gt = useGT();
  const now = useNowSecond();
  const retrying = props.stage === "retrying";
  const waiting = props.stage === "confirming";
  const step =
    props.stage === "sync" ? 4 : props.stage === "runtime" ? 3 : props.stage === "ssh" ? 2 : 1;
  const left = props.retryAt == null ? 0 : Math.ceil((props.retryAt - now) / 1000);
  const text = retrying
    ? left > 0
      ? gt`Retrying in ${{ count: left }} seconds`
      : gt`Reconnecting…`
    : props.stage === "ssh"
      ? gt`Verifying computer identity`
      : props.stage === "sync"
        ? gt`Restoring your workspace`
        : (props.stageLabel ?? gt`Preparing the connection`);
  return (
    <div data-phone-progress="">
      <progress
        aria-label={gt`Connection steps`}
        aria-valuetext={text}
        value={waiting ? 0 : step}
        max={5}
      />
      <div className="flex justify-between gap-4">
        <span>{!retrying && text === props.stageLabel ? null : text}</span>
        {!waiting && (
          <span className="shrink-0 tabular-nums">
            {retrying
              ? props.attempt > 0 && gt`Attempt ${{ count: props.attempt }}`
              : step + " / 5"}
          </span>
        )}
      </div>
    </div>
  );
}

function Interrupted(props: {
  readonly name: string;
  readonly data: PhoneReadings;
  readonly title: string;
  readonly explanation: string | null;
  readonly recovery: ComputerRecoveryParts | null;
  readonly stopped: boolean;
  readonly onRetry: (() => void) | undefined;
  readonly showStatus: () => void;
  readonly showReport: () => void;
}) {
  const gt = useGT();
  const { details } = useAccountDetails();
  const { recovery, stopped, data } = props;
  const computer = recovery && accountComputerById(details, recovery.sources.computerId);
  const Icon = stopped ? PowerIcon : WifiOffIcon;
  const canRetry = props.onRetry && recovery?.allowReconnect !== false;
  return (
    <>
      <button
        type="button"
        data-pac-entry-card="computer"
        onClick={props.showStatus}
        aria-label={gt`Connection details`}
      >
        <PhoneCloudIcon />
        <span data-pac-entry-computer="">
          <strong>{props.name}</strong>
          {computer && (
            <span className="truncate">
              {[computer.regionName, computer.productName].filter(Boolean).join(" · ")}
            </span>
          )}
          <span data-pac-entry-status={data.power === "running" ? "online" : data.power}>
            {data.powerLabel}
          </span>
        </span>
        <ChevronRightIcon size={19} strokeWidth={1.8} aria-hidden />
      </button>
      <div data-pac-entry-card="interrupted">
        <span data-pac-entry-symbol={stopped ? "power" : "warning"}>
          <Icon size={42} aria-hidden strokeWidth={1.8} />
        </span>
        <h1 role="status">
          {stopped && recovery?.lead ? gt`Turn on this computer first` : props.title}
        </h1>
        {props.explanation && <p>{props.explanation}</p>}
        {recovery?.actionError && <p role="alert">{recovery.actionError}</p>}
        <div data-phone-recover="">
          {recovery?.lead}
          {canRetry && (
            <button type="button" data-pac-entry-primary="" onClick={props.onRetry}>
              <RotateCwIcon size={20} aria-hidden />
              {gt`Reconnect`}
            </button>
          )}
        </div>
        <button
          type="button"
          data-pac-entry-link=""
          onClick={recovery ? props.showReport : props.showStatus}
        >
          {recovery ? gt`View diagnostic report` : gt`Connection details`}
        </button>
      </div>
    </>
  );
}

function PhoneStatus(props: {
  readonly data: PhoneReadings;
  readonly recovery: ComputerRecoveryParts | null;
  readonly onLog: () => void;
  readonly detail: string | null;
  readonly retry: (() => void) | undefined;
}) {
  const gt = useGT();
  const { data, recovery } = props;
  return (
    <>
      <StatusCard data={data} />
      <h3 className="mt-10 mb-3 px-3 text-sm text-pac-muted">{gt`Recent activity`}</h3>
      <dl data-phone-rows="">
        <div>
          <RadioIcon color="var(--entry-blue)" aria-hidden />
          <dt>{gt`Connection route`}</dt>
          <dd>{data.routeLabel || "–"}</dd>
        </div>
        <div>
          <PowerIcon color="var(--entry-good)" aria-hidden />
          <dt>{gt`Power status`}</dt>
          <dd>{data.powerLabel}</dd>
        </div>
        <div>
          <ActivityIcon color="#8956cf" aria-hidden />
          <dt>{gt`Last heartbeat`}</dt>
          <dd>{data.lastSeen}</dd>
        </div>
        <div>
          <Clock3Icon aria-hidden />
          <dt>{gt`Last checked`}</dt>
          <dd>{data.checked}</dd>
        </div>
      </dl>
      <div data-phone-rows="" className="mt-9">
        <button type="button" onClick={props.onLog}>
          <ScrollTextIcon aria-hidden />
          {gt`Connection log`}
          <ChevronRightIcon aria-hidden className="ml-auto" />
        </button>
        {recovery?.menu}
        {props.retry && recovery?.allowReconnect !== false && (
          <button type="button" onClick={props.retry}>
            <RotateCwIcon aria-hidden />
            {gt`Try again`}
          </button>
        )}
      </div>
      {props.detail && (
        <p role="alert" className="mt-4 px-3 text-sm text-pac-bad-text">
          {props.detail}
        </p>
      )}
      {recovery && (
        <details
          data-phone-hardware=""
          open={recovery.pending || !!recovery.actionError || undefined}
        >
          <summary>{gt`Computer details`}</summary>
          {recovery.details}
        </details>
      )}
    </>
  );
}

export function PhoneConnection(props: PhoneConnectionProps) {
  const gt = useGT();
  const { name, recovery, stage, reason } = props;
  const data = usePhoneReadings(recovery);
  const [panel, setPanel] = useState<"status" | "report" | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const showStatus = () => setPanel("status");
  const showReport = () => setPanel("report");
  const close = () => setPanel(null);
  const localError = stage === "storage";
  const stopped = !localError && recovery?.status?.diagnosis === "stopped";
  const interrupted =
    localError ||
    (reason !== "connecting" && reason !== "outdated") ||
    (!!recovery?.headline && !recovery.pending);
  const status =
    localError || (reason !== "connecting" && !recovery?.headline)
      ? props.title
      : (recovery?.headline ??
        (stage === "ssh"
          ? gt`Establishing a secure connection…`
          : stage === "sync"
            ? gt`Syncing sessions and projects…`
            : (props.stageLabel ?? props.title)));
  const report = panel === "report" && !!recovery;
  const more = (
    <button type="button" data-pac-entry-circle="" aria-label={gt`More`} onClick={showStatus}>
      <EllipsisIcon size={22} aria-hidden />
    </button>
  );
  return (
    <PhoneConnectionContext
      value={{
        name,
        logOpen,
        setLogOpen,
        route: recovery?.route ?? null,
        reading: recovery?.reading ?? false,
        refresh: recovery?.refresh,
      }}
    >
      <main
        data-pac-phone-entry={interrupted ? "interrupted" : "connecting"}
        data-pac-gate={reason}
        data-phone-embedded={props.embedded || undefined}
      >
        <div data-pac-entry-content="">
          {interrupted ? (
            <>
              <PhoneEntryHeader
                title={
                  <strong className="font-semibold">
                    {stopped ? gt`The computer is off` : gt`Connection interrupted`}
                  </strong>
                }
                onBack={props.onCancel}
                action={more}
              />
              <Interrupted
                name={name}
                data={data}
                title={status}
                recovery={recovery}
                stopped={stopped}
                explanation={
                  localError
                    ? props.explanation
                    : (recovery?.sentence ?? props.detail ?? props.explanation)
                }
                onRetry={props.onRetry}
                showReport={showReport}
                showStatus={showStatus}
              />
            </>
          ) : (
            <>
              <header data-pac-entry-header="">
                <button
                  type="button"
                  data-pac-entry-circle=""
                  onClick={props.onCancel}
                  aria-label={props.embedded ? gt`Choose another computer` : gt`Cancel connection`}
                >
                  <XIcon size={22} aria-hidden />
                </button>
                <span />
                {more}
              </header>
              <div data-phone-connection-title="">
                <ConnectionParticles
                  targetOs={props.targetOs}
                  step={particleStep(stage)}
                  paused={stage === "confirming" || stage === "retrying" || !!recovery?.headline}
                />
                <h1 aria-label={gt`Connecting to ${{ name }}`}>{name}</h1>
                <p role="status">{status}</p>
                {(stage === "confirming" || reason === "outdated") && <p>{props.explanation}</p>}
                {recovery?.actionError && <p role="alert">{recovery.actionError}</p>}
              </div>
              <button type="button" onClick={showStatus} aria-label={gt`Connection details`}>
                <span data-phone-readings="" data-phone-summary="">
                  <span data-phone-power={data.power}>{data.powerLabel}</span>
                  {data.meters.map(({ kind, label, value }) => (
                    <span key={kind}>
                      {label} <strong>{value == null ? "–" : value + "%"}</strong>
                    </span>
                  ))}
                  {data.sample != null && !data.recent && <span>{gt`Outdated`}</span>}
                  <ChevronRightIcon size={15} aria-hidden />
                </span>
              </button>
              <ConnectionProgress {...props} />
              {props.retryAt != null && props.onRetry && recovery?.allowReconnect !== false && (
                <button type="button" data-pac-entry-primary="" onClick={props.onRetry}>
                  <RotateCwIcon size={20} aria-hidden />
                  {gt`Reconnect`}
                </button>
              )}
            </>
          )}
          <div data-phone-log-slot="" hidden={interrupted}>
            <RecoveryPreviewTarget value={null}>{props.log}</RecoveryPreviewTarget>
          </div>
        </div>
      </main>
      <Dialog
        open={!!panel && !logOpen && !recovery?.confirming}
        onOpenChange={(open) => !open && close()}
      >
        <DialogPopup variant="fullscreen" showCloseButton={false} data-pac-phone-entry="details">
          <div data-pac-entry-content="">
            <PhoneEntryHeader
              onBack={close}
              title={
                <>
                  <DialogTitle>{gt`Connection details`}</DialogTitle>
                  <p className="truncate">{name}</p>
                </>
              }
              action={
                recovery && (
                  <button
                    type="button"
                    data-pac-entry-circle=""
                    aria-label={gt`Refresh`}
                    onClick={recovery.refresh}
                    disabled={recovery.reading}
                  >
                    <RotateCwIcon
                      size={21}
                      className={recovery.reading ? "motion-safe:animate-spin" : undefined}
                      aria-hidden
                    />
                  </button>
                )
              }
            />
            {recovery ? (
              <div data-phone-status-tabs="">
                <button
                  type="button"
                  aria-pressed={!report}
                  onClick={showStatus}
                >{gt`Status`}</button>
                <button
                  type="button"
                  aria-pressed={report}
                  onClick={showReport}
                >{gt`Diagnostic report`}</button>
              </div>
            ) : (
              <div className="mt-8" />
            )}
            {report ? (
              recovery.tools
            ) : (
              <PhoneStatus
                data={data}
                recovery={recovery}
                detail={props.detail}
                onLog={() => setLogOpen(true)}
                retry={props.onRetry}
              />
            )}
          </div>
        </DialogPopup>
      </Dialog>
      {recovery?.confirmation}
    </PhoneConnectionContext>
  );
}
