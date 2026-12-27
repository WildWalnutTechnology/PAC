import type {
  PacComputerChecks,
  PacComputerStatus,
  PacDiagnosticReport,
  PacNodeLogEntry,
} from "@t3tools/pac-bridge";
import { T, useGT, useLocale } from "gt-react";
import {
  CopyIcon,
  BotIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  StethoscopeIcon,
} from "lucide-react";
import { use, useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { pacBridge } from "../account/pacAccountStore";
import { PhoneDiagnosticReport } from "./PhoneDiagnosticReport";
import { PhoneConnectionContext } from "./phoneConnectionContext";
import { type RecoveryContext, recoveryReport } from "./recoveryReport";

function diagnosisError(gt: ReturnType<typeof useGT>, error: unknown) {
  const code = (error instanceof Error ? error.message : String(error)).match(
    /PAC_DIAGNOSIS_([A-Z_]+)/u,
  )?.[1];
  switch (code) {
    case "ACCESS":
    case "ACCOUNT_CHANGED":
      return gt`Check your account and select the computer again.`;
    case "BUSY":
      return gt`A check is already running.`;
    case "TIMEOUT":
      return gt`The check timed out. Try again.`;
    case "OUTPUT_LIMIT":
      return gt`The response was too long. Try again.`;
    case "CLI_UNAVAILABLE":
    case "CLI_FAILED":
      return gt`Check that Codex CLI is installed and signed in on this device.`;
    default:
      return gt`Analysis failed`;
  }
}

function CheckResults({ checks }: { readonly checks: PacComputerChecks }) {
  const gt = useGT();
  const locale = useLocale();
  const labels = {
    account: gt`Account access`,
    route: gt`Connection route`,
    ssh: gt`SSH sign-in`,
    runtime: gt`ACO service`,
    codex: gt`Codex CLI`,
  };
  const result = { ok: gt`Passed`, failed: gt`Failed`, unknown: gt`Not checked` };
  return (
    <div className="text-sm">
      <h3 className="mb-2 flex justify-between gap-2 text-pac-sm font-medium text-pac-muted tabular-nums">
        <T>Read-only checks</T>
        <time>{new Date(checks.checkedAt).toLocaleTimeString(locale)}</time>
      </h3>
      <ul className="divide-y divide-pac-fg/8 rounded-pac-card border border-pac-fg/10 px-4">
        {(["account", "route", "ssh", "runtime", "codex"] as const).map((key) => {
          const value = checks[key];
          const Icon =
            value === "ok" ? CircleCheckIcon : value === "failed" ? CircleXIcon : CircleDashedIcon;
          return (
            <li key={key} className="flex min-h-11 items-center justify-between gap-3 py-2">
              {labels[key]}
              <span
                className={
                  value === "failed"
                    ? "flex items-center gap-1.5 text-pac-sm text-pac-bad-text"
                    : value === "ok"
                      ? "flex items-center gap-1.5 text-pac-sm text-pac-ok-text"
                      : "flex items-center gap-1.5 text-pac-sm text-pac-muted"
                }
              >
                <Icon size={16} aria-hidden />
                {result[value]}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function LocalDiagnosis(props: {
  readonly computerId: string;
  readonly context: RecoveryContext;
  readonly status: PacComputerStatus | null;
  readonly entries: readonly PacNodeLogEntry[];
  readonly onChecks: (checks: PacComputerChecks | null) => void;
  readonly locked: boolean;
  readonly suggestion: string | null;
  readonly recommended: { readonly label: string; readonly onClick: () => void } | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [report, setReport] = useState<PacDiagnosticReport | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"checks" | "codex" | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setError(gt`Could not copy the report.`),
  });
  const bridge = pacBridge();
  const diagnose = bridge?.diagnoseComputer;
  const check = bridge?.checkComputer;
  const capture = (checks: PacComputerChecks | null) =>
    recoveryReport(props.status, props.context, locale, Date.now(), {
      computerId: props.computerId,
      entries: props.entries,
      checks,
    });
  const phone = use(PhoneConnectionContext);
  if (phone && !check && !diagnose) {
    return (
      <PhoneDiagnosticReport
        route={phone.route}
        status={props.status}
        suggestion={props.suggestion}
        capture={() => capture(null)}
        reading={phone.reading}
        refresh={phone.refresh}
      />
    );
  }
  const preview = async (probe: boolean) => {
    setOpen(true);
    if (busy) return;
    setError(null);
    setAnswer(null);
    setReport(capture(null));
    if (!check || !probe) return;
    props.onChecks(null);
    setBusy("checks");
    try {
      const checks = await check(props.computerId);
      props.onChecks(checks);
      setReport(capture(checks));
    } catch (cause) {
      setError(diagnosisError(gt, cause));
    }
    setBusy(null);
  };
  const run = async () => {
    if (!diagnose || busy || !report) return;
    setBusy("codex");
    setError(null);
    try {
      setAnswer(await diagnose(props.computerId, report));
    } catch (cause) {
      setError(diagnosisError(gt, cause));
    }
    setBusy(null);
  };
  const json = JSON.stringify(report, null, 2);
  const unavailable = report?.checks?.codex === "failed" || !diagnose;
  return (
    <>
      {check ? (
        <Button
          size="sm-multiline"
          variant="ghost-muted"
          disabled={props.locked}
          onClick={() => void preview(true)}
        >
          {busy === "checks" ? (
            <Spinner size="sm" />
          ) : (
            <StethoscopeIcon
              aria-hidden
              className="@min-[18rem]/device:@max-[24rem]/device:hidden"
            />
          )}
          <T>Check connection</T>
        </Button>
      ) : null}
      <Button
        size="sm-multiline"
        variant="ghost-muted"
        onClick={() => {
          if (busy || answer) setOpen(true);
          else if (report?.checks && Date.now() - report.checks.checkedAt < 60_000) setOpen(true);
          else void preview(false);
        }}
      >
        {busy === "codex" ? (
          <Spinner size="sm" />
        ) : (
          <BotIcon aria-hidden className="@min-[18rem]/device:@max-[24rem]/device:hidden" />
        )}
        {diagnose ? gt`Ask local Agent` : gt`Diagnostic report`}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup data-pac-task-dialog="" variant="solid" className="sm:max-w-[34rem]">
          <DialogHeader>
            <DialogTitle>
              {report?.checks || busy === "checks"
                ? gt`Connection checks`
                : diagnose
                  ? gt`Local Agent · Codex`
                  : gt`Diagnostic report`}
            </DialogTitle>
            <DialogDescription>
              {busy === "checks"
                ? gt`Checking the authorized route without changing the computer or calling a model.`
                : unavailable
                  ? gt`Copy this summary into your local Agent to investigate the connection.`
                  : gt`Codex on this device sends the summary below to its model. This may use your quota. It excludes raw logs and credentials. Codex cannot restart the computer.`}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 gap-3 overflow-auto px-6 pb-3">
            {busy ? (
              <p role="status" className="flex items-center gap-2 text-sm">
                <Spinner size="sm" />
                <T>Analyzing connection…</T>
              </p>
            ) : null}
            {report?.checks ? <CheckResults checks={report.checks} /> : null}
            {report?.checks && props.suggestion && !answer ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-pac-card bg-pac-fg/4 px-4 py-3">
                <p className="text-sm font-medium">{props.suggestion}</p>
                {props.recommended && (
                  <Button
                    variant="outline"
                    disabled={!!busy || props.locked}
                    onClick={() => {
                      setOpen(false);
                      props.recommended?.onClick();
                    }}
                  >
                    {props.recommended.label}
                  </Button>
                )}
              </div>
            ) : null}
            {report?.checks?.codex === "failed" ? (
              <p className="text-xs text-pac-muted">{gt`Check that Codex CLI is installed and signed in on this device.`}</p>
            ) : null}
            {answer ? (
              <p className="select-text text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                {answer}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm wrap-anywhere text-destructive">
                {error}
              </p>
            ) : null}
            {busy !== "checks" && (
              <details open={!answer && !report?.checks}>
                <summary className="cursor-pointer text-sm text-pac-muted">
                  <T>Diagnostic report</T>
                </summary>
                <pre className="mt-2 max-h-[34dvh] overflow-auto rounded-lg bg-pac-fg/5 p-3 select-text font-pac-mono text-xs whitespace-pre-wrap">
                  {json}
                </pre>
              </details>
            )}
          </div>
          <DialogFooter>
            {check && (
              <Button
                variant="outline"
                disabled={!!busy || props.locked}
                onClick={() => void preview(true)}
              >
                <T>Check connection</T>
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy === "checks"}
              onClick={() => copyToClipboard(json)}
            >
              <CopyIcon aria-hidden />
              {isCopied ? gt`Copied` : gt`Copy report`}
            </Button>
            {answer ? (
              <Button onClick={() => void preview(false)}>
                <T>New analysis</T>
              </Button>
            ) : !unavailable ? (
              <Button disabled={!!busy} onClick={() => void run()}>
                <T>Analyze with Codex</T>
              </Button>
            ) : null}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
