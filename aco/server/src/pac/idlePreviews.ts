import { PAC_IDLE_GRACE_MS, type PacReleaseCounts } from "@t3tools/pac-aco-runtime/module.ts";
import * as Effect from "effect/Effect";

import type { ServerTab } from "../preview/ServerBrowser.ts";
import type { ServerBrowserContexts } from "../preview/ServerBrowserContexts.ts";

// Read-only requests bypass agentOperating, and viewers join tab.viewers only after CDP connects.
export function makePreviewUsage() {
  const calls = new Map<string, number>();
  const hold = (id: string) => {
    calls.set(id, (calls.get(id) ?? 0) + 1);
    return () => {
      const remaining = calls.get(id)! - 1;
      if (remaining) calls.set(id, remaining);
      else calls.delete(id);
    };
  };
  return {
    busy: (id: string) => calls.has(id),
    viewer: (id: string) =>
      Effect.acquireRelease(
        Effect.sync(() => hold(id)),
        (done) => Effect.sync(done),
      ),
    request:
      <A>(id: string, run: () => Promise<A>) =>
      async () => {
        const done = hold(id);
        try {
          return await run();
        } finally {
          done();
        }
      },
  };
}

export const makeIdlePreviewRelease = (
  contexts: Pick<ServerBrowserContexts, "ownsSharedContext" | "releaseIdleBrowser">,
  idleTabs: (waitMs: number) => readonly ServerTab[],
  active: (threadId: ServerTab["threadId"]) => boolean,
) =>
  Effect.fn("Pac.releaseIdlePreviews")(function* (
    canRelease: (threadId: string) => Promise<boolean>,
  ) {
    const counts: PacReleaseCounts = { released: 0, skipped: 0, failed: 0 };
    const candidates = idleTabs(PAC_IDLE_GRACE_MS).filter(
      (tab) => tab.desktop === null && tab.isolatedContext,
    );
    // Recheck the same tabs after probing for background work. A popup in the same
    // context, even one still being adopted, would also disappear on context close.
    const release = Effect.fn("Pac.releaseIdlePreview")(
      function* (tab: ServerTab): Effect.fn.Return<keyof PacReleaseCounts> {
        if (!tab.threadId || !tab.control.agentId || active(tab.threadId)) return "skipped";
        const idle = yield* Effect.promise(async () => {
          try {
            return await canRelease(tab.threadId);
          } catch {
            return false;
          }
        });
        if (idle !== true) return "skipped";
        const context = tab.page.context();
        const pages = context.pages();
        if (
          !idleTabs(PAC_IDLE_GRACE_MS).includes(tab) ||
          active(tab.threadId) ||
          !contexts.ownsSharedContext(context) ||
          pages.length !== 1 ||
          pages[0] !== tab.page ||
          tab.page.isClosed() ||
          tab.control.generation !== 0 ||
          tab.agentOperating ||
          tab.closing ||
          tab.loading ||
          tab.abortedNavigation ||
          tab.authWaiters.size ||
          tab.recording ||
          tab.recordingStart ||
          tab.capturing ||
          tab.dialog ||
          tab.fileChooser ||
          tab.pacDownloadStarted
        ) {
          return "skipped";
        }
        const closed = yield* Effect.promise(() =>
          context.close().then(
            () => true,
            () => false,
          ),
        );
        return closed ? "released" : "failed";
      },
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => "failed" as const),
    );
    const results = yield* Effect.forEach(candidates, release, { concurrency: 4 });
    for (const result of results) counts[result]++;
    // Pending launches and every other context keep the shared browser alive.
    const retired = yield* Effect.promise(() =>
      contexts.releaseIdleBrowser().catch(() => null),
    ).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => null),
    );
    if (retired === null) counts.failed++;
    else if (retired && !counts.released) counts.released++;
    return counts;
  });
