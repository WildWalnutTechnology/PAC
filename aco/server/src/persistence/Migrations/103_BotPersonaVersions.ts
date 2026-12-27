import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Revision 1 is the built-in role, including all deliveries made before this migration.
  yield* sql`CREATE TABLE pac_bot_personas (
    bot_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>=2), instructions TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY(bot_id,revision)
  )`;
  yield* sql`ALTER TABLE pac_bot_deliveries ADD COLUMN persona_revision INTEGER NOT NULL DEFAULT 1`;
  yield* sql`ALTER TABLE pac_bot_tasks ADD COLUMN persona_revision INTEGER NOT NULL DEFAULT 1`;
  // Binding recovery preserves the original control's message IDs across generations.
  yield* sql`CREATE VIEW pac_bot_input_personas AS
    SELECT b.bot_id,b.project_id,b.thread_id,m.run_id,m.message_id,d.persona_revision
    FROM pac_bot_bindings b
    JOIN projection_projects p ON p.project_id=b.project_id AND p.owner_bot_id=b.bot_id AND p.deleted_at IS NULL
    JOIN orchestration_v2_projection_messages m ON m.thread_id=b.thread_id AND m.role='user'
    JOIN pac_bot_deliveries d ON d.bot_id=b.bot_id AND d.ordinal=CAST(substr(m.message_id,instr(m.message_id,':message:')+9) AS INTEGER)
    LEFT JOIN pac_bot_retired_controls first ON first.bot_id=b.bot_id AND first.generation=1
    WHERE m.message_id=coalesce(first.thread_id,b.thread_id) || ':message:' || d.ordinal`;
});
