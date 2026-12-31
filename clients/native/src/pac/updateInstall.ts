import type { DesktopUpdateState } from "@t3tools/contracts";
import { PAC_INSTALL_REASON, type PacInstallReason } from "@t3tools/pac-bridge";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { reduceDesktopUpdateStateOnDownloadLost } from "../updates/updateMachine.ts";
import type { PacRestartGuard } from "./restartGuard.ts";
import { pacInstallWarning } from "./updateInstallCopy.ts";

type InstallAttempt = {
  readonly accepted: boolean;
  readonly completed: boolean;
  readonly failed: boolean;
  readonly refusal?: PacInstallReason;
};

function verifyPreparedRelease(
  current: DesktopUpdateState,
  version: string | undefined,
  offer: string | null,
) {
  if (!version || current.downloadedVersion !== version || current.availableVersion !== version)
    return "changed" as const;
  return offer === version ? null : ("unavailable" as const);
}

export const makePacInstallPolicy = Effect.fn("desktop.pac.makeInstallPolicy")(function* (input: {
  readonly guard: Pick<PacRestartGuard, "acquire" | "commit" | "release"> | null;
  readonly main: Effect.Effect<Parameters<PacRestartGuard["acquire"]>[1]>;
  readonly state: Effect.Effect<DesktopUpdateState>;
  readonly updateState: (
    update: (state: DesktopUpdateState) => DesktopUpdateState,
  ) => Effect.Effect<DesktopUpdateState>;
}) {
  const { guard, state } = input;
  if (!guard) return null;
  const offer = yield* Ref.make<string | null>(null);
  const release = Effect.sync(() => guard.release());

  const verifyDownload = Effect.fn("desktop.pac.verifyDownload")(function* (
    version: string | null,
    checked: boolean,
    fail: (message: string) => Effect.Effect<void>,
  ) {
    const current = yield* state;
    if (checked && (current.status !== "available" || current.availableVersion !== version))
      return PAC_INSTALL_REASON.changed;
    if (checked && version && (yield* Ref.get(offer)) === version) return null;
    // Other windows receive the state broadcast independently of the initiating IPC reply.
    yield* fail(pacInstallWarning(PAC_INSTALL_REASON.unavailable));
    return PAC_INSTALL_REASON.unavailable;
  });

  // A request only authorizes this cached release. Never enter the upstream flow that
  // may fetch and install a replacement after a feed change or a cache eviction.
  const install = Effect.fn("desktop.pac.install")(function* (
    version: string | undefined,
    recheck: Effect.Effect<boolean>,
    attempt: (version: string) => Effect.Effect<InstallAttempt>,
  ) {
    const refuse = (current: DesktopUpdateState, reason: PacInstallReason) => ({
      accepted: false,
      completed: false,
      failed: true,
      state: { ...current, message: PAC_INSTALL_REASON[reason] },
    });
    const retained = yield* state;
    if (!version || retained.downloadedVersion !== version) return refuse(retained, "changed");
    const checked = yield* recheck;
    const current = yield* state;
    if (!checked) return refuse(current, "unavailable");
    const invalid = verifyPreparedRelease(current, version, yield* Ref.get(offer));
    if (invalid) return refuse(current, invalid);
    const { refusal, ...result } = yield* attempt(version);
    const latest = yield* state;
    return refusal ? refuse(latest, refusal) : { ...result, state: latest };
  });

  const confirm = Effect.fn("desktop.pac.confirmRestart")(function* (
    version: string | undefined,
    missing: Effect.Effect<boolean>,
  ) {
    const allowed = yield* input.main.pipe(
      Effect.flatMap((main) => Effect.promise((signal) => guard.acquire(signal, main))),
      Effect.timeoutOption("5 seconds"),
      Effect.map(Option.getOrElse(() => false)),
    );
    const lost = allowed && (yield* missing);
    const invalid = verifyPreparedRelease(yield* state, version, yield* Ref.get(offer));
    if (invalid) return invalid;
    if (!allowed) return "busy" as const;
    if (lost) {
      yield* input.updateState((value) =>
        value.downloadedVersion === version ? reduceDesktopUpdateStateOnDownloadLost(value) : value,
      );
      return "missing" as const;
    }
    // A window can withdraw its vote during any of the asynchronous checks above.
    return guard.commit() ? null : ("busy" as const);
  });

  const reserve = Effect.fn("desktop.pac.reserveRestart")(function* (
    version: string | undefined,
    missing: Effect.Effect<boolean>,
    finish: Effect.Effect<void>,
  ) {
    const cancel = release.pipe(Effect.andThen(finish));
    const refusal = yield* confirm(version, missing).pipe(Effect.onError(() => cancel));
    if (refusal) yield* cancel;
    return refusal;
  });

  return {
    remember: (version: string | null) => Ref.set(offer, version),
    verifyDownload,
    install,
    reserve,
    release,
  };
});
