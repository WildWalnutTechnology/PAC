import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Who wrote each version and what it said, so 自动整理 can be shown and undone to the version
  // before it. Versions recorded before this keep NULL content except the current one.
  yield* sql`ALTER TABLE pac_memory_changes ADD COLUMN actor TEXT`;
  yield* sql`ALTER TABLE pac_memory_changes ADD COLUMN content TEXT`;
  yield* sql`UPDATE pac_memory_changes SET content=(SELECT w.content FROM pac_memory_writes w
    WHERE w.peer=pac_memory_changes.peer AND w.entry=pac_memory_changes.entry AND w.revision=pac_memory_changes.revision AND w.forgotten=0)`;
  yield* sql`UPDATE pac_memory_changes SET actor=CASE WHEN source_thread_id='pac:memory-page' THEN 'user' ELSE 'agent' END
    WHERE entry NOT LIKE 'turn-%'`;

  // Per-turn question-and-answer notes were never memories. Forget them; the replay worker
  // removes their drawers like any other forgotten entry.
  yield* sql`INSERT INTO pac_memory_changes(peer,entry,revision,operation,source_thread_id,recorded_at)
    SELECT peer,entry,revision+1,'forget','pac:migration',strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM pac_memory_writes WHERE forgotten=0 AND entry LIKE 'turn-%'`;
  yield* sql`UPDATE pac_memory_writes SET forgotten=1,content='',revision=revision+1,uri=NULL,
    attempts=0,available_at=0,source_thread_id='pac:migration'
    WHERE forgotten=0 AND entry LIKE 'turn-%'`;

  // One row per conversation 自动整理 has seen. Runs up to digested_through are distilled;
  // due_at is set while later runs wait for the conversation to go quiet.
  yield* sql`CREATE TABLE pac_memory_digests (
    thread_id TEXT PRIMARY KEY,
    peer TEXT NOT NULL,
    digested_through INTEGER NOT NULL DEFAULT 0,
    pending_through INTEGER NOT NULL DEFAULT 0,
    due_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0)`;
  yield* sql`CREATE INDEX pac_memory_digests_due ON pac_memory_digests(due_at) WHERE due_at IS NOT NULL`;
  // Model calls per partition per UTC day.
  yield* sql`CREATE TABLE pac_memory_digest_quota (
    peer TEXT NOT NULL, day TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(peer,day))`;
});
