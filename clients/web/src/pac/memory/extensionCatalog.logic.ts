import {
  MARKET_MIN_STARS,
  MARKET_STARS,
  marketRepository,
  MCP_SERVER_PRESETS,
  PAC_CLI_INSTALL_CATALOG,
  type McpServerPreset,
  marketCompanions,
  marketPreset,
  marketSkillUrl,
  marketCliCommand,
  marketCliPackage,
  cliInstallPlan,
  type PacCliToolsReport,
  type MarketCatalog,
  type MarketMcp,
} from "@t3tools/pac-contracts";
import { mSource, msg } from "gt-react";
import { matchesServer, serverStatus } from "../settings/connectorStatus.logic";
import type { NativePlugin } from "./nativePlugins.logic";
import type { AiosInventory } from "./useAiosInventory";
import { cliDescriptions, skillSources } from "./extensionSources";

export const EXTENSION_KINDS = ["mcp", "skill", "cli", "plugin"] as const;
export type ExtensionKind = (typeof EXTENSION_KINDS)[number];
export const isExtensionKind = (kind: string): kind is (typeof EXTENSION_KINDS)[number] =>
  EXTENSION_KINDS.some((value) => value === kind);
export type ExtensionFilter = (typeof EXTENSION_KINDS)[number] | "all";

export interface Listing {
  readonly stars?: number;
  readonly installs?: number | undefined;
  readonly updatedAt?: string;
  readonly key: string;
  readonly title: string;
  readonly description: string;
  readonly url: string;
}

export type CuratedExtension = Listing &
  (
    | { readonly kind: "mcp"; readonly preset: McpServerPreset }
    | { readonly kind: "cli"; readonly command: string; readonly id: string }
    | { readonly kind: "skill"; readonly name: string; readonly companions: readonly string[] }
  );
export type Repository = { title: string; folder?: { branch?: string; path: string } };

const github = "https://github.com/";
const connectorSources: Readonly<Record<string, string>> = {
  github: "github/github-mcp-server",
  stripe: "stripe/agent-toolkit",
  atlassian: "atlassian/atlassian-mcp-server",
  posthog: "posthog/posthog",
  context7: "upstash/context7",
  cloudflare: "cloudflare/mcp-server-cloudflare",
  "cloudflare-docs": "cloudflare/mcp-server-cloudflare",
  neon: "neondatabase/mcp-server-neon",
  grafana: "grafana/mcp-grafana",
  exa: "exa-labs/exa-mcp-server",
  tavily: "tavily-ai/tavily-mcp",
  huggingface: "huggingface/hf-mcp-server",
};

function localMcp(
  id: string,
  title: string,
  description: string,
  path: string,
  command: string,
  ...args: string[]
): McpServerPreset {
  return {
    id,
    title,
    description,
    docsUrl: github + path,
    category: "dev",
    connect: { transport: "stdio", command, args },
  };
}

const mcpServers = [
  localMcp(
    "playwright",
    "Playwright",
    msg("Automate a browser with an isolated profile."),
    "microsoft/playwright-mcp",
    "npx",
    "-y",
    "@playwright/mcp@latest",
    "--isolated",
    "--headless",
  ),
  localMcp(
    "chrome-devtools",
    "Chrome DevTools",
    msg("Inspect web pages and measure performance."),
    "ChromeDevTools/chrome-devtools-mcp",
    "npx",
    "-y",
    "chrome-devtools-mcp@latest",
    "--isolated",
    "--headless",
    "--no-usage-statistics",
  ),
  localMcp(
    "sequential-thinking",
    "Sequential Thinking",
    msg("Break a problem into steps and revisit decisions."),
    "modelcontextprotocol/servers/tree/main/src/sequentialthinking",
    "npx",
    "-y",
    "@modelcontextprotocol/server-sequential-thinking",
  ),
  localMcp(
    "memory",
    "Memory",
    msg("Maintain a separate knowledge graph on this computer."),
    "modelcontextprotocol/servers/tree/main/src/memory",
    "npx",
    "-y",
    "@modelcontextprotocol/server-memory",
  ),
  localMcp(
    "time",
    "Time",
    msg("Look up and convert times across time zones."),
    "modelcontextprotocol/servers/tree/main/src/time",
    "uvx",
    "mcp-server-time",
  ),
  localMcp(
    "fetch",
    "Fetch",
    msg("Retrieve web pages and convert them to Markdown."),
    "modelcontextprotocol/servers/tree/main/src/fetch",
    "uvx",
    "mcp-server-fetch",
  ),
];

export function curatedExtensions(
  translate: (message: string) => string = mSource,
  localizePreset: (preset: McpServerPreset) => McpServerPreset = (preset) => preset,
): CuratedExtension[] {
  const connectors = [
    ...mcpServers.map((preset) => ({ ...preset, description: translate(preset.description) })),
    ...MCP_SERVER_PRESETS.map(localizePreset),
  ];
  const entries: CuratedExtension[] = [];
  for (const preset of connectors) {
    const source = connectorSources[preset.id];
    entries.push({
      kind: "mcp",
      key: "mcp:" + preset.id,
      title: preset.title,
      description: preset.description,
      url: source ? github + source : preset.docsUrl,
      preset,
    });
  }
  for (const { id, command, name, repo } of PAC_CLI_INSTALL_CATALOG) {
    entries.push({
      kind: "cli",
      key: "cli:" + id,
      title: name,
      description: translate(cliDescriptions[id] ?? command),
      url: github + repo,
      command,
      id,
    });
  }
  for (const [name, title, path, description] of skillSources) {
    entries.push({
      kind: "skill",
      companions: companionKeys(marketCompanions(name)),
      key: "skill:" + name,
      title,
      description: translate(description),
      url: github + path,
      name,
    });
  }
  return entries;
}

export function popularFirst(
  entries: readonly CuratedExtension[],
  counts: Readonly<Record<string, number>> = {},
) {
  // ACO installs skills by name and CLIs by command. Prefer the curated
  // recipe when a second source would install to the same destination.
  const seen = new Set<string>();
  return entries
    .flatMap((item) => {
      const repo = marketRepository(item.url);
      if (!repo) return [];
      const stars = counts[repo] ?? MARKET_STARS[repo];
      if (typeof stars !== "number" || !Number.isSafeInteger(stars) || stars < MARKET_MIN_STARS)
        return [];
      const name =
        item.kind === "skill" ? item.name : item.kind === "cli" ? item.command : item.title;
      const key = item.kind + ":" + name.trim().toLowerCase();
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ ...item, stars }];
    })
    .sort((a, b) => b.stars - a.stars);
}

/** Show the highest-ranked item from each repository before repeating a source. */
export function marketHighlights(groups: readonly CuratedExtension[][]) {
  const columns = groups.map((group) => {
    const occurrences = new Map<string, number>();
    const rounds: CuratedExtension[][] = [];
    for (const item of group) {
      const source = marketRepository(item.url) ?? item.key;
      const round = occurrences.get(source) ?? 0;
      (rounds[round] ??= []).push(item);
      occurrences.set(source, round + 1);
    }
    return rounds.flat();
  });
  const results: CuratedExtension[] = [];
  const longest = Math.max(0, ...columns.map((column) => column.length));
  for (let index = 0; index < longest; index++) {
    for (const column of columns) {
      const item = column[index];
      if (item) results.push(item);
    }
  }
  return results;
}

function repositoryUrl(repository: unknown, fallback: string) {
  if (typeof repository !== "string") return fallback;
  const url = github + repository;
  return marketRepository(url) === repository ? url : fallback;
}

export function extensionMatches(
  item: CuratedExtension | NativePlugin,
  query: string,
  category = "",
) {
  const id = item.kind === "cli" ? item.command : "";
  // Match repository paths and pasted URLs without treating every project hosted by GitHub
  // (including those under github/awesome-copilot) as a GitHub integration.
  const repo = marketRepository(item.url);
  const source =
    !repo || /\/|github\.com/iu.test(query) ? item.url : repo.replace(/^github\//u, "");
  const key = item.kind === "skill" ? "skill:" + item.name : item.key;
  const identifiers = [item.title, key, id, source, category]
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();
  const description = item.description.normalize("NFKC").toLowerCase();
  return query
    .trim()
    .normalize("NFKC")
    .toLowerCase()
    .split(/\s+/u)
    .every((word) => {
      if (identifiers.includes(word)) return true;
      if (!description.includes(word)) return false;
      // Keep partial names and Chinese text searchable, but don't find "Figma" in "ConfigMaps".
      return (
        !/^[a-z]+$/u.test(word) ||
        description.split(/[^a-z]+/u).some((part) => part.startsWith(word))
      );
    });
}

export function directRepository(term: string): Repository | undefined {
  const link = term.trim().replace(/\/$/u, "");
  if (marketSkillUrl(link) && link.includes("/tree/")) {
    const [owner, name, , branch, ...path] = link.slice(github.length).split("/");
    if (branch) return { title: owner + "/" + name, folder: { branch, path: path.join("/") } };
  }
  const title = term
    .trim()
    .replace(/^https:\/\/github\.com\//iu, "")
    .replace(/\/$/u, "")
    .replace(/\.git$/iu, "");
  if (/^[a-z\d][a-z\d-]{0,38}\/[a-z\d._-]{1,100}$/i.test(title) && marketSkillUrl(github + title))
    return { title };
}

export function companionKeys(refs: { mcpIds: string[]; cliIds: string[] }) {
  return [
    ...new Set([...refs.mcpIds.map((id) => "mcp:" + id), ...refs.cliIds.map((id) => "cli:" + id)]),
  ];
}

export function marketServer(server: MarketMcp): CuratedExtension | undefined {
  const preset = marketPreset(server);
  if (!preset) return;
  return {
    kind: "mcp",
    key: "mcp:" + preset.id,
    title: preset.title,
    description: preset.description,
    preset,
    url: repositoryUrl(server.repository, preset.docsUrl),
    updatedAt: server.updatedAt,
  };
}

export function readMarket(data: unknown) {
  if (
    !data ||
    typeof data !== "object" ||
    !("skills" in data) ||
    !Array.isArray(data.skills) ||
    !("mcps" in data) ||
    !Array.isArray(data.mcps) ||
    !("clis" in data) ||
    !Array.isArray(data.clis)
  )
    throw new Error("Invalid market catalog");
  const catalog = data as MarketCatalog;
  const entries: CuratedExtension[] = [];
  for (const skill of catalog.skills) {
    if (
      !skill ||
      typeof skill.name !== "string" ||
      !/^[a-z\d][\w-]{0,63}$/iu.test(skill.name) ||
      typeof skill.gitUrl !== "string" ||
      !marketSkillUrl(skill.gitUrl) ||
      typeof skill.description !== "string" ||
      !Array.isArray(skill.cliIds) ||
      !Array.isArray(skill.mcpIds) ||
      !skill.cliIds.every((id) => typeof id === "string") ||
      !skill.mcpIds.every((id) => typeof id === "string")
    )
      continue;
    // Older cached feeds point at a subfolder removed when this skill moved to the repo root.
    const url =
      skill.gitUrl === "https://github.com/blader/humanizer/tree/main/skills/humanizer"
        ? "https://github.com/blader/humanizer"
        : skill.gitUrl;
    entries.push({
      kind: "skill",
      key: "skill:" + url,
      title: skill.name,
      name: skill.name,
      description: skill.description,
      url,
      companions: companionKeys(skill),
      updatedAt: skill.updatedAt,
      installs: skill.installs,
    });
  }
  for (const server of catalog.mcps) {
    const entry = server && marketServer(server);
    if (entry) entries.push(entry);
  }
  for (const tool of catalog.clis) {
    // Older feeds included the tree-sitter C library instead of the CLI.
    const id = tool?.id === "brew:tree-sitter" ? "brew:tree-sitter-cli" : tool?.id;
    const pkg = typeof id === "string" && marketCliPackage(id);
    if (
      !pkg ||
      typeof tool.command !== "string" ||
      !/^[a-z\d][\w.-]*$/iu.test(tool.command) ||
      typeof tool.description !== "string"
    )
      continue;
    const prefix =
      pkg.manager === "brew"
        ? "https://formulae.brew.sh/formula/"
        : "https://www.npmjs.com/package/";
    entries.push({
      kind: "cli",
      id,
      title: pkg.name,
      command: marketCliCommand(pkg, tool.command),
      key: "cli:" + id,
      url: repositoryUrl(tool.repository, prefix + pkg.name),
      description: tool.description,
      installs: tool.installs,
      updatedAt: tool.updatedAt,
    });
  }
  return entries.filter(
    (item) =>
      typeof item.updatedAt === "string" &&
      (item.installs === undefined || Number.isSafeInteger(item.installs)),
  );
}

function connectionKey(connect: McpServerPreset["connect"]) {
  // A local package may expose distinct tools depending on its arguments and environment.
  return connect.transport === "stdio" ? JSON.stringify(connect) : connect.url;
}

export function mergeMarket(local: CuratedExtension[], remote: CuratedExtension[]) {
  const entries = new Map(local.map((item) => [item.key, item]));
  const skills = new Map(
    local.filter((item) => item.kind === "skill").map((item) => [item.url, item]),
  );
  const endpoints = new Map(
    local.flatMap((item) =>
      item.kind === "mcp" ? [[connectionKey(item.preset.connect), item.key] as const] : [],
    ),
  );
  const aliases = new Map<string, string>();
  for (const item of remote) {
    if (item.kind !== "mcp") continue;
    const endpoint = connectionKey(item.preset.connect);
    const match = endpoints.get(endpoint);
    if (!match) endpoints.set(endpoint, item.key);
    else if (match !== item.key) aliases.set(item.key, match);
  }
  const packages = new Set(
    PAC_CLI_INSTALL_CATALOG.flatMap((item) => ["npm:" + item.npm, "brew:" + item.brew]),
  );
  for (const entry of remote) {
    if (entry.kind === "cli" && packages.has(entry.id)) continue;
    if (aliases.has(entry.key)) continue;
    const item =
      entry.kind === "skill"
        ? {
            ...entry,
            companions: [...new Set(entry.companions.map((key) => aliases.get(key) ?? key))],
          }
        : entry;
    const known = item.kind === "skill" && skills.get(item.url);
    if (known && item.kind === "skill") {
      entries.set(known.key, {
        ...item,
        ...known,
        companions: [...new Set([...known.companions, ...item.companions])],
      });
    } else entries.set(item.key, item);
  }
  return [...entries.values()];
}

export function marketInstallPlan(id: string, report: PacCliToolsReport | undefined, os: string) {
  const platform = report?.platform ?? os;
  const builtIn = PAC_CLI_INSTALL_CATALOG.find((item) => item.id === id);
  const offered = report?.installPlans?.[id];
  if (
    builtIn?.brew &&
    platform === "linux" &&
    !offered?.canRun &&
    report?.marketManagers?.includes("brew")
  ) {
    id = "brew:" + builtIn.brew;
  }
  const plan = cliInstallPlan(id, platform);
  if (!plan) return;
  const pkg = marketCliPackage(id);
  // Linux cloud images do not provide Homebrew or general sudo access.
  // Leave the project link available instead of copying an unusable command.
  if (platform === "linux" && pkg?.manager === "brew" && !report?.marketManagers?.includes("brew"))
    return;
  if (pkg) return { ...plan, id, canRun: report?.marketManagers?.includes(pkg.manager) === true };
  if (platform === "linux" && plan.command.startsWith("sudo ")) {
    if (report?.installPlans && offered?.command !== plan.command) return;
    return { id, command: plan.command.slice(5), canRun: false, administrator: true };
  }
  if (!report?.installPlans) return { ...plan, id };
  if (offered?.command !== plan.command) return;
  return { ...plan, id, canRun: offered.canRun && !plan.command.startsWith("sudo ") };
}

export function connectionState(
  name: string,
  target: string | McpServerPreset["connect"],
  inventory: AiosInventory,
) {
  const servers = inventory.servers.data?.servers ?? [];
  const connection =
    typeof target === "string" ? { transport: "http" as const, url: target } : target;
  // Tenant-specific connectors start with a blank URL. A matching display
  // name alone must never claim that a third-party account is connected.
  const matches = servers.filter((entry) => matchesServer(entry, connection));
  const server =
    matches.find((entry) => serverStatus(entry) === "connected") ??
    matches.find((entry) => entry.name === name) ??
    matches[0];
  if (!server) {
    if (
      servers.some((entry) => entry.name === name) ||
      inventory.harnessServers?.some((entry) => entry.name === name)
    )
      return "matched";
    return;
  }
  switch (serverStatus(server)) {
    case "removing":
      return "off";
    case "checking":
      return "configured";
    case "connected":
      return "connected";
    default:
      return "attention";
  }
}

export function detected(item: CuratedExtension, inventory: AiosInventory) {
  switch (item.kind) {
    case "cli": {
      const tool = inventory.cli.data?.tools.find(
        (entry) =>
          entry.id === item.id ||
          (entry.packageName && entry.source + ":" + entry.packageName === item.id) ||
          (entry.command === item.command && (!item.id.includes(":") || !entry.packageName)),
      );
      if (tool)
        return tool.auth?.state === "expired" || tool.auth?.state === "signed-out"
          ? "attention"
          : "installed";
      return;
    }
    case "mcp":
      return connectionState(item.preset.id, item.preset.connect, inventory);
    case "skill": {
      const skills = inventory.skills.data?.skills;
      const installed = skills?.find((skill) => skill.git === item.url);
      if (installed)
        return !installed.enabled
          ? "off"
          : installed.missingTools?.length
            ? "attention"
            : "installed";
      return skills?.some((skill) => skill.name === item.name) ||
        inventory.harnessSkills?.some((entry) => entry.name === item.name)
        ? "matched"
        : undefined;
    }
  }
}
