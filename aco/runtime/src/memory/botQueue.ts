import type { PacDb } from "../store/sqlite.ts";
import { everosSession, isMemoryUnavailable, type EverOSLike } from "./everos.ts";
import { ingestMessages, type IngestRun } from "./messages.ts";
import { botPeerId } from "./wings.ts";
import { QUIET_SECONDS } from "./digestQueue.ts";

export interface BotRequest {
  bot: string;
  owner: string;
  conversation: string;
  request: string;
  /** The verified public sender key at enrollment. The service re-pairs on restart. */
  senderId?: string | null;
}
interface Pending extends BotRequest {
  id: number;
  session: string;
  peer: string;
  attempts: number;
  due: number;
  queued: number;
}
type ReadTurn = (entry: BotRequest) => Promise<IngestRun | "unfinished" | undefined>;
const DAY = 86_400_000;

/** Queue addresses, never a second copy of the transcript. A live user event enrolls the
 * request. A patch, restart or re-enable must never enroll an old conversation. */
export class BotMemoryQueue {
  private running = false;
  private stopped = false;
  private readonly db: PacDb;
  private readonly engine: EverOSLike;
  private readonly policy: {
    now(): number;
    accepts(bot: string, owner: string): boolean;
    paused(): boolean;
    userName(): string;
    rememberPeer(peer: string): void;
  };

  constructor(db: PacDb, engine: EverOSLike, policy: BotMemoryQueue["policy"]) {
    this.db = db;
    this.engine = engine;
    this.policy = policy;
  }

  close() {
    this.stopped = true;
  }

  offer(entry: BotRequest, immediate = false) {
    if (this.stopped || !this.policy.accepts(entry.bot, entry.owner)) return;
    const { bot, owner, conversation, request } = entry;
    const queued = this.policy.now();
    const due = queued + (immediate ? 0 : QUIET_SECONDS * 1000);
    const added = this.db.run(
      "INSERT OR IGNORE INTO memory_bot_pending (bot,owner,conversation,request,peer,session,due,queued,sender_id) VALUES (?,?,?,?,?,?,?,?,?)",
      bot,
      owner,
      conversation,
      request,
      botPeerId(bot),
      everosSession("omb-" + conversation),
      due,
      queued,
      entry.senderId ?? null,
    );
    if (Number(added.changes)) {
      this.db.run(
        "UPDATE memory_bot_pending SET due=? WHERE bot=? AND conversation=? AND attempts=0",
        due,
        bot,
        conversation,
      );
    }
  }

  discard(peer: string | null = null, session: string | null = null, owner: string | null = null) {
    this.db.run(
      "DELETE FROM memory_bot_pending WHERE (? IS NULL OR peer=?) AND (? IS NULL OR session=?) AND (? IS NULL OR owner=?)",
      peer,
      peer,
      session,
      session,
      owner,
      owner,
    );
  }

  counts(peer: string | null = null) {
    return this.db.get<{ pendingDigests: number; failedDigests: number }>(
      "SELECT count(*) AS pendingDigests,count(*) FILTER (WHERE attempts>0) AS failedDigests FROM memory_bot_pending WHERE ? IS NULL OR peer=?",
      peer,
      peer,
    )!;
  }

  retry() {
    return Number(
      this.db.run(
        "UPDATE memory_bot_pending SET due=?,attempts=0 WHERE attempts>0",
        this.policy.now(),
      ).changes,
    );
  }

  private stillQueued(row: Pending) {
    return (
      !this.stopped &&
      this.policy.accepts(row.bot, row.owner) &&
      !!this.db.get("SELECT 1 FROM memory_bot_pending WHERE id=? AND due=?", row.id, row.due)
    );
  }

  async drain(read: ReadTurn) {
    if (this.stopped || this.running || this.policy.paused()) return;
    const now = this.policy.now();
    const entries = this.db.all<Pending>(
      "SELECT id,bot,owner,conversation,request,peer,session,due,attempts,queued,sender_id AS senderId FROM memory_bot_pending WHERE due<=? ORDER BY due,id LIMIT 8",
      now,
    );
    if (!entries.length || !this.engine.searchReady()) return;
    this.running = true;
    try {
      const day = Math.floor(now / DAY);
      for (const entry of entries) {
        if (this.stopped || this.policy.paused()) break;
        try {
          if (this.stillQueued(entry)) {
            const turn = await read(entry);
            if (this.stopped) return;
            // A new request may have postponed the conversation while it was being read.
            if (!this.stillQueued(entry)) continue;
            if (turn === "unfinished") {
              // A cancelled or abandoned request can be left pending by the Bot.
              if (now - entry.queued >= 7 * DAY)
                this.db.run("DELETE FROM memory_bot_pending WHERE id=?", entry.id);
              else
                this.db.run(
                  "UPDATE memory_bot_pending SET due=? WHERE id=?",
                  now + 60_000,
                  entry.id,
                );
              continue;
            }
            const messages = turn && ingestMessages([turn], this.policy.userName());
            if (messages?.length) {
              if (this.policy.paused()) return;
              const lease = this.db.run(
                "INSERT INTO memory_bot_usage(peer,day,used) VALUES (?,?,1) ON CONFLICT(peer) DO UPDATE SET day=excluded.day,used=CASE WHEN day<>excluded.day THEN 1 ELSE used+1 END WHERE day<>excluded.day OR used<50",
                entry.peer,
                day,
              );
              if (!Number(lease.changes)) {
                this.db.run(
                  "UPDATE memory_bot_pending SET due=? WHERE id=?",
                  (day + 1) * DAY,
                  entry.id,
                );
                continue;
              }
              await this.engine.add(
                {
                  peer: entry.peer,
                  session: entry.session,
                  messages,
                  final: true,
                },
                entry.owner,
              );
              if (
                !this.stopped &&
                this.policy.accepts(entry.bot, entry.owner) &&
                this.db.get("SELECT 1 FROM memory_bot_pending WHERE id=?", entry.id)
              )
                this.policy.rememberPeer(entry.peer);
            }
            if (!this.stopped) this.db.run("DELETE FROM memory_bot_pending WHERE id=?", entry.id);
          } else if (!this.policy.accepts(entry.bot, entry.owner)) {
            this.db.run("DELETE FROM memory_bot_pending WHERE id=?", entry.id);
          }
        } catch (error) {
          if (this.stopped) return;
          if (isMemoryUnavailable(error)) {
            // Nothing was sent: wait for the engine or for credit without counting a failure.
            this.db.run(
              "UPDATE memory_bot_usage SET used=max(0,used-1) WHERE peer=? AND day=?",
              entry.peer,
              Math.floor(now / DAY),
            );
            this.db.run("UPDATE memory_bot_pending SET due=? WHERE id=?", now + 60_000, entry.id);
            break;
          }
          const delay = entry.attempts >= 5 ? 7 * DAY : 60_000 * 2 ** entry.attempts;
          this.db.run(
            "UPDATE memory_bot_pending SET attempts=attempts+1,due=? WHERE id=?",
            now + delay,
            entry.id,
          );
        }
      }
    } finally {
      this.running = false;
    }
  }
}
