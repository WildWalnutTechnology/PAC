import { T, useGT, useLocale } from "gt-react";
import { ActivityIcon, ChevronRightIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import type { ComputerRecoveryParts } from "../connection/ComputerRecovery";
import { connectionFailureSummary } from "../connection/connectionSteps.logic";
import { useConnectionReadings } from "../connection/useConnectionReadings";
import { ThemeLogo } from "../shell/ThemeLogo";
import { ConnectionIntro, type ConnectionStep } from "./ConnectionIntro";
import { PacPillButton } from "./PacBackdrop";
import "./cloudConnection.css";

function ConnectionReadings({ recovery }: { readonly recovery: ComputerRecoveryParts }) {
  const gt = useGT();
  const locale = useLocale();
  const description = useId();
  const { meters, recent, sample, heartbeat, power, powerLabel } = useConnectionReadings(recovery);
  return (
    <DialogTrigger
      data-pac-connection-card=""
      aria-label={gt`Connection details`}
      aria-describedby={`${description}-power ${description}-meters ${description}-times`}
    >
      <span id={`${description}-power`} data-pac-connection-heading="">
        <strong className="sr-only">{gt`Device status`}</strong>
        <span data-power={power}>{powerLabel}</span>
      </span>
      <span id={`${description}-meters`} data-pac-connection-meters="">
        {meters.map(({ kind, label, value }) => (
          <span key={kind} data-reading={kind} data-warn={value != null && value >= 90}>
            <span className="text-pac-muted">
              {label.length > 8 ? (kind === "memory" ? "RAM" : gt`Disk`) : label}
            </span>
            <strong>
              {value ?? "–"}
              {value !== undefined && <small>%</small>}
            </strong>
          </span>
        ))}
      </span>
      <ChevronRightIcon size={16} aria-hidden />
      <span id={`${description}-times`} data-pac-connection-times="" className="sr-only">
        <span>
          <ActivityIcon size={17} aria-hidden />
          {gt`Last heartbeat`}{" "}
          {heartbeat
            ? new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" }).format(
                -heartbeat.value,
                heartbeat.unit,
              )
            : "–"}
        </span>
        {sample != null && (
          <span>
            <T>Last readings</T>{" "}
            {recent ? new Date(sample).toLocaleTimeString(locale, { hour12: false }) : gt`Outdated`}
          </span>
        )}
      </span>
    </DialogTrigger>
  );
}

export function CloudConnection(props: {
  readonly name: string;
  readonly targetOs: string | undefined;
  readonly step: ConnectionStep;
  readonly stage: string;
  readonly showStage: boolean;
  readonly retrying: boolean;
  readonly explanation: string | null;
  readonly recovery: ComputerRecoveryParts;
  readonly log: ReactNode;
  readonly onCancel: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const platform = window.desktopBridge?.getClientPlatform?.();
  const desktop = platform === "darwin" || platform === "linux" || platform === "win32";
  const interrupted = Boolean(props.recovery.headline || props.explanation || props.retrying);
  return (
    <main
      data-pac-gate="connecting"
      data-pac-cloud-connection=""
      className="fixed inset-0 overflow-x-hidden overflow-y-auto bg-pac-base text-pac-fg scrollbar-gutter-both"
    >
      {desktop && (
        <div
          aria-hidden
          className="drag-region absolute inset-x-0 top-0 flex h-11 items-center px-5"
        >
          <ThemeLogo width={38} className={platform === "win32" ? undefined : "mx-auto"} />
        </div>
      )}
      <div data-pac-connection-content="">
        <div className="w-full min-w-0">
          <ConnectionIntro
            name={props.name}
            targetOs={props.targetOs}
            step={props.step}
            paused={interrupted}
            status={props.showStage || interrupted ? props.stage : undefined}
          />
          {props.explanation && (
            <p className="mt-2 px-4 text-sm text-pac-muted">{props.explanation}</p>
          )}
        </div>
        <div data-pac-connection-panel="" className="relative grid w-full min-w-0">
          {props.recovery.confirmation}
          <div
            data-pac-connection-actions=""
            className="flex flex-wrap items-center justify-center gap-x-3.5 gap-y-2"
          >
            {props.log}
            <PacPillButton
              variant="outline"
              className="h-auto min-h-12 max-w-full min-w-[min(138px,40vw)] px-4 py-2 whitespace-normal"
              onClick={props.onCancel}
            >
              {gt`Cancel connection`}
            </PacPillButton>
          </div>
          {props.recovery.terminalShortcut && (
            <div className="mt-2">{props.recovery.terminalShortcut}</div>
          )}
          {props.recovery.actionError && (
            <p role="alert" className="text-sm wrap-anywhere text-pac-bad-text">
              {connectionFailureSummary(props.recovery.actionError)}
            </p>
          )}
        </div>
        <Dialog open={detailsOpen && !props.recovery.confirming} onOpenChange={setDetailsOpen}>
          <ConnectionReadings recovery={props.recovery} />
          <DialogPopup variant="solid" className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{gt`Connection details`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>{props.children}</DialogPanel>
          </DialogPopup>
        </Dialog>
      </div>
    </main>
  );
}
