// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- SQLite store in the plain PAC runtime.
import * as NodeCrypto from "node:crypto";
import { openPacDb } from "../store/sqlite.ts";
import { nowIso, sha256, stableJson } from "../util.ts";
import { conflict, updateTask, type FactoryRun, type Mutation, type Task } from "./task.ts";

const schema = `
  CREATE TABLE tasks(
    id INTEGER PRIMARY KEY, revision INTEGER NOT NULL,
    project TEXT, owner TEXT NOT NULL, phase TEXT, priority INTEGER NOT NULL, queued INTEGER,
    data TEXT NOT NULL, actor TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL,
    upstream TEXT, lease TEXT, until_ms INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX pending ON tasks(phase,owner,priority,queued,id);
  CREATE UNIQUE INDEX active ON tasks(owner) WHERE phase IN ('starting','running','waiting');
  CREATE TABLE requests(id TEXT PRIMARY KEY, digest TEXT NOT NULL);
`;
// The highest number a deleted card had, so a new card never takes over its PAC-n.
const numbering = `
  CREATE TABLE numbering(last INTEGER NOT NULL);
  INSERT INTO numbering SELECT COALESCE(MAX(id),0) FROM tasks;
`;
interface Entry {
  task: Task;
  actor: string;
  workspace: string | null;
  model: string;
  upstream: string | null;
}
export interface Claim extends Entry {
  lease: string;
  task: Task & { run: FactoryRun };
}
export interface Outcome {
  phase: "running" | "waiting" | "failed" | "done";
  session?: string;
  upstream?: string;
  error?: string;
}
const active = "('starting','running','waiting')";
// A busy or paused agent holds only its own queue. A later urgent task can still overtake it.
const candidates = `
  SELECT id,revision FROM (
    SELECT id,revision,row_number() OVER (PARTITION BY owner ORDER BY priority,queued,id) AS rank
    FROM tasks q WHERE phase='queued'
    AND NOT EXISTS (SELECT 1 FROM tasks a WHERE a.owner=q.owner AND a.phase IN ${active})
  ) WHERE rank=1
  UNION ALL SELECT id,revision FROM tasks WHERE phase IN ${active} AND until_ms<=?`;

export class FactoryStore {
  private readonly db;
  constructor(dataDir: string) {
    this.db = openPacDb(dataDir, "factory.sqlite", "factory", [schema, numbering]);
  }
  close() {
    this.db.close();
  }

  snapshot(visible: (id: string) => boolean, since?: number) {
    // Check permissions even when no card changed. Never use a global ETag across principals.
    const rows = this.db.all<{ id: number; revision: number; project: string | null }>(
      "SELECT id,revision,project FROM tasks ORDER BY id DESC",
    );
    const allowed = new Map<string, boolean>();
    const ids = rows.filter(({ project }) => {
      if (!project) return true;
      if (!allowed.has(project)) allowed.set(project, visible(project));
      return allowed.get(project);
    });
    const version = Number.parseInt(sha256(JSON.stringify(ids)).slice(0, 13), 16);
    if (version === since) return { version, unchanged: true as const };
    const tasks = this.db
      .all<{ data: string }>(
        `SELECT t.data FROM tasks t JOIN json_each(?) j
         ON t.id=json_extract(j.value,'$.id') AND t.revision=json_extract(j.value,'$.revision')
         ORDER BY t.id DESC`,
        JSON.stringify(ids),
      )
      .map((row) => JSON.parse(row.data) as Task);
    return { tasks, version };
  }

  entry(id: number): Entry | undefined {
    const row = this.db.get<Omit<Entry, "task"> & { data: string }>(
      "SELECT data,actor,workspace,model,upstream FROM tasks WHERE id=?",
      id,
    );
    if (!row) return;
    const { data, ...metadata } = row;
    return { ...metadata, task: JSON.parse(data) as Task };
  }
  replay(input: Mutation) {
    const row = this.db.get<{ digest: string }>(
      "SELECT digest FROM requests WHERE id=?",
      input.requestId,
    );
    if (row && row.digest !== sha256(stableJson(input))) conflict();
    return !!row;
  }
  save(
    input: Mutation,
    actor: string,
    group: string,
    workspace: string | null,
    check: (projectId: string | null) => void,
  ) {
    this.db.transaction(() => {
      if (this.replay(input)) return;
      const previous = input.draft.id ? this.entry(input.draft.id) : undefined;
      if (previous) check(previous.task.projectId);
      check(input.draft.projectId);
      const task = updateTask(input, previous?.task, group);
      if (!task.id)
        task.id = this.db.get<{ id: number }>(
          "SELECT MAX(last,(SELECT COALESCE(MAX(id),0) FROM tasks))+1 AS id FROM numbering",
        )!.id;
      this.db.run(
        `INSERT INTO tasks(id,revision,project,owner,phase,priority,queued,data,actor,workspace,model)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, project=excluded.project,
        owner=excluded.owner,phase=excluded.phase,priority=excluded.priority,queued=excluded.queued,
        data=excluded.data,actor=excluded.actor,workspace=excluded.workspace,model=excluded.model,
        upstream=NULL,lease=NULL,until_ms=0`,
        task.id,
        task.revision,
        task.projectId,
        task.owner,
        task.run?.phase ?? null,
        ["高", "中", "低"].indexOf(task.priority),
        task.run?.queuedAt ?? null,
        JSON.stringify(task),
        actor,
        workspace,
        input.model || (task.run && previous?.task.run?.id === task.run.id ? previous.model : ""),
      );
      this.db.run("INSERT INTO requests VALUES(?,?)", input.requestId, sha256(stableJson(input)));
    });
  }

  // Removes the card only. Its session stays in the thread list, like any other session.
  remove(input: Mutation, check: (projectId: string | null) => void) {
    this.db.transaction(() => {
      if (this.replay(input)) return;
      const { id, revision } = input.draft;
      const row = this.db.get<{ project: string | null; revision: number; launching: number }>(
        `SELECT project,revision,phase='starting' AND lease IS NOT NULL AND until_ms>? AS launching
         FROM tasks WHERE id=?`,
        Date.now(),
        id,
      );
      if (row) {
        check(row.project);
        // While a launch is in flight its session has no card to be found from yet.
        if (row.revision !== revision || row.launching) conflict();
        this.db.run("DELETE FROM tasks WHERE id=?", id);
        this.db.run("UPDATE numbering SET last=MAX(last,?)", id);
      }
      this.db.run("INSERT INTO requests VALUES(?,?)", input.requestId, sha256(stableJson(input)));
    });
  }

  due() {
    return this.db.all<{ id: number; revision: number }>(candidates, Date.now());
  }
  claim(id: number, revision: number): Claim | undefined {
    return this.db.transaction(() => {
      const now = Date.now();
      // Re-evaluate priority, version and exclusivity after any asynchronous readiness check.
      if (
        !this.db.get(`SELECT 1 FROM (${candidates}) WHERE id=? AND revision=?`, now, id, revision)
      )
        return;
      const entry = this.entry(id);
      if (!entry?.task.run) return;
      const { task } = entry;
      const run = entry.task.run;
      const lease = NodeCrypto.randomUUID();
      if (run.phase === "queued") {
        run.phase = "starting";
        run.startedAt = now;
        task.state = 1;
        task.revision++;
        task.time = nowIso();
        this.db.run(
          "UPDATE tasks SET data=?,revision=?,phase=? WHERE id=?",
          JSON.stringify(task),
          task.revision,
          run.phase,
          id,
        );
      }
      this.db.run("UPDATE tasks SET lease=?,until_ms=? WHERE id=?", lease, now + 60_000, id);
      return { ...entry, task: { ...task, run }, lease };
    });
  }

  settle(claim: Claim, result?: Outcome) {
    const { task, lease } = claim;
    const run = task.run;
    if (
      !result ||
      (run.phase === result.phase && (!result.session || result.session === run.session))
    ) {
      this.db.run(
        "UPDATE tasks SET lease=NULL,until_ms=? WHERE id=? AND lease=?",
        Date.now() + (result ? 1_500 : 5_000),
        task.id,
        lease,
      );
      return;
    }
    const { upstream, ...changes } = result;
    const next: Task = {
      ...task,
      run: { ...run, ...changes },
      state: result.phase === "done" ? 2 : result.phase === "failed" ? 0 : 1,
      revision: task.revision + 1,
      time: nowIso(),
    };
    this.db.run(
      `UPDATE tasks SET data=?,phase=?,revision=?,upstream=COALESCE(?,upstream),
      lease=NULL,until_ms=? WHERE id=? AND lease=?`,
      JSON.stringify(next),
      result.phase,
      next.revision,
      upstream ?? null,
      Date.now() + 1_500,
      task.id,
      lease,
    );
  }
}
