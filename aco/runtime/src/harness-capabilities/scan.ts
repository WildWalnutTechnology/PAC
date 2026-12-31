// oxlint-disable effecttsgo/node-builtin-import -- Reads the Harnesses' own config files outside Effect.
/**
 * MCP servers, skills and plugins installed in each Harness, read from the Harnesses'
 * own files (Claude Code, Codex, Grok, Gemini CLI, Cursor, OpenCode, ~/.agents). Env values and headers are
 * never read out; URLs lose their query and key-like command-line values are masked.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  PacHarnessMcpReport,
  PacHarnessMcpServer,
  PacHarnessOrigin,
  PacHarnessPlugin,
  PacHarnessPluginsReport,
  PacHarnessSkill,
  PacHarnessSkillsReport,
} from "@t3tools/pac-contracts";
import { parse as parseYaml } from "yaml";

export interface HarnessScanOptions {
  home: string;
  env?: Record<string, string | undefined>;
}

/** Servers the runtime itself hands every Harness session; they are Pac's, not the user's. */
const PAC_OWN_SERVERS = new Set(["t3-code", "t3-code-direct"]);
const MAX_SKILLS_PER_ROOT = 1000;
const FRONTMATTER_BYTES = 16 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

async function readText(file: string): Promise<string | undefined> {
  try {
    return await NodeFSP.readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

/** JSON, or JSONC (comments and trailing commas) as OpenCode and Gemini allow. */
export function parseJsonLoose(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    // Drop // and /* */ comments outside strings, then trailing commas.
    let out = "";
    let inString = false;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]!;
      const next = text[index + 1];
      if (inString) {
        out += char;
        if (char === "\\") {
          out += next ?? "";
          index += 1;
        } else if (char === '"') inString = false;
      } else if (char === '"') {
        inString = true;
        out += char;
      } else if (char === "/" && next === "/") {
        while (index < text.length && text[index] !== "\n") index += 1;
        out += "\n";
      } else if (char === "/" && next === "*") {
        index += 2;
        while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
        index += 1;
      } else out += char;
    }
    try {
      return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
    } catch {
      return undefined;
    }
  }
}

const SECRET_FLAG = /(key|token|secret|password|passwd|auth|bearer|credential)/i;
const SECRET_VALUE = /^[A-Za-z0-9_\-+=.]{24,}$/;

/** `npx -y pkg --api-key sk-…` -> `npx -y pkg --api-key •••`; long opaque values are masked too. */
export function maskCommandLine(command: string, args: readonly string[]): string {
  const masked: string[] = [];
  let hideNext = false;
  for (const raw of args) {
    const arg = String(raw);
    if (hideNext && !arg.startsWith("-")) {
      masked.push("•••");
      hideNext = false;
      continue;
    }
    hideNext = false;
    const assign = /^(-{0,2}[^=\s]+)=(.*)$/u.exec(arg);
    if (assign && (SECRET_FLAG.test(assign[1]!) || SECRET_VALUE.test(assign[2]!))) {
      masked.push(`${assign[1]}=•••`);
    } else if (arg.startsWith("-") && SECRET_FLAG.test(arg)) {
      masked.push(arg);
      hideNext = true;
    } else if (
      SECRET_VALUE.test(arg) &&
      !arg.includes("/") &&
      !/^@?[a-z0-9-]+(\.[a-z]+)?$/u.test(arg)
    ) {
      masked.push("•••");
    } else masked.push(arg.includes(" ") ? JSON.stringify(arg) : arg);
  }
  return [command, ...masked].join(" ");
}

/** The address without query, fragment or user info (they often carry keys). */
export function safeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url.split(/[?#]/u)[0] ?? url;
  }
}

interface FoundServer {
  name: string;
  transport: PacHarnessMcpServer["transport"];
  command?: string;
  url?: string;
  origin: PacHarnessOrigin;
}

/** One entry of Claude / Gemini / Cursor `mcpServers` (they share the shape). */
export function readMcpEntry(
  name: string,
  entry: unknown,
  origin: PacHarnessOrigin,
): FoundServer | null {
  if (!isRecord(entry) || PAC_OWN_SERVERS.has(name)) return null;
  const command = str(entry.command);
  const url = str(entry.httpUrl) ?? str(entry.url) ?? str(entry.serverUrl);
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  const type = str(entry.type)?.toLowerCase();
  const disabled = entry.disabled === true || entry.enabled === false;
  const withState = disabled ? { ...origin, disabled: true } : origin;
  if (command) {
    return {
      name,
      transport: "stdio",
      command: maskCommandLine(command, args),
      origin: withState,
    };
  }
  if (url) {
    const transport =
      type === "sse" ||
      (entry.httpUrl === undefined && type === undefined && /\/sse\/?$/u.test(url))
        ? "sse"
        : "http";
    return { name, transport, url: safeUrl(url), origin: withState };
  }
  return null;
}

function readMcpMap(map: unknown, origin: PacHarnessOrigin): FoundServer[] {
  if (!isRecord(map)) return [];
  return Object.entries(map).flatMap(([name, entry]) => {
    const found = readMcpEntry(name, entry, origin);
    return found ? [found] : [];
  });
}

const claudeDir = (opts: HarnessScanOptions) =>
  str(opts.env?.CLAUDE_CONFIG_DIR) ?? NodePath.join(opts.home, ".claude");
/** ~/.claude.json, or .claude.json inside CLAUDE_CONFIG_DIR when that is set. */
const claudeConfigFile = (opts: HarnessScanOptions) => {
  const dir = str(opts.env?.CLAUDE_CONFIG_DIR);
  return dir ? NodePath.join(dir, ".claude.json") : NodePath.join(opts.home, ".claude.json");
};
const codexDir = (opts: HarnessScanOptions) =>
  str(opts.env?.CODEX_HOME) ?? NodePath.join(opts.home, ".codex");

interface ClaudePlugin {
  id: string;
  installPath: string;
  disabled?: boolean;
  projectOnly: boolean;
  version?: string;
}

/** Installed Claude plugins (installed_plugins.json v1 or v2) and whether settings turn them off. */
async function claudePlugins(opts: HarnessScanOptions): Promise<ClaudePlugin[]> {
  const dir = claudeDir(opts);
  const installed = parseJsonLoose(
    await readText(NodePath.join(dir, "plugins", "installed_plugins.json")),
  );
  const settings = parseJsonLoose(await readText(NodePath.join(dir, "settings.json")));
  const enabled =
    isRecord(settings) && isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};
  if (!isRecord(installed) || !isRecord(installed.plugins)) return [];
  return Object.entries(installed.plugins).flatMap(([id, value]) => {
    const installs = Array.isArray(value) ? value : [value];
    return installs.flatMap((install): ClaudePlugin[] => {
      if (!isRecord(install)) return [];
      const installPath = str(install.installPath);
      if (!installPath) return [];
      const version = str(install.version);
      return [
        {
          id,
          installPath,
          ...(typeof enabled[id] === "boolean" ? { disabled: !enabled[id] } : {}),
          projectOnly:
            install.scope === "project" || install.scope === "local" || !!str(install.projectPath),
          ...(version ? { version } : {}),
        },
      ];
    });
  });
}

/** Read one table or its named children, excluding nested secrets and settings. */
function configTables(text: string, section: "mcp_servers" | "plugins", depth: 1 | 2) {
  const tables = new Map<string, Record<string, unknown>>();
  let current: Record<string, unknown> | null = null;
  let pendingKey: string | null = null;
  let pending = "";
  const parseValue = (raw: string): unknown => {
    const value = raw.trim();
    if (value === "true" || value === "false") return value === "true";
    // TOML literal strings ('…') to JSON strings; basic strings are already JSON-compatible.
    const json = value.replace(/'([^'\n]*)'/gu, (_match, inner: string) => JSON.stringify(inner));
    try {
      return JSON.parse(json.replace(/,(\s*\])/gu, "$1"));
    } catch {
      return undefined;
    }
  };
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/^\s+/u, "");
    if (pendingKey !== null) {
      pending += ` ${line.replace(/\s+#.*$/u, "")}`;
      if ((pending.match(/\[/gu) ?? []).length <= (pending.match(/\]/gu) ?? []).length) {
        if (current) current[pendingKey] = parseValue(pending);
        pendingKey = null;
      }
      continue;
    }
    if (line.startsWith("#") || line.length === 0) continue;
    const header = /^\[([^\]]+)\]\s*(#.*)?$/u.exec(line);
    if (header) {
      const parts = header[1]!.trim().match(/"[^"]*"|'[^']*'|[^.]+/gu) ?? [];
      const keys = parts.map((part) => part.trim().replace(/^["']|["']$/gu, ""));
      current = null;
      if (keys[0] === section && keys.length === depth && keys[depth - 1]) {
        current = {};
        tables.set(keys[depth - 1]!, current);
      }
      continue;
    }
    if (!current) continue;
    const assign = /^("[^"]+"|'[^']+'|[A-Za-z0-9_-]+)\s*=\s*(.*)$/u.exec(line);
    if (!assign) continue;
    const key = assign[1]!.replace(/^["']|["']$/gu, "");
    const value = assign[2]!.replace(/\s+#[^"'\]]*$/u, "");
    if (
      value.startsWith("[") &&
      (value.match(/\[/gu) ?? []).length > (value.match(/\]/gu) ?? []).length
    ) {
      pendingKey = key;
      pending = value;
      continue;
    }
    current[key] = parseValue(value);
  }
  return tables;
}

export function readCodexMcp(text: string, file: string): FoundServer[] {
  return [...configTables(text, "mcp_servers", 2)].flatMap(([name, table]) => {
    const found = readMcpEntry(name, table, { source: "codex", scope: "user", file });
    return found ? [found] : [];
  });
}

const PLUGIN_ID = /^([a-z0-9][a-z0-9._-]{0,127})(?:@([a-z0-9][a-z0-9._-]{0,127}))?$/iu;
const PLUGIN_VERSION = /^[a-z0-9][a-z0-9._+-]{0,127}$/iu;

async function pluginManifest(file: string) {
  const stat = await NodeFSP.lstat(file).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 1024 * 1024) return undefined;
  const manifest = parseJsonLoose(await readText(file));
  return isRecord(manifest) ? manifest : undefined;
}

async function hasCodexManifest(folder: string, name: string): Promise<boolean> {
  // A portable manifest and a Codex-specific overlay can give the same plugin different names.
  for (const file of ["plugin.json", ".codex-plugin/plugin.json"]) {
    if ((await pluginManifest(NodePath.join(folder, file)))?.name === name) return true;
  }
  return false;
}

/** A config entry alone can be awaiting install, and a cache alone can survive uninstall. */
async function codexPlugins(opts: HarnessScanOptions): Promise<PacHarnessPlugin[]> {
  const dir = codexDir(opts);
  const config = await readText(NodePath.join(dir, "config.toml"));
  if (!config) return [];
  const plugins: PacHarnessPlugin[] = [];
  for (const [id, { enabled }] of configTables(config, "plugins", 2)) {
    const [, name, marketplace] = PLUGIN_ID.exec(id) ?? [];
    if (!name || !marketplace || typeof enabled !== "boolean") continue;
    const root = NodePath.join(dir, "plugins", "cache", marketplace, name);
    const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
    const versions: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !PLUGIN_VERSION.test(entry.name)) continue;
      if (await hasCodexManifest(NodePath.join(root, entry.name), name)) versions.push(entry.name);
      if (versions.length > 1) break;
    }
    if (versions.length === 0) continue;
    plugins.push({
      id,
      name,
      source: "codex",
      enabled,
      ...(versions.length === 1 ? { version: versions[0]! } : {}),
    });
  }
  return plugins;
}

/** Only the registry is authoritative. Never follow paths or read source URLs from it. */
async function grokPlugins(opts: HarnessScanOptions): Promise<PacHarnessPlugin[]> {
  const home = opts.env?.GROK_HOME || NodePath.join(opts.home, ".grok");
  const root = NodePath.join(home, "installed-plugins");
  const registry = await pluginManifest(NodePath.join(root, "registry.json"));
  if (registry?.version !== 1 || !isRecord(registry.repos)) return [];
  const config = await readText(NodePath.join(home, "config.toml"));
  const selection = configTables(config ?? "", "plugins", 1).get("plugins");
  const selected = (list: unknown, name: string) =>
    Array.isArray(list) &&
    list.some(
      (id) =>
        typeof id === "string" &&
        (id === name || (id.startsWith("user/") && id.endsWith("/" + name))),
    );
  const plugins = new Map<string, PacHarnessPlugin>();
  const folders = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const folder of folders) {
    if (!folder.isDirectory() || !Object.hasOwn(registry.repos, folder.name)) continue;
    const repo = registry.repos[folder.name];
    if (!isRecord(repo) || !isRecord(repo.plugins)) continue;
    for (const [name, record] of Object.entries(repo.plugins)) {
      if (!isRecord(record) || PLUGIN_ID.exec(name)?.[1] !== name) continue;
      const version = str(record.version);
      plugins.set(name, {
        id: name,
        name,
        source: "grok",
        enabled: selected(selection?.enabled, name) && !selected(selection?.disabled, name),
        ...(version && PLUGIN_VERSION.test(version) ? { version } : {}),
      });
    }
  }
  return [...plugins.values()];
}

async function installedClaudePlugins(opts: HarnessScanOptions) {
  const installed: ClaudePlugin[] = [];
  const records = await claudePlugins(opts);
  for (const [folder, entries] of Map.groupBy(records, (entry) => entry.installPath)) {
    if (!NodePath.isAbsolute(folder)) continue;
    const stat = await NodeFSP.stat(folder).catch(() => undefined);
    if (!stat?.isDirectory()) continue;
    const manifest = entries.some((entry) => entry.disabled === undefined)
      ? await pluginManifest(NodePath.join(folder, ".claude-plugin", "plugin.json"))
      : undefined;
    for (const entry of entries) {
      installed.push({ ...entry, disabled: entry.disabled ?? manifest?.defaultEnabled === false });
    }
  }
  return installed;
}

export async function scanHarnessPlugins(
  opts: HarnessScanOptions,
): Promise<PacHarnessPluginsReport> {
  const [claude, plugins, grok] = await Promise.all([
    installedClaudePlugins(opts),
    codexPlugins(opts),
    grokPlugins(opts),
  ]);
  plugins.push(...grok);
  for (const [id, installs] of Map.groupBy(claude, (plugin) => plugin.id)) {
    const name = PLUGIN_ID.exec(id)?.[1];
    if (!name) continue;
    const version = installs[0]!.version;
    plugins.push({
      id,
      name,
      source: "claude",
      enabled: installs.some((install) => !install.disabled),
      ...(installs.every((install) => install.projectOnly) ? { projectOnly: true } : {}),
      ...(version &&
      PLUGIN_VERSION.test(version) &&
      installs.every((entry) => entry.version === version)
        ? { version }
        : {}),
    });
  }
  plugins.sort((a, b) => a.id.localeCompare(b.id) || a.source.localeCompare(b.source));
  return { plugins };
}

/** Every MCP server the Harnesses were given outside Pac, one row per name. */
export async function scanHarnessMcpServers(
  opts: HarnessScanOptions,
): Promise<PacHarnessMcpReport> {
  const found: FoundServer[] = [];
  const home = opts.home;

  const claudeFile = claudeConfigFile(opts);
  const claude = parseJsonLoose(await readText(claudeFile));
  if (isRecord(claude)) {
    found.push(
      ...readMcpMap(claude.mcpServers, { source: "claude", scope: "user", file: claudeFile }),
    );
    if (isRecord(claude.projects)) {
      for (const [project, settings] of Object.entries(claude.projects)) {
        if (!isRecord(settings)) continue;
        found.push(
          ...readMcpMap(settings.mcpServers, {
            source: "claude",
            scope: "project",
            file: claudeFile,
            project,
          }),
        );
      }
    }
  }
  for (const plugin of await claudePlugins(opts)) {
    for (const name of [".mcp.json", NodePath.join(".claude-plugin", "plugin.json")]) {
      const file = NodePath.join(plugin.installPath, name);
      const parsed = parseJsonLoose(await readText(file));
      if (!isRecord(parsed)) continue;
      const map = isRecord(parsed.mcpServers)
        ? parsed.mcpServers
        : name === ".mcp.json"
          ? parsed
          : undefined;
      found.push(
        ...readMcpMap(map, {
          source: "claude",
          scope: "plugin",
          file,
          plugin: plugin.id,
          ...(plugin.disabled ? { disabled: true } : {}),
        }),
      );
    }
  }

  const codexFile = NodePath.join(codexDir(opts), "config.toml");
  const codex = await readText(codexFile);
  if (codex) found.push(...readCodexMcp(codex, codexFile));

  const geminiFile = NodePath.join(home, ".gemini", "settings.json");
  const gemini = parseJsonLoose(await readText(geminiFile));
  if (isRecord(gemini)) {
    found.push(
      ...readMcpMap(gemini.mcpServers, { source: "gemini", scope: "user", file: geminiFile }),
    );
  }

  const cursorFile = NodePath.join(home, ".cursor", "mcp.json");
  const cursor = parseJsonLoose(await readText(cursorFile));
  if (isRecord(cursor)) {
    found.push(
      ...readMcpMap(cursor.mcpServers, { source: "cursor", scope: "user", file: cursorFile }),
    );
  }

  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const file = NodePath.join(home, ".config", "opencode", name);
    const parsed = parseJsonLoose(await readText(file));
    if (!isRecord(parsed) || !isRecord(parsed.mcp)) continue;
    for (const [server, entry] of Object.entries(parsed.mcp)) {
      if (!isRecord(entry)) continue;
      // OpenCode: { type: "local", command: [cmd, ...args] } or { type: "remote", url }.
      const command = Array.isArray(entry.command) ? entry.command.map(String) : [];
      const normalized =
        command.length > 0 ? { ...entry, command: command[0], args: command.slice(1) } : entry;
      const one = readMcpEntry(server, normalized, { source: "opencode", scope: "user", file });
      if (one) found.push(one);
    }
  }

  return { servers: mergeServers(found) };
}

function mergeServers(found: readonly FoundServer[]): PacHarnessMcpServer[] {
  const byName = new Map<string, PacHarnessMcpServer>();
  for (const entry of found) {
    const existing = byName.get(entry.name);
    if (existing) {
      // opencode.json and opencode.jsonc, or a plugin installed twice: one origin each.
      const same = (origin: PacHarnessOrigin) =>
        origin.source === entry.origin.source &&
        origin.scope === entry.origin.scope &&
        origin.project === entry.origin.project &&
        origin.plugin === entry.origin.plugin;
      if (!existing.origins.some(same)) existing.origins.push(entry.origin);
      continue;
    }
    byName.set(entry.name, {
      name: entry.name,
      transport: entry.transport,
      ...(entry.command ? { command: entry.command } : {}),
      ...(entry.url ? { url: entry.url } : {}),
      origins: [entry.origin],
    });
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** name and description from a SKILL.md's front matter. */
export function readSkillFrontmatter(text: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text);
  if (!match) return {};
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1]!);
  } catch {
    parsed = Object.fromEntries(
      match[1]!
        .split(/\r?\n/u)
        .map((line) => /^(name|description):\s*(.*)$/u.exec(line))
        .filter((line): line is RegExpExecArray => line !== null)
        .map((line) => [line[1], line[2]!.replace(/^["']|["']$/gu, "")]),
    );
  }
  if (!isRecord(parsed)) return {};
  const name = str(parsed.name);
  const description = str(parsed.description);
  return { ...(name ? { name } : {}), ...(description ? { description } : {}) };
}

/** The start of a SKILL.md, enough to hold its front matter. */
export async function readSkillHead(file: string): Promise<string | undefined> {
  let handle: NodeFSP.FileHandle | undefined;
  try {
    handle = await NodeFSP.open(file, "r");
    const buffer = Buffer.alloc(FRONTMATTER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, FRONTMATTER_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

interface FoundSkill {
  name: string;
  description?: string;
  origin: PacHarnessOrigin;
}

/** `<root>/<skill>/SKILL.md` for each folder (symlinks followed); hidden folders are skipped. */
async function skillsIn(
  root: string,
  origin: Omit<PacHarnessOrigin, "file">,
): Promise<FoundSkill[]> {
  let entries: string[];
  try {
    entries = (await NodeFSP.readdir(root)).filter((entry) => !entry.startsWith(".")).sort();
  } catch {
    return [];
  }
  const out: FoundSkill[] = [];
  for (const entry of entries.slice(0, MAX_SKILLS_PER_ROOT)) {
    const folder = NodePath.join(root, entry);
    const head = await readSkillHead(NodePath.join(folder, "SKILL.md"));
    if (head === undefined) continue;
    const meta = readSkillFrontmatter(head);
    out.push({
      name: meta.name ?? entry,
      ...(meta.description ? { description: meta.description } : {}),
      origin: { ...origin, file: folder },
    });
  }
  return out;
}

/** Every skill the Harnesses can load that was put there outside Pac, one row per name. */
export function skillRoots(
  opts: HarnessScanOptions,
): Array<[string, Omit<PacHarnessOrigin, "file">]> {
  const home = opts.home;
  return [
    [NodePath.join(claudeDir(opts), "skills"), { source: "claude", scope: "user" }],
    [NodePath.join(codexDir(opts), "skills"), { source: "codex", scope: "user" }],
    [NodePath.join(home, ".agents", "skills"), { source: "agents", scope: "user" }],
    [NodePath.join(home, ".gemini", "skills"), { source: "gemini", scope: "user" }],
    [NodePath.join(home, ".config", "opencode", "skills"), { source: "opencode", scope: "user" }],
    [NodePath.join(home, ".cursor", "skills"), { source: "cursor", scope: "user" }],
    [NodePath.join(home, ".pi/agent", "skills"), { source: "pi", scope: "user" }],
    [NodePath.join(home, ".qwen", "skills"), { source: "qwen", scope: "user" }],
    [NodePath.join(home, ".copilot", "skills"), { source: "copilot", scope: "user" }],
    [NodePath.join(home, ".config/goose", "skills"), { source: "goose", scope: "user" }],
    [NodePath.join(home, ".kimi", "skills"), { source: "kimi", scope: "user" }],
    [NodePath.join(home, ".kimi-code", "skills"), { source: "kimiCode", scope: "user" }],
    [NodePath.join(home, ".codeium/windsurf", "skills"), { source: "windsurf", scope: "user" }],
  ];
}

export async function scanHarnessSkills(opts: HarnessScanOptions): Promise<PacHarnessSkillsReport> {
  const roots = skillRoots(opts);
  for (const plugin of await claudePlugins(opts)) {
    roots.push([
      NodePath.join(plugin.installPath, "skills"),
      {
        source: "claude",
        scope: "plugin",
        plugin: plugin.id,
        ...(plugin.disabled ? { disabled: true } : {}),
      },
    ]);
  }
  const found = (await Promise.all(roots.map(([root, origin]) => skillsIn(root, origin)))).flat();
  // Native aliases of a PAC skill must not create a second key or bypass the off switch.
  const shared = NodePath.join(opts.home, ".pac", "skills", "shared");
  const canonical = await NodeFSP.realpath(shared).catch(() => shared);
  const visible = await Promise.all(
    found.map(async (entry) => {
      const target = await NodeFSP.realpath(entry.origin.file).catch(() => undefined);
      return target && NodePath.dirname(target) === canonical ? undefined : entry;
    }),
  );
  return { skills: mergeSkills(visible.filter((entry) => entry !== undefined)) };
}

function mergeSkills(found: readonly FoundSkill[]): PacHarnessSkill[] {
  const byName = new Map<string, PacHarnessSkill>();
  for (const entry of found) {
    const existing = byName.get(entry.name);
    if (existing) {
      // ~/.claude/skills often links to ~/.agents/skills: one folder, listed once per Harness.
      if (
        !existing.origins.some(
          (origin) => origin.source === entry.origin.source && origin.file === entry.origin.file,
        )
      ) {
        existing.origins.push(entry.origin);
      }
      if (!existing.description && entry.description) existing.description = entry.description;
      continue;
    }
    byName.set(entry.name, {
      name: entry.name,
      ...(entry.description ? { description: entry.description } : {}),
      origins: [entry.origin],
    });
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}
