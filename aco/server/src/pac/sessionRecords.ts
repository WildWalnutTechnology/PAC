import {
  RunId,
  type MessageId,
  type OrchestrationV2ConversationMessage,
  type ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

export const ACTIVE_RUN_STATUSES = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
] as const;

/** Whether a session snapshot shows this message. */
export const isSessionMessage = (
  message: OrchestrationV2ConversationMessage,
): message is OrchestrationV2ConversationMessage & { role: "user" | "assistant" } =>
  !message.streaming &&
  (message.role === "user" || message.role === "assistant") &&
  message.text.trim().length > 0;

/**
 * Picks in the store's own order, by first turn item with item-less (queued) messages last:
 * creation order would lose a queued message. RANK keeps every message tied at the cut. The +
 * drops message_id's TEXT affinity, or SQLite walks all message items once per message.
 */
export const lastMessageIds = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runId: RunId | undefined,
  take: number,
) =>
  sql<{ readonly message_id: MessageId }>`
    SELECT message_id FROM (
      SELECT message_id, RANK() OVER (ORDER BY ordinal DESC, created_at DESC) AS place
      FROM (
        SELECT message.message_id, message.created_at, COALESCE((
          SELECT MIN(item.ordinal)
          FROM orchestration_v2_projection_turn_items AS item
            INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
          WHERE item.thread_id = ${threadId}
            AND item.type IN ('user_message', 'assistant_message')
            AND json_valid(item.payload_json)
            AND json_extract(item.payload_json, '$.messageId') = +message.message_id
        ), ${Number.MAX_SAFE_INTEGER}) AS ordinal
        FROM orchestration_v2_projection_messages AS message
        WHERE ${
          runId === undefined
            ? sql`message.thread_id = ${threadId}`
            : sql`+message.thread_id = ${threadId} AND message.run_id = ${runId}`
        }
      )
    ) WHERE place <= ${take}
  `;

/** Below this many turn items, reading the whole thread takes no more work than picking from it. */
const WHOLE_READ_ITEMS = 100;

/**
 * The records a session snapshot is built from. A long thread is not loaded whole: only active and
 * latest runs, pending requests with their cards, a failed run's errors and enough of the last
 * messages to show `limit` of them. With `runId`, that run and its messages.
 */
export const readSessionRecords = Effect.fn("pac.readSessionRecords")(function* (
  sql: SqlClient.SqlClient,
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadRecords">,
  threadId: ThreadId,
  options: {
    readonly limit: number;
    readonly runId?: string | undefined;
    readonly wholeReadItems?: number | undefined;
  },
) {
  const runId = options.runId ? RunId.make(options.runId) : undefined;
  const wholeReadItems = options.wholeReadItems ?? WHOLE_READ_ITEMS;
  const readWhole = threads.getThreadRecords(threadId, [
    "runs",
    "messages",
    "runtimeRequests",
    "turnItems",
  ]);

  // One transaction, so a run that ends between two reads cannot yield a state that never was.
  const readRecent = sql
    .withTransaction(
      Effect.gen(function* () {
        const { thread, runs, runtimeRequests } = yield* threads.getThreadRecords(
          threadId,
          ["runs", "runtimeRequests"],
          {
            ...(runId
              ? { runIds: [runId] }
              : { latestRunLimit: 1, runStatuses: ACTIVE_RUN_STATUSES }),
            // A finished run has no pending requests.
            runtimeRequestStatuses: runId ? [] : ["pending"],
          },
        );

        let messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [];
        // Room for empty, streaming and system messages, only told apart once decoded.
        for (let take = options.limit * 2 + 8; ; take *= 4) {
          const rows = yield* lastMessageIds(sql, threadId, runId, take);
          const messageIds = rows.map((row) => row.message_id);
          ({ messages } = yield* threads.getThreadRecords(threadId, ["messages"], { messageIds }));
          if (
            messageIds.length < take ||
            messages.filter(isSessionMessage).length >= options.limit
          ) {
            break;
          }
        }

        const cards =
          runtimeRequests.length === 0
            ? []
            : (yield* threads.getThreadRecords(threadId, ["turnItems"], {
                turnItemRequestIds: runtimeRequests.map((request) => request.id),
                turnItemTypes: ["approval_request", "user_input_request"],
              })).turnItems;
        const latestRun = runs.at(-1);
        const errors =
          latestRun?.status !== "failed"
            ? []
            : (yield* threads.getThreadRecords(threadId, ["turnItems"], {
                turnItemRunIds: [latestRun.id],
                turnItemTypes: ["error"],
              })).turnItems;
        return { thread, runs, runtimeRequests, messages, turnItems: [...cards, ...errors] };
      }),
    )
    .pipe(NodeSqliteClient.readOnly);

  const isLong = sql<{ readonly items: number }>`
    SELECT COUNT(*) AS items FROM (
      SELECT 1 FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} LIMIT ${wholeReadItems}
    )
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => (rows[0]?.items ?? 0) >= wholeReadItems),
  );
  // The whole read is also the way out when the other fails, as on a v1 thread whose transcript
  // the call has yet to import: a read-only transaction cannot write it.
  return yield* Effect.flatMap(isLong, (long) => (long ? readRecent : readWhole)).pipe(
    Effect.catch(() => readWhole),
  );
});
