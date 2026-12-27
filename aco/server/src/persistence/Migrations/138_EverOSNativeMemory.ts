import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// PAC: remove the old indexes and retire the revision store. Development data is left
// offline, never imported into the user profile or used as a second recall source.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP VIEW IF EXISTS pac_recallable_memory`;
  yield* sql`DROP TRIGGER IF EXISTS pac_memory_search_insert`;
  yield* sql`DROP TRIGGER IF EXISTS pac_memory_search_update`;
  yield* sql`DROP TRIGGER IF EXISTS pac_memory_search_delete`;
  yield* sql`DROP TRIGGER IF EXISTS pac_memory_hook_insert`;
  yield* sql`DROP TRIGGER IF EXISTS pac_memory_hook_update`;
  yield* sql`DROP TABLE IF EXISTS pac_memory_search_v1`;
  yield* sql`DROP TABLE IF EXISTS pac_memory_search_keys`;
  yield* sql`DROP TABLE IF EXISTS pac_memory_upkeep`;
  yield* sql`DROP INDEX IF EXISTS pac_memory_pending`;
  yield* sql`DROP INDEX IF EXISTS pac_memory_cleanup_due`;
  for (const table of [
    "pac_memory_change_meta",
    "pac_memory_meta",
    "pac_memory_priority",
    "pac_memory_changes",
    "pac_memory_writes",
  ]) {
    if (!(yield* sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name=${table}`).length)
      continue;
    if ((yield* sql`SELECT 1 FROM ${sql(table)} LIMIT 1`).length)
      yield* sql`ALTER TABLE ${sql(table)} RENAME TO ${sql("retired_" + table)}`;
    else yield* sql`DROP TABLE ${sql(table)}`;
  }
  yield* sql`CREATE TABLE IF NOT EXISTS pac_memory_offered (
    thread_id TEXT PRIMARY KEY, message_id TEXT NOT NULL, entries INTEGER NOT NULL)`;
  yield* sql`DELETE FROM pac_memory_offered`;
  yield* sql`CREATE TABLE IF NOT EXISTS pac_memory_digest_skips (
    thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, PRIMARY KEY(thread_id, ordinal))`;
  yield* sql`DELETE FROM pac_memory_digests WHERE thread_id LIKE 'bot-documents/%'`;
  // The old queue was for summarization. Start native transcript processing
  // with the next eligible completion, including after a failed lease.
  yield* sql`UPDATE pac_memory_digests
    SET digested_through=max(digested_through,pending_through),due_at=NULL,attempts=0,lease_until=0`;
  yield* sql`DELETE FROM pac_memory_digest_skips WHERE EXISTS (
    SELECT 1 FROM pac_memory_digests d WHERE d.thread_id=pac_memory_digest_skips.thread_id
      AND d.digested_through>=pac_memory_digest_skips.ordinal)`;
});
