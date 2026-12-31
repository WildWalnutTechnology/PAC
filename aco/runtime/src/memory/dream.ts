import { validTimeZone, type MemoryStatusDetail } from "@t3tools/pac-contracts";
import type { PacDb } from "../store/sqlite.ts";
import { learnPersonal, type PersonalSource } from "./personal.ts";

const QUIET_MS = 30 * 60_000;
type Source = Omit<
  PersonalSource,
  "idle" | "seen" | "mark" | "since" | "list" | "patternsReviewed" | "profileUpdated"
> & {
  list(scope: string, recent: number): ReturnType<PersonalSource["list"]>;
  idleSince(cutoff: number): Promise<boolean>;
};

function localTime(now: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(now);
  const value = (key: string) => parts.find((p) => p.type === key)?.value;
  const hour = Number(value("hour"));
  return { hour, date: [value("year"), value("month"), value("day")].join("-") };
}

export class MemoryDream {
  private running = false;
  private deferred: "idle" | "retry" | undefined;
  private readonly db: PacDb;
  private readonly now: () => number;

  constructor(db: PacDb, now: () => number) {
    this.db = db;
    this.now = now;
  }

  private timeZone() {
    const zone = this.db.get<{ value: string }>(
      "SELECT value FROM memory_setting WHERE key='dreamZone'",
    )?.value;
    return validTimeZone(zone) ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }

  status(): NonNullable<MemoryStatusDetail["dream"]> {
    const row = this.db.get<{ at: number; episodes: number; updated: number }>(
      "SELECT finished AS at, episodes, updated FROM memory_dream WHERE finished IS NOT NULL ORDER BY finished DESC LIMIT 1",
    );
    return {
      timeZone: this.timeZone(),
      running: this.running,
      ...(!this.running && this.deferred ? { deferred: this.deferred } : {}),
      ...(row ? { last: { ...row, updated: row.updated === 1 } } : {}),
    };
  }

  async run(source: Source, manual = false) {
    if (this.running || !source.enabled()) return;
    const zone = this.timeZone();
    const now = this.now();
    const { date, hour } = localTime(now, zone);
    // A manual pass keeps the last successful report visible until it commits.
    const night = manual ? date + "/manual" : date;
    if (
      !manual &&
      (hour < 1 ||
        this.db.get("SELECT 1 FROM memory_dream WHERE night=? AND finished IS NOT NULL", date))
    )
      return;
    if (
      !manual &&
      this.db.get("SELECT 1 FROM memory_dream WHERE finished IS NULL AND retry_at>?", now)
    ) {
      this.deferred = "retry";
      return;
    }

    const enabled = () =>
      source.enabled() &&
      this.timeZone() === zone &&
      (manual || localTime(this.now(), zone).date === date);
    // Prefer a quiet machine. From 03:00 to 06:00 use already digested
    // episodes even on a busy machine. Daytime catch-up requires idle time.
    const idle = async () => {
      if (manual) return true;
      const check = this.now();
      const { hour } = localTime(check, zone);
      return (hour >= 3 && hour < 6) || source.idleSince(check - QUIET_MS);
    };
    if (!manual && !(await idle())) {
      if (!this.running) this.deferred = "idle";
      return;
    }
    if (this.running || !enabled()) return;
    if (
      !manual &&
      this.db.get("SELECT 1 FROM memory_dream WHERE night=? AND finished IS NOT NULL", date)
    )
      return;
    // A restart or failed model request can resume this pass. Do not repeatedly
    // spend credit on a broken batch every time the five-minute timer fires.
    const claim = this.db.run(
      `INSERT INTO memory_dream(night,retry_at,started) VALUES (?,?,?)
       ON CONFLICT(night) DO UPDATE SET retry_at=excluded.retry_at
       WHERE finished IS NULL AND (retry_at<=? OR ?=1)`,
      night,
      now + QUIET_MS,
      now,
      now,
      manual ? 1 : 0,
    );
    if (!Number(claim.changes)) return;
    this.running = true;
    this.deferred = "retry";
    try {
      // On the very first pass, keep the 24-hour lookback anchored to the
      // first claim even if the comparison is resumed on another night.
      const recent =
        this.status().last?.at ??
        (this.db.get<{ first: number | null }>(
          "SELECT min(started) AS first FROM memory_dream WHERE finished IS NULL",
        )?.first ?? now) - 86_400_000;
      const complete = await learnPersonal({
        ...source,
        enabled,
        idle,
        list: (scope) => source.list(scope, recent),
        since: () =>
          Number(
            this.db.get<{ value: string }>(
              "SELECT value FROM memory_setting WHERE key='personalSince'",
            )?.value ?? 0,
          ),
        seen: (peer, id) => {
          const row = this.db.get<{ pending: number | null }>(
            `SELECT pending FROM memory_native_profile_seen LEFT JOIN memory_pattern_source USING(peer,episode)
             WHERE peer=? AND episode=?`,
            peer,
            id,
          );
          if (!row) return undefined;
          if (row.pending === null) return "skipped";
          return row.pending ? "pending" : "prior";
        },
        patternsReviewed: () =>
          this.db.run("UPDATE memory_pattern_source SET pending=0 WHERE pending=1"),
        profileUpdated: () => this.db.run("UPDATE memory_dream SET updated=1 WHERE night=?", night),
        mark: (peer, ids, reviewed, changed, accepted) =>
          this.db.transaction(() => {
            for (const id of ids)
              this.db.run(
                "INSERT OR IGNORE INTO memory_native_profile_seen(peer, episode) VALUES (?,?)",
                peer,
                id,
              );
            for (const id of accepted)
              this.db.run(
                "INSERT OR IGNORE INTO memory_pattern_source(peer, episode, pending) VALUES (?,?,1)",
                peer,
                id,
              );
            this.db.run(
              "UPDATE memory_dream SET episodes=episodes+?, updated=max(updated,?), retry_at=? WHERE night=?",
              reviewed,
              changed ? 1 : 0,
              this.now() + QUIET_MS,
              night,
            );
          }),
      });
      if (complete && enabled()) {
        this.db.transaction(() => {
          // Count each native batch only once, including work resumed across nights.
          this.db.run(
            `UPDATE memory_dream SET finished=?, (episodes,updated)=(
               SELECT sum(episodes),max(updated) FROM memory_dream WHERE finished IS NULL
             ) WHERE night=?`,
            this.now(),
            night,
          );
          this.db.run("DELETE FROM memory_dream WHERE night<>?", night);
          if (manual) this.db.run("UPDATE memory_dream SET night=? WHERE night=?", date, night);
        });
        this.deferred = undefined;
      }
    } finally {
      this.running = false;
    }
  }
}
