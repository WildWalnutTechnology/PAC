import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const termWait = Duration.millis(1_500);
const killWait = Duration.seconds(1);
const pollInterval = Duration.millis(100);

// PAC: separate development homes can share a checkout and its Vite server.
// Never let one watcher's restart terminate the other profile.
interface DevAppScope {
  readonly desktopDir: string;
  readonly profileId: string;
}

const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const devAppPattern = ({ desktopDir, profileId }: DevAppScope) =>
  `(^| )--t3code-dev-root=${literal(desktopDir)} (.* )?--t3code-dev-profile=${literal(profileId)}( |$)`;

export const findDevApps = Effect.fn("DevAppCleanup.findDevApps")(function* (scope: DevAppScope) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lines = yield* spawner
    .lines(ChildProcess.make("pgrep", ["-f", "--", devAppPattern(scope)]))
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  return lines
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
});

const signalDevApps = Effect.fn("DevAppCleanup.signalDevApps")(function* (
  scope: DevAppScope,
  signal: "TERM" | "KILL",
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* spawner
    .exitCode(ChildProcess.make("pkill", [`-${signal}`, "-f", "--", devAppPattern(scope)]))
    .pipe(Effect.ignore);
});

const waitForDevAppsGone = (scope: DevAppScope, timeout: Duration.Duration) =>
  findDevApps(scope).pipe(
    Effect.repeat({ until: (pids) => pids.length === 0, schedule: Schedule.spaced(pollInterval) }),
    Effect.timeoutOrElse({ duration: timeout, orElse: () => findDevApps(scope) }),
  );

// Stop every running copy of this profile's app: TERM, then KILL whatever is still there.
export const terminateDevApps = Effect.fn("DevAppCleanup.terminateDevApps")(function* (
  scope: DevAppScope,
) {
  if ((yield* findDevApps(scope)).length === 0) return;

  yield* signalDevApps(scope, "TERM");
  if ((yield* waitForDevAppsGone(scope, termWait)).length === 0) return;

  yield* signalDevApps(scope, "KILL");
  const survivors = yield* waitForDevAppsGone(scope, killWait);
  if (survivors.length > 0) {
    yield* Console.error(
      `[dev-electron] could not stop development app pid ${survivors.join(", ")}; the next launch may lose the single-instance lock`,
    );
  }
});

// dev-electron.mjs is an imperative supervisor; this is its one way into these effects.
export const runDevAppCleanup = <A>(
  effect: Effect.Effect<A, never, ChildProcessSpawner.ChildProcessSpawner>,
) => Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));
