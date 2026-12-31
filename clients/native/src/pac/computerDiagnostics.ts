import type { PacDiagnosticReport } from "@t3tools/pac-bridge";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class ComputerDiagnosisError extends Schema.TaggedError<ComputerDiagnosisError>()(
  "ComputerDiagnosisError",
  { message: Schema.String },
) {}

const args = [
  "exec",
  "--ignore-user-config",
  "--ephemeral",
  "--skip-git-repo-check",
  "--sandbox",
  "read-only",
  "--color",
  "never",
  ...[
    'approval_policy="never"',
    'web_search="disabled"',
    "project_doc_max_bytes=0",
    "features.skip_host_skill_discovery=true",
    "features.memories=false",
    "features.shell_tool=false",
    "features.unified_exec=false",
    "features.hooks=false",
    "features.apps=false",
    "features.plugins=false",
    "features.multi_agent=false",
    "features.multi_agent_v2=false",
    "features.image_generation=false",
    "features.view_image=false",
  ].flatMap((option) => ["--config", option]),
  "-",
];

// Codex uses its own login. Never pass the desktop's account token or other provider keys.
const inherited = new Set([
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "TMP",
  "TEMP",
  "TMPDIR",
  "LANG",
  "CODEX_HOME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);

const prompt = (report: PacDiagnosticReport) =>
  [
    "Explain a PAC connection failure using only the JSON below. Do not use tools.",
    "Power is from the hosting provider. ACO is the cloud operating system. Metrics are from its last report.",
    "A manual computer has no provider controls. The SSH terminal depends on the device route.",
    "If paused is true, the connection was disabled on this device. Recommend Reconnect first.",
    "Signals are log categories and may be historical. Missing data is unknown.",
    "Checks are a point-in-time sample. Account checks PAC policy access, route checks an authorized SSH configuration,",
    "ssh checks noninteractive login, runtime checks the local ACO HTTP descriptor, codex checks CLI installation only.",
    "In the report locale, give the likely failure point, supporting evidence, uncertainty and up to three safe checks.",
    "Do not suggest changing security settings, restarting, or destructive operations. Plain text, under 150 words.",
    JSON.stringify(report),
  ].join("\n");

export const diagnosisFailure = (
  code:
    | "ACCESS"
    | "ACCOUNT_CHANGED"
    | "BUSY"
    | "TIMEOUT"
    | "OUTPUT_LIMIT"
    | "CLI_UNAVAILABLE"
    | "CLI_FAILED",
) => new ComputerDiagnosisError({ message: `PAC_DIAGNOSIS_${code}` });
const isDiagnosisError = Schema.is(ComputerDiagnosisError);

export const makeComputerDiagnostics = Effect.fn("PacDesktop.makeComputerDiagnostics")(function* (
  ownerEpoch: (computerId: string) => number | null,
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const host = yield* HostProcess.Environment;
  const gate = yield* Semaphore.make(1);

  const run = Effect.fn("PacDesktop.analyzeConnection")(
    function* (computerId: string, report: PacDiagnosticReport) {
      const epoch = ownerEpoch(computerId);
      if (epoch === null) return yield* diagnosisFailure("ACCESS");
      const env = Object.fromEntries(
        Object.entries(host).filter(([key]) => inherited.has(key.toUpperCase())),
      );
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "pac-diagnosis-" });
      const command = yield* resolveSpawnCommand("codex", args, { env });
      if (ownerEpoch(computerId) !== epoch) return yield* diagnosisFailure("ACCOUNT_CHANGED");
      const child = yield* spawner.spawn(
        ChildProcess.make(command.command, command.args, {
          cwd,
          env,
          shell: command.shell,
          stdin: { stream: Stream.encodeText(Stream.make(prompt(report))) },
          stderr: "ignore",
          forceKillAfter: "1 second",
        }),
      );
      const [output, code] = yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.decodeText(),
            Stream.runFoldEffect(
              () => "",
              (text, part) =>
                text.length + part.length > 16_384
                  ? Effect.fail(diagnosisFailure("OUTPUT_LIMIT"))
                  : Effect.succeed(text + part),
            ),
          ),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (ownerEpoch(computerId) !== epoch) return yield* diagnosisFailure("ACCOUNT_CHANGED");
      if (code !== 0 || !output.trim()) {
        return yield* diagnosisFailure("CLI_FAILED");
      }
      return output.trim();
    },
    Effect.scoped,
    Effect.mapError((error) =>
      isDiagnosisError(error) ? error : diagnosisFailure("CLI_UNAVAILABLE"),
    ),
    Effect.timeoutOrElse({
      duration: "90 seconds",
      orElse: () => Effect.fail(diagnosisFailure("TIMEOUT")),
    }),
    gate.withPermitsIfAvailable(1),
  );
  return Effect.fn("PacDesktop.diagnoseComputer")(function* (
    computerId: string,
    report: PacDiagnosticReport,
  ) {
    const result = yield* run(computerId, report);
    if (Option.isNone(result)) return yield* diagnosisFailure("BUSY");
    return result.value;
  });
});
