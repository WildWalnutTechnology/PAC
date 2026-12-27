// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Local event storage and sampling live with the system module.
import * as NodeFS from "node:fs";
import {
  PAC_RUNTIME_UPDATE_ERRORS,
  PAC_SYSTEM_EVENT_KINDS,
  PAC_UPDATE_EVENT_PHASES,
  type PacEventHistory,
  type PacSystemEvent,
  type PacSystemEventKind,
} from "@t3tools/pac-contracts";
import type { PacRuntimeContext } from "../module.ts";
import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { hostPlatform, isRecord } from "../util.ts";
import { computerCgroup, containerMemory } from "./container.ts";
import { parseMeminfo } from "./memory.ts";

const version = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 64 && /^\d+(\.\d+)*$/.test(v);
const time = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;

/** Rebuild even locally stored entries. No raw log line, IP, account, path, app, Bot or command
 * belongs in a history response, a tool result or feedback. */
export function systemEvent(value: unknown): PacSystemEvent | undefined {
  if (!isRecord(value) || !time(value.at)) return;
  const { at } = value;
  if (value.kind !== "update") {
    const kind = PAC_SYSTEM_EVENT_KINDS.find((k) => k === value.kind);
    return kind ? { at, kind } : undefined;
  }
  const phase = PAC_UPDATE_EVENT_PHASES.find((p) => p === value.phase);
  if (!phase || !version(value.target)) return;
  const error = PAC_RUNTIME_UPDATE_ERRORS.find((e) => e === value.error);
  return {
    at,
    kind: "update",
    phase,
    target: value.target,
    ...(version(value.previous) ? { previous: value.previous } : {}),
    ...(error && phase === "failed" ? { error } : {}),
  };
}

export function monitorMemory(record: (kind: PacSystemEventKind) => void) {
  let low = false;
  return (free: number, total: number) => {
    // Different enter/exit thresholds keep pressure near the boundary from flooding the log.
    if (!(total > 0) || !(free >= 0)) return;
    const next = free < Math.min((low ? 512 : 256) * 1024 ** 2, total * (low ? 0.1 : 0.05));
    if (next !== low) {
      low = next;
      record(low ? "memoryLow" : "memoryRecovered");
    }
  };
}

export function createSystemEvents(
  ctx: PacRuntimeContext,
  onMemory?: (free: number, total: number) => void,
  onDisk?: (free: number, total: number) => void,
) {
  let db: PacDb | undefined;
  let incomplete = false;
  let closed = false;
  const record = (kind: PacSystemEventKind) => {
    if (closed || !db || !PAC_SYSTEM_EVENT_KINDS.includes(kind)) return;
    try {
      db.transaction(() => {
        db!.run("INSERT INTO events(at,kind) VALUES(?,?)", new Date().toISOString(), kind);
        if (kind === "runtimeStarted" || kind === "runtimeStopped") {
          db!.run("UPDATE lifecycle SET running = ?", kind === "runtimeStarted" ? 1 : 0);
        }
        db!.run("DELETE FROM events WHERE id <= (SELECT MAX(id)-512 FROM events)");
      });
    } catch {
      incomplete = true;
    }
  };
  try {
    db = openPacDb(ctx.dataDir, "system-events.sqlite", "events", [
      "CREATE TABLE events(id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL)",
      // Keep a single durable marker outside the rotating history, including on upgrade.
      `CREATE TABLE lifecycle(id INTEGER PRIMARY KEY CHECK(id = 1), running INTEGER NOT NULL);
       INSERT INTO lifecycle(id, running) SELECT 1, COALESCE((
         SELECT kind = 'runtimeStarted' FROM events
         WHERE kind IN ('runtimeStarted', 'runtimeStopped') ORDER BY id DESC LIMIT 1
       ), 0);`,
    ]);
    if (db.get<{ running: number }>("SELECT running FROM lifecycle WHERE id = 1")?.running === 1)
      record("runtimeInterrupted");
    record("runtimeStarted");
  } catch {
    incomplete = true;
    ctx.log.warn("ACO local event history unavailable");
  }
  const monitor = monitorMemory(record);
  const sample = (free: number, total: number) => {
    if (closed) return;
    monitor(free, total);
    onMemory?.(free, total);
  };
  let pending = false;
  async function tick() {
    if (closed || pending) return;
    pending = true;
    try {
      const group = await computerCgroup();
      const memory = group && (await containerMemory(group));
      if (memory) sample(memory.availableBytes, memory.totalBytes);
      else {
        const values = parseMeminfo(await NodeFS.promises.readFile("/proc/meminfo", "utf8"));
        if (values.MemAvailable !== undefined && values.MemTotal)
          sample(values.MemAvailable, values.MemTotal);
      }
    } catch {
      /* optional Linux metrics */
    }
    try {
      if (onDisk && !closed) {
        const stat = await NodeFS.promises.statfs(ctx.homeDir);
        if (!closed) onDisk(stat.bavail * stat.bsize, stat.blocks * stat.bsize);
      }
    } catch {
      /* The home volume can be distinct from the database volume. Never guess its capacity. */
    } finally {
      pending = false;
    }
  }
  const timer = hostPlatform() === "linux" ? setInterval(() => void tick(), 15000) : undefined;
  timer?.unref?.();
  if (timer) void tick();
  return {
    record,
    recent(limit = 100): PacEventHistory {
      const history: PacEventHistory = { events: [], incomplete };
      const runtime: PacSystemEvent[] = [];
      try {
        for (const row of db?.all("SELECT at,kind FROM events ORDER BY id ASC LIMIT 512") ?? []) {
          const event = systemEvent(row);
          if (event && event.kind !== "update") runtime.push(event);
          else history.incomplete = true;
        }
      } catch {
        history.incomplete = true;
      }
      history.events = limit > 0 ? runtime.slice(-limit) : [];
      return history;
    },
    stop() {
      if (timer) clearInterval(timer);
      record("runtimeStopped");
      closed = true;
      db?.close();
      db = undefined;
    },
  };
}
export type SystemEvents = ReturnType<typeof createSystemEvents>;
export const recordSystemEvent = (ctx: PacRuntimeContext | undefined, kind: PacSystemEventKind) =>
  ctx?.getService<SystemEvents>("system")?.record?.(kind);
