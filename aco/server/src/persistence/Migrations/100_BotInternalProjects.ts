import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_projects ADD COLUMN owner_bot_id TEXT CHECK (owner_bot_id IS NULL OR length(trim(owner_bot_id)) > 0)`;
  yield* sql`CREATE UNIQUE INDEX projection_projects_owner_bot_idx
    ON projection_projects(owner_bot_id) WHERE owner_bot_id IS NOT NULL AND deleted_at IS NULL`;
  yield* sql`CREATE TABLE pac_bot_bindings (
    bot_id TEXT PRIMARY KEY, project_id TEXT NOT NULL UNIQUE, thread_id TEXT NOT NULL UNIQUE,
    initial_model TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE pac_bot_deliveries (
    ordinal INTEGER PRIMARY KEY, bot_id TEXT NOT NULL REFERENCES pac_bot_bindings(bot_id),
    request_id TEXT NOT NULL, text TEXT NOT NULL, model TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    attempts INTEGER NOT NULL DEFAULT 0, available_at INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','delivered','failed')),
    UNIQUE(bot_id, request_id)
  )`;
  yield* sql`CREATE INDEX pac_bot_delivery_queue ON pac_bot_deliveries(status, available_at, ordinal)`;
  yield* sql`CREATE TABLE pac_bot_tasks (
    bot_id TEXT NOT NULL REFERENCES pac_bot_bindings(bot_id), task_key TEXT NOT NULL,
    project_id TEXT NOT NULL, thread_id TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
    model TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL,
    PRIMARY KEY(bot_id,task_key,project_id)
  )`;
  yield* sql`CREATE TABLE pac_bot_task_requests (
    ordinal INTEGER PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES pac_bot_tasks(thread_id),
    request_id TEXT NOT NULL, brief TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
    notified INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
    available_at INTEGER NOT NULL DEFAULT 0, UNIQUE(thread_id,request_id)
  )`;
  yield* sql`CREATE INDEX pac_bot_task_outbox ON pac_bot_task_requests(delivered,available_at,ordinal)`;
  yield* sql`CREATE TABLE pac_memory_writes (peer TEXT NOT NULL, entry TEXT NOT NULL, content TEXT NOT NULL,
    source_thread_id TEXT NOT NULL, uri TEXT, available_at INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(peer,entry))`;
  yield* sql`CREATE INDEX pac_memory_pending ON pac_memory_writes(available_at) WHERE uri IS NULL`;
});
