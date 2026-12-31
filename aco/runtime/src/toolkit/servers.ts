// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- The server registry and session timers run outside Effect.
/**
 * 08 · 第三方 MCP 服务. Connections (URL + header names) and tool definitions live in the toolkit
 * database (McpStore); header values, command-line environments and OAuth tokens in ConnectorSecrets.
 * HTTP, OAuth and stdio servers are all called directly from the runtime without loopback hops,
 * reusing HTTP MCP sessions while idle for less than 10 minutes.
 */
import type {
  McpServerAdd,
  McpServerDetail,
  McpServerInfo,
  McpServerPreview,
  McpSyncResult,
  McpToolPreview,
  ServerHealth,
} from "@t3tools/pac-contracts";
import { MCP_SERVER_NAME } from "@t3tools/pac-contracts";
import { isPublicFaviconHost } from "@t3tools/shared/hostClassification";

import type { PacLogger, PacTool } from "../module.ts";
import type { PacDb } from "../store/sqlite.ts";
import { PacHttpError, stableJson } from "../util.ts";
import type { CredentialStore } from "./connectorSecrets.ts";
import {
  McpClientError,
  McpHttpClient,
  type McpCallResult,
  type McpTool,
} from "./mcpHttpClient.ts";
import type { McpStore } from "./mcpStore.ts";
import type { McpOAuth } from "./oauth.ts";
import { assertAllowBots } from "./registry.ts";
import { type BridgeSpec, StdioBridges } from "./stdioBridge.ts";

export const PRIVACY_CATEGORY = "credential";
/** Environment of a command-line server. */
export const privacyKey = (server: string) => `mcp-${server}`;

/** read-only only when the server says so and does not also flag it destructive (8.5 每个工具的标记). */
export const toolReadOnly = (tool: Pick<McpTool, "annotations">) =>
  tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true;

/** Server names PAC keeps for itself ("pac" was the legacy catalog name). */
const RESERVED_NAMES = new Set(["pac"]);

/** A tool call that runs longer than this is given up (side effects: outcome unknown). */
const CALL_TIMEOUT_MS = 120_000;
/** Keep an HTTP MCP session open across calls while idle for less than 10 minutes. */
const SESSION_IDLE_MS = 10 * 60_000;

interface ServerStateRow {
  server: string;
  kind: string;
  transport: string;
  health: string | null;
  health_error: string | null;
  checked_at: string | null;
  last_sync: string | null;
  disabled: number;
  created_at: string;
}

interface BridgeRow {
  server: string;
  command: string;
  args: string;
  cwd: string | null;
  env_names: string;
  token: string;
}

/** What the registry needs from an MCP client (McpHttpClient; tests may pass their own). */
export interface McpClientLike {
  listTools(): Promise<unknown[]>;
  callTool?(name: string, args: Record<string, unknown>): Promise<McpCallResult>;
  close(): Promise<void>;
  initialize?(): Promise<void>;
  serverInfo?: { name?: string; version?: string } | undefined;
  protocolVersion?: string | undefined;
}

interface CachedSession {
  signature: string;
  client: McpClientLike;
  timer?: NodeJS.Timeout | undefined;
}

export interface McpServerRegistryOptions {
  db: PacDb;
  store: McpStore;
  credentials: CredentialStore;
  bridges: StdioBridges;
  log: PacLogger;
  fetch?: typeof fetch;
  now?: () => number;
  /** Seam for tests: the MCP client for a URL and headers. */
  previewClient?: (url: string, headers: Record<string, string>) => McpClientLike;
  confirmDefinitions: (catalog: PacTool[], server: string) => void;
  /** Servers connected by signing in (token added directly by McpOAuth). */
  oauth?: () => McpOAuth | undefined;
}

export class McpServerRegistry {
  private readonly options: McpServerRegistryOptions;
  private readonly sessions = new Map<string, CachedSession>();
  private readonly syncAttempts = new Map<string, number>();
  private readonly probedAt = new Map<string, number>();
  /** Every call looks a tool up in this list; it is rebuilt only after the store changed. */
  private listed: { revision: number; tools: PacTool[] } | undefined;

  constructor(options: McpServerRegistryOptions) {
    this.options = options;
  }

  private get db() {
    return this.options.db;
  }

  private get store() {
    return this.options.store;
  }

  bridges(): StdioBridges {
    return this.options.bridges;
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  private iso() {
    return new Date(this.now()).toISOString();
  }

  private isBridge(server: string): boolean {
    return Boolean(this.db.get("SELECT 1 FROM mcp_bridge WHERE server = ?", server));
  }

  private httpClient(
    url: string,
    headers: Record<string, string>,
    timeoutMs = 60_000,
    fetchImpl?: typeof fetch,
  ): McpClientLike {
    if (this.options.previewClient && !fetchImpl) return this.options.previewClient(url, headers);
    return new McpHttpClient(url, headers, fetchImpl ?? this.options.fetch ?? fetch, timeoutMs);
  }

  /**
   * Drops the cached session. With `client`, only when that very client is still the cached one:
   * a failure of a call that ran on a since-replaced session must not close its replacement.
   */
  private dropSession(server: string, client?: McpClientLike): Promise<void> {
    const entry = this.sessions.get(server);
    if (!entry) return Promise.resolve();
    if (client !== undefined && entry.client !== client) return Promise.resolve();
    this.sessions.delete(server);
    if (entry.timer) clearTimeout(entry.timer);
    return entry.client.close().catch(() => undefined);
  }

  async close(): Promise<void> {
    const closing = [...this.sessions.keys()].map((server) => this.dropSession(server));
    this.options.bridges.stopAll();
    await Promise.all(closing);
  }

  private scheduleSessionExpiry(server: string, entry: CachedSession) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (this.sessions.get(server) === entry) {
        this.sessions.delete(server);
        void entry.client.close().catch(() => undefined);
      }
    }, SESSION_IDLE_MS);
    entry.timer.unref();
  }

  private resolveTransport(
    server: string,
  ):
    | { kind: "stdio" }
    | { kind: "oauth"; url: string; fetchImpl: typeof fetch; signature: string }
    | { kind: "http"; url: string; headers: Record<string, string>; signature: string }
    | undefined {
    if (this.isBridge(server)) return { kind: "stdio" };
    const oauth = this.options.oauth?.();
    if (oauth?.isOAuth(server)) {
      const url = oauth.upstreamUrl(server);
      if (!url) return undefined;
      return {
        kind: "oauth",
        url,
        fetchImpl: oauth.authorizedFetch(server),
        signature: `oauth:${url}`,
      };
    }
    const connection = this.store.connection(server);
    if (!connection) return undefined;
    return {
      kind: "http",
      url: connection.url,
      headers: connection.headers,
      signature: `http:${connection.url}\0${stableJson(connection.headers)}`,
    };
  }

  private oneOffClient(server: string, timeoutMs = 60_000): McpClientLike | undefined {
    const target = this.resolveTransport(server);
    if (!target) return undefined;
    if (target.kind === "stdio") return this.options.bridges.client(server, timeoutMs);
    if (target.kind === "oauth")
      return this.httpClient(target.url, {}, timeoutMs, target.fetchImpl);
    return this.httpClient(target.url, target.headers, timeoutMs);
  }

  private sessionClient(server: string): { client: McpClientLike; cached: boolean } | undefined {
    const target = this.resolveTransport(server);
    if (!target) return undefined;
    if (target.kind === "stdio") {
      return { client: this.options.bridges.client(server, CALL_TIMEOUT_MS), cached: false };
    }
    const existing = this.sessions.get(server);
    if (existing && existing.signature === target.signature) {
      this.scheduleSessionExpiry(server, existing);
      return { client: existing.client, cached: true };
    }
    if (existing) void this.dropSession(server);
    const client =
      target.kind === "oauth"
        ? this.httpClient(target.url, {}, CALL_TIMEOUT_MS, target.fetchImpl)
        : this.httpClient(target.url, target.headers, CALL_TIMEOUT_MS);
    const entry: CachedSession = {
      signature: target.signature,
      client,
    };
    this.sessions.set(server, entry);
    this.scheduleSessionExpiry(server, entry);
    return { client, cached: true };
  }

  private stateRows(): ServerStateRow[] {
    return this.db.all<ServerStateRow>("SELECT * FROM server_state WHERE kind = 'mcp'");
  }

  private state(server: string): ServerStateRow | undefined {
    return this.db.get<ServerStateRow>("SELECT * FROM server_state WHERE server = ?", server);
  }

  isDisabled(server: string): boolean {
    return this.state(server)?.disabled === 1;
  }

  /** isDisabled and healthOf for every server as of now, from one read. */
  stateSnapshot(): Pick<McpServerRegistry, "isDisabled" | "healthOf"> {
    const rows = new Map(
      this.db
        .all<Pick<ServerStateRow, "server" | "disabled" | "health">>(
          "SELECT server, disabled, health FROM server_state",
        )
        .map((row) => [row.server, row]),
    );
    return {
      isDisabled: (server) => rows.get(server)?.disabled === 1,
      healthOf: (server) => (rows.get(server)?.health as ServerHealth | null) ?? "unknown",
    };
  }

  /** The launch spec of a command-line server; env values come from the credential store. */
  async bridgeSpec(server: string): Promise<BridgeSpec | undefined> {
    const row = this.db.get<BridgeRow>("SELECT * FROM mcp_bridge WHERE server = ?", server);
    if (!row) return undefined;
    const names = JSON.parse(row.env_names) as string[];
    let env: Record<string, string> = {};
    if (names.length > 0) {
      const values = await this.options.credentials.get(PRIVACY_CATEGORY, privacyKey(server));
      env = Object.fromEntries(
        names.filter((name) => values[name] !== undefined).map((name) => [name, values[name]!]),
      );
    }
    return {
      name: server,
      command: row.command,
      args: JSON.parse(row.args) as string[],
      ...(row.cwd ? { cwd: row.cwd } : {}),
      env,
      token: row.token,
    };
  }

  /** Kept for compatibility with callers; the store is always current. */
  async refresh(_maxAgeMs?: number): Promise<void> {}

  isKnownTool(name: string): boolean {
    return name.startsWith("pac_mcp_");
  }

  /** Third-party tools as PAC tools. */
  tools(): PacTool[] {
    const revision = this.store.revision();
    if (this.listed?.revision === revision) return [...this.listed.tools];
    const out: PacTool[] = [];
    for (const server of this.store.servers()) {
      const serverTools = this.store.tools(server.name);
      const pacNames = this.store.toolNames(server.name);
      for (const tool of serverTools) {
        const readOnly = toolReadOnly(tool);
        out.push({
          name: pacNames.get(tool.name)!,
          description: `[${server.name}] ${tool.description ?? tool.name}`,
          inputSchema: tool.inputSchema ?? { type: "object" },
          readOnly,
          approval: readOnly ? "never" : "by-policy",
          core: false,
          source: "mcp",
          provider: server.name,
          handler: (args) => this.invoke(server.name, tool, readOnly, args),
        });
      }
    }
    this.listed = { revision, tools: out };
    return [...out];
  }

  private async invoke(
    server: string,
    tool: McpTool,
    readOnly: boolean,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    if (this.isDisabled(server))
      throw new PacHttpError(
        403,
        "tool_disabled",
        PacHttpError.text`${server} is being removed; its tools are turned off.`,
      );
    const opened = this.sessionClient(server);
    if (!opened)
      throw new PacHttpError(404, "unknown_server", PacHttpError.text`No MCP server ${server}.`);
    const { client, cached } = opened;
    let result: McpCallResult;
    try {
      if (!client.callTool) throw new Error("This MCP client cannot call tools.");
      result = await client.callTool(tool.name, args);
    } catch (error) {
      if (cached) void this.dropSession(server, client);
      const timedOut =
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      if (timedOut && !readOnly) {
        // 8.4 不重试: a side-effecting call with an unknown outcome is never retried.
        throw new PacHttpError(
          504,
          "outcome_unknown",
          PacHttpError.text`待核对：${tool.name} 超时，结果不明。先查一下它是否已经生效，再决定要不要重做。`,
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      // A JSON-RPC error is the server's answer; anything else means it could not be reached.
      if (!(error instanceof McpClientError && error.code !== undefined))
        this.setHealth(server, "down", message);
      throw new PacHttpError(502, "mcp_call_failed", `${server}: ${message}`);
    }
    if (result?.isError) {
      const text = (result.content ?? [])
        .map((item) => item.text ?? "")
        .join("\n")
        .trim();
      throw new PacHttpError(
        502,
        "mcp_tool_error",
        text || `${tool.name} failed.`,
        result.structuredContent,
      );
    }
    return result?.structuredContent ?? { content: result?.content ?? [] };
  }

  private infoOf(name: string, pendingTools: number): McpServerInfo {
    const state = this.state(name);
    const stored = this.store.server(name);
    const bridge = this.db.get<BridgeRow>("SELECT * FROM mcp_bridge WHERE server = ?", name);
    const transport = bridge ? "stdio" : "http";
    const oauth = this.options.oauth?.();
    const signedIn = oauth?.isOAuth(name) === true;
    const secretNames = bridge
      ? (JSON.parse(bridge.env_names) as string[])
      : signedIn
        ? []
        : (stored?.headerNames ?? []);
    return {
      name,
      transport,
      endpoint: bridge
        ? [bridge.command, ...(JSON.parse(bridge.args) as string[])].join(" ")
        : signedIn
          ? (oauth!.upstreamUrl(name) ?? "")
          : (stored?.url ?? ""),
      secretNames,
      auth: signedIn ? "oauth" : secretNames.length > 0 ? "token" : "none",
      ...(signedIn && oauth!.needsSignIn(name) ? { needsSignIn: true } : {}),
      toolCount: this.store.tools(name).length,
      health: (state?.health as ServerHealth | null) ?? "unknown",
      ...(state?.health_error ? { healthError: state.health_error } : {}),
      ...(state?.checked_at ? { checkedAt: state.checked_at } : {}),
      ...(state?.last_sync ? { lastSyncAt: state.last_sync } : {}),
      pendingTools,
      ...(state?.disabled ? { disabled: true } : {}),
      ...(stored?.createdAt
        ? { createdAt: stored.createdAt }
        : state?.created_at
          ? { createdAt: state.created_at }
          : {}),
    };
  }

  async list(pendingOf: (server: string) => number): Promise<McpServerInfo[]> {
    const names = new Set([
      ...this.store.servers().map((server) => server.name),
      ...this.stateRows().map((row) => row.server),
    ]);
    return [...names].sort().map((name) => this.infoOf(name, pendingOf(name)));
  }

  async detail(name: string, pendingOf: (server: string) => number): Promise<McpServerDetail> {
    if (!this.store.server(name) && !this.state(name))
      throw new PacHttpError(404, "unknown_server", PacHttpError.text`No MCP server ${name}.`);
    return {
      ...this.infoOf(name, pendingOf(name)),
      tools: this.tools()
        .filter((tool) => tool.provider === name)
        .map((tool) => tool.name),
    };
  }

  /** Current tool definitions of one server, as last registered or synced. */
  async toolsOf(name: string): Promise<McpTool[]> {
    return this.store.tools(name);
  }

  private validateInput(input: McpServerAdd) {
    assertAllowBots(input.allowBots);
    if (!MCP_SERVER_NAME.test(input.name)) {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "name: letters, digits, _ and - only, up to 64.",
      );
    }
    if (RESERVED_NAMES.has(input.name))
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`"${input.name}" is reserved for PAC's own tools.`,
      );
    if (input.transport === "http") {
      let url: URL;
      try {
        url = new URL(input.url);
      } catch {
        throw new PacHttpError(400, "invalid_argument", "url must be an http or https URL.");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new PacHttpError(400, "invalid_argument", "url must be http or https.");
      }
      for (const [key, value] of Object.entries(input.headers ?? {})) {
        if (!key.trim() || /[\r\n]/.test(key) || /[\r\n]/.test(value))
          throw new PacHttpError(
            400,
            "invalid_argument",
            PacHttpError.text`Invalid header ${key}.`,
          );
      }
    } else {
      if (!input.command?.trim() || /[\n\0]/.test(input.command))
        throw new PacHttpError(400, "invalid_argument", "command is required.");
      for (const key of Object.keys(input.env ?? {})) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
          throw new PacHttpError(
            400,
            "invalid_argument",
            PacHttpError.text`Invalid environment variable ${key}.`,
          );
      }
    }
  }

  private toPreview(tool: McpTool): McpToolPreview {
    return {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      readOnly: toolReadOnly(tool),
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
    };
  }

  /** Connects once with a client and lists tools, closing the client afterwards. */
  private async discoverWith(
    client: McpClientLike,
  ): Promise<{ tools: McpTool[]; client: McpClientLike }> {
    try {
      return { tools: (await client.listTools()) as McpTool[], client };
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  /** Lightweight reachability check (`initialize` only, without paginating `tools/list`). */
  private async pingWith(client: McpClientLike): Promise<void> {
    try {
      if (client.initialize) await client.initialize();
      else await client.listTools();
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  private previewBridge(input: Extract<McpServerAdd, { transport: "stdio" }>) {
    // A name isn't reserved while previewing. Each request must own its child,
    // so it can't reuse credentials or stop another preview or registration.
    return new StdioBridges({
      log: this.options.log,
      resolve: async () => ({
        name: input.name,
        command: input.command,
        args: input.args ?? [],
        ...(input.cwd ? { cwd: input.cwd } : {}),
        env: input.env ?? {},
      }),
    });
  }

  private exists(name: string) {
    return this.store.server(name) !== undefined || this.state(name) !== undefined;
  }

  /** 校验: connects once and lists the tools. Saves nothing. */
  async validate(input: McpServerAdd): Promise<McpServerPreview> {
    this.validateInput(input);
    if (this.exists(input.name))
      throw new PacHttpError(
        409,
        "server_exists",
        PacHttpError.text`${input.name} is already added.`,
      );
    const preview = input.transport === "stdio" ? this.previewBridge(input) : undefined;
    try {
      const client =
        input.transport === "stdio"
          ? preview!.client(input.name)
          : this.httpClient(input.url, input.headers ?? {});
      const { tools } = await this.discoverWith(client).catch((error: unknown) => {
        throw new PacHttpError(
          422,
          "server_unreachable",
          PacHttpError.text`连不上这个服务：${error instanceof Error ? error.message : String(error)}`,
        );
      });
      if (!tools.length)
        throw new PacHttpError(422, "no_tools", "服务没有返回可用工具，请检查账号权限。");
      return {
        name: input.name,
        transport: input.transport,
        valid: true,
        ...(client.protocolVersion ? { protocolVersion: client.protocolVersion } : {}),
        ...(client.serverInfo ? { serverInfo: client.serverInfo } : {}),
        tools: tools.map((tool) => this.toPreview(tool)),
      } as McpServerPreview;
    } finally {
      preview?.stopAll();
    }
  }

  /**
   * 注册: the name is reserved in server_state before the first await — synchronously, so a
   * concurrent registration of the same name is refused with 409 instead of overwriting this
   * one's connection, secrets and definitions. On any failure everything is removed again.
   */
  async add(input: McpServerAdd): Promise<{ server: string; tools: McpTool[] }> {
    this.validateInput(input);
    if (this.exists(input.name))
      throw new PacHttpError(
        409,
        "server_exists",
        PacHttpError.text`${input.name} is already added.`,
      );
    const created = this.iso();
    this.db.run(
      "INSERT INTO server_state (server, kind, transport, created_at, allow_bots) VALUES (?, 'mcp', ?, ?, ?)",
      input.name,
      input.transport,
      created,
      JSON.stringify(input.allowBots ?? []),
    );
    try {
      if (input.transport === "stdio") {
        const envNames = Object.keys(input.env ?? {});
        if (envNames.length > 0)
          await this.options.credentials.put(
            PRIVACY_CATEGORY,
            privacyKey(input.name),
            input.env ?? {},
          );
        this.db.run(
          "INSERT INTO mcp_bridge (server, command, args, cwd, env_names, token, created_at) VALUES (?, ?, ?, ?, ?, '', ?)",
          input.name,
          input.command,
          JSON.stringify(input.args ?? []),
          input.cwd ?? null,
          JSON.stringify(envNames),
          created,
        );
      }
      const oauth = this.options.oauth?.();
      const isOAuth = input.transport === "http" && oauth?.isOAuth(input.name) === true;
      const client =
        input.transport === "stdio"
          ? this.options.bridges.client(input.name)
          : isOAuth
            ? this.httpClient(input.url, {}, 60_000, oauth!.authorizedFetch(input.name))
            : this.httpClient(input.url, input.headers ?? {});
      let tools: McpTool[];
      try {
        tools = (await this.discoverWith(client)).tools;
      } catch (error) {
        throw new PacHttpError(
          422,
          "register_failed",
          PacHttpError.text`注册失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!tools.length)
        throw new PacHttpError(422, "no_tools", "服务没有返回可用工具，请检查账号权限。");
      this.db.transaction(() => {
        this.store.writeServer({
          name: input.name,
          url: input.transport === "http" ? input.url : "",
          headers: input.transport === "http" && !isOAuth ? (input.headers ?? {}) : {},
          tools,
          createdAt: created,
        });
        this.db.run(
          "UPDATE server_state SET health = 'ok', checked_at = ?, last_sync = ? WHERE server = ?",
          created,
          created,
          input.name,
        );
      });
      this.options.confirmDefinitions(this.tools(), input.name);
      return { server: input.name, tools: this.store.tools(input.name) };
    } catch (error) {
      try {
        this.store.remove(input.name);
        if (input.transport === "stdio") {
          this.db.run("DELETE FROM mcp_bridge WHERE server = ?", input.name);
          this.options.bridges.stop(input.name);
          await this.options.credentials
            .delete(PRIVACY_CATEGORY, privacyKey(input.name))
            .catch(() => undefined);
        }
        this.db.run("DELETE FROM server_state WHERE server = ?", input.name);
      } catch (cleanupError) {
        this.options.log.warn("MCP server registration cleanup failed", {
          server: input.name,
          error: String(cleanupError),
        });
      }
      throw error;
    }
  }

  /** After signing in again: the grant works, so the server is healthy until the next probe. */
  markSignedIn(name: string) {
    void this.dropSession(name);
    this.setHealth(name, "ok");
  }

  /** 同步: update the server catalog and its definition pins together. */
  async sync(name: string): Promise<Omit<McpSyncResult, "pending"> & { tools: McpTool[] }> {
    if (!this.exists(name))
      throw new PacHttpError(404, "unknown_server", PacHttpError.text`No MCP server ${name}.`);
    const client = this.oneOffClient(name);
    if (!client)
      throw new PacHttpError(
        409,
        "server_incomplete",
        PacHttpError.text`${name} has no saved connection; remove it and add it again.`,
      );
    let listed: McpTool[];
    try {
      listed = (await this.discoverWith(client)).tools;
    } catch (error) {
      this.setHealth(name, "down", error instanceof Error ? error.message : String(error));
      throw new PacHttpError(
        422,
        "sync_failed",
        PacHttpError.text`同步失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    void this.dropSession(name);
    const changes = this.store.replaceTools(name, listed);
    this.db.run(
      "UPDATE server_state SET last_sync = ?, health = 'ok', health_error = NULL, checked_at = ? WHERE server = ?",
      this.iso(),
      this.iso(),
      name,
    );
    this.options.confirmDefinitions(this.tools(), name);
    const tools = this.store.tools(name);
    const names = this.store.toolNames(name);
    const mapped = (keys: string[]) => keys.map((key) => names.get(key)!);
    return {
      name,
      toolCount: tools.length,
      added: mapped(changes.added),
      changed: mapped(changes.changed),
      removed: mapped(changes.removed),
      tools,
    };
  }

  /**
   * Refresh stale catalogs at most once per server per `maxAgeMs`, even on failure.
   */
  async syncStale(maxAgeMs: number): Promise<string[]> {
    const now = this.now();
    const changedServers: string[] = [];
    for (const row of this.stateRows()) {
      if (row.disabled || row.health !== "ok") continue;
      const last = Math.max(
        row.last_sync ? Date.parse(row.last_sync) : 0,
        this.syncAttempts.get(row.server) ?? 0,
      );
      if (now - last < maxAgeMs) continue;
      this.syncAttempts.set(row.server, now);
      try {
        const { added, changed, removed } = await this.sync(row.server);
        if (added.length + changed.length + removed.length > 0) {
          changedServers.push(row.server);
          this.options.log.info("MCP server tools changed", {
            server: row.server,
            added,
            changed,
            removed,
          });
        }
      } catch (error) {
        this.options.log.warn("MCP server sync failed", {
          server: row.server,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return changedServers;
  }

  /**
   * 移除 (先停后撤): mark disabled first — execution is refused from that moment — then drop the
   * connection and definitions, then the bridge and its secrets.
   */
  async remove(name: string): Promise<string[]> {
    if (!this.exists(name))
      throw new PacHttpError(404, "unknown_server", PacHttpError.text`No MCP server ${name}.`);
    if (this.state(name))
      this.db.run("UPDATE server_state SET disabled = 1 WHERE server = ?", name);
    else {
      this.db.run(
        "INSERT INTO server_state (server, kind, transport, disabled, created_at) VALUES (?, 'mcp', 'http', 1, ?)",
        name,
        this.iso(),
      );
    }
    await this.dropSession(name);
    const toolNames = [...this.store.toolNames(name).values()];
    this.store.remove(name);
    await this.options.oauth?.()?.forget(name);
    if (this.db.get("SELECT server FROM mcp_bridge WHERE server = ?", name)) {
      this.options.bridges.stop(name);
      await this.options.credentials
        .delete(PRIVACY_CATEGORY, privacyKey(name))
        .catch(() => undefined);
      this.db.run("DELETE FROM mcp_bridge WHERE server = ?", name);
    }
    this.db.run("DELETE FROM server_state WHERE server = ?", name);
    return toolNames;
  }

  private setHealth(server: string, health: ServerHealth, error?: string) {
    this.db.run(
      "UPDATE server_state SET health = ?, health_error = ?, checked_at = ? WHERE server = ?",
      health,
      error ?? null,
      this.iso(),
      server,
    );
  }

  healthOf(server: string): ServerHealth {
    return (this.state(server)?.health as ServerHealth | null) ?? "unknown";
  }

  /** On the internet, unlike a command on this computer or a server on its networks. */
  private isRemote(server: string): boolean {
    const target = this.resolveTransport(server);
    if (!target || target.kind === "stdio") return false;
    const url = URL.parse(target.url);
    return url !== null && isPublicFaviconHost(url.hostname);
  }

  /**
   * Probes every server with one `initialize` handshake. With `healthyRemoteMs`, leaves out healthy
   * remote servers probed less than that long ago; a failed call marks those down by itself.
   */
  async probe(healthyRemoteMs = 0): Promise<void> {
    const now = this.now();
    for (const row of this.stateRows()) {
      // Only an actual call or a catalog sync should restart a reclaimed stdio child.
      if (row.disabled || this.options.bridges.isSleeping(row.server)) continue;
      const last = this.probedAt.get(row.server);
      if (
        row.health === "ok" &&
        last !== undefined &&
        now - last < healthyRemoteMs &&
        this.isRemote(row.server)
      )
        continue;
      this.probedAt.set(row.server, now);
      if (!this.isBridge(row.server) && !this.options.oauth?.()?.isOAuth(row.server)) {
        const missing = this.store.missingHeaders(row.server);
        if (missing.length > 0) {
          this.setHealth(
            row.server,
            "down",
            `缺少 ${missing.join(", ")} 的值：移除这个服务后重新添加。`,
          );
          continue;
        }
      }
      const client = this.oneOffClient(row.server, 15_000);
      if (!client) continue;
      try {
        await this.pingWith(client);
        this.setHealth(row.server, "ok");
      } catch (error) {
        void this.dropSession(row.server);
        this.setHealth(row.server, "down", error instanceof Error ? error.message : String(error));
      }
    }
  }
}
