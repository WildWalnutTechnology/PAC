// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- plain TypeScript PAC module outside the Effect runtime.
/**
 * dataDir/bots.sqlite. PAC keeps one record per Bot of the home OpenMausBot instance (its identity
 * for tools, memory and the vault) and a key-value table. The channel and message tables hold the
 * conversations PAC's own Bot backend once kept; they are read once, to move them into the home
 * instance. Other tables of that backend stay in the file untouched.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  DEFAULT_BOT_TOOLS,
  LEGACY_DEFAULT_BOT_TOOLS,
  type Bot,
  type BotToolPolicy,
  type Channel,
  type ChannelMessage,
  type PermissionMode,
  type SkillLearningMode,
} from "@t3tools/pac-contracts";

import { migratedToolPolicy } from "./capabilities.ts";
import { protectDatabaseWrite } from "../system/diskBudget.ts";

type SQLInputValue = NodeSqlite.SQLInputValue;
type Row = Record<string, SQLInputValue>;

const now = () => new Date().toISOString();

function parse<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function savedTools(value: SQLInputValue | undefined): string[] {
  const tools = parse<unknown>(String(value), []);
  return Array.isArray(tools) && tools.every((name) => typeof name === "string") ? tools : [];
}

// Older groups retain deleted members in bot_ids.
const SELECT_CHANNEL = `
  SELECT channel.*, CASE WHEN kind = 'group' THEN (
    SELECT json_group_array(member.value ORDER BY member.key)
      FROM json_each(channel.bot_ids) member JOIN bot ON bot.bot_id = member.value
      WHERE bot.deleted_at IS NULL
  ) ELSE bot_ids END AS member_ids FROM channel`;

export interface BotSessionDelivery {
  sessionId: string;
  runId: string;
  status: string;
}

export interface BotSessionRecord {
  sessionId: string;
  botId: string;
  projectId: string;
  spaceProjectId?: string;
  homeBotId?: string;
  homeThreadId?: string;
  title: string;
  engine: string;
  model: string;
  notifyOnComplete: boolean;
  lastNotifiedRunId?: string;
  createdAt: string;
}

export class BotStore {
  readonly db: NodeSqlite.DatabaseSync;

  constructor(file: string) {
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    this.db = new NodeSqlite.DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS bot (
        bot_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        avatar TEXT,
        role TEXT NOT NULL DEFAULT '',
        default_project_path TEXT,
        harness TEXT,
        model TEXT,
        effort TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'supervised',
        persona_version INTEGER NOT NULL DEFAULT 1,
        concurrency INTEGER NOT NULL DEFAULT 2,
        auto_start INTEGER NOT NULL DEFAULT 1,
        paused INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE TABLE IF NOT EXISTS persona (
        bot_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        instructions TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (bot_id, version)
      );
      CREATE TABLE IF NOT EXISTS channel (
        channel_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        bot_ids TEXT NOT NULL,
        external_key TEXT UNIQUE,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL UNIQUE,
        channel_id TEXT NOT NULL,
        sender_kind TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_label TEXT NOT NULL,
        body TEXT NOT NULL,
        reply_to TEXT,
        attachments TEXT,
        thread_ref TEXT,
        card TEXT,
        source TEXT NOT NULL DEFAULT 'app',
        source_event_key TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS message_channel ON message(channel_id, seq);
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_session (
        session_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        space_project_id TEXT,
        home_bot_id TEXT,
        home_thread_id TEXT,
        title TEXT NOT NULL,
        engine TEXT NOT NULL,
        model TEXT NOT NULL,
        notify_on_complete INTEGER NOT NULL DEFAULT 1,
        last_notified_run_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_session_delivery (
        session_id TEXT NOT NULL REFERENCES bot_session(session_id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL,
        PRIMARY KEY (session_id,run_id)
      );
      CREATE INDEX IF NOT EXISTS bot_session_bot_created ON bot_session(bot_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS bot_session_project_created ON bot_session(project_id, created_at DESC);
    `);
    // Columns added after the first release. A database from any earlier release opens here.
    for (const [column, ddl] of [
      ["allowed_projects", "TEXT"],
      ["selected_tools", "TEXT"],
      ["selected_skills", "TEXT"],
      ["selected_servers", "TEXT"],
      ["selected_packs", "TEXT"],
      ["tool_policy", "TEXT"],
      ["approval_timeout_sec", "INTEGER"],
      ["skill_learning_mode", "TEXT"],
      ["egress_ip", "TEXT"],
      ["bot_group", "TEXT"],
      ["speed", "TEXT"],
    ] as const)
      this.addColumn("bot", column, ddl);
    this.addColumn("channel", "deleted_at", "TEXT");
    this.addColumn("channel", "project_path", "TEXT");
    this.addColumn("message", "withdrawn", "INTEGER NOT NULL DEFAULT 0");
    // A record written before tool policies existed keeps the tools it had then.
    const legacyBots = this.all<Row>(
      "SELECT bot_id, selected_tools FROM bot WHERE tool_policy IS NULL",
    );
    if (legacyBots.length)
      this.tx(() => {
        for (const row of legacyBots) {
          const tools =
            row.selected_tools === null ? LEGACY_DEFAULT_BOT_TOOLS : savedTools(row.selected_tools);
          this.run(
            "UPDATE bot SET selected_tools = ?, tool_policy = ? WHERE bot_id = ? AND tool_policy IS NULL",
            JSON.stringify(tools),
            JSON.stringify(migratedToolPolicy(tools)),
            String(row.bot_id),
          );
        }
      });
  }

  private addColumn(table: string, column: string, ddl: string) {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((c) => c.name === column))
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }

  close() {
    this.db.close();
  }

  /** Runs fn in one IMMEDIATE transaction. */
  private tx<T>(fn: () => T): T {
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

  private one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }
  private all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }
  private run(sql: string, ...params: SQLInputValue[]) {
    if (!this.db.isTransaction) protectDatabaseWrite();
    return this.db.prepare(sql).run(...params);
  }

  private toBot(row: Row): Bot {
    const policy = parse<BotToolPolicy | null>(String(row.tool_policy), null);
    const valid = policy && Array.isArray(policy.denied) && Array.isArray(policy.packTools);
    return {
      botId: String(row.bot_id),
      name: String(row.name),
      ...(row.avatar ? { avatar: String(row.avatar) } : {}),
      role: String(row.role ?? ""),
      ...(row.default_project_path ? { defaultProjectPath: String(row.default_project_path) } : {}),
      ...(row.harness ? { harness: String(row.harness) } : {}),
      ...(row.model ? { model: String(row.model) } : {}),
      ...(row.effort ? { effort: String(row.effort) } : {}),
      ...(row.speed ? { speed: String(row.speed) } : {}),
      permissionMode: String(row.permission_mode) as PermissionMode,
      personaVersion: Number(row.persona_version),
      concurrency: Number(row.concurrency),
      autoStart: Number(row.auto_start) === 1,
      paused: Number(row.paused) === 1,
      createdAt: String(row.created_at),
      selectedTools: valid ? savedTools(row.selected_tools) : [],
      toolPolicy: valid ? policy : migratedToolPolicy([]),
      ...(row.selected_skills
        ? { selectedSkills: parse<string[]>(String(row.selected_skills), []) }
        : {}),
      ...(row.selected_servers
        ? { selectedServers: parse<string[]>(String(row.selected_servers), []) }
        : {}),
      ...(row.selected_packs
        ? { selectedPacks: parse<string[]>(String(row.selected_packs), []) }
        : {}),
      ...(row.allowed_projects
        ? { allowedProjects: parse<string[]>(String(row.allowed_projects), []) }
        : {}),
      ...(row.approval_timeout_sec != null && Number(row.approval_timeout_sec) > 0
        ? { approvalTimeoutSec: Number(row.approval_timeout_sec) }
        : {}),
      ...(row.bot_group ? { group: String(row.bot_group) } : {}),
      ...(row.skill_learning_mode
        ? { skillLearningMode: String(row.skill_learning_mode) as SkillLearningMode }
        : {}),
      ...(row.egress_ip ? { egressIp: String(row.egress_ip) } : {}),
    };
  }

  listBots(): Bot[] {
    return this.all<Row>("SELECT * FROM bot WHERE deleted_at IS NULL ORDER BY created_at").map(
      (row) => this.toBot(row),
    );
  }

  homeAvatars(reversePrefix: string): Record<string, string> {
    const rows = this.all<{ id: string; avatar: string }>(
      `SELECT s.value AS id, b.avatar FROM bot b
       JOIN settings s ON s.key = ? || b.bot_id
       WHERE b.deleted_at IS NULL AND b.avatar IS NOT NULL`,
      reversePrefix,
    );
    return Object.fromEntries(rows.map(({ id, avatar }) => [id, avatar]));
  }

  getBot(botId: string): Bot | undefined {
    const row = this.one<Row>("SELECT * FROM bot WHERE bot_id = ? AND deleted_at IS NULL", botId);
    return row ? this.toBot(row) : undefined;
  }

  /** The PAC record of a Bot the home instance created. It starts with the default tools. */
  createBot(name: string): Bot {
    const botId = `bot_${NodeCrypto.randomUUID()}`;
    const policy: BotToolPolicy = { revision: 1, source: "default", denied: [], packTools: [] };
    const at = now();
    this.tx(() => {
      this.run(
        `INSERT INTO bot (bot_id, name, role, permission_mode, persona_version, created_at, selected_tools, tool_policy)
         VALUES (?, ?, '', 'full-access', 1, ?, ?, ?)`,
        botId,
        name,
        at,
        JSON.stringify(DEFAULT_BOT_TOOLS),
        JSON.stringify(policy),
      );
      this.run(
        "INSERT INTO persona (bot_id, version, instructions, created_at) VALUES (?, 1, ?, ?)",
        botId,
        `# ${name}\n`,
        at,
      );
    });
    return this.getBot(botId)!;
  }

  updateProjectProfile(botId: string, name: string, avatar?: string, workspace?: string) {
    this.run(
      "UPDATE bot SET name = ?, avatar = COALESCE(?,avatar), default_project_path = COALESCE(?, default_project_path) WHERE bot_id = ? AND deleted_at IS NULL",
      name,
      avatar ?? null,
      workspace ?? null,
      botId,
    );
  }

  /** The look shown while the Bot has no built-in choice. Callers never pass it over a pick. */
  fillAvatar(botId: string, avatar: string) {
    this.run(
      "UPDATE bot SET avatar = ? WHERE bot_id = ? AND deleted_at IS NULL AND avatar IS NOT ?",
      avatar,
      botId,
      avatar,
    );
  }

  renameBot(botId: string, name: string) {
    this.run("UPDATE bot SET name = ? WHERE bot_id = ? AND deleted_at IS NULL", name, botId);
  }

  deleteBot(botId: string): boolean {
    return (
      Number(
        this.run(
          "UPDATE bot SET deleted_at = ? WHERE bot_id = ? AND deleted_at IS NULL",
          now(),
          botId,
        ).changes,
      ) > 0
    );
  }

  getSetting(key: string): string | undefined {
    return this.one<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value;
  }

  setSetting(key: string, value: string) {
    this.run(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  private toBotSession(row: Row): BotSessionRecord {
    return {
      sessionId: String(row.session_id),
      botId: String(row.bot_id),
      projectId: String(row.project_id),
      ...(typeof row.space_project_id === "string" && row.space_project_id
        ? { spaceProjectId: row.space_project_id }
        : {}),
      ...(typeof row.home_bot_id === "string" && row.home_bot_id
        ? { homeBotId: row.home_bot_id }
        : {}),
      ...(typeof row.home_thread_id === "string" && row.home_thread_id
        ? { homeThreadId: row.home_thread_id }
        : {}),
      title: String(row.title),
      engine: String(row.engine),
      model: String(row.model),
      notifyOnComplete: Number(row.notify_on_complete) !== 0,
      ...(typeof row.last_notified_run_id === "string" && row.last_notified_run_id
        ? { lastNotifiedRunId: row.last_notified_run_id }
        : {}),
      createdAt: String(row.created_at),
    };
  }

  recordBotSession(input: Omit<BotSessionRecord, "createdAt"> & { createdAt?: string }) {
    const createdAt = input.createdAt ?? now();
    this.run(
      `INSERT INTO bot_session (
        session_id, bot_id, project_id, space_project_id, home_bot_id, home_thread_id,
        title, engine, model, notify_on_complete, last_notified_run_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        title = excluded.title,
        engine = excluded.engine,
        model = excluded.model,
        notify_on_complete = excluded.notify_on_complete`,
      input.sessionId,
      input.botId,
      input.projectId,
      input.spaceProjectId ?? null,
      input.homeBotId ?? null,
      input.homeThreadId ?? null,
      input.title,
      input.engine,
      input.model,
      input.notifyOnComplete ? 1 : 0,
      input.lastNotifiedRunId ?? null,
      createdAt,
    );
    return this.getBotSession(input.sessionId)!;
  }

  getBotSession(sessionId: string): BotSessionRecord | undefined {
    const row = this.one<Row>("SELECT * FROM bot_session WHERE session_id = ?", sessionId);
    return row ? this.toBotSession(row) : undefined;
  }

  listBotSessions(filter: { botId?: string; projectId?: string; limit?: number } = {}) {
    const limit = Math.min(Math.max(filter.limit ?? 30, 1), 100);
    if (filter.botId && filter.projectId) {
      return this.all<Row>(
        "SELECT * FROM bot_session WHERE bot_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT ?",
        filter.botId,
        filter.projectId,
        limit,
      ).map((row) => this.toBotSession(row));
    }
    if (filter.botId) {
      return this.all<Row>(
        "SELECT * FROM bot_session WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?",
        filter.botId,
        limit,
      ).map((row) => this.toBotSession(row));
    }
    if (filter.projectId) {
      return this.all<Row>(
        "SELECT * FROM bot_session WHERE project_id = ? ORDER BY created_at DESC LIMIT ?",
        filter.projectId,
        limit,
      ).map((row) => this.toBotSession(row));
    }
    return this.all<Row>("SELECT * FROM bot_session ORDER BY created_at DESC LIMIT ?", limit).map(
      (row) => this.toBotSession(row),
    );
  }

  queueBotSessionDelivery({ sessionId, runId, status }: BotSessionDelivery) {
    this.run(
      "INSERT OR IGNORE INTO bot_session_delivery (session_id,run_id,status) VALUES (?,?,?)",
      sessionId,
      runId,
      status,
    );
  }

  pendingBotSessionDeliveries() {
    return this.all<BotSessionDelivery>(
      "SELECT session_id AS sessionId, run_id AS runId, status FROM bot_session_delivery ORDER BY rowid",
    );
  }

  finishBotSessionDelivery({ sessionId, runId }: BotSessionDelivery, delivered: boolean) {
    this.tx(() => {
      if (delivered) {
        this.run(
          "UPDATE bot_session SET last_notified_run_id = ? WHERE session_id = ?",
          runId,
          sessionId,
        );
      }
      this.run(
        "DELETE FROM bot_session_delivery WHERE session_id = ? AND run_id = ?",
        sessionId,
        runId,
      );
    });
  }

  updateBotSessionTitle(sessionId: string, title: string) {
    this.run("UPDATE bot_session SET title = ? WHERE session_id = ?", title, sessionId);
  }

  // Readers of what PAC's own Bot backend left behind. Nothing writes these tables any more.

  /** The instructions a Bot last ran with: its SOUL.md when it still exists, else the saved copy. */
  legacyInstructions(bot: Bot, homeDir: string): string {
    const folder = this.getSetting(`documents:${bot.botId}`);
    if (folder) {
      try {
        const fd = NodeFS.openSync(
          NodePath.join(homeDir, folder, "SOUL.md"),
          NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
        );
        try {
          const stat = NodeFS.fstatSync(fd);
          if (stat.isFile() && stat.size <= 64 * 1024) return NodeFS.readFileSync(fd, "utf8");
        } finally {
          NodeFS.closeSync(fd);
        }
      } catch {
        // The folder was moved or removed. The saved copy below is the last one PAC wrote.
      }
    }
    return (
      this.one<{ instructions: string }>(
        "SELECT instructions FROM persona WHERE bot_id = ? ORDER BY version DESC LIMIT 1",
        bot.botId,
      )?.instructions ?? ""
    );
  }

  legacyChannels(): Channel[] {
    return this.all<Row>(`${SELECT_CHANNEL} WHERE deleted_at IS NULL ORDER BY created_at`).map(
      (row) => {
        const projectPath =
          typeof row.project_path === "string" && row.project_path.trim()
            ? row.project_path.trim()
            : undefined;
        return {
          channelId: String(row.channel_id),
          kind: String(row.kind) as Channel["kind"],
          title: String(row.title),
          botIds: parse<string[]>(String(row.member_ids), []),
          ...(projectPath ? { projectPath } : {}),
          createdAt: String(row.created_at),
        };
      },
    );
  }

  /** One page of a channel's messages, oldest first, after the given message. */
  legacyMessages(channelId: string, after?: string, limit = 200): ChannelMessage[] {
    const afterSeq = after
      ? (this.one<{ seq: number }>("SELECT seq FROM message WHERE message_id = ?", after)?.seq ?? 0)
      : 0;
    return this.all<Row>(
      "SELECT * FROM message WHERE channel_id = ? AND withdrawn = 0 AND seq > ? ORDER BY seq LIMIT ?",
      channelId,
      afterSeq,
      Math.min(Math.max(limit, 1), 1000),
    ).map((row) => {
      const card = parse<ChannelMessage["card"]>(row.card as string | null, undefined);
      return {
        messageId: String(row.message_id),
        channelId: String(row.channel_id),
        sender: {
          kind: String(row.sender_kind) as ChannelMessage["sender"]["kind"],
          id: String(row.sender_id),
          label: String(row.sender_label),
        },
        body: String(row.body),
        ...(card ? { card } : {}),
        createdAt: String(row.created_at),
      };
    });
  }
}
