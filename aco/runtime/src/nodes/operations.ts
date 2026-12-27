// oxlint-disable effecttsgo/node-builtin-import -- same SQLite file as device usage.
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import type { DeviceCallResult } from "@t3tools/pac-contracts";

function digest(value: unknown) {
  const json = JSON.stringify(value, (_, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
  return NodeCrypto.createHash("sha256").update(json).digest("hex");
}

/** Only fingerprints and acknowledgements survive restart. Never persist commands, output or file bytes. */
export class DeviceOperations {
  private readonly db: NodeSqlite.DatabaseSync;
  constructor(db: NodeSqlite.DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS device_operation (
      operation_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, call_id TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL, status TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
  }

  begin(
    source: unknown,
    operationId: string,
    request: unknown,
    callId: string,
    active: (id: string) => boolean,
  ): { callId: string } | { conflict: true } | { receipt: DeviceCallResult } {
    const key = digest([source, operationId]);
    const fingerprint = digest(request);
    const inserted = this.db
      .prepare(`INSERT INTO device_operation(operation_key,fingerprint,call_id,state)
      VALUES(?,?,?,'queued') ON CONFLICT(operation_key) DO NOTHING`)
      .run(key, fingerprint, callId);
    if (inserted.changes) return { callId };
    const row = this.db.prepare("SELECT * FROM device_operation WHERE operation_key=?").get(key)!;
    if (row.fingerprint !== fingerprint) return { conflict: true };
    const previous = String(row.call_id);
    if (active(previous))
      return {
        receipt: {
          callId: previous,
          status: "error",
          errorCode: "operation_pending",
          replayed: true,
        },
      };
    // Nothing reached a device yet. Only the same authenticated caller with matching inputs may resume.
    if (row.state === "queued") return { callId: previous };
    if (row.state === "finished")
      return {
        receipt: {
          callId: previous,
          status: row.status as DeviceCallResult["status"],
          replayed: true,
        },
      };
    return {
      receipt: {
        callId: previous,
        status: "error",
        errorCode: "operation_uncertain",
        replayed: true,
        errorMessage: "设备可能已执行，请先核对结果。",
      },
    };
  }

  dispatch(callId: string) {
    return (
      this.db
        .prepare(
          "UPDATE device_operation SET state='sent',status=NULL,updated_at=CURRENT_TIMESTAMP WHERE call_id=? AND state='queued'",
        )
        .run(callId).changes === 1
    );
  }

  finish(callId: string, result: Omit<DeviceCallResult, "callId">) {
    // Timed-out calls and lost acknowledgements are never automatically repeated after dispatch.
    const retryUnsent =
      result.status === "timeout" ||
      result.status === "offline" ||
      result.errorCode === "shutdown" ||
      result.errorCode === "result_lost";
    const ambiguous =
      retryUnsent ||
      result.status === "cancelled" ||
      result.errorCode === "interrupted" ||
      result.errorCode === "operation_unavailable";
    this.db
      .prepare(`UPDATE device_operation SET status=?,state=CASE
        WHEN state='queued' AND ? THEN 'queued'
        WHEN state='sent' AND ? THEN 'uncertain' ELSE 'finished' END, updated_at=CURRENT_TIMESTAMP
        WHERE call_id=? AND state IN ('queued','sent')`)
      .run(result.status, Number(retryUnsent), Number(ambiguous), callId);
  }
}
