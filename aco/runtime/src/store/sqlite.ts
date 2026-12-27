// oxlint-disable effecttsgo/node-builtin-import -- PAC stores are plain node:sqlite handles owned by their module.
/**
 * One synchronous node:sqlite handle per database file in the PAC data dir, WAL mode, and a tiny
 * migration runner. Several modules may share a file, so migrations are tracked per scope in
 * `_pac_migrations` rather than in `PRAGMA user_version`.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { protectDatabaseWrite } from "../system/diskBudget.ts";

export type SqlValue = NodeSqlite.SQLInputValue;
export type Row = Record<string, unknown>;

/** Migration n (1-based) runs once per scope. */
export type Migration = string | ((db: NodeSqlite.DatabaseSync) => void);

export class PacDb {
  readonly db: NodeSqlite.DatabaseSync;
  readonly path: string;

  constructor(path: string, scope: string, migrations: ReadonlyArray<Migration>) {
    this.path = path;
    if (path !== ":memory:") NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    this.db = new NodeSqlite.DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;",
    );
    migrate(this.db, scope, migrations);
  }

  run(sql: string, ...params: SqlValue[]): { changes: number | bigint } {
    if (!this.db.isTransaction) protectDatabaseWrite();
    return this.db.prepare(sql).run(...params);
  }

  get<T = Row>(sql: string, ...params: SqlValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: SqlValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  transaction<A>(fn: () => A): A {
    protectDatabaseWrite();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }
}

function migrate(
  db: NodeSqlite.DatabaseSync,
  scope: string,
  migrations: ReadonlyArray<Migration>,
): number {
  db.exec(
    "CREATE TABLE IF NOT EXISTS _pac_migrations (scope TEXT PRIMARY KEY, version INTEGER NOT NULL)",
  );
  const row = db.prepare("SELECT version FROM _pac_migrations WHERE scope = ?").get(scope) as
    | { version: number }
    | undefined;
  let version = row?.version ?? 0;
  while (version < migrations.length) {
    const migration = migrations[version]!;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (typeof migration === "string") db.exec(migration);
      else migration(db);
      version += 1;
      db.prepare(
        "INSERT INTO _pac_migrations (scope, version) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET version = excluded.version",
      ).run(scope, version);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return version;
}

export const openPacDb = (
  dataDir: string,
  name: string,
  scope: string,
  migrations: ReadonlyArray<Migration>,
) => new PacDb(NodePath.join(dataDir, name), scope, migrations);
