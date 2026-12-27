import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE pac_bot_bindings ADD COLUMN generation INTEGER NOT NULL DEFAULT 1`;
  yield* sql`ALTER TABLE pac_bot_bindings ADD COLUMN handoff TEXT`;
  yield* sql`CREATE TABLE pac_bot_retired_controls (
    thread_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL REFERENCES pac_bot_bindings(bot_id),
    generation INTEGER NOT NULL, UNIQUE(bot_id, generation))`;
  yield* sql`CREATE TABLE pac_bot_retired_replies (
    bot_id TEXT NOT NULL REFERENCES pac_bot_bindings(bot_id), id TEXT NOT NULL,
    role TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, cursor TEXT NOT NULL,
    PRIMARY KEY(bot_id, id))`;
  yield* sql`CREATE INDEX pac_bot_retired_replies_page ON pac_bot_retired_replies(bot_id,cursor)`;
  // Keep first-generation IDs and cursors valid for clients paging an existing inbox.
  yield* sql`CREATE VIEW pac_bot_live_replies AS
    SELECT b.bot_id, 'assistant:' || m.rowid || CASE WHEN b.generation=1 THEN '' ELSE ':g' || b.generation END AS id,
      'assistant' AS role, coalesce(json_extract(m.payload_json,'$.text'),'') AS text,
      CASE WHEN m.streaming=1 THEN 'streaming' ELSE 'delivered' END AS status,
      m.created_at || '/m/' || printf('%020d',m.rowid) || CASE WHEN b.generation=1 THEN '' ELSE '/' || b.generation END AS cursor
    FROM pac_bot_bindings b JOIN orchestration_v2_projection_messages m USING(thread_id) WHERE m.role='assistant'
    UNION ALL SELECT b.bot_id, 'error:' || i.rowid || CASE WHEN b.generation=1 THEN '' ELSE ':g' || b.generation END,
      'notice', coalesce(json_extract(i.payload_json,'$.failure.message'),'Provider failed'),'failed',
      i.updated_at || '/e/' || printf('%020d',i.rowid) || CASE WHEN b.generation=1 THEN '' ELSE '/' || b.generation END
    FROM pac_bot_bindings b JOIN orchestration_v2_projection_turn_items i USING(thread_id) WHERE i.type='error'`;
});
