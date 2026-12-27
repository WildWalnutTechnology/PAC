import type { ServerSettingsError } from "@t3tools/contracts";
import type { PacReleaseCounts, PacT3Access } from "@t3tools/pac-aco-runtime/module.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerSettings from "../serverSettings.ts";
import * as LocalSpeechSynthesis from "../speech/LocalSpeechSynthesis.ts";
import * as SpeechService from "../speech/SpeechService.ts";

export interface SpeechCleanupTarget {
  readonly canReload: Effect.Effect<boolean>;
  readonly releaseIfIdle: Effect.Effect<boolean>;
}

export const attachSpeechCleanup = Effect.fn("Pac.attachSpeechCleanup")(function* (
  t3: Pick<PacT3Access, "releaseIdleSpeech"> | undefined,
) {
  if (!t3) return;
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const speech = Option.getOrUndefined(yield* Effect.serviceOption(SpeechService.SpeechService));
  const synthesis = Option.getOrUndefined(
    yield* Effect.serviceOption(LocalSpeechSynthesis.LocalSpeechSynthesis),
  );
  if (!settings || (!speech && !synthesis)) return;

  const release = Effect.fn("Pac.releaseIdleSpeechWorker")(
    function* (
      target: SpeechCleanupTarget,
    ): Effect.fn.Return<keyof PacReleaseCounts, ServerSettingsError> {
      if (!(yield* target.canReload)) return "skipped";
      if ((yield* settings.getSettings).speechModelUnloadTimeout === "never") return "skipped";
      return (yield* target.releaseIfIdle) ? "released" : "skipped";
    },
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => "failed" as const),
  );
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const cleanup = Effect.gen(function* () {
    const counts: PacReleaseCounts = { released: 0, skipped: 0, failed: 0 };
    const targets = [
      ...(speech?.speechCleanupTargets?.() ?? []),
      ...(synthesis?.speechCleanupTargets?.() ?? []),
    ];
    for (const target of targets) counts[yield* release(target)]++;
    return counts;
  });
  const callback = () => run(cleanup);
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      t3.releaseIdleSpeech = callback;
    }),
    () =>
      Effect.sync(() => {
        if (t3.releaseIdleSpeech === callback) delete t3.releaseIdleSpeech;
      }),
  );
});
