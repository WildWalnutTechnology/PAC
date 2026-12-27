import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE pac_memory_writes ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`;
  yield* sql`ALTER TABLE pac_memory_writes ADD COLUMN synced_revision INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE pac_memory_writes ADD COLUMN forgotten INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE pac_memory_writes ADD COLUMN lease TEXT`;
  yield* sql`ALTER TABLE pac_memory_writes ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0`;
  yield* sql`UPDATE pac_memory_writes SET synced_revision=1 WHERE uri IS NOT NULL`;
  yield* sql`CREATE TABLE pac_memory_changes (
    peer TEXT NOT NULL, entry TEXT NOT NULL, revision INTEGER NOT NULL, source_thread_id TEXT NOT NULL, source_run_id TEXT,
    operation TEXT NOT NULL CHECK(operation IN ('save','revise','forget')),
    uri TEXT, may_exist INTEGER NOT NULL DEFAULT 0, put_acknowledged INTEGER NOT NULL DEFAULT 0, recheck_at INTEGER, recorded_at TEXT,
    PRIMARY KEY(peer,entry,revision), FOREIGN KEY(peer,entry) REFERENCES pac_memory_writes(peer,entry))`;
  // An interrupted legacy write may already exist remotely despite a missing acknowledgement.
  yield* sql`INSERT INTO pac_memory_changes(peer,entry,revision,source_thread_id,operation,uri,may_exist,put_acknowledged)
    SELECT peer,entry,1,source_thread_id,'save',uri,1,uri IS NOT NULL FROM pac_memory_writes`;
  yield* sql`CREATE INDEX pac_memory_cleanup_due ON pac_memory_changes(recheck_at) WHERE may_exist=0 AND recheck_at IS NOT NULL`;
  yield* sql`DROP INDEX pac_memory_pending`;
  yield* sql`CREATE INDEX pac_memory_pending ON pac_memory_writes(available_at) WHERE synced_revision<revision`;
});
