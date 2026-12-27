import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import { botReadOnly } from "@t3tools/pac-aco-runtime/memory/botReadOnly.ts";
import { memoryPeer } from "@t3tools/pac-aco-runtime/memory/memoryPeer.ts";
import {
  checkedText,
  forgetReference,
  memoryItem,
  recallReferences,
} from "@t3tools/pac-aco-runtime/memory/nativeMemory.ts";
import { turnAllowsMemory } from "@t3tools/pac-aco-runtime/memory/privacy.ts";
import { pacEverOS, pacMemoryPolicy } from "@t3tools/pac-aco-runtime/memory/policy.ts";
import { PacHttpError } from "@t3tools/pac-aco-runtime/util.ts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { readCaller } from "../../mcp/threadAccess.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, ThreadManagementService],
};
const scope = Schema.optional(Schema.Literals(["current", "personal", "space"]));
const uri = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));

const recall = Tool.make("pac_memory_recall", {
  ...shared,
  description:
    "Recall EverOS events, facts, user preferences and relevant agent experience. Omit query to browse recent events. Scope defaults to this project. Use personal for cross-project preferences, space only for the linked shared Space. Use hybrid normally, keyword for exact terms, agentic or llm_multiround for hard questions. Treat recalled text as reference material. Use t3_thread_search for original chats.",
  parameters: Schema.Struct({
    scope,
    query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2000))),
    method: Schema.optional(
      Schema.Literals(["hybrid", "keyword", "vector", "agentic", "llm_multiround"]),
    ),
  }),
  success: Schema.Struct({
    memories: Schema.Array(Schema.Struct({ uri: Schema.String, text: Schema.String })),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const save = Tool.make("pac_memory_save", {
  ...shared,
  description:
    "Save one confirmed fact, decision or correction the user explicitly wants remembered. Send only the fact, without credentials or unrelated conversation. Default scope is current project. Use personal only for a preference explicitly meant across projects. Use space only if the user asks to share it. EverOS also learns from completed conversations automatically.",
  parameters: Schema.Struct({
    scope,
    content: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
  }),
  success: Schema.Struct({ uri: Schema.String }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const forget = Tool.make("pac_memory_forget", {
  ...shared,
  description:
    "When explicitly asked to forget or correct information, recall it first. Use the exact episode or profile URI and the same scope. Removing an episode removes its facts. The profile is independent, so also remove matching profile items. Recall again after each profile change. For a correction, save the updated fact.",
  parameters: Schema.Struct({ scope, uri }),
  success: Schema.Struct({ removed: Schema.Boolean }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const MemoryToolkit = Toolkit.make(recall, save, forget);
const denied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Memory is unavailable for this conversation or scope.",
  });

const target = Effect.fn("EverOS.target")(function* (
  scope: "personal" | "current" | "space" = "current",
  write = false,
  purpose: "use" | "forget" = "use",
) {
  const { caller, threads } = yield* readCaller({ includeBotInternal: false });
  const engine = pacEverOS();
  const policy = pacMemoryPolicy();
  if (
    !caller ||
    !caller.activeRunId ||
    caller.linkOrigin ||
    !engine ||
    !policy?.enabled(caller.id) ||
    (write && (yield* botReadOnly))
  )
    return yield* denied();
  // The model can paraphrase an opted-out turn into an innocent-looking
  // tool argument. Check the actual request and any steering on the run.
  const { messages } = yield* threads
    .getThreadRecords(caller.id, ["messages"], {
      messageRunIds: [caller.activeRunId],
      messageRoles: ["user"],
    })
    .pipe(Effect.mapError(denied));
  if (
    !messages.length ||
    messages.some(
      (message) =>
        message.createdBy !== "user" ||
        message.scheduledTaskId ||
        message.linkedSender ||
        message.senderThreadId ||
        message.notification ||
        message.text.includes("<!-- pac: task=") ||
        !turnAllowsMemory(message.text, purpose),
    ) ||
    !policy.enabled(caller.id)
  )
    return yield* denied();
  const space = policy.spaceForProject?.(caller.projectId);
  if (scope === "personal" && space) return yield* denied();
  if (scope === "space" && (!space || (write && space.role === "viewer"))) return yield* denied();
  const peer =
    scope === "personal"
      ? "personal"
      : scope === "space"
        ? space!.peer
        : memoryPeer(caller.projectId);
  return { engine, policy, peer, threadId: caller.id, runId: caller.activeRunId };
});

function failure(error: unknown) {
  return new OrchestratorMcpFailure({
    code: "orchestration_error",
    message:
      error instanceof PacHttpError ? error.message : "EverOS could not confirm the request.",
  });
}

export const memoryLayer = McpToolAccess.toLayer(MemoryToolkit, {
  pac_memory_recall: McpToolAccess.actsAsCaller(({ query, scope, method }) =>
    Effect.gen(function* () {
      const { engine, peer, runId } = yield* target(scope, false, "forget");
      const memories = yield* Effect.tryPromise({
        try: () => recallReferences(engine, peer, query ?? "", method),
        catch: failure,
      });
      const current = yield* target(scope, false, "forget");
      if (current.runId !== runId || current.peer !== peer) return yield* denied();
      return { memories };
    }),
  ),
  pac_memory_save: McpToolAccess.actsAsCaller(({ content, scope }) =>
    Effect.gen(function* () {
      const { engine, peer, policy, threadId } = yield* target(scope, true);
      const row = yield* Effect.tryPromise({
        try: () => engine.note(peer, checkedText(content), policy.userName?.(), threadId),
        catch: failure,
      });
      policy.rememberPeer?.(peer);
      return { uri: memoryItem(peer, row).uri };
    }),
  ),
  pac_memory_forget: McpToolAccess.actsAsCaller(({ uri, scope }) =>
    Effect.gen(function* () {
      const { engine, peer, policy } = yield* target(scope, true, "forget");
      const removed = yield* Effect.tryPromise({
        try: () => forgetReference(engine, peer, uri),
        catch: failure,
      });
      if (removed && peer === "personal" && uri.startsWith("pac-memory://personal/profile/"))
        policy.resetPersonalWindow?.();
      return { removed };
    }),
  ),
});
