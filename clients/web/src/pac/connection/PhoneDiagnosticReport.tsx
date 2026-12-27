import type { PacComputerStatus, PacDiagnosticReport, PacRouteInfo } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CopyIcon,
  RotateCwIcon,
} from "lucide-react";
import { useState } from "react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowSecond } from "~/hooks/useNowSecond";
import { PhoneMark } from "../account/PhoneGate";
import { STALE_READING_MS } from "./disconnectDiagnosis.logic";

/** iOS exposes live status and route observations, but has no local SSH probe or CLI. */
export function PhoneDiagnosticReport(props: {
  readonly status: PacComputerStatus | null;
  readonly route: PacRouteInfo | null;
  readonly capture: () => PacDiagnosticReport;
  readonly suggestion: string | null;
  readonly refresh: (() => void) | undefined;
  readonly reading: boolean;
}) {
  const gt = useGT();
  const now = useNowSecond();
  const [error, setError] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setError(gt`Could not copy the report.`),
  });
  const { status, route } = props;
  const isRecent = (at: number | undefined | null) =>
    at != null && Math.abs(at - now) <= STALE_READING_MS;
  const soft = status?.softRecovery;
  const runtime = isRecent(soft?.checkedAt) ? soft?.runtime : "unknown";
  const heartbeat = status?.monitor;
  const checks = [
    {
      label: gt`Cloud computer status`,
      state:
        !status || !isRecent(status.checkedAt)
          ? "unknown"
          : status.providerReachable
            ? "ok"
            : "failed",
    },
    {
      label: gt`Connection route`,
      state: route && ["relay", "gateway", "direct"].includes(route.path) ? "ok" : "unknown",
    },
    {
      label: gt`Last heartbeat`,
      state:
        heartbeat?.state === "ok" && isRecent(heartbeat.lastSeen)
          ? "ok"
          : heartbeat?.state === "offline"
            ? "failed"
            : "unknown",
    },
    { label: gt`ACO service`, state: runtime },
  ];
  return (
    <div data-phone-report="">
      <div data-phone-summary="">
        <PhoneMark />
        <h3>{runtime === "failed" ? gt`ACO service did not respond` : gt`Connection overview`}</h3>
        <p>{props.suggestion ?? gt`Review the latest status from your cloud computer.`}</p>
      </div>
      <h3 className="mt-10 mb-3 px-3 text-sm text-pac-muted">{gt`Read-only checks`}</h3>
      <dl data-phone-rows="">
        {checks.map(({ label, state }) => {
          const Icon =
            state === "ok"
              ? CircleCheckIcon
              : state === "failed"
                ? CircleAlertIcon
                : CircleDashedIcon;
          return (
            <div key={label} data-phone-check={state}>
              <Icon aria-hidden />
              <dt>{label}</dt>
              <dd>
                {state === "ok" ? gt`Passed` : state === "failed" ? gt`Failed` : gt`Not checked`}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="mt-5 mb-8 px-3 text-sm text-pac-muted">{gt`Credentials and raw logs are excluded.`}</p>
      {error && (
        <p role="alert" className="text-sm text-pac-bad-text">
          {error}
        </p>
      )}
      <div className="mt-auto flex gap-2">
        <button
          type="button"
          data-pac-entry-secondary=""
          onClick={() => {
            setError(null);
            copyToClipboard(JSON.stringify(props.capture(), null, 2));
          }}
        >
          <CopyIcon aria-hidden size={19} />
          {isCopied ? gt`Copied` : gt`Copy report`}
        </button>
        {props.refresh && (
          <button
            type="button"
            data-pac-entry-primary=""
            disabled={props.reading}
            onClick={props.refresh}
          >
            <RotateCwIcon
              size={19}
              aria-hidden
              className={props.reading ? "motion-safe:animate-spin" : undefined}
            />
            {gt`Refresh`}
          </button>
        )}
      </div>
    </div>
  );
}
