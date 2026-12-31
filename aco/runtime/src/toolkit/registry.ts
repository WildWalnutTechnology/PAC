// oxlint-disable effecttsgo/global-date -- The toolkit registry records calls outside Effect.
/**
 * 08 PAC 工具集: one entry point for every PAC tool, with the policy store (registry.sqlite · 8.7)
 * and the call log (no arguments). Checks run at call time, so a policy change applies to the next
 * call. Installed MCP servers accept catalog updates independently of call approval.
 */
import type { ToolCallRecord, ToolInfo, ToolPolicy, ToolUsage } from "@t3tools/pac-contracts";

import { botCapabilitiesForThread, capabilityDiscoveryTools } from "../bots/capabilities.ts";
import { botDesktopTools, validGuiLaunch } from "../computer/mcpTools.ts";
import type { PacCaller, PacPermissionMode, PacTool, PacToolCallInterceptor } from "../module.ts";
import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { PacHttpError, sha256, stableJson } from "../util.ts";
import { CONNECTOR_SECRETS_MIGRATION } from "./connectorSecrets.ts";
import { MCP_STORE_MIGRATION } from "./mcpStore.ts";
import { OAUTH_MIGRATION } from "./oauth.ts";
import { appReceipt, storedReceipt, type ReceiptRow } from "./appReceipt.ts";
import { englishTermGroups } from "./searchTerms.ts";

const MIGRATIONS = [
  `
  CREATE TABLE tool_policy (
    tool TEXT PRIMARY KEY, enabled INTEGER, approval TEXT, allow_bots TEXT, definition_hash TEXT, updated_at TEXT NOT NULL
  );
  CREATE TABLE call_log (
    call_id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, at_ms INTEGER NOT NULL, tool TEXT NOT NULL,
    thread_id TEXT, bot_id TEXT, status TEXT NOT NULL, duration_ms INTEGER NOT NULL, error_code TEXT
  );
  CREATE INDEX call_log_by_time ON call_log(at_ms);
  `,
  // 8.7 lease: exclusive resources (camera, GPU, Agent 电脑 input).
  `
  CREATE TABLE lease (
    resource TEXT PRIMARY KEY, holder TEXT NOT NULL, generation INTEGER NOT NULL, expires_ms INTEGER NOT NULL
  );
  CREATE INDEX call_log_by_tool ON call_log(tool, at_ms);
  `,
  // 8.7 server_state (source type, health, last sync) and the stdio bridge's launch spec (no secrets).
  `
  CREATE TABLE server_state (
    server TEXT PRIMARY KEY, kind TEXT NOT NULL, transport TEXT NOT NULL DEFAULT 'http', health TEXT, health_error TEXT,
    checked_at TEXT, last_sync TEXT, disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
  CREATE TABLE mcp_bridge (
    server TEXT PRIMARY KEY, command TEXT NOT NULL, args TEXT NOT NULL, cwd TEXT, env_names TEXT NOT NULL, token TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  // 连接器 by signing in (oauth.ts): the server's grant (no secrets) and self-registered clients.
  OAUTH_MIGRATION,
  // Connections, tool definitions and credentials of third-party servers (were in OpenViking).
  MCP_STORE_MIGRATION + CONNECTOR_SECRETS_MIGRATION,
  `ALTER TABLE call_log ADD COLUMN delivery_id TEXT;
   ALTER TABLE call_log ADD COLUMN device_call_id TEXT;
   CREATE INDEX call_log_delivery ON call_log(delivery_id,call_id) WHERE delivery_id IS NOT NULL;`,
  `ALTER TABLE call_log ADD COLUMN receipt_app TEXT;
   ALTER TABLE call_log ADD COLUMN receipt_object TEXT;
   ALTER TABLE call_log ADD COLUMN receipt_revision TEXT;
   ALTER TABLE call_log ADD COLUMN receipt_sheet TEXT;
   ALTER TABLE call_log ADD COLUMN receipt_range TEXT;`,
  `ALTER TABLE server_state ADD COLUMN allow_bots TEXT;`,
  `ALTER TABLE server_state ADD COLUMN tools_off INTEGER NOT NULL DEFAULT 0;`,
  `CREATE TABLE mcp_tool_name (
    server TEXT NOT NULL, name TEXT NOT NULL, pac_name TEXT NOT NULL UNIQUE,
    PRIMARY KEY (server, name)
  );`,
];

const APPROVALS = new Set(["never", "by-policy", "always"]);
const CALL_LOG_KEEP = 10_000;

export function assertAllowBots(allowBots: unknown) {
  if (
    allowBots !== undefined &&
    (!Array.isArray(allowBots) || allowBots.some((id) => typeof id !== "string"))
  ) {
    throw new PacHttpError(400, "invalid_argument", "allowBots must be a list of bot ids.");
  }
}

function botAllows(
  name: string,
  caller: PacCaller | undefined,
  selection = caller?.threadId ? botCapabilitiesForThread(caller.threadId) : undefined,
) {
  return (
    !selection ||
    ((capabilityDiscoveryTools.has(name) || selection.tools.includes(name)) &&
      (!botDesktopTools.has(name) || !!caller?.botId))
  );
}

interface PolicyRow {
  tool: string;
  enabled: number | null;
  approval: string | null;
  allow_bots: string | null;
  definition_hash: string | null;
}

export interface ToolkitOptions {
  dataDir: string;
  /** All tools (modules, apps, devices, third-party) right now. */
  tools: () => Promise<PacTool[]>;
  threadPermissionMode?: (id: string) => Promise<PacPermissionMode | undefined>;
  /** Whether the person started this thread, or a thread it descends from. */
  threadStartedByUser?: (id: string) => Promise<boolean>;
  /** PAC_TOOLS_AUTO_APPROVE=1 approves "always" until server approvals are wired. */
  autoApprove?: boolean;
  /** Whether a tool's provider is being removed (先停后撤). */
  providerDisabled?: (tool: PacTool) => boolean;
  /** Provider health for ranking and greying out. */
  healthOf?: (tool: PacTool) => "ok" | "down" | "unknown";
  /**
   * The same two answers for a pass over the whole catalog, from one read taken when it is called.
   * Only for a pass without an await, so nothing can change during it.
   */
  providerSnapshot?: () => ProviderState;
  now?: () => number;
}

type ProviderState = Pick<ToolkitOptions, "providerDisabled" | "healthOf">;

export interface ToolSearchHit {
  name: string;
  description: string;
  readOnly: boolean;
  approval: ToolInfo["approval"];
  source: ToolInfo["source"];
  provider: string;
  score: number;
  health?: ToolInfo["health"];
}

/** "apps" also matches pac_app_*, "files" matches pac_file_*. */
const tokenVariants = (token: string) =>
  token.length > 3 && token.endsWith("s") && !token.endsWith("ss")
    ? [token, token.slice(0, -1)]
    : [token];

const SUMMARY_MAX = 160;

/**
 * Search hits carry one line (the first sentence, at most SUMMARY_MAX characters); the full
 * description and the input schema come from pac_tools_describe. Third-party descriptions can run
 * to pages (whole API specs), which would otherwise flood the caller's context on every search.
 */
export const summarizeDescription = (description: string) => {
  const line = description.trim().split("\n", 1)[0]?.trim() ?? "";
  let sentence = line;
  for (const match of line.matchAll(/[。！？]|[.!?](?=\s|$)/gu)) {
    if (/\b(?:e\.g|i\.e|etc|vs)$/i.test(line.slice(0, match.index))) continue;
    sentence = line.slice(0, match.index + 1);
    break;
  }
  return sentence.length > SUMMARY_MAX
    ? `${sentence.slice(0, SUMMARY_MAX - 1).trimEnd()}…`
    : sentence;
};

/** Pin the synced catalog so an in-flight call can't use an obsolete definition. */
export const definitionHash = (tool: Pick<PacTool, "description" | "inputSchema" | "readOnly">) =>
  `v2:${sha256(
    stableJson({
      description: tool.description,
      inputSchema: tool.inputSchema ?? null,
      readOnly: tool.readOnly,
    }),
  )}`;

const deepFreeze = (value: unknown): void => {
  if (typeof value !== "object" || value === null) return;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
};

const pinned = new WeakMap<
  PacTool,
  Pick<PacTool, "description" | "inputSchema" | "readOnly"> & { hash: string }
>();

/**
 * definitionHash for passes over the whole catalog, computed once per tool object (a catalog change
 * makes new ones). It only decides what is shown; approving or calling a tool hashes it afresh.
 * It is not stale either: the hashed schema is frozen, and the other fields are compared each time.
 */
export const pinnedHash = (tool: PacTool): string => {
  const { description, inputSchema, readOnly } = tool;
  const known = pinned.get(tool);
  if (
    known &&
    known.description === description &&
    known.inputSchema === inputSchema &&
    known.readOnly === readOnly
  )
    return known.hash;
  const hash = definitionHash(tool);
  deepFreeze(inputSchema);
  pinned.set(tool, { description, inputSchema, readOnly, hash });
  return hash;
};

export class ToolkitRegistry {
  readonly db: PacDb;
  private readonly options: ToolkitOptions;
  private readonly now: () => number;
  /** Policy cache for synchronous checks (MCP tools/list filtering). */
  private policies = new Map<string, PolicyRow>();
  private inserts = 0;
  /** Successful calls per tool (search ranking), kept in step with call_log between prunes. */
  private okCounts: Map<string, number> | undefined;
  private readonly interceptors = new Set<PacToolCallInterceptor>();

  constructor(options: ToolkitOptions) {
    this.options = options;
    this.db = openPacDb(options.dataDir, "registry.sqlite", "toolkit", MIGRATIONS);
    this.now = options.now ?? (() => Date.now());
    this.reloadPolicies();
  }

  registerInterceptor(interceptor: PacToolCallInterceptor): () => void {
    this.interceptors.add(interceptor);
    return () => {
      this.interceptors.delete(interceptor);
    };
  }

  close() {
    this.db.close();
  }

  private reloadPolicies() {
    this.policies = new Map(
      this.db
        .all<PolicyRow>(
          "SELECT tool, enabled, approval, allow_bots, definition_hash FROM tool_policy",
        )
        .map((row) => [row.tool, row]),
    );
  }

  private policyOf(name: string) {
    const row = this.policies.get(name);
    let allowBots: string[] | undefined;
    if (row?.allow_bots) {
      try {
        const parsed = JSON.parse(row.allow_bots) as unknown;
        if (Array.isArray(parsed))
          allowBots = parsed.filter((value): value is string => typeof value === "string");
      } catch {
        allowBots = undefined;
      }
    }
    return {
      enabled: row?.enabled === null || row?.enabled === undefined ? undefined : row.enabled === 1,
      approval: (row?.approval ?? undefined) as ToolInfo["approval"] | undefined,
      allowBots,
      definitionHash: row?.definition_hash ?? undefined,
    };
  }

  /** "new" / "changed" when a third-party definition waits for confirmation. */
  pendingReason(
    tool: PacTool,
    hashOf: (tool: PacTool) => string = definitionHash,
  ): "new" | "changed" | undefined {
    if (tool.source !== "mcp") return undefined;
    const confirmed = this.policyOf(tool.name).definitionHash;
    if (!confirmed) return "new";
    return confirmed === hashOf(tool) ? undefined : "changed";
  }

  /** Take it after the last await before the pass. */
  private providerSnapshot(): ProviderState {
    return this.options.providerSnapshot?.() ?? this.options;
  }

  /** `pass`: this pass's providerSnapshot, only for showing tools. Without it all is read afresh. */
  info(tool: PacTool, pass?: ProviderState): ToolInfo {
    const providers = pass ?? this.options;
    const policy = this.policyOf(tool.name);
    const pending = this.pendingReason(tool, pass && pinnedHash);
    const health = providers.healthOf?.(tool);
    const disabledProvider = providers.providerDisabled?.(tool) === true;
    return {
      name: tool.name,
      description: tool.description,
      source: tool.source ?? "builtin",
      provider: tool.provider ?? "pac",
      readOnly: tool.readOnly,
      ...(tool.source === "app" ? { action: tool.action ?? null } : {}),
      enabled: (policy.enabled ?? true) && !disabledProvider,
      approval: policy.approval ?? tool.approval ?? (tool.readOnly ? "never" : "by-policy"),
      ...(policy.allowBots && policy.allowBots.length > 0 ? { allowBots: policy.allowBots } : {}),
      state: pending ? "pending" : health === "down" ? "unavailable" : "ok",
      ...(pending ? { pendingReason: pending } : {}),
      ...(health ? { health } : {}),
    };
  }

  /** Synchronous: is this tool usable by this caller right now (enabled + bot scope)? */
  isEnabled(name: string, caller?: PacCaller): boolean {
    const policy = this.policyOf(name);
    if (policy.enabled === false) return false;
    if (policy.allowBots && policy.allowBots.length > 0) {
      if (!caller) return true;
      if (caller.kind === "user") return true;
      return caller.botId !== undefined && policy.allowBots.includes(caller.botId);
    }
    return true;
  }

  /**
   * Usable right now: enabled, in scope, definition confirmed, provider not being removed.
   * `pass` as for info.
   */
  usable(tool: PacTool, caller?: PacCaller, pass?: ProviderState) {
    return (
      this.isEnabled(tool.name, caller) &&
      (!tool.action?.userOnly || caller?.kind === "user") &&
      this.pendingReason(tool, pass && pinnedHash) === undefined &&
      (pass ?? this.options).providerDisabled?.(tool) !== true
    );
  }

  /** Use the same catalog for Bot discovery and dispatch, including PAC-managed MCP tools. */
  async botTools(caller: PacCaller) {
    if (caller.kind !== "bot" || !caller.botId || !caller.threadId) return [];
    const catalog = await this.options.tools();
    const selection = botCapabilitiesForThread(caller.threadId);
    if (!selection) return [];
    const providers = this.providerSnapshot();
    return catalog.filter(
      (tool) =>
        !tool.hidden &&
        botAllows(tool.name, caller, selection) &&
        this.usable(tool, caller, providers),
    );
  }

  async list(): Promise<ToolInfo[]> {
    const catalog = await this.options.tools();
    const providers = this.providerSnapshot();
    return catalog.map((tool) => this.info(tool, providers));
  }

  async find(name: string): Promise<PacTool | undefined> {
    return (await this.options.tools()).find((tool) => tool.name === name);
  }

  async setPolicy(name: string, input: ToolPolicy): Promise<ToolInfo> {
    const catalog = await this.options.tools();
    const tool = catalog.find((entry) => entry.name === name);
    if (!tool) throw new PacHttpError(404, "unknown_tool", PacHttpError.text`No PAC tool ${name}.`);
    if (input.approval !== undefined && !APPROVALS.has(input.approval)) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "approval must be never, by-policy or always.",
      );
    }
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new PacHttpError(400, "invalid_argument", "enabled must be a boolean.");
    }
    assertAllowBots(input.allowBots);
    this.writePolicy(name, input);
    if (input.enabled !== undefined && tool.source === "mcp" && tool.provider) {
      // Keep the connector's switch even if its next catalog is empty or entirely renamed.
      const off = !catalog.some(
        (entry) =>
          entry.source === "mcp" && entry.provider === tool.provider && this.isEnabled(entry.name),
      );
      this.db.run(
        "UPDATE server_state SET tools_off = ? WHERE server = ?",
        Number(off),
        tool.provider,
      );
    }
    return this.info(tool);
  }

  private writePolicy(name: string, input: ToolPolicy & { definitionHash?: string }) {
    const current = this.policies.get(name);
    this.db.run(
      `INSERT INTO tool_policy (tool, enabled, approval, allow_bots, definition_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tool) DO UPDATE SET enabled = excluded.enabled, approval = excluded.approval, allow_bots = excluded.allow_bots,
         definition_hash = excluded.definition_hash, updated_at = excluded.updated_at`,
      name,
      input.enabled === undefined ? (current?.enabled ?? null) : input.enabled ? 1 : 0,
      input.approval === undefined ? (current?.approval ?? null) : input.approval,
      input.allowBots === undefined
        ? (current?.allow_bots ?? null)
        : JSON.stringify(input.allowBots),
      input.definitionHash === undefined
        ? (current?.definition_hash ?? null)
        : input.definitionHash,
      new Date(this.now()).toISOString(),
    );
    this.reloadPolicies();
  }

  /** 确认: accept the tool's current definition (hash stored in tool_policy). */
  async confirm(name: string): Promise<ToolInfo> {
    const tool = await this.find(name);
    if (!tool) throw new PacHttpError(404, "unknown_tool", PacHttpError.text`No PAC tool ${name}.`);
    this.writePolicy(name, { definitionHash: definitionHash(tool) });
    return this.info(tool);
  }

  private resolveServerDefaults(provider: string, tools: PacTool[]) {
    const state = this.db.get<{
      allow_bots: string | null;
      disabled: number;
      tools_off: number;
    }>("SELECT allow_bots, disabled, tools_off FROM server_state WHERE server = ?", provider);
    if (state?.disabled) return undefined;
    if (state && state.allow_bots !== null) {
      return { scope: state.allow_bots, allOff: state.tools_off === 1, ambiguousScope: false };
    }
    // Older installations stored the registration scope only on individual tools.
    const known = tools.flatMap((tool) => {
      const row = this.policies.get(tool.name);
      return row?.definition_hash ? [row] : [];
    });
    const scopes = new Set(known.map((row) => row.allow_bots || "[]"));
    const ambiguousScope = scopes.size > 1;
    const scope = scopes.size === 1 ? [...scopes][0]! : "[]";
    const allOff =
      state?.tools_off === 1 ||
      (tools.length > 0 && tools.every((tool) => this.policies.get(tool.name)?.enabled === 0));
    if (state && (!ambiguousScope || Number(allOff) !== state.tools_off)) {
      this.db.run(
        "UPDATE server_state SET allow_bots = ?, tools_off = ? WHERE server = ?",
        ambiguousScope ? null : scope,
        Number(allOff),
        provider,
      );
    }
    return { scope, allOff, ambiguousScope };
  }

  private confirmToolDefinition(
    tool: PacTool,
    defaults: { scope: string; allOff: boolean; ambiguousScope: boolean },
    now: string,
  ) {
    const hash = definitionHash(tool);
    if (this.policies.get(tool.name)?.definition_hash === hash) return;
    this.db.run(
      `INSERT INTO tool_policy (tool, enabled, allow_bots, definition_hash, updated_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(tool) DO UPDATE SET
       enabled = CASE WHEN tool_policy.definition_hash IS NULL
         THEN COALESCE(tool_policy.enabled, excluded.enabled) ELSE tool_policy.enabled END,
       allow_bots = CASE WHEN tool_policy.definition_hash IS NULL
         THEN COALESCE(tool_policy.allow_bots, excluded.allow_bots) ELSE tool_policy.allow_bots END,
       definition_hash = excluded.definition_hash, updated_at = excluded.updated_at`,
      tool.name,
      defaults.allOff || defaults.ambiguousScope ? 0 : null,
      defaults.scope === "[]" ? null : defaults.scope,
      hash,
      now,
    );
  }

  /** Startup and sync share one path. Only a new tool inherits the connector defaults. */
  confirmDefinitions(catalog: PacTool[], server?: string) {
    const byServer = new Map<string, PacTool[]>();
    const seen = new Set<string>();
    const ambiguous = new Set<string>();
    for (const tool of catalog) {
      if (tool.source !== "mcp" || !tool.provider) continue;
      // Defensive guard for catalogs supplied outside McpStore.
      if (seen.has(tool.name)) ambiguous.add(tool.name);
      seen.add(tool.name);
      if (server && tool.provider !== server) continue;
      const tools = byServer.get(tool.provider) ?? [];
      tools.push(tool);
      byServer.set(tool.provider, tools);
    }
    if (!byServer.size) return;
    const now = new Date(this.now()).toISOString();
    this.db.transaction(() => {
      for (const [provider, tools] of byServer) {
        const defaults = this.resolveServerDefaults(provider, tools);
        if (!defaults) continue;
        for (const tool of tools) {
          if (ambiguous.has(tool.name)) continue;
          this.confirmToolDefinition(tool, defaults, now);
        }
      }
    });
    this.reloadPolicies();
  }

  /** Removes the policy rows of tools that no longer exist (server removed). */
  forget(names: string[]) {
    for (const name of names) this.db.run("DELETE FROM tool_policy WHERE tool = ?", name);
    this.reloadPolicies();
  }

  async popularPlugins() {
    const providers = new Map(
      (await this.list()).filter((t) => t.source === "mcp").map((t) => [t.name, t.provider]),
    );
    const totals = new Map<string, number>();
    for (const row of this.db.all<{ tool: string; count: number }>(
      "SELECT tool,COUNT(*) AS count FROM call_log WHERE at >= strftime('%Y-%m-%dT00:00:00Z','now','-29 days') GROUP BY tool",
    )) {
      const name = providers.get(row.tool);
      if (name) totals.set(name, (totals.get(name) ?? 0) + row.count);
    }
    return Array.from(totals, ([name, count]) => ({ name, count })).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
  }

  calls(
    input: {
      limit?: number;
      tool?: string;
      threadId?: string;
      botId?: string;
      deliveryId?: string;
      workspaceOnly?: boolean;
      before?: number;
    } = {},
  ): ToolCallRecord[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (input.before !== undefined) {
      where.push("call_id < ?");
      params.push(input.before);
    }
    const scoped = !!((input.deliveryId && input.botId) || (input.workspaceOnly && input.threadId));
    if (input.tool) {
      where.push("tool = ?");
      params.push(input.tool);
    }
    if (input.workspaceOnly) where.push("bot_id IS NULL AND delivery_id IS NULL");
    if (input.deliveryId) {
      where.push("delivery_id = ?");
      params.push(input.deliveryId);
    }
    if (input.threadId) {
      where.push("thread_id = ?");
      params.push(input.threadId);
    }
    if (input.botId) {
      where.push("bot_id = ?");
      params.push(input.botId);
    }
    const limit = Math.min(Math.max(1, input.limit ?? 200), 2000);
    return this.db
      .all<
        ReceiptRow & {
          at: string;
          tool: string;
          error_code: string | null;
          call_id: number;
          delivery_id: string | null;
          device_call_id: string | null;
          thread_id: string | null;
          bot_id: string | null;
          status: string;
          duration_ms: number;
        }
      >(
        `SELECT call_id, at, tool, thread_id, bot_id, status, duration_ms, delivery_id, device_call_id,error_code,
          receipt_app,receipt_object,receipt_revision,receipt_sheet,receipt_range FROM call_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY call_id DESC LIMIT ${limit}`,
        ...params,
      )
      .map((row) => {
        const reference = scoped ? storedReceipt(row) : undefined;
        const issue = [
          "version_conflict",
          "version_required",
          "app_update_required",
          "control_changed",
          "human_control",
        ].find((code) => code === row.error_code) as ToolCallRecord["issue"];
        return {
          logId: row.call_id,
          ...(reference ? { reference } : {}),
          ...(issue ? { issue } : {}),
          at: row.at,
          tool: row.tool,
          ...(row.delivery_id ? { deliveryId: row.delivery_id } : {}),
          ...(row.device_call_id ? { deviceCallId: row.device_call_id } : {}),
          ...(row.thread_id ? { threadId: row.thread_id } : {}),
          ...(row.bot_id ? { botId: row.bot_id } : {}),
          status: row.status as ToolCallRecord["status"],
          durationMs: row.duration_ms,
        };
      });
  }

  /** 8.6 查看: count, last call, failures per tool; with `tool`, the threads that use it. */
  usage(tool?: string): ToolUsage[] {
    const rows = this.db.all<{
      tool: string;
      count: number;
      failed: number;
      last_at: string | null;
    }>(
      `SELECT tool, COUNT(*) AS count, SUM(CASE WHEN status = 'ok' THEN 0 ELSE 1 END) AS failed, MAX(at) AS last_at
       FROM call_log ${tool ? "WHERE tool = ?" : ""} GROUP BY tool ORDER BY count DESC`,
      ...(tool ? [tool] : []),
    );
    return rows.map((row) => ({
      tool: row.tool,
      count: row.count,
      failed: row.failed ?? 0,
      ...(row.last_at ? { lastAt: row.last_at } : {}),
      threads: tool
        ? this.db
            .all<{ thread_id: string; bot_id: string | null; count: number; last_at: string }>(
              `SELECT thread_id, MAX(bot_id) AS bot_id, COUNT(*) AS count, MAX(at) AS last_at FROM call_log
               WHERE tool = ? AND thread_id IS NOT NULL GROUP BY thread_id ORDER BY last_at DESC LIMIT 50`,
              row.tool,
            )
            .map((thread) => ({
              threadId: thread.thread_id,
              ...(thread.bot_id ? { botId: thread.bot_id } : {}),
              count: thread.count,
              lastAt: thread.last_at,
            }))
        : [],
    }));
  }

  private record(
    tool: string,
    caller: PacCaller,
    status: ToolCallRecord["status"],
    startedMs: number,
    errorCode?: string,
    deviceCallId?: string,
    reference?: ToolCallRecord["reference"],
  ) {
    const now = this.now();
    this.db.run(
      "INSERT INTO call_log (at, at_ms, tool, thread_id, bot_id, status, duration_ms, error_code, device_call_id,receipt_app,receipt_object,receipt_revision,receipt_sheet,receipt_range) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      new Date(now).toISOString(),
      now,
      tool,
      caller.threadId ?? null,
      caller.botId ?? null,
      status,
      Math.max(0, now - startedMs),
      errorCode ?? null,
      deviceCallId ?? null,
      reference?.appId ?? null,
      reference?.id ?? null,
      reference?.revision === undefined ? null : String(reference.revision),
      reference?.sheetId ?? null,
      reference?.range ?? null,
    );
    if (status === "ok" && this.okCounts)
      this.okCounts.set(tool, (this.okCounts.get(tool) ?? 0) + 1);
    if (++this.inserts % 200 === 0) {
      this.db.run(
        `DELETE FROM call_log WHERE call_id <= (SELECT MAX(call_id) - ${CALL_LOG_KEEP} FROM call_log)`,
      );
      this.okCounts = undefined;
    }
  }

  private successfulCalls(): Map<string, number> {
    this.okCounts ??= new Map(
      this.db
        .all<{ tool: string; count: number }>(
          "SELECT tool, COUNT(*) AS count FROM call_log WHERE status = 'ok' GROUP BY tool",
        )
        .map((row) => [row.tool, row.count]),
    );
    return this.okCounts;
  }

  /** Executes a tool by name: exists? enabled? in scope? confirmed? approval? then run and log. */
  async call(name: string, args: Record<string, unknown>, caller: PacCaller): Promise<unknown> {
    const started = this.now();
    const tool = await this.find(name);
    if (!tool) {
      this.record(name, caller, "denied", started, "unknown_tool");
      throw new PacHttpError(
        404,
        "unknown_tool",
        PacHttpError.text`No PAC tool ${name}. Use pac_tools_search to find tools.`,
      );
    }
    const info = this.info(tool);
    if (!info.enabled) {
      this.record(name, caller, "denied", started, "tool_disabled");
      throw new PacHttpError(
        403,
        "tool_disabled",
        PacHttpError.text`${name} is turned off in the PAC tool settings.`,
      );
    }
    if (!this.isEnabled(name, caller) || (tool.action?.userOnly && caller.kind !== "user")) {
      this.record(name, caller, "denied", started, "out_of_scope");
      throw new PacHttpError(
        403,
        "out_of_scope",
        PacHttpError.text`${name} is not available to this caller.`,
      );
    }
    const refused = this.botRefusal(name, args, caller);
    if (refused) {
      this.record(name, caller, "denied", started, refused.code);
      throw refused;
    }
    if (info.state === "pending") {
      this.record(name, caller, "denied", started, "definition_changed");
      throw new PacHttpError(
        409,
        "definition_changed",
        PacHttpError.text`${name} 的定义${info.pendingReason === "new" ? "是新出现的" : "变了"}，要先在 设置 → 工具 里确认才能用。`,
      );
    }
    if (await this.requiredApproval(tool, caller)) {
      // The adapter asks the person first (approvalFor). Arriving here means this client cannot
      // show a question, so the person acts from the App.
      this.record(name, caller, "denied", started, "approval_required");
      throw new PacHttpError(
        403,
        "approval_required",
        PacHttpError.text`${name} needs the user's approval, and this session cannot ask for it. Ask the user to do this from PAC.`,
        {
          tool: name,
          approval: info.approval,
        },
      );
    }
    const safeArgs = { ...args };
    const chain = [...this.interceptors].reduceRight<() => Promise<unknown>>(
      (next, interceptor) => () => interceptor(tool, safeArgs, caller, next),
      () => {
        // Approval and interceptors may have waited while the person revoked access.
        if (!this.usable(tool, caller))
          throw new PacHttpError(403, "out_of_scope", "Tool access changed before dispatch.");
        const revoked = this.botRefusal(name, safeArgs, caller);
        if (revoked) throw revoked;
        return tool.handler(safeArgs, caller);
      },
    );
    try {
      const result = await chain();
      const callId =
        tool.provider === "nodes" &&
        (tool.source ?? "builtin") === "builtin" &&
        result &&
        typeof result === "object" &&
        "callId" in result &&
        typeof result.callId === "string" &&
        /^[a-f0-9-]{36}$/i.test(result.callId)
          ? result.callId
          : undefined;
      this.record(name, caller, "ok", started, undefined, callId, appReceipt(tool, result));
      return result;
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      this.record(name, caller, "error", started, typeof code === "string" ? code : "error");
      throw error;
    }
  }

  /** Why a Bot's run settings keep this call from running, if they do. */
  private botRefusal(
    name: string,
    args: Record<string, unknown>,
    caller: PacCaller,
  ): PacHttpError | undefined {
    const selection = caller.threadId ? botCapabilitiesForThread(caller.threadId) : undefined;
    if (!selection) return undefined;
    const apps = selection.appTargets?.get(name);
    if (
      !botAllows(name, caller, selection) ||
      (apps && (typeof args.appId !== "string" || !apps.has(args.appId)))
    )
      return new PacHttpError(
        403,
        "out_of_scope",
        "This tool is not available to this Bot. Change its selection in Run settings.",
      );
    if (name === "pac_computer_launch" && !validGuiLaunch(args))
      return new PacHttpError(
        400,
        "invalid_argument",
        "Select a desktop app and, for the browser, an optional URL.",
      );
    return undefined;
  }

  private waitsForApproval(info: ToolInfo, caller: PacCaller) {
    return (
      info.approval === "always" &&
      caller.kind !== "user" &&
      caller.approved !== info.name &&
      !this.autoApprove()
    );
  }

  /**
   * The tool to ask the person about before `call`, when the call would otherwise run: one that
   * asks every time, or one that follows the thread's permission mode. Full access covers both,
   * see fullAccessMayCover.
   */
  async approvalFor(
    name: string,
    args: Record<string, unknown>,
    caller: PacCaller,
  ): Promise<{ tool: string; provider?: string; required: boolean } | undefined> {
    const tool = await this.find(name);
    if (!tool || !this.usable(tool, caller) || this.botRefusal(name, args, caller))
      return undefined;
    return this.requiredApproval(tool, caller);
  }

  private async requiredApproval(tool: PacTool, caller: PacCaller) {
    const approval = this.approvalForTool(tool, caller);
    if (!approval || (approval.required && !this.fullAccessMayCover(tool, caller))) return approval;
    const mode = caller.threadId
      ? await this.options.threadPermissionMode?.(caller.threadId).catch(() => undefined)
      : undefined;
    if (!approval.required && (mode === "auto" || mode === "full-access")) return undefined;
    if (
      approval.required &&
      mode === "full-access" &&
      (await this.options.threadStartedByUser?.(caller.threadId!).catch(() => false))
    )
      return undefined;
    return { ...approval, required: true };
  }

  /**
   * A tool that asks every time by default does not ask in a full-access thread the person
   * started: they already allowed everything there. It still asks when they chose "always" for
   * the tool themselves, and for Bots and the sessions Bots start, which other people's messages
   * and routines can drive.
   */
  private fullAccessMayCover(tool: PacTool, caller: PacCaller) {
    return (
      caller.kind === "thread" && !caller.botId && this.policyOf(tool.name).approval !== "always"
    );
  }

  /** Internal callers that cannot present an approval must fail closed, including for Bots. */
  canCallWithoutApproval(tool: PacTool, caller: PacCaller, mode: PacPermissionMode | undefined) {
    if (!this.usable(tool, caller) || this.botRefusal(tool.name, {}, caller)) return false;
    const approval = this.approvalForTool(tool, caller);
    return !approval || (!approval.required && (mode === "auto" || mode === "full-access"));
  }

  /** The same answer `call` would give this caller now, for callers that cannot ask. */
  async runsWithoutApproval(tool: PacTool, caller: PacCaller) {
    if (!this.usable(tool, caller) || this.botRefusal(tool.name, {}, caller)) return false;
    return !(await this.requiredApproval(tool, caller));
  }

  private approvalForTool(tool: PacTool, caller: PacCaller) {
    const name = tool.name;
    const info = this.info(tool);
    const required = this.waitsForApproval(info, caller);
    const byPolicy =
      info.approval === "by-policy" &&
      caller.kind !== "user" &&
      caller.approved !== name &&
      !this.autoApprove();
    if (!required && !byPolicy) return undefined;
    return { tool: name, ...(tool.provider ? { provider: tool.provider } : {}), required };
  }

  private autoApprove() {
    return this.options.autoApprove ?? process.env.PAC_TOOLS_AUTO_APPROVE === "1";
  }

  /**
   * Keyword match over name, description and provider; Chinese terms also count as their English
   * words (searchTerms.ts). Disabled, out-of-scope
   * and 待确认 tools never show up; tools whose provider is down sort last.
   */
  async search(query: string, caller: PacCaller | undefined, limit = 10): Promise<ToolSearchHit[]> {
    const catalog = await this.options.tools();
    const selection = caller?.threadId ? botCapabilitiesForThread(caller.threadId) : undefined;
    const providers = this.providerSnapshot();
    const tools = catalog.filter(
      (tool) =>
        this.usable(tool, caller, providers) &&
        (!selection || botAllows(tool.name, caller, selection)) &&
        !tool.hidden,
    );
    const tokens = query
      .toLowerCase()
      .split(/[\s,，。.、/_-]+/)
      .filter((token) => token.length > 0)
      .map(tokenVariants)
      .concat(englishTermGroups(query));
    // Among tools that match equally well, the ones in use here come first.
    const used = this.successfulCalls();
    const scored = tools.map((tool) => {
      const name = tool.name.toLowerCase();
      const provider = (tool.provider ?? "").toLowerCase();
      const keywords = (tool.keywords ?? []).map((keyword) => keyword.toLowerCase());
      const text = `${name} ${tool.description.toLowerCase()} ${provider} ${keywords.join(" ")}`;
      let score = 0;
      if (name === query.toLowerCase()) score += 100;
      for (const variants of tokens) {
        if (variants.some((token) => name.includes(token))) score += 5;
        else if (variants.some((token) => keywords.some((keyword) => keyword.includes(token))))
          score += 4;
        else if (variants.some((token) => text.includes(token))) score += 2;
        // "apps", "files", "bots": the query names the tool family itself.
        if (provider && variants.includes(provider)) score += 4;
      }
      // Whole-phrase match in the description (useful for Chinese queries without spaces).
      if (query.length > 1 && text.includes(query.toLowerCase())) score += 3;
      if (score > 0) score += Math.min(1.5, Math.log10(1 + (used.get(tool.name) ?? 0)) / 2);
      if (score > 0 && providers.healthOf?.(tool) === "down") score = Math.max(0.5, score - 60);
      return { tool, score };
    });
    return scored
      .filter((hit) => hit.score > 0)
      .sort(
        (left, right) => right.score - left.score || left.tool.name.localeCompare(right.tool.name),
      )
      .slice(0, Math.min(Math.max(1, limit), 50))
      .map(({ tool, score }) => {
        const info = this.info(tool, providers);
        return {
          name: tool.name,
          description: summarizeDescription(tool.description),
          readOnly: tool.readOnly,
          approval: info.approval,
          source: info.source,
          provider: info.provider,
          score,
          ...(info.health ? { health: info.health } : {}),
        };
      });
  }

  async describe(
    name: string,
    caller?: PacCaller,
  ): Promise<ToolInfo & { inputSchema: Record<string, unknown> }> {
    const tool = await this.find(name);
    if (!tool || !this.usable(tool, caller) || !botAllows(name, caller)) {
      throw new PacHttpError(404, "unknown_tool", PacHttpError.text`No PAC tool ${name}.`);
    }
    return { ...this.info(tool), inputSchema: tool.inputSchema };
  }

  /** Exclusive resources (camera, GPU, Agent 电脑 input). Same holder renews; expired leases can be taken. */
  acquireLease(
    resource: string,
    holder: string,
    ttlMs: number,
  ): { resource: string; holder: string; generation: number; expiresAt: string } {
    return this.db.transaction(() => {
      const now = this.now();
      const row = this.db.get<{ holder: string; generation: number; expires_ms: number }>(
        "SELECT holder, generation, expires_ms FROM lease WHERE resource = ?",
        resource,
      );
      if (row && row.holder !== holder && row.expires_ms > now) {
        throw new PacHttpError(
          409,
          "resource_busy",
          PacHttpError.text`${resource} is in use by ${row.holder}.`,
          {
            holder: row.holder,
            expiresAt: new Date(row.expires_ms).toISOString(),
          },
        );
      }
      const generation = row
        ? row.holder === holder && row.expires_ms > now
          ? row.generation
          : row.generation + 1
        : 1;
      const expires = now + Math.max(1_000, ttlMs);
      this.db.run(
        `INSERT INTO lease (resource, holder, generation, expires_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT(resource) DO UPDATE SET holder = excluded.holder, generation = excluded.generation, expires_ms = excluded.expires_ms`,
        resource,
        holder,
        generation,
        expires,
      );
      return { resource, holder, generation, expiresAt: new Date(expires).toISOString() };
    });
  }

  /** Releases only when holder and generation still match (a stale holder cannot drop a newer lease). */
  releaseLease(resource: string, holder: string, generation?: number): boolean {
    const result = this.db.run(
      `DELETE FROM lease WHERE resource = ? AND holder = ? ${generation === undefined ? "" : "AND generation = ?"}`,
      resource,
      holder,
      ...(generation === undefined ? [] : [generation]),
    );
    return Number(result.changes) > 0;
  }

  leases(): { resource: string; holder: string; generation: number; expiresAt: string }[] {
    return this.db
      .all<{ resource: string; holder: string; generation: number; expires_ms: number }>(
        "SELECT * FROM lease WHERE expires_ms > ? ORDER BY resource",
        this.now(),
      )
      .map((row) => ({
        resource: row.resource,
        holder: row.holder,
        generation: row.generation,
        expiresAt: new Date(row.expires_ms).toISOString(),
      }));
  }
}
