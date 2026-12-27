import * as Schema from "effect/Schema";

const percent = Schema.NullOr(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })));
const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));

const signals = Schema.Array(
  Schema.Literals([
    "timeout",
    "dns",
    "tls",
    "auth",
    "refused",
    "unreachable",
    "ssh",
    "relay",
    "gateway",
    "restart",
    "offline",
    "online",
    "update",
    "other",
  ]),
).check(Schema.isMaxLength(32));
const check = Schema.Literals(["ok", "failed", "unknown"]);
export const PacComputerChecksSchema = Schema.Struct({
  checkedAt: count,
  account: check,
  route: check,
  ssh: check,
  runtime: check,
  codex: check,
  signals,
});
export type PacComputerChecks = typeof PacComputerChecksSchema.Type;

/** Only bounded readings and known categories cross into the Agent prompt. No names or log text. */
export const PacDiagnosticReportSchema = Schema.Struct({
  locale: Schema.Literals(["en", "zh", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv"]),
  provider: Schema.NullOr(Schema.Literals(["contabo", "infrawire", "manual", "other"])),
  providerReachable: Schema.NullOr(Schema.Boolean),
  power: Schema.NullOr(
    Schema.Literals(["running", "stopped", "rescue", "busy", "error", "unknown"]),
  ),
  monitor: Schema.NullOr(Schema.Literals(["installing", "ok", "offline", "stopped", "unknown"])),
  cpuPercent: percent,
  memoryPercent: percent,
  diskPercent: percent,
  heartbeatAgeSeconds: Schema.NullOr(count),
  paused: Schema.NullOr(Schema.Boolean),
  phase: Schema.NullOr(
    Schema.Literals([
      "available",
      "offline",
      "connected",
      "connecting",
      "reconnecting",
      "error",
      "unsupported",
    ]),
  ),
  stage: Schema.NullOr(
    Schema.Literals(["account", "computer", "network", "tunnel", "runtime", "sync"]),
  ),
  attempt: count,
  node: Schema.NullOr(Schema.Literals(["off", "connecting", "connected", "offline"])),
  mode: Schema.NullOr(Schema.Literals(["direct", "gateway"])),
  signals,
  metricsAgeSeconds: Schema.optionalKey(Schema.NullOr(count)),
  checks: Schema.optionalKey(Schema.NullOr(PacComputerChecksSchema)),
});
export type PacDiagnosticReport = typeof PacDiagnosticReportSchema.Type;

export const PacCheckComputerInputSchema = Schema.String.check(
  Schema.isPattern(/^server-[a-zA-Z0-9-]{1,100}$/u),
);

export const PacDiagnoseComputerInputSchema = Schema.Struct({
  computerId: PacCheckComputerInputSchema,
  report: PacDiagnosticReportSchema,
});
