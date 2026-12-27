import type {
  PacComputerStatus,
  PacDiagnosticReport,
  PacComputerChecks,
  PacNodeLogEntry,
} from "@t3tools/pac-bridge";
import { STALE_READING_MS, usage } from "./disconnectDiagnosis.logic";

import { scopedNodeLog } from "./recoveryLogText";
export { recoveryLogText } from "./recoveryLogText";

export interface RecoveryContext {
  readonly paused?: boolean;
  readonly phase: PacDiagnosticReport["phase"];
  readonly stage: PacDiagnosticReport["stage"];
  readonly attempt: number;
  readonly node: PacDiagnosticReport["node"];
  readonly mode: PacDiagnosticReport["mode"];
  readonly failure: string | null;
}

const signals: ReadonlyArray<readonly [PacDiagnosticReport["signals"][number], RegExp]> = [
  ["timeout", /timeout|timed out|deadline exceeded|超时/i],
  ["dns", /dns|enotfound|no such host|name resolution/i],
  ["tls", /tls|certificat|err_cert_|x509/i],
  ["auth", /permission denied|authenticat|unauthorized|forbidden|401|403/i],
  ["refused", /refused/i],
  ["unreachable", /unreachable|no route/i],
  ["ssh", /ssh|host key/i],
  ["relay", /relay/i],
  ["gateway", /gateway/i],
  ["restart", /restart|reboot/i],
  ["update", /updat|upgrad/i],
  ["offline", /offline/i],
  ["online", /online/i],
];

// Only send categories and measurements. Node logs cover every computer on this device.
export function recoveryReport(
  status: PacComputerStatus | null,
  context: RecoveryContext,
  locale: string,
  now: number,
  diagnostics?: {
    readonly computerId: string;
    readonly entries: readonly PacNodeLogEntry[];
    readonly checks: PacComputerChecks | null;
  },
): PacDiagnosticReport {
  const { monitor, provider } = status ?? {};
  const age = (at: number | null | undefined) =>
    at == null ? null : Math.max(0, Math.floor((now - at) / 1000));
  const metricsAgeSeconds = age(monitor?.metricsAt);
  const metrics =
    metricsAgeSeconds !== null && metricsAgeSeconds * 1000 <= STALE_READING_MS
      ? monitor?.metrics
      : null;
  const checks = diagnostics?.checks ?? null;
  const targeted = diagnostics ? scopedNodeLog(diagnostics.entries, diagnostics.computerId) : [];
  const languages: PacDiagnosticReport["locale"][] = [
    "zh",
    "en",
    "de",
    "es",
    "fr",
    "ja",
    "ko",
    "pl",
    "pt-BR",
    "ru",
    "sv",
  ];
  const observations = [
    context.failure,
    status?.runtimeUpdate &&
    status.runtimeUpdate.phase !== "done" &&
    Math.abs(now - Date.parse(status.runtimeUpdate.at)) <= STALE_READING_MS
      ? "update"
      : null,
    status?.providerError,
    ...targeted
      .filter((line) => line.time && Math.abs(now - Date.parse(line.time)) <= STALE_READING_MS)
      .map((line) => line.text),
    ...(monitor?.events ?? [])
      .filter((event) => event.at !== null && Math.abs(now - event.at) <= STALE_READING_MS)
      .slice(0, 16)
      .map((event) => event.kind + " " + event.message),
  ];
  return {
    locale:
      languages.find((language) => language === locale || locale.startsWith(language + "-")) ??
      "en",
    provider:
      provider === "manual" || provider === "contabo" || provider === "infrawire"
        ? provider
        : provider
          ? "other"
          : null,
    providerReachable:
      provider === "manual" || status?.details?.managed === false
        ? null
        : (status?.providerReachable ?? null),
    power: status?.power ?? null,
    monitor: monitor?.state ?? null,
    cpuPercent: metrics?.cpuPercent ?? null,
    memoryPercent:
      usage(metrics?.memUsedBytes ?? null, metrics?.memTotalBytes ?? null)?.percent ?? null,
    diskPercent:
      usage(metrics?.diskUsedBytes ?? null, metrics?.diskTotalBytes ?? null)?.percent ?? null,
    heartbeatAgeSeconds: age(monitor?.lastSeen),
    metricsAgeSeconds,
    checks,
    phase: context.phase,
    paused: context.paused ?? null,
    stage: context.stage,
    attempt: context.attempt,
    node: context.node,
    mode: context.mode,
    signals: [
      ...new Set([
        ...(checks?.signals ?? []),
        ...observations.flatMap((text) =>
          text ? signals.filter(([, pattern]) => pattern.test(text)).map(([name]) => name) : [],
        ),
      ]),
    ].slice(0, 32),
  };
}
