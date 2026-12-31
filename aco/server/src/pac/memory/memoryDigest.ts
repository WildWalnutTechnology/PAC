import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import { pacEverOS, pacMemoryPolicy } from "@t3tools/pac-aco-runtime/memory/policy.ts";
import {
  ensureDigestSkips,
  PARK_AFTER_ATTEMPTS,
} from "@t3tools/pac-aco-runtime/memory/digestQueue.ts";
import { memoryPeer } from "@t3tools/pac-aco-runtime/memory/memoryPeer.ts";
import { isMemoryUnavailable } from "@t3tools/pac-aco-runtime/memory/everos.ts";
export { QUIET_SECONDS, registerDigest } from "@t3tools/pac-aco-runtime/memory/digestQueue.ts";
import { ingestRuns } from "./conversationIngest.ts";
import { ingestMessages } from "@t3tools/pac-aco-runtime/memory/messages.ts";
import { botReadOnly } from "@t3tools/pac-aco-runtime/memory/botReadOnly.ts";

const DAILY_LIMIT = 50;
const MAX_BACKOFF_SECONDS = 3600;
/**
 * A digest that keeps failing (an oversized transcript, output that never parses) is parked for a
 * week instead of costing a model call every hour. It stays counted as failed, and "replay now" on
 * the Memory page gives it another try.
 */
const PARKED_SECONDS = 7 * 86_400;
// A turn has up to 24 tool pairs and two messages. Never split a tool call from its reply.
const TURNS_PER_CALL = 8;

interface DigestRow {
  thread_id: string;
  peer: string;
  digested_through: number;
  pending_through: number;
  attempts: number;
}

type Outcome = "done" | "deferred" | "later" | number;

export { explicitMemoryChange } from "@t3tools/pac-aco-runtime/memory/privacy.ts";

const digestThread = Effect.fn("MemoryDigest.digestThread")(function* (row: DigestRow) {
  const policy = pacMemoryPolicy();
  if (!policy) return "later" as Outcome;
  const threadId = row.thread_id;
  // Turned off by the person: drop what is queued, so turning it on later never files the turns
  // of the period they opted out. A paused engine is temporary, so that only waits.
  if (!policy.enabled(threadId) || !policy.autoDigest()) return "done" as Outcome;
  if (policy.inferencePaused?.()) return "later" as Outcome;
  const sql = yield* SqlClient.SqlClient;
  const [thread] = yield* sql<{
    projectId: string;
  }>`SELECT t.project_id AS projectId
    FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id=t.project_id
    WHERE t.thread_id=${row.thread_id} AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.owner_bot_id IS NULL`;
  if (!thread || memoryPeer(thread.projectId) !== row.peer) return "done" as Outcome;
  const through = Math.min(row.pending_through, row.digested_through + TURNS_PER_CALL);
  yield* ensureDigestSkips;
  const runs = yield* ingestRuns(row.thread_id, row.digested_through, through);
  const messages = ingestMessages(runs, policy.userName?.());
  if (!messages.length) return through;
  const engine = pacEverOS();
  if (!engine || !engine.searchReady()) return "later" as Outcome;
  const [quota] = yield* sql<{
    used: number;
  }>`SELECT used FROM pac_memory_digest_quota WHERE peer=${row.peer} AND day=date('now')`;
  if ((quota?.used ?? 0) >= DAILY_LIMIT) return "deferred" as Outcome;
  const leased = yield* sql`INSERT INTO pac_memory_digest_quota(peer,day,used)
    SELECT ${row.peer},date('now'),1 WHERE EXISTS(
      SELECT 1 FROM pac_memory_digests WHERE thread_id=${row.thread_id} AND peer=${row.peer}
        AND digested_through=${row.digested_through} AND lease_until>unixepoch() AND due_at IS NOT NULL)
    ON CONFLICT(peer,day) DO UPDATE SET used=used+1 WHERE used<${DAILY_LIMIT} RETURNING used`;
  if (!policy.enabled(threadId) || !policy.autoDigest()) return "done" as Outcome;
  if (!leased.length) return "later" as Outcome;
  const taken = yield* Effect.tryPromise({
    try: () =>
      engine
        .add({
          peer: row.peer,
          session: row.thread_id,
          messages,
          // The next batch may contain only excluded runs. Always seal this bounded batch.
          final: true,
        })
        .then(
          () => true,
          (error: unknown) => {
            // No credit, or the engine is off or restarting: nothing was sent, so this is a wait,
            // not a failure. It must not park the conversation or use up the day's batches.
            if (isMemoryUnavailable(error)) return false;
            throw error;
          },
        ),
    catch: () =>
      new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "EverOS did not take the conversation.",
      }),
  });
  if (!taken) {
    yield* sql`UPDATE pac_memory_digest_quota SET used=max(0,used-1) WHERE peer=${row.peer} AND day=date('now')`;
    return "later" as Outcome;
  }
  policy.rememberPeer?.(row.peer);
  yield* Effect.logInfo("Conversation remembered", {
    threadId: row.thread_id,
    runs: runs.length,
    messages: messages.length,
  });
  return through;
});

export const digestDue = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Only today's count is ever read.
  yield* sql`DELETE FROM pac_memory_digest_quota WHERE day<date('now','-2 day')`;
  const rows = yield* sql<DigestRow>`UPDATE pac_memory_digests SET lease_until=unixepoch()+900
    WHERE thread_id IN (SELECT thread_id FROM pac_memory_digests
      WHERE due_at IS NOT NULL AND due_at<=unixepoch() AND lease_until<=unixepoch() ORDER BY due_at LIMIT 2)
    RETURNING thread_id,peer,digested_through,pending_through,attempts`;
  yield* Effect.forEach(
    rows,
    (row) => {
      const finish = (through: number) =>
        sql`UPDATE pac_memory_digests SET digested_through=max(digested_through,${through}),
        due_at=CASE WHEN pending_through>${through} THEN due_at END,attempts=0,lease_until=0
        WHERE thread_id=${row.thread_id} AND digested_through=${row.digested_through}`.pipe(
          Effect.andThen(ensureDigestSkips),
          Effect.andThen(
            sql`DELETE FROM pac_memory_digest_skips WHERE thread_id=${row.thread_id} AND ordinal<=${through}`,
          ),
        );
      return digestThread(row).pipe(
        Effect.matchCauseEffect({
          onSuccess: (outcome) =>
            outcome === "done" || typeof outcome === "number"
              ? finish(typeof outcome === "number" ? outcome : row.pending_through)
              : sql`UPDATE pac_memory_digests SET lease_until=0,
                  due_at=max(coalesce(due_at,0),unixepoch()+${outcome === "deferred" ? 3600 : 60})
                  WHERE thread_id=${row.thread_id} AND digested_through=${row.digested_through} AND due_at IS NOT NULL`,
          onFailure: (cause) =>
            Effect.logWarning("自动整理 failed", { threadId: row.thread_id, cause }).pipe(
              Effect.andThen(
                sql`UPDATE pac_memory_digests SET attempts=min(attempts+1,32),
                      due_at=unixepoch()+CASE WHEN attempts+1>=${PARK_AFTER_ATTEMPTS} THEN ${PARKED_SECONDS}
                        ELSE min(${MAX_BACKOFF_SECONDS},60*(1 << (2*min(attempts,2)+2))) END,
                      lease_until=0 WHERE thread_id=${row.thread_id} AND digested_through=${row.digested_through} AND due_at IS NOT NULL`,
              ),
            ),
        }),
      );
    },
    { discard: true },
  );
});

const repairIndex = Effect.tryPromise({
  try: async () => {
    const engine = pacEverOS();
    if (engine?.searchReady()) await engine.repair();
  },
  catch: () => undefined,
}).pipe(Effect.ignore);

// The runtime owns the nightly window. Query the server again at the point of use, as a
// conversation can be linked, removed or resumed while EverOS is working.
export const personalDue = Effect.gen(function* () {
  const dream = pacMemoryPolicy()?.dream;
  if (!dream) return;
  const sql = yield* SqlClient.SqlClient;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  yield* Effect.tryPromise({
    try: (signal) =>
      dream(
        {
          idleSince: async (cutoff) => {
            const [busy] = await run(
              sql`SELECT 1 WHERE EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL AND unixepoch(updated_at) > ${Math.floor(cutoff / 1000)}
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs r
          JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
          WHERE r.status IN ('queued','preparing','starting','running','waiting') AND t.deleted_at IS NULL
            -- Like canStartQueuedRun, count only queued work that can actually start.
            AND (r.status <> 'queued' OR (
              t.archived_at IS NULL AND json_extract(r.payload_json, '$.queueHeld') IS NOT 1
            ))
        )`,
              { signal },
            );
            return !busy;
          },
          threads: async (project, peer) => {
            const rows = await run(
              sql<{ thread: string }>`
          SELECT d.thread_id AS thread
          FROM pac_memory_digests d JOIN orchestration_v2_projection_threads t ON t.thread_id=d.thread_id
          JOIN projection_projects p ON p.project_id=t.project_id
          WHERE t.project_id=${project} AND d.peer=${peer} AND d.digested_through>0 AND t.deleted_at IS NULL
          AND p.deleted_at IS NULL AND p.owner_bot_id IS NULL AND json_extract(t.payload_json,'$.linkOrigin') IS NULL
        `,
              { signal },
            );
            return rows.map((row) => row.thread);
          },
        },
        signal,
      ),
    catch: () =>
      new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "Personal profile update deferred.",
      }),
  });
});

export const worker = Layer.unwrap(
  botReadOnly.pipe(
    Effect.map((readOnly) =>
      readOnly
        ? Layer.empty
        : Layer.effectDiscard(
            Effect.gen(function* () {
              yield* personalDue.pipe(
                Effect.catchCause(() => Effect.logWarning("Personal profile update deferred")),
                Effect.repeat(Schedule.spaced("5 minutes")),
                Effect.forkScoped,
              );
              yield* repairIndex.pipe(
                Effect.repeat(Schedule.spaced("10 minutes")),
                Effect.forkScoped,
              );
              yield* digestDue.pipe(
                Effect.catchCause((cause) => Effect.logError("自动整理 queue failed", cause)),
                Effect.repeat(Schedule.spaced("1 minute")),
                Effect.forkScoped,
              );
            }),
          ),
    ),
  ),
);
