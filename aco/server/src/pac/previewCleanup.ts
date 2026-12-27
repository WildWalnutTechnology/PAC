import type { PacT3Access } from "@t3tools/pac-aco-runtime/module.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerBrowser from "../preview/ServerBrowser.ts";

// The browser is available in the routes layer, after the runtime has started.
export const attachPreviewCleanup = Effect.fn("Pac.attachPreviewCleanup")(function* (
  t3: PacT3Access | undefined,
) {
  if (!t3) return;
  const browser = Option.getOrUndefined(yield* Effect.serviceOption(ServerBrowser.ServerBrowser));
  const release = browser?.releaseIdlePreviews;
  if (!release) return;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const callback: NonNullable<PacT3Access["releaseIdlePreviews"]> = (canRelease) =>
    run(release(canRelease));
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      t3.releaseIdlePreviews = callback;
    }),
    () =>
      Effect.sync(() => {
        if (t3.releaseIdlePreviews === callback) delete t3.releaseIdlePreviews;
      }),
  );
});
