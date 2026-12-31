import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import { PacInstallGuard, type PacRestartGuard } from "./restartGuard.ts";

export const reservePacAppRestart = Effect.fn("desktop.pac.reserveAppRestart")(function* (
  main: NonNullable<Parameters<PacRestartGuard["acquire"]>[1]>,
  trusted: () => boolean,
) {
  const guard = yield* PacInstallGuard;
  const state = yield* DesktopState.DesktopState;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const blocked = Effect.gen(function* () {
    return !trusted() || (yield* Ref.get(state.quitting)) || (yield* updates.isActionActive);
  });
  if (!guard || (yield* blocked)) return false;
  const allowed = yield* Effect.promise((signal) => guard.acquire(signal, main)).pipe(
    Effect.timeoutOption("5 seconds"),
    Effect.map(Option.getOrElse(() => false)),
  );
  // A competing install can own the reservation when acquire returns false.
  if (!allowed) return false;
  if (yield* blocked) {
    guard.release();
    return false;
  }
  return guard.commit();
});
