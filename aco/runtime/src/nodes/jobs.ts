// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- synchronous device mailbox.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as NodeSqlite from "node:sqlite";
import type { DeviceCallResult, DeviceJob, DeviceJobRequest } from "@t3tools/pac-contracts";
import { isRecord, PacHttpError } from "../util.ts";
import type { DeviceOperations } from "./operations.ts";

const DAY = 86400000;
const MAX_RESULT = 64 * 1024;
const invalid = () => new PacHttpError(400, "invalid_job", "Invalid device job or deadline.");
const text = (s: unknown) => typeof s === "string" && s.trim().length > 0 && !s.includes("\0");
function request(value: unknown): DeviceJobRequest {
  if (
    !isRecord(value) ||
    Object.keys(value).some((k) => !["cap", "args", "operationId", "timeoutSec"].includes(k)) ||
    typeof value.operationId !== "string" ||
    !/^[A-Za-z0-9_.:-]{1,128}$/.test(value.operationId) ||
    typeof value.timeoutSec !== "number" ||
    !Number.isSafeInteger(value.timeoutSec) ||
    value.timeoutSec < 1 ||
    value.timeoutSec > 86400 ||
    !isRecord(value.args) ||
    Buffer.byteLength(JSON.stringify(value.args)) > 16384
  )
    throw invalid();
  const { args, cap } = value;
  const fields = (...keys: string[]) => Object.keys(args).every((k) => keys.includes(k));
  if (!(
    (cap === "exec" &&
      fields("cmd", "cwd") &&
      text(args.cmd) &&
      (args.cwd === undefined || text(args.cwd))) ||
    (cap === "notify" && fields("title", "message") && text(args.title) && text(args.message)) ||
    (cap === "gpu.status" && fields())
  ))
    throw invalid();
  return value as DeviceJobRequest;
}

type JobRow = {
  call_id: string;
  device_id: string;
  cap: DeviceJob["cap"];
  created_ms: number;
  deadline_ms: number;
  state: DeviceJob["state"];
  status: DeviceJob["status"] | null;
  request_enc: Uint8Array | null;
  result_enc: Uint8Array | null;
  result_ms: number | null;
};
const select = `SELECT j.*,o.state,o.status FROM device_job j JOIN device_operation o USING(call_id)`;
function summary(row: JobRow): DeviceJob {
  return {
    callId: row.call_id,
    deviceId: row.device_id,
    cap: row.cap,
    createdAt: new Date(row.created_ms).toISOString(),
    expiresAt: new Date(row.deadline_ms).toISOString(),
    state: row.state,
    ...(row.status ? { status: row.status } : {}),
  };
}

/** Only explicitly scheduled requests survive a restart. Bind ciphertext to its row and expiry.
 * A send consumes the payload in the same SQLite statement as the operation's sent marker. */
export class DeviceJobs {
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly operations: DeviceOperations;
  private readonly keyPath: string;
  constructor(db: NodeSqlite.DatabaseSync, operations: DeviceOperations, dir: string) {
    this.db = db;
    this.operations = operations;
    this.keyPath = NodePath.join(dir, "device-jobs.key");
    db.exec(`CREATE TABLE IF NOT EXISTS device_job(
      call_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,cap TEXT NOT NULL,
      created_ms INTEGER NOT NULL,deadline_ms INTEGER NOT NULL,request_enc BLOB,result_enc BLOB,result_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS device_job_device ON device_job(device_id,created_ms);
    CREATE TRIGGER IF NOT EXISTS device_job_consume AFTER UPDATE OF state ON device_operation
    WHEN NEW.state!='queued' BEGIN UPDATE device_job SET request_enc=NULL WHERE call_id=NEW.call_id; END;`);
  }
  private key(create: boolean) {
    if (create && !NodeFS.existsSync(this.keyPath)) {
      try {
        NodeFS.writeFileSync(this.keyPath, NodeCrypto.randomBytes(32), {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
    const fd = NodeFS.openSync(
      this.keyPath,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    try {
      const info = NodeFS.fstatSync(fd);
      if (
        !info.isFile() ||
        (process.getuid && info.uid !== process.getuid()) ||
        info.size !== 32 ||
        (info.mode & 0o077) !== 0 ||
        info.nlink !== 1
      )
        throw new Error("Invalid device job key");
      return NodeFS.readFileSync(fd);
    } finally {
      NodeFS.closeSync(fd);
    }
  }
  private aad(job: DeviceJob, type: "request" | "result") {
    return Buffer.from(JSON.stringify([type, job.callId, job.deviceId, job.cap, job.expiresAt]));
  }
  private seal(job: DeviceJob, type: "request" | "result", plain: string) {
    const iv = NodeCrypto.randomBytes(12);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", this.key(type === "request"), iv);
    cipher.setAAD(this.aad(job, type));
    return Buffer.concat([iv, cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
  }
  private open(job: DeviceJob, type: "request" | "result", bytes: Uint8Array): unknown {
    const cipher = NodeCrypto.createDecipheriv(
      "aes-256-gcm",
      this.key(false),
      bytes.subarray(0, 12),
    );
    cipher.setAAD(this.aad(job, type));
    cipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(
      Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString("utf8"),
    );
  }
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  submit(deviceId: string, signingKey: string, input: unknown, allowed: (cap: string) => boolean) {
    const body = request(input);
    return this.tx(() => {
      const now = Date.now();
      const callId = NodeCrypto.randomUUID();
      const operation = this.operations.begin(
        { initiator: "user", threadId: "", botId: "" },
        body.operationId,
        { deviceId, signingKey, cap: body.cap, args: body.args, timeoutSec: body.timeoutSec },
        callId,
        () => false,
      );
      if ("conflict" in operation)
        throw new PacHttpError(409, "conflict", "Operation ID already used.");
      const id = "receipt" in operation ? operation.receipt.callId : operation.callId;
      if (id !== callId) return { job: this.metadata(id), created: false };
      if (!allowed(body.cap))
        throw new PacHttpError(403, "not_offered", "This device has not granted the capability.");
      const pending = this.db
        .prepare(
          "SELECT count(*) n FROM device_job JOIN device_operation USING(call_id) WHERE state IN ('queued','sent')",
        )
        .get()!;
      if (Number(pending.n) >= 100)
        throw new PacHttpError(429, "queue_full", "Device job queue full.");
      const deadline = now + body.timeoutSec * 1000;
      const job: DeviceJob = {
        callId,
        deviceId,
        cap: body.cap,
        state: "queued",
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(deadline).toISOString(),
      };
      const payload = this.seal(job, "request", JSON.stringify({ signingKey, body }));
      this.db
        .prepare(
          "INSERT INTO device_job(call_id,device_id,cap,created_ms,deadline_ms,request_enc) VALUES(?,?,?,?,?,?)",
        )
        .run(callId, deviceId, body.cap, now, deadline, payload);
      return { job, created: true };
    });
  }
  private row(id: string) {
    const row = this.db.prepare(select + " WHERE j.call_id=?").get(id) as JobRow | undefined;
    if (!row) throw new PacHttpError(404, "not_found", "Device job not found.");
    return row;
  }
  metadata(id: string) {
    return summary(this.row(id));
  }
  get(id: string): DeviceJob {
    const row = this.row(id);
    const job = summary(row);
    if (row.result_ms !== null) {
      if (row.result_enc && row.result_ms > Date.now() - DAY) {
        try {
          return { ...job, result: this.open(job, "result", row.result_enc) };
        } catch {
          /* missing or invalid key */
        }
      }
      return { ...job, resultUnavailable: true };
    }
    return job;
  }
  list(deviceId?: string) {
    const sql =
      select +
      (deviceId ? " WHERE j.device_id=?" : "") +
      " ORDER BY o.state IN ('queued','sent') DESC,j.created_ms DESC LIMIT 100";
    return (this.db.prepare(sql).all(...(deviceId ? [deviceId] : [])) as JobRow[]).map(summary);
  }
  recover() {
    this.db.prepare("UPDATE device_operation SET state='uncertain' WHERE state='sent'").run();
    this.prune();
    return (
      this.db.prepare(select + " WHERE o.state='queued' ORDER BY j.created_ms").all() as JobRow[]
    ).map(summary);
  }
  prune() {
    this.db
      .prepare(
        "UPDATE device_job SET result_enc=NULL WHERE result_ms<=? AND result_enc IS NOT NULL",
      )
      .run(Date.now() - DAY);
  }
  readRequest(job: DeviceJob, signingKey: string) {
    const row = this.row(job.callId);
    if (!row.request_enc || row.state !== "queued") throw invalid();
    const data = this.open(job, "request", row.request_enc);
    if (!isRecord(data) || data.signingKey !== signingKey) throw invalid();
    const body = request(data.body);
    if (body.cap !== job.cap) throw invalid();
    return body.args;
  }
  finish(id: string, result: Omit<DeviceCallResult, "callId">, sent: boolean) {
    if (!sent && result.errorCode === "shutdown") return;
    this.tx(() => {
      const uncertain =
        sent &&
        (result.status === "timeout" ||
          result.status === "offline" ||
          result.status === "cancelled" ||
          ["shutdown", "result_lost", "interrupted", "operation_unavailable"].includes(
            result.errorCode ?? "",
          ));
      const updated = this.db
        .prepare(`UPDATE device_operation SET state=?,status=?,updated_at=CURRENT_TIMESTAMP
        WHERE call_id=? AND state IN ('queued','sent')`)
        .run(uncertain ? "uncertain" : "finished", result.status, id);
      if (updated.changes && !uncertain && result.result !== undefined) {
        let encrypted: Buffer | null = null;
        try {
          const plain = JSON.stringify(result.result);
          if (Buffer.byteLength(plain) <= MAX_RESULT)
            encrypted = this.seal(summary(this.row(id)), "result", plain);
        } catch {
          /* Receipt remains valid if the result cannot be retained. */
        }
        this.db
          .prepare("UPDATE device_job SET result_enc=?,result_ms=? WHERE call_id=?")
          .run(encrypted, Date.now(), id);
      }
    });
  }
}
