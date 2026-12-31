import {
  BUSINESS_CENTRAL_MCP_URL,
  MCP_SERVER_NAME,
  type PacHarnessPlugin,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";
import { directRepository, type Listing, type Repository } from "./extensionCatalog.logic";
import catalog from "./nativePlugins.json";

// The remote discovery feed has no access to these recipes. Only a reviewed,
// bundled index may contribute selectors or pinned source coordinates.
type Host = PacHarnessPlugin["source"];
interface RecordFromIndex {
  name: string;
  title?: string;
  topic?: string;
  updatedAt?: string;
  codex?: boolean;
  codexApi?: boolean;
  grok?: string;
  grokId?: string;
  publisher?: string;
  cursor?: string;
  cursorPage?: string;
  grokPage?: string;
  claude?: string;
  endpoint?: string;
  skills?: string;
}

export interface PluginTarget {
  readonly host: Host;
  readonly name: string;
  readonly url: string;
  readonly command: string;
  readonly apiCommand?: string;
  readonly directory: string;
}

export interface PluginServer {
  readonly name: string;
  readonly url: string;
  readonly docs?: string;
  readonly setupName?: string;
}

export interface NativePlugin extends Listing {
  readonly kind: "plugin";
  readonly name: string;
  readonly topic: string;
  readonly targets: readonly PluginTarget[];
  readonly grokPage?: string;
  readonly cursorPage?: string;
  readonly server?: PluginServer;
  /** Standard skills PAC can install itself, from the default branch of the publisher's repository. */
  readonly skills?: Repository;
}

const slug = /^[a-z0-9][a-z0-9._-]{0,127}$/iu;
const sha = /^[a-f0-9]{40}$/u;

export function pinnedSource(value: string) {
  const match = /^([^@]+)@([a-f0-9]{40})(?:#(.+))?$/u.exec(value);
  if (!match) return;
  const [, repo, revision, path] = match;
  if (!repo || repo.split("/").length !== 2 || !repo.split("/").every((s) => slug.test(s))) return;
  if (path && !path.split("/").every((s) => s === ".github" || slug.test(s))) return;
  return "https://github.com/" + repo + "/tree/" + revision + (path ? "/" + path : "");
}

function targetsFor(entry: RecordFromIndex) {
  const targets: PluginTarget[] = [];
  if (!slug.test(entry.name)) return targets;
  const published = catalog.revisions.codex;
  if (entry.codex && sha.test(published)) {
    targets.push({
      name: entry.name,
      host: "codex",
      url:
        "https://github.com/openai/plugins/blob/" + published + "/.agents/plugins/marketplace.json",
      // Codex reserves these marketplaces. Adding openai/plugins manually fails.
      command: "codex plugin add " + entry.name + "@openai-curated-remote",
      ...(entry.codexApi
        ? { apiCommand: "codex plugin add " + entry.name + "@openai-api-curated" }
        : {}),
      directory: "OpenAI",
    });
  }
  const repo = entry.grok ?? entry.publisher ?? entry.cursor;
  const source = repo && pinnedSource(repo);
  if (source) {
    targets.push({
      name: entry.name,
      host: "grok",
      url: source,
      command: 'grok plugin install "' + repo + '" --trust',
      directory: entry.grok ? "xAI" : entry.publisher ? "GitHub" : "Cursor",
    });
  }
  const url = entry.claude && pinnedSource(entry.claude);
  if (url) {
    targets.push({
      name: entry.name,
      host: "claude",
      url,
      command: "claude plugin install " + entry.name + "@claude-plugins-official",
      directory: "Anthropic",
    });
  }
  return targets;
}

export function installedTarget(
  name: string,
  host: Host,
  installed: readonly PacHarnessPlugin[] | undefined,
) {
  const matches = (plugin: PacHarnessPlugin) => {
    if (plugin.source !== host) return false;
    if (host === "codex")
      return (
        plugin.id === name + "@openai-curated" ||
        plugin.id === name + "@openai-curated-remote" ||
        plugin.id === name + "@openai-api-curated"
      );
    if (host === "claude") return plugin.id === name + "@claude-plugins-official";
    return plugin.id === (byName.get(name)?.grokId ?? name);
  };
  return installed?.find((plugin) => plugin.enabled && matches(plugin)) ?? installed?.find(matches);
}

// Prefer an enabled installation when the same app is installed in several hosts.
export function installedPlugin(
  item: NativePlugin,
  installed: readonly PacHarnessPlugin[] | undefined,
) {
  let disabled: PacHarnessPlugin | undefined;
  for (const target of item.targets) {
    const match = installedTarget(target.name, target.host, installed);
    if (match?.enabled) return match;
    disabled ??= match;
  }
  return disabled;
}

const descriptions: Readonly<Record<string, string>> = {
  onedrive: msg("Search, read and share your files."),
  agentmail: msg("Read, search and draft your mail."),
  calcom: msg("Check availability and book meetings."),
  "monday-crm": msg("Read and update CRM records."),
  "grafana-mcp": msg("Search dashboards, metrics and logs."),
  "posthog-mcp": msg("Query product analytics, flags and errors."),
  "mixpanel-headless": msg("Query events, funnels and retention."),
  "code-review": msg("Review a change for defects and missing tests."),
  coderabbit: msg("Review a change for defects and missing tests."),
  qodo: msg("Review a change for defects and missing tests."),
  circleci: msg("See pipelines, builds and job logs."),
  "codex-security": msg("Scan code for security issues."),
  "openai-developers": msg("Find official OpenAI platform documentation."),
  "openai-ads-conversions": msg("Review ad campaigns and performance."),
  "build-web-apps": msg("Build interactive web components."),
  magicpath: msg("Build interactive web components."),
  higgsfield: msg("Generate and edit images and videos."),
  "creative-production": msg("Generate and edit images and videos."),
  remotion: msg("Write video compositions with Remotion markup."),
  "build-with-wordpress": msg("Create posts and manage your site."),
  "google-analytics": msg("Query events, funnels and retention."),
  "data-analytics": msg("Explore data and dashboards."),
  "build-web-data-visualization": msg("Explore data and dashboards."),
  smartsheet: msg("Plan projects, assign tasks and track progress."),
  clay: msg("Find people and companies, manage sequences."),
  "17track": msg("Track parcels and check delivery updates."),
  ahrefs: msg("Research keywords, traffic and backlinks."),
  gusto: msg("Review pay runs and employee records."),
  ashby: msg("Find candidates, interviews and open roles."),
  pagerduty: msg("Review incidents and on-call schedules."),
  databricks: msg("Run SQL queries and analyze data."),
  "build-ios-apps": msg("Build and debug iOS apps."),
  "build-macos-apps": msg("Build and debug macOS apps."),
  "test-android-apps": msg("Run and inspect Android app tests."),
  expo: msg("Build and test mobile apps."),
  zotero: msg("Find papers and manage citations."),
  consensus: msg("Find papers and manage citations."),
  hyperframes: msg("Turn HTML into video."),
  "plugin-eval": msg("Test and compare plugin behavior."),
  outlook: msg("Search, read and send Outlook email."),
  "outlook-calendar": msg("Check availability and schedule meetings."),
  "outlook-email": msg("Search, read and send Outlook email."),
  teams: msg("Find conversations and share updates in Teams."),
  sharepoint: msg("Search team sites and shared documents."),
  zoom: msg("Find meetings and review recordings."),
  datadog: msg("Investigate logs, metrics and traces."),
  shopify: msg("Build and manage Shopify stores."),
  "google-ads": msg("Review ad campaigns and performance."),
  "tiktok-for-business": msg("Analyze TikTok Ads campaigns."),
  "wordpress-com": msg("Create posts and manage your site."),
  n8n: msg("Build and run workflows on your n8n instance."),
  tableau: msg("Explore data and dashboards."),
  snowflake: msg("Work with data and SQL in Snowflake."),
  "snowflake-cortex-code": msg("Work with data and SQL in Snowflake."),
  runway: msg("Generate and edit images and videos."),
  "product-design": msg("Explore design options and build interfaces."),
  wolfram: msg("Compute answers and explore mathematical questions."),
};

const names: Readonly<Record<string, string>> = {
  datadog: "Datadog",
  "monday-crm": "monday CRM",
  "grafana-mcp": "Grafana",
  "posthog-mcp": "PostHog MCP",
  calcom: "Cal.com",
  "snowflake-cortex-code": "Snowflake Cortex Code",
  "tiktok-for-business": "TikTok Ads",
  snowflake: "Snowflake",
  "zoho-crm": "Zoho CRM",
  "netlify-skills": "Netlify Skills",
  "wonder-film": "Wonder Film",
  "shopify-ai-toolkit": "Shopify AI Toolkit",
  "customer-io": "Customer.io (MCP)",
  pagerduty: "PagerDuty",
};

// Some services issue a workspace-specific URL. Never use the vendor homepage,
// a templated URL or a host's private proxy as an MCP endpoint.
const microsoft = {
  name: "microsoft-365",
  url: "https://workiq.svc.cloud.microsoft/mcp",
  docs: "https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/mcp/overview",
};
const services = new Map<string, Omit<PluginServer, "name"> & { name?: string }>([
  [
    "whatsapp-business",
    {
      url: "https://mcp.facebook.com/whatsapp_business_tools",
      docs: "https://github.com/meta/agentic-tools",
    },
  ],
  [
    "oracle-fusion-cloud-erp",
    {
      url: "",
      setupName: "Oracle Integration",
      docs: "https://docs.oracle.com/en/cloud/paas/application-integration/aiagents/discover-integrations-tools-from-mcp-clients.html",
    },
  ],
  [
    "sap-s4hana-cloud",
    {
      url: "",
      setupName: "SAP Integration Suite",
      docs: "https://help.sap.com/docs/integration-suite/isuite-integrations-and-apis/configure-mcp-server-access-using-internal-authentication-xsuaa",
    },
  ],
  [
    "business-central",
    {
      url: BUSINESS_CENTRAL_MCP_URL,
      docs: "https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/ai/use-mcp-server-non-microsoft",
    },
  ],
  ["jerry-insurance", { url: "https://mcp.jerry.ai/mcp", docs: "https://mcp.jerry.ai/docs" }],
  ["atscale", { url: "", docs: "https://www.atscale.com/resource/connect-openai-to-atscale/" }],
  [
    "checkmarx",
    { url: "", docs: "https://docs.checkmarx.com/en/34965-659697-checkmarx-mcp-server.html" },
  ],
  [
    "dynamics-365-sales",
    {
      url: "",
      docs: "https://learn.microsoft.com/en-us/dynamics365/sales/developer/connect-sales-mcp-server-agent365-tooling-gateway",
    },
  ],
  // Infobip has separate servers for each product. Let the user select
  // their own scope instead of implicitly enabling a messaging product.
  [
    "infobip-mcp",
    {
      url: "",
      docs: "https://www.infobip.com/docs/developer-resources/developer-tools/mcp-servers",
    },
  ],
  ["workday", { url: "", docs: "https://developer.workday.com/mcp/quick-start" }],
  [
    "sumup",
    {
      url: "https://mcp.sumup.com/mcp",
      docs: "https://developer.sumup.com/tools/llms/agent-skills/",
    },
  ],
  ["outlook", microsoft],
  ["teams", microsoft],
  ["outlook-calendar", microsoft],
  ["sharepoint", microsoft],
  ["onedrive", microsoft],
  ["tableau", { url: "https://mcp.tableau.com", docs: "https://tableau.github.io/tableau-mcp/" }],
  [
    "wordpress-com",
    {
      url: "https://public-api.wordpress.com/wpcom/v2/mcp/v1",
      docs: "https://developer.wordpress.com/docs/mcp/",
    },
  ],
  [
    "datadog",
    {
      url: "https://mcp.datadoghq.com/v1/mcp",
      docs: "https://docs.datadoghq.com/mcp_server/setup/",
    },
  ],
  [
    "runway",
    { url: "https://dev.runwayml.com/mcp", docs: "https://docs.dev.runwayml.com/guides/mcp/" },
  ],
  [
    "smartsheet",
    {
      url: "https://mcp.smartsheet.com",
      docs: "https://developers.smartsheet.com/ai-mcp/smartsheet/install-the-smartsheet-mcp-server",
    },
  ],
  [
    "pagerduty",
    {
      url: "https://mcp.pagerduty.com/mcp",
      docs: "https://pagerduty.github.io/pagerduty-mcp-server/docs/remote-server/setup",
    },
  ],
  [
    "shopify",
    { url: "https://setup.shopify.com/mcp", docs: "https://shopify.dev/docs/api/shopify-mcp" },
  ],
  ["n8n", { url: "", docs: "https://docs.n8n.io/advanced-ai/accessing-n8n-mcp-server/" }],
  [
    "snowflake",
    {
      url: "",
      docs: "https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-mcp",
    },
  ],
  [
    "databricks",
    { url: "", docs: "https://docs.databricks.com/aws/en/agents/mcp-tools/databricks-sql" },
  ],
  [
    "google-ads",
    {
      url: "",
      docs: "https://developers.google.com/google-ads/api/docs/developer-toolkit/mcp-server",
    },
  ],
]);

function setupServer(entry: RecordFromIndex): NativePlugin["server"] {
  const service = services.get(entry.name);
  if (service) return { name: entry.name, ...service };
  if (!entry.endpoint || !MCP_SERVER_NAME.test(entry.name)) return;
  if (!/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[a-zA-Z0-9._/-]*)?$/u.test(entry.endpoint))
    return;
  return { name: entry.name, url: entry.endpoint };
}

function skillSource(entry: RecordFromIndex): Repository | undefined {
  const [title = "", path] = entry.skills?.split("#") ?? [];
  if (directRepository(title)?.title !== title) return;
  if (!path) return { title };
  return path.split("/").every((s) => s === ".github" || slug.test(s))
    ? { title, folder: { path } }
    : undefined;
}

function readNative(entry: RecordFromIndex, alias?: RecordFromIndex): NativePlugin {
  const name = entry.name;
  const targets = [...targetsFor(entry), ...(alias ? targetsFor(alias) : [])];
  const route = entry.grokPage ?? alias?.grokPage;
  const grokPage =
    route &&
    /^(?:connector|plugins\/[a-zA-Z0-9_-]+)\/[a-zA-Z0-9._-]+$/u.test(route) &&
    (route.endsWith("/" + name) || route.endsWith("/" + alias?.name))
      ? "https://grok.com/marketplace/" + route
      : undefined;
  const cursorPage =
    entry.cursorPage &&
    /^[a-z0-9._-]+\/[a-z0-9._-]+$/iu.test(entry.cursorPage) &&
    entry.cursorPage.endsWith("/" + name)
      ? "https://cursor.com/marketplace/" + entry.cursorPage
      : undefined;
  const server = setupServer(entry) ?? (alias && setupServer(alias));
  const skills = skillSource(entry) ?? (alias && skillSource(alias));
  const url = targets[0]?.url ?? cursorPage ?? server?.docs ?? server?.url;
  if (!url) throw new Error("Missing plugin source for " + name);
  const updatedAt = entry.updatedAt ?? alias?.updatedAt;
  const title = Object.hasOwn(names, name) ? names[name] : entry.title;
  const hosts = targets.map(({ host }) =>
    host === "claude" ? "Claude Code" : host === "codex" ? "Codex" : "Grok",
  );
  return {
    name,
    title: title ?? name.replace(/[-_]+/gu, " ").replace(/\b\w/gu, (c) => c.toUpperCase()),
    key: "plugin:" + name,
    kind: "plugin",
    topic: entry.topic ?? "other",
    targets,
    ...(server ? { server } : {}),
    ...(skills ? { skills } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(grokPage ? { grokPage } : {}),
    ...(cursorPage ? { cursorPage } : {}),
    url,
    description: [
      ...(server || skills ? ["PAC"] : []),
      ...hosts,
      ...(cursorPage ? ["Cursor"] : []),
    ].join(" / "),
  };
}

// Alternate package IDs for the same app on different hosts. Keep the exact
// installation identifier in each target, even when the display name is shared.
const aliases = new Map([
  ["notion", "notion-workspace"],
  ["atlassian", "atlassian-rovo"],
  ["outlook", "outlook-email"],
  ["shopify", "shopify-store"],
  ["shopify-ai-toolkit", "shopify-plugin"],
  ["semgrep", "semgrep-plugin"],
  ["aikido", "aikido-cursor-plugin"],
  ["appwrite", "appwrite-plugin"],
  ["hostinger", "hostinger-cursor-plugin"],
  ["mintlify", "mintlify-cursor-plugin"],
  ["sourcegraph", "sourcegraph-cursor-plugin"],
  ["boltz", "boltz-api-cli"],
  ["netlify", "netlify-skills"],
]);
const byName = new Map<string, RecordFromIndex>(
  catalog.plugins.map((entry) => [entry.name, entry]),
);
const grouped = new Set([...aliases].filter(([name]) => byName.has(name)).map(([, id]) => id));

export const nativePlugins = catalog.plugins
  .filter((entry) => !grouped.has(entry.name))
  .map((entry) => readNative(entry, byName.get(aliases.get(entry.name) ?? "")));

/** Nothing PAC, Codex, Claude Code or Cursor can use. The marketplace leaves these out. */
export function grokOnly(item: NativePlugin) {
  return (
    !item.server &&
    !item.skills &&
    !item.cursorPage &&
    item.targets.every((target) => target.host === "grok")
  );
}

export function pluginDescription(item: NativePlugin, translate: (message: string) => string) {
  const text = Object.hasOwn(descriptions, item.name) && descriptions[item.name];
  return text ? translate(text) : item.description;
}
