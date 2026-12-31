// oxlint-disable effecttsgo/node-builtin-import -- Electron watches the request file shared with the device node.
// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- The updater's polling callbacks run outside the Effect fiber.
/**
 * Runs `PacAppUpdates` in `<state dir>/pac/app-update/`, beside the device node's `device/`. The
 * poll backs up the file watch, which misses events on some file systems. Updates are on by
 * default: one the background check finds is downloaded, and the App's prompt offers the restart.
 */
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { pacInstallReason } from "@t3tools/pac-bridge";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import { APP_UPDATE_REQUEST_FILE, APP_UPDATE_STATUS_FILE, PacAppUpdates } from "./appUpdate.ts";
import * as PacDesktop from "./PacDesktop.ts";

const POLL_INTERVAL = Duration.seconds(30);

export const listenPacAppUpdates: Effect.Effect<
  void,
  never,
  DesktopUpdates.DesktopUpdates | DesktopEnvironment.DesktopEnvironment | Scope.Scope
> = Effect.gen(function* () {
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const pac = yield* Effect.serviceOption(PacDesktop.PacDesktop);
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const directory = NodePath.join(environment.stateDir, "pac", "app-update");

  const appUpdates = new PacAppUpdates({
    requestFile: NodePath.join(directory, APP_UPDATE_REQUEST_FILE),
    statusFile: NodePath.join(directory, APP_UPDATE_STATUS_FILE),
    readText: (path) =>
      NodeFSP.readFile(path, "utf8").catch((cause: unknown) => {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return null;
        throw cause;
      }),
    writeText: async (path, content) => {
      await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      await NodeFSP.writeFile(temporary, content, { mode: 0o600 });
      await NodeFSP.rename(temporary, path);
    },
    currentVersion: (yield* updates.getState).currentVersion,
    updater: {
      state: () => runPromise(updates.getState),
      disabledReason: () => runPromise(updates.disabledReason.pipe(Effect.map(Option.getOrNull))),
      isActionActive: () => runPromise(updates.isActionActive),
      check: () => runPromise(updates.check("pac-app-update")),
      download: () => runPromise(updates.download),
      install: async (version) => {
        const result = await runPromise(updates.installPrepared(version));
        return {
          accepted: result.accepted,
          reason: pacInstallReason(result.state.message),
        };
      },
    },
    idleSeconds: () => Electron.powerMonitor.getSystemIdleTime(),
    remoteSessions: () =>
      Option.isSome(pac) ? runPromise(pac.value.remoteScreenSessions) : Promise.resolve(0),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    timestamp: () => new Date().toISOString(),
  });

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
      let watcher: NodeFS.FSWatcher | null = null;
      try {
        watcher = NodeFS.watch(directory, (_event, name) => {
          if (name === null || name === APP_UPDATE_REQUEST_FILE) void appUpdates.poll();
        });
        watcher.on("error", () => undefined);
      } catch {
        // The poll below still picks requests up.
      }
      void appUpdates.start();
      return watcher;
    }),
    (watcher) =>
      Effect.sync(() => {
        appUpdates.stop();
        watcher?.close();
      }),
  );
  yield* Effect.promise(() => appUpdates.poll()).pipe(
    Effect.delay(POLL_INTERVAL),
    Effect.forever,
    Effect.forkScoped,
  );

  const autoDownloaded = new Set<string>();
  yield* Effect.scoped(
    Effect.gen(function* () {
      const { latest, changes } = yield* updates.subscribe;
      yield* Stream.runForEach(Stream.concat(Stream.make(latest), changes), (state) => {
        const version = state.availableVersion;
        if (state.status !== "available" || version === null || autoDownloaded.has(version)) {
          return Effect.void;
        }
        autoDownloaded.add(version);
        return updates.download.pipe(Effect.asVoid);
      });
    }),
  ).pipe(Effect.forkScoped);
});
