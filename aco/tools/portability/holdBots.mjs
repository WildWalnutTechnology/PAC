// Offline counterpart of OpenMausBot's move-freeze and workspace-backup policies.
// Only the unpacked copy is touched. Preserve the encrypted original for receipt review.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

const info = (file) => NodeFS.lstatSync(file, { throwIfNoEntry: false });
const interrupted = "Not resumed after ACO restore. Verify the original receipt before retrying.";
function requireValid(condition) {
  if (!condition) throw new Error("Invalid OpenMausBot recovery data.");
}
function regular(file) {
  const entry = info(file);
  if (!entry) return false;
  requireValid(entry.isFile() && entry.nlink === 1 && NodeFS.realpathSync(file) === file);
  return true;
}
function replace(file, record) {
  const temp = file + "." + NodeCrypto.randomUUID();
  NodeFS.writeFileSync(temp, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
  NodeFS.renameSync(temp, file);
}

function holdDatabase(file, table, apply) {
  if (!regular(file)) return;
  for (const suffix of ["-wal", "-shm", "-journal"]) requireValid(!info(file + suffix));
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    const exists = (name) =>
      !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    if (exists(table)) {
      requireValid(
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=?").get(table),
      );
      apply(db, exists);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export async function holdBots({ dataDir }) {
  const base = NodePath.resolve(dataDir);
  requireValid(
    NodePath.isAbsolute(dataDir) &&
      base === dataDir &&
      NodePath.basename(base) === "pac" &&
      NodePath.basename(NodePath.dirname(base)) === ".t3",
  );
  const home = NodePath.dirname(NodePath.dirname(base));
  requireValid(home !== NodeOS.homedir() && NodeFS.realpathSync(home) === home);
  const dir = NodePath.join(base, "openmausbot", "home");
  for (const path of [NodePath.dirname(base), base, NodePath.dirname(dir), dir]) {
    const entry = info(path);
    if (!entry) return [];
    requireValid(entry.isDirectory());
  }
  // Use only fixed filenames, never a path or command supplied in a saved action.
  const review = new Set();
  function mark(kind, id) {
    requireValid(
      typeof id === "string" && id.length > 0 && id.length <= 1024 && !/[\x00-\x1f]/u.test(id),
    );
    review.add(kind + ":" + id);
  }
  const now = Date.now();
  function change(name, edit) {
    const path = NodePath.join(dir, name + ".json");
    if (!regular(path)) return;
    const raw = NodeFS.readFileSync(path, "utf8");
    const value = JSON.parse(raw);
    requireValid(value && typeof value === "object");
    const updated = edit(value) ?? value;
    if (JSON.stringify(updated) !== raw) replace(path, updated);
  }
  function rows(record, key) {
    requireValid(record.version === 1 && Array.isArray(record[key]));
    return record[key];
  }
  for (const suffix of ["", "-events"]) {
    change("routines" + suffix, (record) => {
      // The legacy first-start repair turns a disabled routine back on after a failed launch.
      if (!suffix) record.noStartOffsChecked = true;
      for (const row of rows(record, "routines")) {
        if (row.enabled === false && !row.heldFor && row.nextRunAt == null) continue;
        mark("routine", row.id);
        row.enabled = false;
        row.nextRunAt = null;
        row.updatedAt = Math.max(now, Number(row.updatedAt || 0) + 1);
        delete row.heldFor;
        delete row.wakeAt;
      }
      for (const run of record.runs ?? []) {
        if (!["queued", "running", "waiting"].includes(run.status)) continue;
        mark("run", run.id);
        run.status = "failed";
        run.error = interrupted;
        run.finishedAt = now;
        if (run.target === "room-goal") run.goalStatus = "failed";
      }
    });
    change("webhooks" + suffix, (record) => {
      for (const row of rows(record, "webhooks")) {
        if (row.enabled !== false || row.verificationPending) mark("webhook", row.id);
        row.enabled = false;
        row.verificationPending = false;
      }
    });
    change("app-triggers" + suffix, (record) => {
      for (const row of rows(record, "triggers")) {
        if (row.enabled !== false) mark("app-event", row.id);
        row.enabled = false;
      }
    });
    change("waits" + suffix, (record) => {
      for (const row of rows(record, "waits")) mark("wait", row.id);
      record.waits = [];
    });
  }
  change("calendar-calls", (record) => {
    for (const row of rows(record, "calls")) {
      if (row.nextRunAt !== null) mark("call", row.id);
      row.nextRunAt = null;
    }
  });
  change("check-backs", (record) => {
    for (const row of rows(record, "checkBacks")) mark("check-back", row.id);
    record.checkBacks = [];
  });
  change("delegations", (record) => {
    for (const [thread, items] of Object.entries(record)) {
      requireValid(Array.isArray(items));
      for (const item of items) mark("delegation", item.id ?? thread);
    }
    return {};
  });
  change("browser-cleanups", (tasks) => {
    requireValid(Array.isArray(tasks));
    if (tasks.length) mark("browser-cleanups", "pending");
    return [];
  });
  holdDatabase(NodePath.join(dir, "messages.db"), "chat_followups", (db) => {
    const update = db.prepare(
      "UPDATE chat_followups SET status='interrupted', payload=? WHERE id=?",
    );
    for (const row of db
      .prepare(
        "SELECT id,payload,status FROM chat_followups WHERE status IN ('pending','dispatching','interrupted')",
      )
      .all()) {
      const item = JSON.parse(row.payload);
      if (row.status === "interrupted" && !Object.hasOwn(item, "prompt")) continue;
      mark("followup", row.id);
      delete item.prompt;
      update.run(JSON.stringify(item), row.id);
    }
  });
  holdDatabase(NodePath.join(dir, "runtime.db"), "assignments", (db) => {
    const update = db.prepare(
      "UPDATE assignments SET status='failed', finished_at=?, json=? WHERE id=?",
    );
    for (const row of db
      .prepare(
        "SELECT id,json FROM assignments WHERE status NOT IN ('completed','failed','cancelled')",
      )
      .all()) {
      mark("assignment", row.id);
      const item = JSON.parse(row.json);
      Object.assign(item, {
        status: "failed",
        outcome: "interrupted",
        outcomeDetail: interrupted,
        result: interrupted,
        finishedAt: now,
        lastActivityAt: now,
      });
      delete item.restart;
      delete item.question;
      delete item.answer;
      update.run(now, JSON.stringify(item), row.id);
    }
  });
  return [...review];
}
