import { ThreadId } from "@t3tools/contracts";
import { pacPreviewStartsInDevBrowser } from "@t3tools/pac-aco-runtime/computer/previewBrowser.ts";
import type { PacT3Access } from "@t3tools/pac-aco-runtime/module.ts";
import { devBrowserUrl, hasDevBrowserCredentials } from "@t3tools/pac-contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { isLiveCallerShell } from "../mcp/threadAccess.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewManager from "../preview/Manager.ts";

/** A task's $BROWSER can use only its live provider's existing preview_open grant. */
export const attachTaskPreview = Effect.fn("Pac.attachTaskPreview")(function* (
  t3: Pick<PacT3Access, "openTaskPreview"> | undefined,
) {
  if (!t3) return;
  const sessions = Option.getOrUndefined(
    yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions),
  );
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry),
  );
  const threads = Option.getOrUndefined(
    yield* Effect.serviceOption(ThreadManagement.ThreadManagementService),
  );
  const previews = Option.getOrUndefined(
    yield* Effect.serviceOption(PreviewManager.PreviewManager),
  );
  if (!sessions || !registry || !threads || !previews) return;
  // Two dev-server launches can arrive before the first tab reports a page load.
  const locks = yield* KeyedLock.make<ThreadId>();
  const open = Effect.fn("Pac.openTaskPreview")(function* (
    task: string,
    address: string,
    providerSessionId: string,
  ) {
    const threadId = ThreadId.make(task);
    const url = devBrowserUrl(address);
    if (!url || hasDevBrowserCredentials(url)) return false;
    return yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        if (!(yield* Effect.promise(() => pacPreviewStartsInDevBrowser(threadId, url))))
          return false;
        const shell = yield* threads.getThreadShell(threadId, { includeBotInternal: true });
        if (!shell || shell.deletedAt !== null) return false;
        const session = yield* sessions.read(threadId);
        if (
          !session?.browserToolsAvailable ||
          session.providerSessionId !== providerSessionId ||
          !isLiveCallerShell(shell, session.providerInstanceId)
        )
          return false;
        const scope = yield* registry.resolve(
          session.authorizationHeader.replace(/^Bearer\s+/, ""),
        );
        // The credential can still be valid while a different provider takes over this thread.
        const current = yield* sessions.read(threadId);
        if (
          !scope ||
          !current?.browserToolsAvailable ||
          current.providerSessionId !== providerSessionId ||
          scope.thread.threadId !== threadId ||
          scope.thread.providerSessionId !== providerSessionId ||
          scope.thread.providerInstanceId !== session.providerInstanceId ||
          !scope.capabilities.has("preview")
        )
          return false;
        // Leave automation bindings alone. Only reveal an exact match, never navigate another tab.
        const { sessions: tabs } = yield* previews.list({ threadId });
        const existing = tabs.find(
          (tab) =>
            tab.runtime === "server" &&
            tab.pacDevBrowser &&
            tab.automationOwner === undefined &&
            tab.reveal !== false &&
            (tab.navStatus._tag === "Loading" || tab.navStatus._tag === "Success") &&
            tab.navStatus.url === url,
        );
        if (existing) {
          yield* previews.requestReveal({ threadId, tabId: existing.tabId, force: true });
        } else {
          yield* previews.open({
            threadId,
            url,
            runtime: "server",
            reveal: true,
            pacDesktop: { id: undefined },
          });
        }
        return true;
      }),
    );
  });
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const callback: NonNullable<PacT3Access["openTaskPreview"]> = (...args) =>
    run(open(...args).pipe(Effect.orElseSucceed(() => false)));
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      t3.openTaskPreview = callback;
    }),
    () =>
      Effect.sync(() => {
        if (t3.openTaskPreview === callback) delete t3.openTaskPreview;
      }),
  );
});
