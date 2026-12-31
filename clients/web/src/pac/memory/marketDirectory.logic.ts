import { MCP_SERVER_PRESETS, marketRepository } from "@t3tools/pac-contracts";
import {
  grokOnly,
  nativePlugins,
  pluginDescription,
  type NativePlugin,
} from "./nativePlugins.logic";
import {
  RECOMMENDED_COUNT,
  RECOMMENDED_PRESETS,
  SECTION_PREVIEW,
} from "../settings/connectorCatalog.logic";
import {
  EXTENSION_KINDS,
  extensionMatches,
  marketHighlights,
  popularFirst,
  type CuratedExtension,
  type ExtensionFilter,
} from "./extensionCatalog.logic";

export const marketTopics = [
  "work",
  "documents",
  "design",
  "dev",
  "knowledge",
  "data",
  "business",
  "finance",
  "life",
  "other",
] as const;
export type MarketTopic = (typeof marketTopics)[number];
export type MarketItem = CuratedExtension | NativePlugin;
export type MarketSort = "recommended" | "popular" | "latest";

const serviceAliases = new Map([
  ["monday-com", "monday"],
  ["huggingface-skills", "huggingface"],
  ["grafana-mcp", "grafana"],
]);
const services = new Map(MCP_SERVER_PRESETS.map((preset) => [preset.id, preset]));
// Pin by local recipe key. A feed entry with a similar display name must not inherit a placement.
const picks: Partial<Record<MarketTopic, readonly string[]>> = {
  work: [
    "mcp:gmail",
    "mcp:google-drive",
    "mcp:google-calendar",
    "mcp:notion",
    "mcp:slack",
    "plugin:outlook",
    "mcp:asana",
    "mcp:trello",
    "plugin:teams",
    "mcp:linear",
    "mcp:atlassian",
    "mcp:dropbox",
    "mcp:clickup",
    "mcp:todoist",
    "plugin:outlook-calendar",
    "plugin:onedrive",
    "plugin:sharepoint",
    "plugin:n8n",
  ],
  documents: [
    "skill:docx",
    "skill:xlsx",
    "skill:pptx",
    "mcp:google-sheets",
    "mcp:google-docs",
    "mcp:google-slides",
    "skill:pdf",
    "skill:doc-coauthoring",
    "cli:pandoc",
    "skill:internal-comms",
  ],
  design: [
    "mcp:figma",
    "mcp:canva",
    "mcp:miro",
    "mcp:elevenlabs",
    "mcp:kling",
    "mcp:tripo",
    "mcp:mobbin",
    "mcp:gamma",
    "plugin:runway",
    "plugin:higgsfield",
    "plugin:adobe",
    "plugin:magicpath",
    "plugin:chatcut",
    "plugin:creative-production",
    "plugin:hyperframes",
    "cli:ffmpeg",
    "cli:magick",
    "skill:frontend-design",
    "skill:canvas-design",
    "skill:remotion",
    "skill:transcribe",
    "skill:speech",
  ],
  dev: [
    "mcp:github",
    "mcp:gitlab",
    "mcp:vercel",
    "mcp:cloudflare",
    "mcp:sentry",
    "mcp:supabase",
    "mcp:playwright",
    "mcp:chrome-devtools",
    "plugin:build-ios-apps",
    "plugin:build-macos-apps",
    "plugin:build-web-apps",
    "plugin:test-android-apps",
    "plugin:game-studio",
    "plugin:plugin-eval",
    "plugin:openai-developers",
  ],
  knowledge: [
    "mcp:perplexity",
    "mcp:exa",
    "mcp:brave-search",
    "mcp:firecrawl",
    "mcp:deepwiki",
    "mcp:context7",
    "skill:openai-docs",
    "mcp:fetch",
    "plugin:zotero",
    "plugin:consensus",
    "plugin:life-science-research",
  ],
  data: [
    "mcp:posthog",
    "mcp:amplitude",
    "plugin:datadog",
    "plugin:tableau",
    "mcp:grafana",
    "mcp:mixpanel",
    "plugin:mixpanel-headless",
    "plugin:snowflake",
    "plugin:databricks",
    "plugin:data-analytics",
    "plugin:build-web-data-visualization",
    "skill:jupyter-notebook",
    "cli:jq",
    "cli:sqlite3",
    "cli:psql",
  ],
  business: [
    "plugin:shopify",
    "mcp:hubspot",
    "mcp:mailchimp",
    "plugin:google-ads",
    "mcp:buffer",
    "plugin:tiktok-for-business",
    "plugin:ahrefs",
    "plugin:openai-ads-conversions",
  ],
  finance: ["mcp:stripe", "mcp:paypal", "mcp:xero", "mcp:square", "mcp:coingecko", "mcp:ramp"],
  life: ["mcp:google-maps", "mcp:instacart", "mcp:amap", "mcp:baidu-map", "mcp:kiwi"],
  other: [
    "skill:brainstorming",
    "skill:writing-plans",
    "mcp:time",
    "mcp:memory",
    "cli:rg",
    "cli:fd",
  ],
};
const placements = new Map(
  marketTopics.flatMap((topic) =>
    (picks[topic] ?? []).map((key, index) => [key, { topic, index }] as const),
  ),
);

function topicFor(item: MarketItem): MarketTopic {
  const placement = placements.get(item.key);
  if (placement) return placement.topic;
  if (item.kind === "plugin") return marketTopics.find((value) => value === item.topic) ?? "other";
  if (item.kind === "mcp") {
    const service = services.get(item.preset.id);
    if (!service) return "other";
    return service.category === "google" ? "work" : service.category;
  }
  const name = item.kind === "cli" ? item.command : item.name;
  if (/(?:^|-)(?:docx?|pdf|xlsx|pptx|markdown|md2pdf|document|slides)(?:-|$)/iu.test(name))
    return "documents";
  if (/(?:^|-)(?:design|figma|remotion|video|image|audio|yt-dlp|diagram)(?:-|$)/iu.test(name))
    return "design";
  if (/(?:^|-)(?:sql|bigquery|database|analytics|postgres|databases)(?:-|$)/iu.test(name))
    return "data";
  if (item.kind === "cli") return "dev";
  if (/^(?:notion|slack|teams|outlook|meeting)-/iu.test(name)) return "work";
  if (/(?:^|-)(?:marketing|seo|sales|ads|pricing)(?:-|$)/iu.test(name)) return "business";
  switch (marketRepository(item.url)) {
    case "coreyhaines31/marketingskills":
    case "phuryn/pm-skills":
      return "business";
    case "google/skills":
    case "github/awesome-copilot":
    case "microsoft/skills":
    case "wshobson/agents":
    case "flutter/skills":
      return "dev";
    default:
      return item.key === "skill:" + item.name ? "dev" : "other";
  }
}

export function marketDirectory(entries: CuratedExtension[], stars: Record<string, number>) {
  // Services configured in PAC often publish an OAuth URL, not a GitHub repository.
  // Keep the repository threshold for community downloads and remote discoveries.
  const ranked = popularFirst(entries, stars);
  const byKey = new Map(ranked.map((item) => [item.key, item]));
  const apps = entries.filter((item) => item.kind === "mcp" && services.has(item.preset.id));
  const community = ranked.filter((item) => item.kind !== "mcp" || !services.has(item.preset.id));
  // Give the built-in connection priority, with other installation options in
  // its detail view. A feed entry must never inherit a plugin install command.
  const byService = new Map<string, NativePlugin>();
  const connections = new Map<string, Extract<CuratedExtension, { kind: "mcp" }>>();
  const builtins = new Map(
    entries.flatMap((item) =>
      item.kind === "mcp" && (services.has(item.preset.id) || item.key === "mcp:playwright")
        ? [[item.preset.id, item] as const]
        : [],
    ),
  );
  for (const plugin of nativePlugins) {
    const id = serviceAliases.get(plugin.name) ?? plugin.name;
    const service = builtins.get(id);
    if (
      service &&
      (byKey.has(service.key) || services.has(service.preset.id)) &&
      !byService.has(service.key)
    ) {
      byService.set(service.key, plugin);
      connections.set(plugin.key, service);
    }
  }
  const listings: MarketItem[] = [
    ...apps.map((app) => byKey.get(app.key) ?? app),
    ...nativePlugins.filter((entry) => !connections.has(entry.key) && !grokOnly(entry)),
    // The reviewed here.now publisher ships a standalone Skill. Its Cursor
    // manifest is not a valid Grok package. Never make this exception by title.
    ...entries.filter(
      (item) =>
        item.key === "skill:here-now" &&
        item.url === "https://github.com/heredotnow/skill/tree/main/here-now" &&
        !byKey.has(item.key),
    ),
    ...marketHighlights(
      EXTENSION_KINDS.filter((k) => k !== "plugin").map((kind) =>
        community.filter((entry) => entry.kind === kind),
      ),
    ),
  ];
  const sections = new Map<MarketTopic, MarketItem[]>();
  for (const item of listings) {
    const topic = topicFor(item);
    const items = sections.get(topic) ?? [];
    items.push(item);
    sections.set(topic, items);
  }
  const position = (item: MarketItem) => placements.get(item.key)?.index ?? listings.length;
  for (const items of sections.values()) {
    items.sort((a, b) => position(a) - position(b));
  }
  return { listings, sections, byService, connections };
}

export function marketOverview(
  directory: ReturnType<typeof marketDirectory>,
  installed: (item: MarketItem) => boolean,
) {
  const featured = [
    ...RECOMMENDED_PRESETS,
    "trello",
    "elevenlabs",
    "google-sheets",
    "asana",
    "kling",
    "mobbin",
    "hubspot",
  ]
    .flatMap((id) => directory.listings.find((entry) => entry.key === "mcp:" + id) ?? [])
    .filter((item) => !installed(item))
    .slice(0, RECOMMENDED_COUNT);
  const sections = marketTopics.flatMap((topic) => {
    const all = directory.sections.get(topic) ?? [];
    const items = all.filter((item) => !featured.includes(item)).slice(0, SECTION_PREVIEW);
    return items.length
      ? [{ topic, items, total: all.length > items.length ? all.length : undefined }]
      : [];
  });
  return { featured, sections };
}

// The public directory lists services, not downloadable Manus packages.
// Pin the corresponding local ids so unrelated community results cannot claim a match.
// https://manus.im/features/connectors (2026-12-19)
export const manusServices = [
  ["Gmail", "mcp:gmail"],
  ["Outlook", "plugin:outlook"],
  ["Google Calendar", "mcp:google-calendar"],
  ["Google Drive", "mcp:google-drive"],
  ["Dropbox", "mcp:dropbox"],
  ["Google Sheets", "mcp:google-sheets"],
  ["Tableau", "plugin:tableau"],
  ["Slack", "mcp:slack"],
  ["ElevenLabs", "mcp:elevenlabs"],
  ["Notion", "mcp:notion"],
  ["Asana", "mcp:asana"],
  ["monday.com", "mcp:monday"],
  ["GitHub", "mcp:github"],
  ["Cloudflare", "mcp:cloudflare"],
  ["Linear", "mcp:linear"],
  ["Atlassian", "mcp:atlassian"],
  ["ClickUp", "mcp:clickup"],
  ["Sentry", "mcp:sentry"],
  ["Vercel", "mcp:vercel"],
  ["Shopify", "plugin:shopify"],
  ["Firecrawl", "mcp:firecrawl"],
  ["n8n", "plugin:n8n"],
  ["Apify", "mcp:apify"],
  ["HubSpot", "mcp:hubspot"],
  ["Stripe", "mcp:stripe"],
  ["PayPal", "mcp:paypal"],
  ["Xero", "mcp:xero"],
  ["Make", "mcp:make"],
  ["Mailchimp", "mcp:mailchimp"],
  ["Tripo AI", "mcp:tripo"],
  ["Intercom", "mcp:intercom"],
  ["Figma", "mcp:figma"],
  ["Webflow", "mcp:webflow"],
  ["Mobbin", "mcp:mobbin"],
  ["Airtable", "mcp:airtable"],
  ["Supabase", "mcp:supabase"],
  ["Canva", "mcp:canva"],
  ["Todoist", "mcp:todoist"],
  ["Ahrefs", "plugin:ahrefs"],
  ["Kling AI", "mcp:kling"],
  ["Neon", "mcp:neon"],
  ["Wix", "mcp:wix"],
  ["HeyGen", "mcp:heygen"],
  ["Miro", "mcp:miro"],
  ["Google Ads", "plugin:google-ads"],
  ["Buffer", "mcp:buffer"],
  ["WordPress", "plugin:wordpress-com"],
  ["Jotform", "mcp:jotform"],
  ["TikTok Ads", "plugin:tiktok-for-business"],
  ["Calendly", "mcp:calendly"],
  ["Klaviyo", "mcp:klaviyo"],
  ["Square", "mcp:square"],
  ["Trello", "mcp:trello"],
  ["Datadog", "plugin:datadog"],
  ["Amplitude", "mcp:amplitude"],
  ["Snowflake", "plugin:snowflake"],
  ["Runway", "plugin:runway"],
  ["Netlify", "mcp:netlify"],
  ["Attio", "mcp:attio"],
  ["Postman", "mcp:postman"],
  ["Smartsheet", "plugin:smartsheet"],
  ["Lucid", "mcp:lucid"],
  ["Google Maps", "mcp:google-maps"],
  ["Gusto", "plugin:gusto"],
  ["Clay", "plugin:clay"],
  ["Zoho", "mcp:zoho-mail"],
  ["Ashby", "plugin:ashby"],
  ["Ramp", "mcp:ramp"],
  ["Typeform", "mcp:typeform"],
  ["PostHog", "mcp:posthog"],
  ["PagerDuty", "plugin:pagerduty"],
  ["Braze", "mcp:braze"],
  ["Context7", "mcp:context7"],
  ["Wolfram", "plugin:wolfram"],
  ["CoinGecko", "mcp:coingecko"],
  ["Databricks", "plugin:databricks"],
  ["Instacart", "mcp:instacart"],
] as const;

const manusKeys = new Set<string>(manusServices.map(([, key]) => key));

export function directoryQuery(query: string) {
  const text = query.trim().normalize("NFKC").toLowerCase();
  if (text === "codex") return { source: "codex", term: "" } as const;
  const prefix = /^(manus|grok\s*bot|gork\s*bot)(?:\s+|$)/u.exec(text);
  if (!prefix) return { source: undefined, term: text };
  return {
    source: prefix[1] === "manus" ? "manus" : "grok",
    term: text.slice(prefix[0].length),
  } as const;
}

export function marketResults(
  directory: ReturnType<typeof marketDirectory>,
  topic: MarketTopic | "all",
  kind: ExtensionFilter,
  sort: MarketSort,
  query: string,
  labels: Record<ExtensionFilter, string>,
  translate?: (message: string) => string,
) {
  const source: readonly MarketItem[] =
    kind === "plugin"
      ? nativePlugins.filter(
          (item) =>
            (directory.connections.has(item.key) || !grokOnly(item)) &&
            (topic === "all" || topicFor(directory.connections.get(item.key) ?? item) === topic),
        )
      : topic === "all"
        ? directory.listings
        : (directory.sections.get(topic) ?? []);
  const { source: requested, term } = directoryQuery(query);
  const matches = source.filter((item) => {
    if (kind !== "all" && kind !== item.kind) return false;
    if (!term && !requested) return true;
    const plugin = item.kind === "plugin" ? item : directory.byService.get(item.key);
    if (requested === "grok" && !plugin?.grokPage) return false;
    if (requested === "codex" && !plugin?.targets.some((target) => target.host === "codex"))
      return false;
    if (
      requested === "manus" &&
      !manusKeys.has(directory.connections.get(item.key)?.key ?? item.key)
    )
      return false;
    if (!term) return true;
    const service = item.kind === "mcp" ? services.get(item.preset.id) : undefined;
    const nativeLabel =
      plugin && kind !== "mcp"
        ? [
            labels.plugin,
            plugin.targets.map((target) => target.name).join(" "),
            translate && pluginDescription(plugin, translate),
            plugin.grokPage && "Grok Bot",
            plugin.name === "tiktok-for-business" && "TikTok for Business",
          ]
            .filter(Boolean)
            .join(" ")
        : "";
    if (
      plugin &&
      kind === "all" &&
      item.kind === "mcp" &&
      extensionMatches(plugin, term, nativeLabel)
    )
      return true;
    return extensionMatches(
      item,
      term,
      [labels[item.kind], service?.title, service?.description, nativeLabel].join(" "),
    );
  });
  if (sort === "latest")
    return matches.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  if (sort === "popular") return matches.sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0));
  if (!term) return matches;
  const relevance = (item: MarketItem) => {
    const name = item.title.normalize("NFKC").toLowerCase();
    if (
      name === term ||
      (item.kind === "cli" && item.command === term) ||
      (item.kind === "mcp" && item.preset.id === term)
    )
      return 0;
    if (name.startsWith(term)) return 1;
    return name.includes(term) ? 2 : 3;
  };
  return matches.sort((a, b) => relevance(a) - relevance(b));
}
