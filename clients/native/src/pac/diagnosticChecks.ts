import { PacAccountError } from "@t3tools/pac-account/client";
import type { PacConnectionStatus } from "@t3tools/pac-account/model";
import type { PacComputerChecks } from "@t3tools/pac-bridge";
import { computerIdFromAlias, sshAliasFor } from "@t3tools/pac-connection/routeFiles";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isCommandAvailable } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { diagnosisFailure } from "./computerDiagnostics.ts";
import type { PreparedRoute } from "./routes.ts";

type Signal = PacComputerChecks["signals"][number];
type Probe = Pick<PacComputerChecks, "ssh" | "runtime" | "signals">;
type ConnectionChecks = Probe & Pick<PacComputerChecks, "account" | "route">;

const skipped: Probe = { ssh: "unknown", runtime: "unknown", signals: [] };
const sshFailed = (signal: Signal): Probe => ({ ...skipped, ssh: "failed", signals: [signal] });

// Ignore curlrc and proxies. Only the HTTP status is read back, never the ACO response body.
const probeCommand =
  "/usr/bin/curl -q --silent --noproxy '*' --max-time 3 --output /dev/null --write-out '%{http_code}' http://127.0.0.1:3773/.well-known/t3/environment";

function signalFor(message: string): Signal {
  if (/timed? ?out/i.test(message)) return "timeout";
  if (/permission denied|host key verification failed/i.test(message)) return "auth";
  if (/refused/i.test(message)) return "refused";
  if (/could not resolve|ENOTFOUND|ERR_NAME_NOT_RESOLVED/i.test(message)) return "dns";
  if (/certificate|TLS|ERR_CERT_/i.test(message)) return "tls";
  return "unreachable";
}

function accountSignal(error: unknown): Signal {
  if (!(error instanceof PacAccountError)) return "other";
  if (error.status === 401 || error.status === 403) return "auth";
  return signalFor(error.message);
}

export const makeComputerChecks = Effect.fn("PacDesktop.makeComputerChecks")(function* (deps: {
  readonly ownerEpoch: (id: string) => number | null;
  readonly status: (id: string) => Promise<PacConnectionStatus>;
  readonly current: (id: string) => PreparedRoute | null;
  readonly allowed: (route: PreparedRoute) => boolean;
}) {
  const gate = yield* Semaphore.make(1);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;

  const probe = Effect.fn("PacDesktop.probeSsh")(
    function* (alias: string, config: string) {
      const child = yield* spawner.spawn(
        ChildProcess.make(
          platform === "win32" ? "ssh.exe" : "ssh",
          [
            "-F",
            config,
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "ConnectTimeout=10",
            "--",
            alias,
            probeCommand,
          ],
          { stdin: "ignore", forceKillAfter: "1 second" },
        ),
      );
      const tail = Stream.runFold(
        () => "",
        (text, chunk: string) => (text + chunk).slice(-1024),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), tail),
          child.stderr.pipe(Stream.decodeText(), tail),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (code === 255) return sshFailed(signalFor(stderr));
      if (code === 126 || code === 127) return { ...skipped, ssh: "ok" } as const;
      const signals: Signal[] = code === 7 ? ["refused"] : code === 28 ? ["timeout"] : [];
      return {
        ssh: "ok",
        runtime: code === 0 && /2\d\d$/u.test(stdout.trim()) ? "ok" : "failed",
        signals,
      } satisfies Probe;
    },
    Effect.scoped,
    Effect.orElseSucceed(() => sshFailed("ssh")),
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.succeed(sshFailed("timeout")),
    }),
  );

  const checkRoute = Effect.fn("PacDesktop.checkRoute")(function* (
    id: string,
    epoch: number,
  ): Effect.fn.Return<ConnectionChecks> {
    const policy = yield* Effect.tryPromise({
      try: () => deps.status(id),
      catch: accountSignal,
    }).pipe(
      Effect.timeoutOrElse({
        duration: "6 seconds",
        orElse: () => Effect.fail("timeout" as const),
      }),
      Effect.result,
    );
    if (policy._tag === "Failure" || policy.success.id !== id) {
      return {
        ...skipped,
        account: "failed",
        route: "unknown",
        signals: [policy._tag === "Failure" ? policy.failure : "auth"],
      };
    }
    const route = deps.current(id);
    if (!route) return { ...skipped, account: "ok", route: "unknown" };
    const refused = { ...skipped, account: "ok", route: "failed" } as const;
    const valid = () =>
      deps.ownerEpoch(id) === epoch && deps.current(id) === route && deps.allowed(route);
    if (
      route.computerId !== id ||
      !Number.isFinite(route.preparedAt) ||
      policy.success.connectionState !== "ready" ||
      policy.success.connectionMode !== route.mode ||
      policy.success.connectionRevision !== route.revision ||
      !valid()
    )
      return refused;
    // The gateway copy is removed on a mode switch, so a delayed launch cannot use a direct config.
    const config =
      route.mode === "gateway"
        ? path.join(path.dirname(route.configFile), "gateway_config")
        : route.configFile;
    const readable = yield* Effect.isSuccess(fs.access(config, { readable: true }));
    if (!readable || !valid()) return refused;
    const result = yield* probe(sshAliasFor(id), config);
    return valid() ? { ...result, account: "ok", route: "ok" } : refused;
  });

  const codex = isCommandAvailable("codex", { env }).pipe(
    Effect.provideService(Path.Path, path),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.map((found) => (found ? ("ok" as const) : ("failed" as const))),
    Effect.timeoutOrElse({
      duration: "3 seconds",
      orElse: () => Effect.succeed("unknown" as const),
    }),
  );
  return Effect.fn("PacDesktop.checkComputer")(function* (id: string) {
    const epoch = deps.ownerEpoch(id);
    if (epoch === null || computerIdFromAlias(sshAliasFor(id)) !== id)
      return yield* diagnosisFailure("ACCESS");
    const checks = yield* Effect.all(
      { connection: checkRoute(id, epoch), codex },
      { concurrency: "unbounded" },
    ).pipe(gate.withPermitsIfAvailable(1));
    if (Option.isNone(checks)) return yield* diagnosisFailure("BUSY");
    if (deps.ownerEpoch(id) !== epoch) return yield* diagnosisFailure("ACCOUNT_CHANGED");
    return {
      ...checks.value.connection,
      codex: checks.value.codex,
      checkedAt: yield* Clock.currentTimeMillis,
    };
  });
});
