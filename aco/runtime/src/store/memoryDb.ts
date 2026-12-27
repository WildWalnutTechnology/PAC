/**
 * memory.sqlite: thread and global memory switches (the memory module) and the state of the skill
 * list (the skills module: what was imported, what is switched off, what was read last). The two
 * modules each open their own handle on the one file and the one migration scope, so whichever
 * starts first creates the tables. Migrations are append-only.
 */
import { openPacDb, type Migration, type PacDb } from "./sqlite.ts";

const MIGRATIONS: readonly Migration[] = [
  `
  CREATE TABLE thread_memory (thread_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, peer_id TEXT, updated_at TEXT NOT NULL);
  CREATE TABLE session_undo (session_id TEXT PRIMARY KEY, at TEXT NOT NULL, removed INTEGER NOT NULL, restored INTEGER NOT NULL);
  CREATE TABLE skill_import (name TEXT PRIMARY KEY, hash TEXT NOT NULL, imported_at TEXT NOT NULL);
  `,
  // 记忆与指令: the 允许 Agent 记忆 switch; 技能: skills turned off (content kept to turn them back on).
  `
  CREATE TABLE memory_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE skill_disabled (
    name TEXT NOT NULL, shared INTEGER NOT NULL, description TEXT, content TEXT NOT NULL, disabled_at TEXT NOT NULL,
    PRIMARY KEY (name, shared)
  );
  `,
  // 技能目录: when an Agent last read a skill, so a new thread is shown the ones in use first.
  `CREATE TABLE skill_use (key TEXT PRIMARY KEY, used_at TEXT NOT NULL);`,
  // Only the mapping to an opaque EverOS project, so deleted projects can still be cleared.
  "CREATE TABLE memory_peer (peer TEXT PRIMARY KEY);",
  // OpenMausBot keeps its own transcripts. Queue only the address of an eligible direct request.
  `CREATE TABLE memory_bot_pending (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot TEXT NOT NULL, owner TEXT NOT NULL, conversation TEXT NOT NULL, request TEXT NOT NULL,
    peer TEXT NOT NULL, session TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE(bot,conversation,request)
  );
  CREATE INDEX memory_bot_due ON memory_bot_pending(due);
  CREATE TABLE memory_bot_usage (peer TEXT PRIMARY KEY, day INTEGER NOT NULL, used INTEGER NOT NULL);`,
  // No more local undo snapshots. The pending queue never retains message text.
  `DROP TABLE IF EXISTS session_undo;
   ALTER TABLE memory_bot_pending ADD COLUMN queued INTEGER NOT NULL DEFAULT 0;
   UPDATE memory_bot_pending SET queued=unixepoch()*1000 WHERE queued=0;`,
  // Resume an interrupted night without retaining a second copy of any private text.
  `CREATE TABLE IF NOT EXISTS memory_native_profile_seen (
    peer TEXT, episode TEXT, PRIMARY KEY(peer,episode)
  ) WITHOUT ROWID;
  CREATE TABLE memory_dream (
    night TEXT PRIMARY KEY, finished INTEGER, retry_at INTEGER NOT NULL,
    episodes INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;`,
  // Old checkpoints include filtered-out rows. Keep the allowlist separate:
  // earlier runtimes insert into the two-column seen table without column names.
  `ALTER TABLE memory_dream ADD COLUMN started INTEGER;
  CREATE TABLE memory_pattern_source (
    peer TEXT, episode TEXT, pending INTEGER NOT NULL,
    PRIMARY KEY(peer, episode),
    FOREIGN KEY(peer, episode) REFERENCES memory_native_profile_seen(peer, episode) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX memory_pattern_pending ON memory_pattern_source(pending) WHERE pending=1;`,
  `ALTER TABLE memory_bot_pending ADD COLUMN sender TEXT;`,
  (db) => {
    // Both column names exist in the wild at version 9.
    if (
      db
        .prepare("SELECT 1 FROM pragma_table_info('memory_bot_pending') WHERE name='sender_id'")
        .get()
    )
      return;
    db.exec("ALTER TABLE memory_bot_pending RENAME COLUMN sender TO sender_id");
  },
];

export const openMemoryDb = (dataDir: string): PacDb =>
  openPacDb(dataDir, "memory.sqlite", "memory", MIGRATIONS);
