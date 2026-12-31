// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- One-time startup migration before aco-updater removes ~/.openviking.
/**
 * One-time migration for hosts upgrading directly from <= 0.5.26 (where third-party MCP servers
 * and skills still lived in ~/.openviking) to a release that removes OpenViking. Once
 * `toolkit_meta["openviking_migrated"]` and `~/.pac/skills/.moved-from-openviking` are written,
 * this module becomes a no-op and `aco-updater` archives and removes `~/.openviking`.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  SHARED_SKILLS,
  SKILL_NAME,
  USER_SKILLS,
  type FileSkillStore,
} from "../skills/fileStore.ts";
import type { PacLogger } from "../module.ts";
import type { PacDb } from "../store/sqlite.ts";
import type { CredentialStore } from "./connectorSecrets.ts";
import type { McpTool } from "./mcpHttpClient.ts";
import type { McpStore } from "./mcpStore.ts";

export const MIGRATED_KEY = "openviking_migrated";
const PRIVACY_CATEGORY = "credential";
const SHARED_TOOLS_ROOT = "viking://agent/tools";

const readJsonFile = (file: string): unknown => {
  try {
    return JSON.parse(NodeFS.readFileSync(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

interface LegacyOvClient {
  healthy(): Promise<boolean>;
  get<T>(path: string, query?: Record<string, string>): Promise<T>;
}

function makeLegacyOvClient(homeDir: string, fetchImpl: typeof fetch): LegacyOvClient {
  const ovHome = NodePath.join(homeDir, ".openviking");
  let cli: { url?: unknown; api_key?: unknown } = {};
  const parsed = readJsonFile(NodePath.join(ovHome, "ovcli.conf"));
  if (parsed && typeof parsed === "object") cli = parsed as typeof cli;
  const baseUrl = (
    process.env.PAC_OPENVIKING_URL?.trim() ||
    (typeof cli.url === "string" ? cli.url : "") ||
    "http://127.0.0.1:1933"
  ).replace(/\/+$/u, "");
  const apiKey =
    process.env.PAC_OPENVIKING_KEY?.trim() ||
    (typeof cli.api_key === "string" && cli.api_key ? cli.api_key : undefined);

  return {
    async healthy() {
      try {
        const res = await fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        return res.ok;
      } catch {
        return false;
      }
    },
    async get<T>(path: string, query?: Record<string, string>): Promise<T> {
      const url = new URL(`${baseUrl}${path}`);
      if (query) {
        for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
      }
      const headers: Record<string, string> = {};
      if (apiKey) headers["X-API-Key"] = apiKey;
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
      const text = await res.text();
      const body = text
        ? (JSON.parse(text) as {
            status?: string;
            result?: unknown;
            error?: { code?: string; message?: string };
          })
        : undefined;
      if (!res.ok || body?.status === "error") {
        const err = new Error(body?.error?.message ?? `HTTP ${res.status}`) as Error & {
          status?: number;
          code?: string;
        };
        err.status = res.status;
        if (body?.error?.code) err.code = body.error.code;
        throw err;
      }
      return (body && "result" in body ? body.result : body) as T;
    },
  };
}

function legacyRegistryFile(homeDir: string): string | undefined {
  const ovHome = NodePath.join(homeDir, ".openviking");
  const server = readJsonFile(NodePath.join(ovHome, "ov.conf")) as
    | { storage?: { workspace?: unknown } }
    | undefined;
  const cli = readJsonFile(NodePath.join(ovHome, "ovcli.conf")) as
    | { account?: unknown }
    | undefined;
  const workspace =
    typeof server?.storage?.workspace === "string"
      ? server.storage.workspace
      : NodePath.join(ovHome, "data");
  const account = typeof cli?.account === "string" ? cli.account : "pac";
  const file = NodePath.join(workspace, "viking", account, "_system", "mcps.json");
  return NodeFS.existsSync(file) ? file : undefined;
}

function readHeaderValues(file: string | undefined): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const doc = file ? (readJsonFile(file) as { servers?: unknown } | undefined) : undefined;
  const servers = doc?.servers;
  if (!servers || typeof servers !== "object") return out;
  for (const [name, server] of Object.entries(servers as Record<string, unknown>)) {
    const headers = (server as { headers?: unknown } | null)?.headers;
    if (!headers || typeof headers !== "object") continue;
    out.set(
      name,
      Object.fromEntries(
        Object.entries(headers as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    );
  }
  return out;
}

export async function migrateLegacyConnectorsIfNeeded(options: {
  homeDir: string;
  db: PacDb;
  store: McpStore;
  credentials: CredentialStore & {
    putSync(category: string, key: string, values: Record<string, string>): void;
  };
  fetchImpl?: typeof fetch;
  log: PacLogger;
}): Promise<void> {
  const { homeDir, db, store, credentials, log } = options;
  if (store.meta(MIGRATED_KEY)) return;
  const finish = () => store.setMeta(MIGRATED_KEY, new Date().toISOString());
  const known = db.all<{ server: string }>("SELECT server FROM server_state WHERE kind = 'mcp'");
  if (known.length === 0 || !NodeFS.existsSync(NodePath.join(homeDir, ".openviking"))) {
    finish();
    return;
  }
  const client = makeLegacyOvClient(homeDir, options.fetchImpl ?? fetch);
  if (!(await client.healthy())) {
    log.warn("Skipping legacy MCP connector migration because OpenViking is not reachable yet");
    return;
  }
  const values = readHeaderValues(legacyRegistryFile(homeDir));
  const bridges = new Set(
    db.all<{ server: string }>("SELECT server FROM mcp_bridge").map((row) => row.server),
  );
  const oauth = new Set(
    db.all<{ server: string }>("SELECT server FROM mcp_oauth").map((row) => row.server),
  );
  const knownNames = new Set(known.map((row) => row.server));

  try {
    const listed = await client.get<{
      servers?: { name: string; url: string; header_names?: string[]; created_at?: string }[];
    }>("/api/v1/mcps", { target_uri: SHARED_TOOLS_ROOT });
    const prepared: {
      name: string;
      url: string;
      headers: Record<string, string>;
      headerNames: string[];
      tools: McpTool[];
      createdAt?: string;
      privacy: { key: string; values: Record<string, string> }[];
    }[] = [];

    for (const server of listed?.servers ?? []) {
      if (server.name === "pac" || !knownNames.has(server.name)) continue;
      const detail = await client.get<{ tools?: { tool: McpTool }[] }>(
        `/api/v1/mcps/${encodeURIComponent(server.name)}`,
        { target_uri: SHARED_TOOLS_ROOT },
      );
      const tools = (detail?.tools ?? []).map((entry) => entry.tool);
      const isManagedTransport = bridges.has(server.name) || oauth.has(server.name);
      const names = isManagedTransport ? [] : (server.header_names ?? []);
      const rawHeaders = values.get(server.name) ?? {};
      const headers = isManagedTransport
        ? {}
        : Object.fromEntries(names.filter((n) => rawHeaders[n]).map((n) => [n, rawHeaders[n]!]));

      const privacy: { key: string; values: Record<string, string> }[] = [];
      for (const key of [
        ...(bridges.has(server.name) ? [`mcp-${server.name}`] : []),
        ...(oauth.has(server.name) ? [`mcp-oauth-${server.name}`] : []),
      ]) {
        try {
          const res = await client.get<{ current?: { values?: Record<string, unknown> } }>(
            `/api/v1/privacy-configs/${encodeURIComponent(PRIVACY_CATEGORY)}/${encodeURIComponent(key)}`,
          );
          const clean: Record<string, string> = {};
          for (const [k, v] of Object.entries(res?.current?.values ?? {})) {
            if (typeof v === "string") clean[k] = v;
          }
          if (Object.keys(clean).length > 0) privacy.push({ key, values: clean });
        } catch (err) {
          const status = (err as { status?: number; code?: string }).status;
          const code = (err as { status?: number; code?: string }).code;
          if (status !== 404 && code !== "NOT_FOUND") throw err;
        }
      }

      prepared.push({
        name: server.name,
        url: isManagedTransport ? "" : server.url,
        headers,
        headerNames: names,
        tools,
        ...(server.created_at ? { createdAt: server.created_at } : {}),
        privacy,
      });
    }

    db.transaction(() => {
      for (const item of prepared) {
        store.writeServer({
          legacy: true,
          name: item.name,
          url: item.url,
          headers: item.headers,
          headerNames: item.headerNames,
          tools: item.tools,
          ...(item.createdAt ? { createdAt: item.createdAt } : {}),
        });
        for (const secret of item.privacy) {
          credentials.putSync(PRIVACY_CATEGORY, secret.key, secret.values);
        }
      }
      finish();
    });
    log.info("Migrated legacy MCP servers to native store", {
      servers: prepared.map((item) => item.name),
    });
  } catch (error) {
    log.warn("Legacy MCP server migration failed; will retry on next start", {
      error: String(error),
    });
  }
}

export async function migrateLegacySkillsIfNeeded(options: {
  homeDir: string;
  store: FileSkillStore;
  fetchImpl?: typeof fetch;
  log: PacLogger;
}): Promise<void> {
  const { homeDir, store, log } = options;
  const marker = NodePath.join(homeDir, ".pac", "skills", ".moved-from-openviking");
  if (NodeFS.existsSync(marker)) return;
  const markDone = () => {
    NodeFS.mkdirSync(NodePath.dirname(marker), { recursive: true });
    NodeFS.writeFileSync(marker, new Date().toISOString());
  };
  if (!NodeFS.existsSync(NodePath.join(homeDir, ".openviking"))) {
    markDone();
    return;
  }
  const client = makeLegacyOvClient(homeDir, options.fetchImpl ?? fetch);
  if (!(await client.healthy())) return;
  try {
    const listed = await client.get<{
      skills?: { name: string; root_uri?: string; uri?: string }[];
    }>("/api/v1/skills");
    for (const skill of listed?.skills ?? []) {
      if (!SKILL_NAME.test(skill.name)) continue;
      const root = skill.root_uri ?? skill.uri ?? "";
      const target = root.startsWith("viking://agent") ? SHARED_SKILLS : USER_SKILLS;
      const folder = NodePath.join(
        target === SHARED_SKILLS ? store.sharedDir : store.personalDir,
        skill.name,
      );
      if (NodeFS.existsSync(NodePath.join(folder, "SKILL.md"))) continue;
      const uri = (skill.uri ?? `${root.replace(/\/+$/u, "")}/${skill.name}`).replace(/\/+$/u, "");
      const raw = await client.get<unknown>("/api/v1/content/read", { uri: `${uri}/SKILL.md` });
      const content = typeof raw === "string" ? raw : JSON.stringify(raw);
      if (content.trim()) {
        await store.putSkill(skill.name, { data: content, target_uri: target });
      }
    }
    markDone();
  } catch (error) {
    log.warn("Legacy skill migration failed; will retry on next start", { error: String(error) });
  }
}
