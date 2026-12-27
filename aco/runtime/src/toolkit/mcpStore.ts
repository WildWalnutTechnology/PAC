// oxlint-disable effecttsgo/global-date -- Timestamps outside Effect.
/**
 * 08 · 第三方 MCP 服务的登记: where each server is reached (URL + header names; the values live in
 * ConnectorSecrets) and the tool definitions read at registration or the last sync. Replaces
 * OpenViking's MCP registry; policy and state stay in server_state / tool_policy as before.
 */
import type { PacDb } from "../store/sqlite.ts";
import { sha256, stableJson } from "../util.ts";
import type { CredentialStore } from "./connectorSecrets.ts";
import type { McpTool } from "./mcpHttpClient.ts";

export const MCP_STORE_MIGRATION = `
  CREATE TABLE mcp_server (
    name TEXT PRIMARY KEY, url TEXT NOT NULL, header_names TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE mcp_tool (
    server TEXT NOT NULL, name TEXT NOT NULL, definition TEXT NOT NULL, position INTEGER NOT NULL,
    synced_at TEXT NOT NULL, PRIMARY KEY (server, name)
  );
  CREATE TABLE toolkit_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export const CREDENTIAL_CATEGORY = "credential";
/** Header values of an HTTP server. */
export const headerKey = (server: string) => `mcp-headers-${server}`;

export interface StoredMcpServer {
  name: string;
  url: string;
  headerNames: string[];
  createdAt: string;
}

export interface ToolChanges {
  added: string[];
  changed: string[];
  removed: string[];
}

interface ServerRow {
  name: string;
  url: string;
  header_names: string;
  created_at: string;
}

const toServer = (row: ServerRow): StoredMcpServer => ({
  name: row.name,
  url: row.url,
  headerNames: JSON.parse(row.header_names) as string[],
  createdAt: row.created_at,
});

/** The parts of a tool definition PAC keeps (servers may send more). */
export const cleanTool = (tool: McpTool): McpTool => ({
  name: tool.name,
  ...(tool.description ? { description: tool.description } : {}),
  ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
  ...(tool.annotations ? { annotations: tool.annotations } : {}),
});

/** PAC tool name of a third-party tool: pac_mcp_<server>_<tool>, lower-case, [a-z0-9_]. */
export const thirdPartyToolName = (server: string, tool: string) =>
  `pac_mcp_${server}_${tool}`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/_$/, "");

export class McpStore {
  private readonly db: PacDb;
  private readonly secrets: CredentialStore & {
    putSync(category: string, key: string, values: Record<string, string>): void;
    getSync(category: string, key: string): Record<string, string>;
  };
  private readonly now: () => number;
  private changes = 0;

  constructor(options: { db: PacDb; secrets: McpStore["secrets"]; now?: () => number }) {
    this.db = options.db;
    this.secrets = options.secrets;
    this.now = options.now ?? Date.now;
    // Upgrade existing catalogs before the first automatic confirmation.
    const missing = this.db.all<{ server: string }>(
      `SELECT DISTINCT t.server FROM mcp_tool t JOIN mcp_server s ON s.name = t.server
       LEFT JOIN mcp_tool_name n ON n.server = t.server AND n.name = t.name
       WHERE n.pac_name IS NULL ORDER BY s.created_at, s.name`,
    );
    if (missing.length)
      this.db.transaction(() => {
        for (const { server } of missing) this.assignNames(server, this.tools(server), true);
      });
  }

  private iso() {
    return new Date(this.now()).toISOString();
  }

  /** Goes up whenever servers or their tools are written, so readers can keep what they built. */
  revision(): number {
    return this.changes;
  }

  servers(): StoredMcpServer[] {
    return this.db.all<ServerRow>("SELECT * FROM mcp_server ORDER BY name").map(toServer);
  }

  server(name: string): StoredMcpServer | undefined {
    const row = this.db.get<ServerRow>("SELECT * FROM mcp_server WHERE name = ?", name);
    return row ? toServer(row) : undefined;
  }

  tools(server: string): McpTool[] {
    return this.db
      .all<{ definition: string }>(
        "SELECT definition FROM mcp_tool WHERE server = ? ORDER BY position",
        server,
      )
      .map((row) => JSON.parse(row.definition) as McpTool);
  }

  /** URL and headers (values included) to reach a server. */
  connection(name: string): { url: string; headers: Record<string, string> } | undefined {
    const server = this.server(name);
    if (!server) return undefined;
    const values = server.headerNames.length
      ? this.secrets.getSync(CREDENTIAL_CATEGORY, headerKey(name))
      : {};
    const headers = Object.fromEntries(
      server.headerNames
        .filter((header) => values[header] !== undefined)
        .map((header) => [header, values[header]!]),
    );
    return { url: server.url, headers };
  }

  /** Header names whose value is missing (to fill in again in 设置 · 连接器). */
  missingHeaders(name: string): string[] {
    const server = this.server(name);
    if (!server || server.headerNames.length === 0) return [];
    const values = this.secrets.getSync(CREDENTIAL_CATEGORY, headerKey(name));
    return server.headerNames.filter((header) => !values[header]);
  }

  /** Writes a server, its headers and tools without opening a transaction (for batch migrations). */
  writeServer(input: {
    name: string;
    url: string;
    headers: Record<string, string>;
    tools: McpTool[];
    createdAt?: string;
    /** Header names to remember even when no value is known (migration without a value). */
    headerNames?: string[];
    legacy?: boolean;
  }) {
    this.changes += 1;
    const at = this.iso();
    const headerNames = [
      ...new Set([...(input.headerNames ?? []), ...Object.keys(input.headers)]),
    ].sort();
    this.db.run(
      `INSERT INTO mcp_server (name, url, header_names, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET url = excluded.url, header_names = excluded.header_names`,
      input.name,
      input.url,
      JSON.stringify(headerNames),
      input.createdAt ?? at,
    );
    if (Object.keys(input.headers).length > 0)
      this.secrets.putSync(CREDENTIAL_CATEGORY, headerKey(input.name), input.headers);
    this.writeTools(input.name, input.tools, at, input.legacy);
  }

  /** Registers a server with its tools, in one transaction. */
  save(input: Parameters<McpStore["writeServer"]>[0]) {
    this.db.transaction(() => this.writeServer(input));
  }

  /** Fills in header values (e.g. a token that did not survive the migration). */
  setHeaders(name: string, headers: Record<string, string>) {
    const server = this.server(name);
    if (!server) return;
    const values = { ...this.secrets.getSync(CREDENTIAL_CATEGORY, headerKey(name)), ...headers };
    const names = [...new Set([...server.headerNames, ...Object.keys(headers)])].sort();
    this.db.transaction(() => {
      this.db.run(
        "UPDATE mcp_server SET header_names = ? WHERE name = ?",
        JSON.stringify(names),
        name,
      );
      this.secrets.putSync(CREDENTIAL_CATEGORY, headerKey(name), values);
    });
  }

  /** Retain names even while a tool disappears, so its policy cannot move to another tool. */
  toolNames(server: string) {
    return new Map(
      this.db
        .all<{ name: string; pac_name: string }>(
          "SELECT name, pac_name FROM mcp_tool_name WHERE server = ?",
          server,
        )
        .map((row) => [row.name, row.pac_name]),
    );
  }

  private assignNames(server: string, tools: McpTool[], legacy = false) {
    const assigned = this.toolNames(server);
    const counts = new Map<string, number>();
    if (legacy) {
      for (const tool of tools) {
        const base = thirdPartyToolName(server, tool.name);
        counts.set(base, (counts.get(base) ?? 0) + 1);
      }
    }
    for (const { name } of tools) {
      if (assigned.has(name)) continue;
      const base = thirdPartyToolName(server, name);
      // Old catalogs suffixed both members of a same-server collision.
      let candidate = (counts.get(base) ?? 0) > 1 ? `${base}_${sha256(name).slice(0, 8)}` : base;
      let attempt = 0;
      while (
        this.db.get("SELECT 1 FROM mcp_tool_name WHERE pac_name = ?", candidate) ||
        (!legacy && this.db.get("SELECT 1 FROM tool_policy WHERE tool = ?", candidate))
      ) {
        candidate = `${base}_${sha256(JSON.stringify([server, name, attempt++])).slice(0, 12)}`;
      }
      this.db.run(
        "INSERT INTO mcp_tool_name (server, name, pac_name) VALUES (?, ?, ?)",
        server,
        name,
        candidate,
      );
      assigned.set(name, candidate);
    }
  }

  private writeTools(server: string, tools: McpTool[], at: string, legacy = false) {
    this.changes += 1;
    this.assignNames(server, tools, legacy);
    this.db.run("DELETE FROM mcp_tool WHERE server = ?", server);
    tools.forEach((tool, position) =>
      this.db.run(
        "INSERT OR REPLACE INTO mcp_tool (server, name, definition, position, synced_at) VALUES (?, ?, ?, ?, ?)",
        server,
        tool.name,
        JSON.stringify(cleanTool(tool)),
        position,
        at,
      ),
    );
  }

  /** Replaces a server's tools with what it lists now; returns the upstream names that changed. */
  replaceTools(server: string, tools: McpTool[]): ToolChanges {
    const before = new Map(this.tools(server).map((tool) => [tool.name, stableJson(tool)]));
    const after = new Map(tools.map((tool) => [tool.name, stableJson(cleanTool(tool))]));
    const changes: ToolChanges = {
      added: [...after.keys()].filter((name) => !before.has(name)),
      changed: [...after.keys()].filter(
        (name) => before.has(name) && before.get(name) !== after.get(name),
      ),
      removed: [...before.keys()].filter((name) => !after.has(name)),
    };
    this.db.transaction(() => this.writeTools(server, tools, this.iso()));
    return changes;
  }

  remove(name: string) {
    this.changes += 1;
    this.db.transaction(() => {
      this.db.run("DELETE FROM mcp_tool_name WHERE server = ?", name);
      this.db.run("DELETE FROM mcp_tool WHERE server = ?", name);
      this.db.run("DELETE FROM mcp_server WHERE name = ?", name);
      this.db.run(
        "DELETE FROM connector_secret WHERE category = ? AND key = ?",
        CREDENTIAL_CATEGORY,
        headerKey(name),
      );
    });
  }

  meta(key: string): string | undefined {
    return this.db.get<{ value: string }>("SELECT value FROM toolkit_meta WHERE key = ?", key)
      ?.value;
  }

  setMeta(key: string, value: string) {
    this.db.run(
      "INSERT INTO toolkit_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }
}
