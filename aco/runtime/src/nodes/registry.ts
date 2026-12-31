// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- plain TypeScript PAC module outside the Effect runtime.
/**
 * Device registry and usage records: dataDir/devices.sqlite.
 * Self-contained node:sqlite (the same driver the host server uses).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type {
  DeviceCallResult,
  DeviceGrantsOp,
  DevicePendingConfirm,
  DeviceUsageRecord,
} from "@t3tools/pac-contracts";

export interface DeviceRecord {
  deviceId: string;
  name: string;
  os: string;
  sshPublicKey: string;
  signingPublicKey: string; // base64, raw 32-byte Ed25519
  createdAt: string;
  lastSeen?: string;
  grantsJson?: string;
  grantsVersion?: number;
  roleNote?: string;
  /** Caps the device itself offered the last time it was online (before the cloud's mirror filter). */
  lastCaps: string[];
  protocol?: number;
  /** Widenings waiting for a confirmation on the device. */
  pendingConfirm: DevicePendingConfirm[];
}

export interface QueuedGrantsRequest {
  requestId: string;
  deviceId: string;
  ops: DeviceGrantsOp[];
  requestedBy: string;
  reason: string;
  createdAt: string;
}

interface DeviceRow {
  device_id: string;
  name: string;
  os: string;
  ssh_public_key: string;
  signing_public_key: string;
  created_at: string;
  last_seen: string | null;
  grants_json: string | null;
  grants_version: number | null;
  role_note: string | null;
  last_caps: string;
  protocol: number | null;
  pending_json: string | null;
}

const toRecord = (row: DeviceRow): DeviceRecord => ({
  deviceId: row.device_id,
  name: row.name,
  os: row.os,
  sshPublicKey: row.ssh_public_key,
  signingPublicKey: row.signing_public_key,
  createdAt: row.created_at,
  ...(row.last_seen ? { lastSeen: row.last_seen } : {}),
  ...(row.grants_json ? { grantsJson: row.grants_json } : {}),
  ...(row.grants_version != null ? { grantsVersion: row.grants_version } : {}),
  ...(row.role_note ? { roleNote: row.role_note } : {}),
  lastCaps: safeArray(row.last_caps),
  ...(row.protocol != null ? { protocol: row.protocol } : {}),
  pendingConfirm: safePending(row.pending_json),
});

function safePending(text: string | null): DevicePendingConfirm[] {
  if (!text) return [];
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? (value as DevicePendingConfirm[]) : [];
  } catch {
    return [];
  }
}

function safeArray(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export class DeviceStore {
  readonly db: NodeSqlite.DatabaseSync;

  constructor(file: string) {
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    this.db = new NodeSqlite.DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS device (
        device_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        os TEXT NOT NULL,
        ssh_public_key TEXT NOT NULL,
        signing_public_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_seen TEXT,
        grants_json TEXT,
        grants_version INTEGER,
        role_note TEXT,
        last_caps TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        device_id TEXT NOT NULL,
        cap TEXT NOT NULL,
        call_id TEXT NOT NULL,
        status TEXT NOT NULL,
        thread_id TEXT,
        bot_id TEXT
      );
      CREATE INDEX IF NOT EXISTS usage_device ON usage(device_id, id);
      CREATE TABLE IF NOT EXISTS grants_request (
        request_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        ops_json TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    // Columns added with protocol 2.
    for (const column of ["protocol INTEGER", "pending_json TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE device ADD COLUMN ${column}`);
      } catch {
        // already there
      }
    }
  }

  close() {
    this.db.close();
  }

  list(): DeviceRecord[] {
    return (
      this.db.prepare("SELECT * FROM device ORDER BY created_at").all() as unknown as DeviceRow[]
    ).map(toRecord);
  }

  get(deviceId: string): DeviceRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM device WHERE device_id = ?")
      .get(deviceId) as unknown as DeviceRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  /** By id, then by name (case-insensitive). */
  resolve(idOrName: string): DeviceRecord | undefined {
    const byId = this.get(idOrName);
    if (byId) return byId;
    const row = this.db
      .prepare("SELECT * FROM device WHERE lower(name) = lower(?) ORDER BY last_seen DESC LIMIT 1")
      .get(idOrName) as unknown as DeviceRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  findBySigningKey(signingPublicKey: string): DeviceRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM device WHERE signing_public_key = ?")
      .get(signingPublicKey) as unknown as DeviceRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  upsert(input: {
    deviceId: string;
    name: string;
    os: string;
    sshPublicKey: string;
    signingPublicKey: string;
  }) {
    this.db
      .prepare(
        `INSERT INTO device (device_id, name, os, ssh_public_key, signing_public_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET name = excluded.name, os = excluded.os,
           ssh_public_key = excluded.ssh_public_key, signing_public_key = excluded.signing_public_key`,
      )
      .run(
        input.deviceId,
        input.name,
        input.os,
        input.sshPublicKey,
        input.signingPublicKey,
        new Date().toISOString(),
      );
    return this.get(input.deviceId)!;
  }

  touch(
    deviceId: string,
    fields: { name?: string; os?: string; caps?: string[]; protocol?: number } = {},
  ) {
    this.db
      .prepare(
        `UPDATE device SET last_seen = ?, name = COALESCE(?, name), os = COALESCE(?, os),
           last_caps = COALESCE(?, last_caps), protocol = COALESCE(?, protocol) WHERE device_id = ?`,
      )
      .run(
        new Date().toISOString(),
        fields.name || null,
        fields.os || null,
        fields.caps ? JSON.stringify(fields.caps) : null,
        fields.protocol ?? null,
        deviceId,
      );
  }

  setPendingConfirm(deviceId: string, pending: DevicePendingConfirm[]) {
    this.db
      .prepare("UPDATE device SET pending_json = ? WHERE device_id = ?")
      .run(JSON.stringify(pending), deviceId);
  }

  queueGrantsRequest(input: Omit<QueuedGrantsRequest, "createdAt">) {
    this.db
      .prepare(
        "INSERT INTO grants_request (request_id, device_id, ops_json, requested_by, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.requestId,
        input.deviceId,
        JSON.stringify(input.ops),
        input.requestedBy,
        input.reason,
        new Date().toISOString(),
      );
  }

  queuedGrantsRequests(deviceId: string): QueuedGrantsRequest[] {
    const rows = this.db
      .prepare("SELECT * FROM grants_request WHERE device_id = ? ORDER BY created_at")
      .all(deviceId) as unknown as {
      request_id: string;
      device_id: string;
      ops_json: string;
      requested_by: string;
      reason: string;
      created_at: string;
    }[];
    return rows.map((row) => ({
      requestId: row.request_id,
      deviceId: row.device_id,
      ops: JSON.parse(row.ops_json) as DeviceGrantsOp[],
      requestedBy: row.requested_by,
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }

  dropGrantsRequest(requestId: string) {
    this.db.prepare("DELETE FROM grants_request WHERE request_id = ?").run(requestId);
  }

  setGrants(deviceId: string, version: number, json: string, roleNote: string | undefined) {
    this.db
      .prepare(
        "UPDATE device SET grants_json = ?, grants_version = ?, role_note = ? WHERE device_id = ?",
      )
      .run(json, version, roleNote ?? null, deviceId);
  }

  delete(deviceId: string): boolean {
    this.db.prepare("DELETE FROM grants_request WHERE device_id = ?").run(deviceId);
    return (
      Number(this.db.prepare("DELETE FROM device WHERE device_id = ?").run(deviceId).changes) > 0
    );
  }

  recordUsage(record: {
    deviceId: string;
    cap: string;
    callId: string;
    status: DeviceCallResult["status"];
    threadId?: string | undefined;
    botId?: string | undefined;
  }) {
    this.db
      .prepare(
        "INSERT INTO usage (at, device_id, cap, call_id, status, thread_id, bot_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        new Date().toISOString(),
        record.deviceId,
        record.cap,
        record.callId,
        record.status,
        record.threadId ?? null,
        record.botId ?? null,
      );
  }

  usage(filter: { deviceId?: string; limit?: number } = {}): DeviceUsageRecord[] {
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
    const rows = (filter.deviceId
      ? this.db
          .prepare("SELECT * FROM usage WHERE device_id = ? ORDER BY id DESC LIMIT ?")
          .all(filter.deviceId, limit)
      : this.db.prepare("SELECT * FROM usage ORDER BY id DESC LIMIT ?").all(limit)) as unknown as {
      at: string;
      device_id: string;
      cap: string;
      call_id: string;
      status: DeviceCallResult["status"];
      thread_id: string | null;
      bot_id: string | null;
    }[];
    return rows.map((row) => ({
      at: row.at,
      deviceId: row.device_id,
      cap: row.cap,
      callId: row.call_id,
      status: row.status,
      ...(row.thread_id ? { threadId: row.thread_id } : {}),
      ...(row.bot_id ? { botId: row.bot_id } : {}),
    }));
  }
}
