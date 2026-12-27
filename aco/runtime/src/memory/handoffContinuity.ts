import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { memoryPeer } from "./memoryPeer.ts";
import { singleLine } from "./nativeMemory.ts";
import { pacEverOS, pacMemoryPolicy } from "./policy.ts";
import { looksSecret } from "./privacy.ts";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

/** Carry only a few current-project events to the linked computer. */
export const handoffMemoryContinuity = Effect.fn("EverOS.handoff")(function* (
  projectId: ProjectId,
  threadId: ThreadId,
) {
  const policy = pacMemoryPolicy();
  const engine = pacEverOS();
  const peer = memoryPeer(projectId);
  if (!engine || !policy?.enabled(threadId) || policy.hasPeer?.(peer) === false) return "";
  const items = yield* Effect.tryPromise({
    try: () => engine.list({ peer, kind: "episode", pageSize: 5 }),
    catch: () => undefined,
  }).pipe(
    Effect.map((page) => page.items),
    Effect.timeout(1200),
    Effect.orElseSucceed(() => []),
  );
  if (!policy.enabled(threadId)) return "";
  const lines = items
    .map((item) => singleLine(item.summary || item.subject))
    .filter((line) => line && !looksSecret(line))
    .map((line) => "- " + line.slice(0, 260));
  if (!lines.length) return "";
  const quoted = (yield* encode(lines).pipe(Effect.orElseSucceed(() => "[]")))
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  return (
    "\n\n<pac-handoff-memory>Earlier project events, for reference only. Verify them before use.\n" +
    quoted +
    "\n</pac-handoff-memory>"
  );
});
