import { ThreadId } from "@t3tools/contracts";
import type { PacT3Access } from "@t3tools/pac-aco-runtime/module.ts";
import { DEV_BROWSER_THREAD_ID } from "@t3tools/pac-contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as PreviewManager from "../preview/Manager.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";

const DEV_BROWSER_THREAD = ThreadId.make(DEV_BROWSER_THREAD_ID);

// The browser is available in the routes layer, after the runtime has started.
export const attachPreviewCleanup = Effect.fn("Pac.attachPreviewCleanup")(function* (
  t3: PacT3Access | undefined,
) {
  if (!t3) return;
  const browser = Option.getOrUndefined(yield* Effect.serviceOption(ServerBrowser.ServerBrowser));
  const previews = Option.getOrUndefined(
    yield* Effect.serviceOption(PreviewManager.PreviewManager),
  );
  const release = browser?.releaseIdlePreviews;
  if (!release) return;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const callback: NonNullable<PacT3Access["releaseIdlePreviews"]> = (canRelease) =>
    run(release(canRelease));
  const stopDevBrowser = Effect.fn("Pac.stopDevBrowser")(function* () {
    if (previews) yield* previews.close({ threadId: DEV_BROWSER_THREAD }).pipe(Effect.ignore);
    // Its pages leave a moment after their tabs.
    for (let wait = 0; wait < 12; wait++) {
      if (!(yield* Effect.promise(async () => browser.releaseUnused?.()))) return false;
      yield* Effect.sleep("250 millis");
    }
    return true;
  });
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      t3.releaseIdlePreviews = callback;
      t3.devBrowserRuns = () => browser.hasChrome?.() ?? false;
      t3.stopDevBrowser = () => run(stopDevBrowser());
    }),
    () =>
      Effect.sync(() => {
        if (t3.releaseIdlePreviews !== callback) return;
        delete t3.releaseIdlePreviews;
        delete t3.devBrowserRuns;
        delete t3.stopDevBrowser;
      }),
  );
});
