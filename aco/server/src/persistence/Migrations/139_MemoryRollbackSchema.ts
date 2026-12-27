import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// PAC: ACO 0.5.41 recreates its metadata and search triggers at startup but
// expects the two revision tables from migrations 100, 102 and 119 to exist.
// Leave retired records offline. Never replay them into the active profile.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS pac_memory_writes (
    peer TEXT NOT NULL, entry TEXT NOT NULL, content TEXT NOT NULL,
    source_thread_id TEXT NOT NULL, uri TEXT, available_at INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
    synced_revision INTEGER NOT NULL DEFAULT 0, forgotten INTEGER NOT NULL DEFAULT 0,
    lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(peer,entry))`;
  yield* sql`CREATE TABLE IF NOT EXISTS pac_memory_changes (
    peer TEXT NOT NULL, entry TEXT NOT NULL, revision INTEGER NOT NULL, source_thread_id TEXT NOT NULL,
    source_run_id TEXT, operation TEXT NOT NULL CHECK(operation IN ('save','revise','forget')),
    uri TEXT, may_exist INTEGER NOT NULL DEFAULT 0, put_acknowledged INTEGER NOT NULL DEFAULT 0,
    recheck_at INTEGER, recorded_at TEXT, actor TEXT, content TEXT,
    PRIMARY KEY(peer,entry,revision), FOREIGN KEY(peer,entry) REFERENCES pac_memory_writes(peer,entry))`;
  yield* sql`CREATE INDEX IF NOT EXISTS pac_memory_pending ON pac_memory_writes(available_at) WHERE synced_revision<revision`;
  yield* sql`CREATE INDEX IF NOT EXISTS pac_memory_cleanup_due ON pac_memory_changes(recheck_at) WHERE may_exist=0 AND recheck_at IS NOT NULL`;
});
