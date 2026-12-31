import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { everosSession } from "./everos.ts";

export const QUIET_SECONDS = 600;
/**
 * A digest that failed this many times is parked (see memoryDigest.ts). New turns don't revive it:
 * the same broken batch would be read again. "Replay now" on the Memory page does.
 */
export const PARK_AFTER_ATTEMPTS = 6;
/** Once this many turns accumulate without a digest, stop pushing due_at forward. */
export const MAX_BACKLOG_TURNS = 20;
/** Note a finished run; the conversation is read once it has been quiet for QUIET_SECONDS. */
export const registerDigest = Effect.fn("MemoryDigest.register")(function* (
  threadId: string,
  peer: string,
  ordinal: number,
  keepFirstDeadline = false,
  immediate = false,
) {
  const sql = yield* SqlClient.SqlClient;
  // Start at the first observed completion. Do not import a thread's
  // history from before its enrollment in EverOS. Resume a previously idle
  // cursor at this completion too, skipping gaps while collection was offline.
  yield* sql`INSERT INTO pac_memory_digests(thread_id,peer,digested_through,pending_through,due_at)
    VALUES(${threadId},${peer},max(0,${ordinal}-1),${ordinal},CASE WHEN ${immediate ? 1 : 0} THEN unixepoch() ELSE unixepoch()+${QUIET_SECONDS} END)
    ON CONFLICT(thread_id) DO UPDATE SET peer=excluded.peer,
      digested_through=CASE WHEN due_at IS NULL AND digested_through>=pending_through
        THEN max(digested_through,excluded.digested_through) ELSE digested_through END,
      pending_through=max(pending_through,excluded.pending_through),
      due_at=CASE
        WHEN ${immediate ? 1 : 0} THEN min(coalesce(due_at,unixepoch()),unixepoch())
        WHEN attempts>=${PARK_AFTER_ATTEMPTS} THEN due_at
        WHEN ${keepFirstDeadline ? 1 : 0} THEN coalesce(due_at,excluded.due_at)
        WHEN max(pending_through,excluded.pending_through)-digested_through>=${MAX_BACKLOG_TURNS}
          THEN coalesce(due_at,excluded.due_at)
        ELSE excluded.due_at
      END,attempts=CASE WHEN attempts>=${PARK_AFTER_ATTEMPTS} AND NOT ${immediate ? 1 : 0}
        THEN attempts ELSE 0 END
      WHERE excluded.pending_through>digested_through`;
});

/**
 * Runs finished while memory was off for their conversation. 自动整理 reads a conversation by
 * ordinal range, so a run left out has to be named; otherwise turning memory back on would let
 * the next digest read what was said while it was off. Created on first use so the table needs
 * no slot in the server's migration list.
 */
export const ensureDigestSkips = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS pac_memory_digest_skips (
    thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, PRIMARY KEY(thread_id, ordinal))`;
});

export const skipDigest = Effect.fn("MemoryDigest.skip")(function* (
  threadId: string,
  ordinal: number,
) {
  const sql = yield* SqlClient.SqlClient;
  // Nothing waits to be read: move the read mark past this run. The row stays without a due time
  // until a run with memory on notes it.
  const moved =
    yield* sql`INSERT INTO pac_memory_digests(thread_id,peer,digested_through,pending_through,due_at)
    VALUES(${threadId},'',${ordinal},${ordinal},NULL)
    ON CONFLICT(thread_id) DO UPDATE SET digested_through=max(digested_through,excluded.digested_through),
      pending_through=max(pending_through,excluded.pending_through)
    WHERE pending_through<=digested_through
    RETURNING thread_id`;
  if (moved.length > 0) return;
  // Earlier runs still wait to be read, so this one is named instead.
  yield* ensureDigestSkips;
  yield* sql`INSERT OR IGNORE INTO pac_memory_digest_skips(thread_id,ordinal) VALUES(${threadId},${ordinal})`;
});

export const counts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    pendingDigests: number;
    failedDigests: number;
  }>`SELECT count(*) AS pendingDigests,
    count(*) FILTER (WHERE attempts>0) AS failedDigests FROM pac_memory_digests WHERE due_at IS NOT NULL`;
  return row ?? { pendingDigests: 0, failedDigests: 0 };
});

export const activity = Effect.fn("MemoryQueue.activity")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ offered: number; peer: string | null }>`SELECT
    coalesce((SELECT o.entries FROM pac_memory_offered o WHERE o.thread_id=${threadId}
      AND o.message_id=(SELECT json_extract(payload_json,'$.userMessageId') FROM orchestration_v2_projection_runs
        WHERE thread_id=${threadId} ORDER BY ordinal DESC LIMIT 1)),0) AS offered,
    (SELECT peer FROM pac_memory_digests WHERE thread_id=${threadId}) AS peer`;
  return row ?? { offered: 0, peer: null };
});

export const retry = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`UPDATE pac_memory_digests SET attempts=0,due_at=unixepoch()
    WHERE due_at IS NOT NULL AND attempts>0 AND lease_until<=unixepoch() RETURNING thread_id`;
  return rows.length;
});

// Advance the cursor instead of deleting it. A future run cannot bring back forgotten turns.
export const discard = Effect.fn("MemoryQueue.discard")(function* ({
  peer,
  threadId,
}: {
  peer?: string;
  threadId?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      // A native session can be a hash of a server ID that contains colons.
      // Resolve it only inside the authenticated partition before discarding.
      if (peer && threadId && /^thread_[a-f0-9]{64}$/u.test(threadId)) {
        const session = threadId;
        const rows = yield* sql<{
          thread_id: string;
        }>`SELECT thread_id FROM pac_memory_digests WHERE peer=${peer}`;
        const matched = rows.find((row) => everosSession(row.thread_id) === session);
        if (!matched) return;
        threadId = matched.thread_id;
      }
      yield* sql`DELETE FROM pac_memory_offered WHERE (${threadId ?? null} IS NULL OR thread_id=${threadId ?? null})
      AND (${peer ?? null} IS NULL OR thread_id IN (SELECT thread_id FROM pac_memory_digests WHERE peer=${peer ?? null}))`;
      yield* sql`UPDATE pac_memory_digests SET digested_through=pending_through,due_at=NULL,attempts=0,lease_until=0
      WHERE (${threadId ?? null} IS NULL OR thread_id=${threadId ?? null}) AND (${peer ?? null} IS NULL OR peer=${peer ?? null})`;
      yield* ensureDigestSkips;
      yield* sql`DELETE FROM pac_memory_digest_skips AS s WHERE EXISTS(
      SELECT 1 FROM pac_memory_digests d WHERE d.thread_id=s.thread_id AND s.ordinal<=d.digested_through)`;
    }),
  );
});
