/** 08 MCP 工具管理: tool catalog, policies, call log, third-party MCP servers. */
import type { AppAction, AppSourceReference } from "./apps.ts";

export const TOOLS = {
  list: "/pac/tools", // GET -> { tools: ToolInfo[] }
  policy: (name: string) => `/pac/tools/${encodeURIComponent(name)}/policy`, // PUT ToolPolicy -> ToolInfo
  calls: "/pac/tools/calls", // GET -> { calls: ToolCallRecord[] }
  servers: "/pac/tools/servers", // GET/POST third-party MCP servers { name, url, headers? }
} as const;
export interface ToolInfo {
  name: string; // pac_<domain>_<action>
  description: string;
  source: "builtin" | "app" | "mcp" | "device";
  provider: string; // module / app id / server name / device id
  readOnly: boolean;
  /** null for an app that does not declare its guarantees. */
  action?: AppAction | null;
  enabled: boolean;
  approval: "never" | "by-policy" | "always";
  allowBots?: string[];
  /** 08 · 8.6: "pending" = definition new or changed, unusable until confirmed; "unavailable" = provider down. */
  state?: "ok" | "pending" | "unavailable";
  pendingReason?: "new" | "changed";
  health?: "ok" | "down" | "unknown";
}
export interface ToolPolicy {
  enabled?: boolean;
  approval?: ToolInfo["approval"];
  allowBots?: string[];
}
export interface ToolCallRecord {
  logId?: number;
  deliveryId?: string;
  deviceCallId?: string;
  reference?: AppSourceReference;
  issue?:
    | "version_conflict"
    | "version_required"
    | "app_update_required"
    | "control_changed"
    | "human_control";
  at: string;
  tool: string;
  threadId?: string;
  botId?: string;
  status: "ok" | "error" | "denied";
  durationMs: number;
}

/**
 * 08 MCP 工具管理: third-party MCP servers, definition review and usage. The base tool types (ToolInfo, ToolPolicy,
 * ToolCallRecord, TOOLS) stay in index.ts.
 */

export const TOOLKIT = {
  popular: "/pac/toolkit/popular",
  /** GET -> { servers: McpServerInfo[] } ; POST McpServerAdd -> McpServerDetail (registered) */
  servers: "/pac/tools/servers",
  /** POST McpServerAdd -> McpServerPreview (connects and lists tools, saves nothing) */
  validate: "/pac/tools/servers/validate",
  /** GET -> McpServerDetail ; DELETE -> { ok: true } (先停后撤: disabled first, then removed) */
  server: (name: string) => `/pac/tools/servers/${encodeURIComponent(name)}`,
  /** POST -> McpSyncResult (accepts new and changed definitions without changing call approvals) */
  sync: (name: string) => `/pac/tools/servers/${encodeURIComponent(name)}/sync`,
  /** POST -> ToolInfo (accept the tool's current definition) */
  confirm: (tool: string) => `/pac/tools/${encodeURIComponent(tool)}/confirm`,
  /** GET -> { usage: ToolUsage[] } ; per tool: GET /pac/tools/<name>/usage -> ToolUsage */
  usage: "/pac/tools/usage",
  toolUsage: (tool: string) => `/pac/tools/${encodeURIComponent(tool)}/usage`,
  /** GET -> McpOAuthConfig (where the browser comes back to, which preconfigured clients exist) */
  oauthConfig: "/pac/tools/oauth/config",
  /** POST McpOAuthStart -> McpOAuthSession (discovery, client registration, the sign-in page to open) */
  oauthStart: "/pac/tools/oauth/start",
  /** GET -> McpOAuthSession ; DELETE -> { ok: true } (cancel) */
  oauthSession: (id: string) => `/pac/tools/oauth/sessions/${encodeURIComponent(id)}`,
  /** POST { callbackUrl } -> McpOAuthSession: the App caught the redirect itself (loopback callback). */
  oauthComplete: "/pac/tools/oauth/complete",
  /** POST -> McpServerDetail: register the authorized server (先验后发: only after you saw its tools). */
  oauthRegister: (id: string) => `/pac/tools/oauth/sessions/${encodeURIComponent(id)}/register`,
  /** POST -> McpOAuthSession: sign in again for a connected server whose grant ran out. */
  oauthReauthorize: (server: string) =>
    `/pac/tools/servers/${encodeURIComponent(server)}/reauthorize`,
} as const;

/** Server names: letters, digits, "_" and "-", up to 64. */
export const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The Business Central server negotiates environment selection during initialize. */
export const BUSINESS_CENTRAL_MCP_URL = "https://mcp.businesscentral.dynamics.com";

/** Third-party server to add. Streamable HTTP directly; a command-line (stdio) server runs behind PAC's stdio bridge. */
export type McpServerAdd =
  | {
      name: string;
      transport: "http";
      url: string;
      /** e.g. { Authorization: "Bearer …" }. Stored encrypted on the computer, never returned. */
      headers?: Record<string, string>;
      /** Only when registering: who may use the tools (default: everyone). */
      allowBots?: string[];
    }
  | {
      name: string;
      transport: "stdio";
      command: string;
      args?: string[];
      cwd?: string;
      /** Environment for the command, e.g. { GITHUB_TOKEN: "…" }. Stored encrypted on the computer, never returned. */
      env?: Record<string, string>;
      allowBots?: string[];
    };

export interface McpToolPreview {
  name: string;
  description?: string;
  readOnly: boolean;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerPreview {
  name: string;
  transport: "http" | "stdio";
  valid: boolean;
  protocolVersion?: string;
  serverInfo?: { name?: string; version?: string };
  tools: McpToolPreview[];
}

export type ServerHealth = "ok" | "down" | "unknown";

export interface McpServerInfo {
  name: string;
  transport: "http" | "stdio";
  /** http: the endpoint; stdio: the command line (no env values). */
  endpoint: string;
  /** Header (http) or env (stdio) names whose values are stored server-side. Values are never returned. */
  secretNames: string[];
  toolCount: number;
  /** Enabled by the computer's tool policy. Older servers only return the total. */
  enabledToolCount?: number;
  health: ServerHealth;
  healthError?: string;
  checkedAt?: string;
  lastSyncAt?: string;
  /** Definitions still pending, including on older versions of ACO. */
  pendingTools: number;
  /** Set while removal is in progress or failed half-way: execution is already refused. */
  disabled?: boolean;
  /** "oauth": connected by signing in; PAC keeps and refreshes the token. */
  auth?: "oauth" | "token" | "none";
  /** OAuth grant expired or was revoked: sign in again (TOOLKIT.oauthReauthorize). */
  needsSignIn?: boolean;
  createdAt?: string;
}

export interface McpServerDetail extends McpServerInfo {
  tools: string[]; // PAC tool names, e.g. pac_mcp_github_create_issue
}

export interface McpSyncResult {
  name: string;
  toolCount: number;
  added: string[];
  changed: string[];
  removed: string[];
  /** PAC tool names that could not be accepted automatically. */
  pending: string[];
}

export interface ToolUsage {
  tool: string;
  count: number;
  failed: number;
  lastAt?: string;
  /** Threads that called it, most recent first. */
  threads: { threadId: string; botId?: string; count: number; lastAt: string }[];
}

/**
 * 可连接 presets. "oauth": sign in on the service's page (RFC 9728/8414 discovery, RFC 7591
 * self-registration, tokens kept and refreshed on the computer). "http"/"stdio" with `secret`:
 * paste one token. "http" without `secret`: public, nothing to sign in to.
 */
export interface McpServerPreset {
  /** Used as the server name (MCP_SERVER_NAME). */
  id: string;
  title: string;
  /** One line: what an agent can do with it. */
  description: string;
  docsUrl: string;
  /** Section on the 连接器 page. */
  category: McpPresetCategory;
  /** The single secret the user pastes (token presets only). */
  secret?: { label: string; placeholder?: string; helpUrl?: string };
  connect:
    | { transport: "http"; url: string; header?: string; valuePrefix?: string }
    | {
        transport: "stdio";
        command: string;
        args: string[];
        env?: string;
        /** Local setup values are entered by the user, never supplied by the catalog. */
        setup?: "nx" | "aws";
        /** Reviewed, bundled presets can require multiple encrypted environment values. */
        credentials?: readonly { name: string; field: "email" | "apiKey" | "apiPassword" }[];
        defaults?: Readonly<Record<string, string>>;
      }
    | {
        transport: "oauth";
        url: string;
        /** When present, the user selects the account's data center before sign-in. */
        regions?: readonly { code: string; url: string }[];
        scopes?: string[];
        /** "dcr": self-registration · "google": needs a Google client · "loopback": 127.0.0.1 only. */
        auth?: McpOAuthKind;
      };
}

export type McpOAuthKind = "dcr" | "google" | "loopback";

export type McpPresetCategory =
  | "work"
  | "google"
  | "design"
  | "dev"
  | "data"
  | "business"
  | "finance"
  | "knowledge"
  | "life";

/** Where an OAuth sign-in returns to: the control plane relays it to this computer (ingress). */
export const MCP_OAUTH_CALLBACK_PATH = "/oauth/callback";
/** For services that only accept loopback redirects; the Pac App listens there during a sign-in. */
export const MCP_OAUTH_LOOPBACK_PORT = 33418;
export const MCP_OAUTH_LOOPBACK_CALLBACK = `http://127.0.0.1:${MCP_OAUTH_LOOPBACK_PORT}/callback`;

export interface McpOAuthConfig {
  /** Public callback (https://<control plane>/hook/<serverId>/oauth/callback); absent when ingress is off. */
  callbackUrl?: string;
  loopbackCallbackUrl: string;
  /** A Google OAuth client is configured on this computer (PAC_GOOGLE_OAUTH_CLIENT_ID). */
  googleClient: boolean;
}

export interface McpOAuthStart {
  /** Server name (MCP_SERVER_NAME). */
  name: string;
  /** The MCP endpoint (Streamable HTTP). */
  url: string;
  scopes?: string[];
  auth?: McpOAuthKind;
  /** Your own OAuth client, for services without self-registration (and Google). */
  clientId?: string;
  clientSecret?: string;
}

export interface McpOAuthSession {
  id: string;
  name: string;
  url: string;
  /**
   * waiting: open `authorizeUrl` and sign in · authorized: signed in, `preview` lists the tools ·
   * registered: added · failed: see `error`.
   */
  status: "waiting" | "authorized" | "registered" | "failed";
  authorizeUrl: string;
  /** "public": the service returns to the control plane; "loopback": the App must catch 127.0.0.1. */
  callback: "public" | "loopback";
  redirectUri: string;
  /** The service's sign-in host, for "opening accounts.google.com…" style hints. */
  authHost: string;
  error?: string;
  preview?: McpServerPreview;
  /** Set when this signs in again for an existing server. */
  reauthorize?: boolean;
  expiresAt: string;
}

/** Builds the McpServerAdd for a token / public preset and the pasted secret. */
export function mcpServerFromPreset(
  preset: McpServerPreset,
  secret: string,
  credentials: Readonly<Record<string, string>> = {},
): McpServerAdd {
  const value = secret.trim();
  const connect = preset.connect;
  if (connect.transport === "oauth")
    throw new Error(`${preset.id} connects by signing in, not with a token.`);
  if (connect.transport === "http")
    return {
      name: preset.id,
      transport: "http",
      url: connect.url,
      ...(connect.header && value
        ? { headers: { [connect.header]: `${connect.valuePrefix ?? ""}${value}` } }
        : {}),
    };
  const env: Record<string, string> = connect.env ? { [connect.env]: value } : {};
  if (connect.setup === "aws") {
    const profile = credentials.AWS_PROFILE?.trim();
    const region = credentials.AWS_REGION?.trim();
    if (profile) env.AWS_PROFILE = profile;
    if (region) {
      env.AWS_REGION = region;
      env.AWS_DEFAULT_REGION = region;
    }
  }
  const cwd = connect.setup === "nx" ? credentials.workspace?.trim() : undefined;
  if (cwd && (!/^(?:\/(?!\/)|[a-z]:[\\/])/iu.test(cwd) || /[\r\n\0]/u.test(cwd))) {
    throw new Error("Expected an absolute project folder path.");
  }
  for (const { name } of connect.credentials ?? []) {
    const input = credentials[name];
    if (!input?.trim()) throw new Error(`Missing ${name} for ${preset.title}.`);
    env[name] = input;
  }
  return {
    name: preset.id,
    transport: "stdio",
    command: connect.command,
    args: [...connect.args],
    ...(cwd ? { cwd } : {}),
    ...(connect.defaults || Object.keys(env).length
      ? { env: { ...env, ...connect.defaults } }
      : {}),
  };
}

const oauth = (url: string, extra: { scopes?: string[]; auth?: McpOAuthKind } = {}) => ({
  transport: "oauth" as const,
  url,
  ...extra,
});

// Use the published OAuth addresses. Zoho's personal URLs contain a key in the path.
function zohoOAuth(product: "mail" | "crm" | "desk" | "books") {
  const suffixes = {
    US: "com",
    EU: "eu",
    IN: "in",
    AU: "com.au",
    CA: "ca",
    SA: "sa",
    JP: "jp",
    AE: "ae",
    SG: "sg",
    GB: "uk",
  };
  const endpoint = (suffix: string) => `https://${product}.zohomcp.${suffix}/mcp/message`;
  return {
    ...oauth(endpoint(suffixes.US)),
    regions: Object.entries(suffixes)
      // Books SG currently rejects initialization without offering OAuth.
      .filter(([code]) => product !== "books" || code !== "SG")
      .map(([code, suffix]) => ({ code, url: endpoint(suffix) })),
  };
}

const GOOGLE_GMAIL = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.modify",
];
const GOOGLE_CALENDAR = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
  "https://www.googleapis.com/auth/calendar.events.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];
const GOOGLE_DRIVE = [
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.file",
];

/** Built-in services. Availability and client registration depend on the provider and account. */
export const MCP_SERVER_PRESETS: readonly McpServerPreset[] = [
  // 办公协作
  {
    id: "notion",
    title: "Notion",
    description: "Read and write pages and databases.",
    docsUrl: "https://developers.notion.com/docs/mcp",
    category: "work",
    connect: oauth("https://mcp.notion.com/mcp"),
  },
  {
    id: "linear",
    title: "Linear",
    description: "Manage issues and projects.",
    docsUrl: "https://linear.app/docs/mcp",
    category: "work",
    connect: oauth("https://mcp.linear.app/mcp"),
  },
  {
    id: "atlassian",
    title: "Jira & Confluence",
    description: "Search and update Jira issues and Confluence pages.",
    docsUrl:
      "https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/",
    category: "work",
    connect: oauth("https://mcp.atlassian.com/v1/mcp"),
  },
  {
    id: "slack",
    title: "Slack",
    description: "Read channel messages and post for you.",
    docsUrl: "https://docs.slack.dev/ai/slack-mcp-server/",
    category: "work",
    connect: oauth("https://mcp.slack.com/mcp", {
      scopes: ["channels:history", "channels:read", "groups:history", "chat:write"],
    }),
  },
  {
    id: "monday",
    title: "monday.com",
    description: "Read and update boards and items.",
    docsUrl: "https://developer.monday.com/apps/docs/mondaycom-mcp-integration",
    category: "work",
    connect: oauth("https://mcp.monday.com/mcp"),
  },
  {
    id: "clickup",
    title: "ClickUp",
    description: "Manage tasks, lists and docs.",
    docsUrl: "https://help.clickup.com/hc/en-us/articles/33335772678423",
    category: "work",
    connect: oauth("https://mcp.clickup.com/mcp"),
  },
  {
    id: "airtable",
    title: "Airtable",
    description: "Read and write bases, tables and records.",
    docsUrl: "https://support.airtable.com/docs/using-the-airtable-mcp-server",
    category: "work",
    connect: oauth("https://mcp.airtable.com/mcp"),
  },
  {
    id: "todoist",
    title: "Todoist",
    description: "Read and add tasks and projects.",
    docsUrl: "https://github.com/Doist/todoist-ai",
    category: "work",
    connect: oauth("https://ai.todoist.net/mcp"),
  },
  {
    id: "granola",
    title: "Granola",
    description: "Search your meeting notes.",
    docsUrl: "https://docs.granola.ai/help-center/sharing/integrations/mcp",
    category: "work",
    connect: oauth("https://mcp.granola.ai/mcp"),
  },
  {
    id: "canva",
    title: "Canva",
    description: "Find, create and export designs.",
    docsUrl: "https://www.canva.dev/docs/mcp/",
    category: "design",
    connect: oauth("https://mcp.canva.com/mcp"),
  },
  {
    id: "gamma",
    title: "Gamma",
    description: "Create presentations, documents and pages.",
    docsUrl: "https://developers.gamma.app/docs/mcp",
    category: "design",
    connect: oauth("https://mcp.gamma.app/mcp", { auth: "loopback" }),
  },
  {
    id: "zapier",
    title: "Zapier",
    description: "Run actions in the apps you set up in Zapier.",
    docsUrl: "https://zapier.com/mcp",
    category: "work",
    connect: oauth("https://mcp.zapier.com/api/mcp/mcp"),
  },
  // Google
  {
    id: "gmail",
    title: "Gmail",
    description: "Read, search and draft your mail.",
    docsUrl: "https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server",
    category: "google",
    connect: oauth("https://gmailmcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: GOOGLE_GMAIL,
    }),
  },
  {
    id: "google-calendar",
    title: "Google Calendar",
    description: "Read your schedule and add events.",
    docsUrl: "https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server",
    category: "google",
    connect: oauth("https://calendarmcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: GOOGLE_CALENDAR,
    }),
  },
  {
    id: "google-drive",
    title: "Google Drive",
    description: "Search, read and create files.",
    docsUrl: "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server",
    category: "google",
    connect: oauth("https://drivemcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: GOOGLE_DRIVE,
    }),
  },
  // 开发
  {
    id: "github",
    title: "GitHub",
    description: "Read and write repositories, issues and pull requests.",
    docsUrl: "https://github.com/github/github-mcp-server",
    category: "dev",
    connect: oauth("https://api.githubcopilot.com/mcp/", { scopes: ["repo", "read:org"] }),
  },
  {
    id: "gitlab",
    title: "GitLab",
    description: "Read projects, issues and merge requests.",
    docsUrl: "https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/",
    category: "dev",
    connect: oauth("https://gitlab.com/api/v4/mcp"),
  },
  {
    id: "sentry",
    title: "Sentry",
    description: "Look into errors, issues and releases.",
    docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
    category: "dev",
    connect: oauth("https://mcp.sentry.dev/mcp"),
  },
  {
    id: "vercel",
    title: "Vercel",
    description: "See projects, deployments and logs.",
    docsUrl: "https://vercel.com/docs/mcp/vercel-mcp",
    category: "dev",
    connect: oauth("https://mcp.vercel.com", { auth: "loopback" }),
  },
  {
    id: "netlify",
    title: "Netlify",
    description: "Create, deploy and manage sites.",
    docsUrl: "https://docs.netlify.com/build/build-with-ai/netlify-mcp-server/",
    category: "dev",
    connect: oauth("https://netlify-mcp.netlify.app/mcp"),
  },
  {
    id: "cloudflare",
    title: "Cloudflare",
    description: "Manage Workers, DNS, storage and more.",
    docsUrl:
      "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
    category: "dev",
    connect: oauth("https://mcp.cloudflare.com/mcp"),
  },
  {
    id: "supabase",
    title: "Supabase",
    description: "Query databases and manage projects.",
    docsUrl: "https://supabase.com/docs/guides/getting-started/mcp",
    category: "dev",
    connect: oauth("https://mcp.supabase.com/mcp"),
  },
  {
    id: "neon",
    title: "Neon",
    description: "Manage Postgres projects, branches and queries.",
    docsUrl: "https://neon.com/docs/ai/neon-mcp-server",
    category: "dev",
    connect: oauth("https://mcp.neon.tech/mcp"),
  },
  {
    id: "posthog",
    title: "PostHog",
    description: "Query product analytics, flags and errors.",
    docsUrl: "https://posthog.com/docs/model-context-protocol",
    category: "data",
    connect: oauth("https://mcp.posthog.com/mcp"),
  },
  {
    id: "huggingface",
    title: "Hugging Face",
    description: "Search models, datasets, papers and Spaces.",
    docsUrl: "https://huggingface.co/settings/mcp",
    category: "dev",
    connect: oauth("https://huggingface.co/mcp"),
  },
  // 商业
  {
    id: "stripe",
    title: "Stripe",
    description: "Look up customers, payments and invoices.",
    docsUrl: "https://docs.stripe.com/mcp",
    category: "finance",
    connect: oauth("https://mcp.stripe.com"),
  },
  {
    id: "paypal",
    title: "PayPal",
    description: "Invoices, orders, payments and disputes.",
    docsUrl: "https://developer.paypal.com/tools/mcp-server/",
    category: "finance",
    connect: oauth("https://mcp.paypal.com/mcp"),
  },
  {
    id: "square",
    title: "Square",
    description: "Payments, orders, catalog and customers.",
    docsUrl: "https://developer.squareup.com/docs/mcp",
    category: "finance",
    connect: oauth("https://mcp.squareup.com/sse", { auth: "loopback" }),
  },
  {
    id: "intercom",
    title: "Intercom",
    description: "Search conversations and contacts.",
    docsUrl: "https://developers.intercom.com/docs/guides/mcp",
    category: "business",
    connect: oauth("https://mcp.intercom.com/mcp", { auth: "loopback" }),
  },
  {
    id: "webflow",
    title: "Webflow",
    description: "Edit sites, pages and CMS content.",
    docsUrl: "https://developers.webflow.com/mcp/reference/overview",
    category: "business",
    connect: oauth("https://mcp.webflow.com/mcp"),
  },
  {
    id: "wix",
    title: "Wix",
    description: "Manage sites, stores and bookings.",
    docsUrl: "https://dev.wix.com/docs/sdk/articles/use-the-wix-mcp/about-the-wix-mcp",
    category: "business",
    connect: oauth("https://mcp.wix.com/mcp"),
  },
  // 资料与搜索
  {
    id: "exa",
    title: "Exa",
    description: "Search the web and read pages.",
    docsUrl: "https://docs.exa.ai/reference/exa-mcp",
    category: "knowledge",
    connect: oauth("https://mcp.exa.ai/mcp"),
  },
  {
    id: "context7",
    title: "Context7",
    description: "Up-to-date docs for libraries and frameworks.",
    docsUrl: "https://context7.com/",
    category: "knowledge",
    connect: oauth("https://mcp.context7.com/mcp"),
  },
  {
    id: "deepwiki",
    title: "DeepWiki",
    description: "Ask questions about public GitHub repositories.",
    docsUrl: "https://docs.devin.ai/work-with-devin/deepwiki-mcp",
    category: "knowledge",
    connect: { transport: "http", url: "https://mcp.deepwiki.com/mcp" },
  },
  {
    id: "microsoft-learn",
    title: "Microsoft Learn",
    description: "Search Microsoft's official documentation.",
    docsUrl: "https://learn.microsoft.com/en-us/training/support/mcp",
    category: "knowledge",
    connect: { transport: "http", url: "https://learn.microsoft.com/api/mcp" },
  },
  // 办公协作 (added 2026-11-21)
  {
    id: "basecamp",
    title: "Basecamp",
    description: "Read and update projects, to-dos and messages.",
    docsUrl: "https://basecamp.com",
    category: "work",
    connect: oauth("https://mcp.basecamp.com/mcp"),
  },
  {
    id: "dropbox",
    title: "Dropbox",
    description: "Search, read and share your files.",
    docsUrl: "https://www.dropbox.com",
    category: "work",
    connect: oauth("https://mcp.dropbox.com/mcp", { auth: "loopback" }),
  },
  {
    id: "shortcut",
    title: "Shortcut",
    description: "Manage stories, epics and iterations.",
    docsUrl: "https://www.shortcut.com",
    category: "work",
    connect: oauth("https://mcp.shortcut.com/mcp", { auth: "loopback" }),
  },
  {
    id: "productboard",
    title: "Productboard",
    description: "Read feedback, features and roadmaps.",
    docsUrl: "https://www.productboard.com",
    category: "work",
    connect: oauth("https://mcp.productboard.com/mcp"),
  },
  {
    id: "calendly",
    title: "Calendly",
    description: "See event types and booked meetings.",
    docsUrl: "https://calendly.com",
    category: "work",
    connect: oauth("https://mcp.calendly.com"),
  },
  {
    id: "cal-com",
    title: "Cal.com",
    description: "Check availability and book meetings.",
    docsUrl: "https://cal.com",
    category: "work",
    connect: oauth("https://mcp.cal.com/mcp"),
  },
  {
    id: "fireflies",
    title: "Fireflies",
    description: "Search meeting transcripts and summaries.",
    docsUrl: "https://fireflies.ai",
    category: "work",
    connect: oauth("https://api.fireflies.ai/mcp"),
  },
  {
    id: "tldv",
    title: "tl;dv",
    description: "Find meetings, transcripts and highlights.",
    docsUrl: "https://tldv.io",
    category: "work",
    connect: oauth("https://mcp.tldv.io/mcp"),
  },
  {
    id: "jotform",
    title: "Jotform",
    description: "Create forms and read submissions.",
    docsUrl: "https://www.jotform.com",
    category: "work",
    connect: oauth("https://mcp.jotform.com/"),
  },
  {
    id: "tally",
    title: "Tally",
    description: "Create forms and read responses.",
    docsUrl: "https://tally.so",
    category: "work",
    connect: oauth("https://api.tally.so/mcp"),
  },
  {
    id: "make",
    title: "Make",
    description: "Run and manage your Make scenarios.",
    docsUrl: "https://www.make.com",
    category: "work",
    connect: oauth("https://mcp.make.com"),
  },
  {
    id: "pipedream",
    title: "Pipedream",
    description: "Use thousands of app actions through Pipedream.",
    docsUrl: "https://pipedream.com",
    category: "work",
    connect: oauth("https://mcp.pipedream.net/v2"),
  },
  // 设计与创作 (added 2026-11-21)
  {
    id: "figma",
    title: "Figma",
    description: "Read files, frames and layout for building designs.",
    docsUrl: "https://github.com/GLips/Figma-Context-MCP",
    category: "design",
    secret: {
      label: "Personal access token",
      placeholder: "figd_…",
      helpUrl: "https://www.figma.com/developers/api#access-tokens",
    },
    connect: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "figma-developer-mcp", "--stdio"],
      env: "FIGMA_API_KEY",
    },
  },
  {
    id: "miro",
    title: "Miro",
    description: "Read and create boards, stickies and diagrams.",
    docsUrl: "https://miro.com",
    category: "design",
    connect: oauth("https://mcp.miro.com/"),
  },
  {
    id: "lucid",
    title: "Lucid",
    description: "Find and create Lucidchart diagrams.",
    docsUrl: "https://lucid.co",
    category: "design",
    connect: oauth("https://mcp.lucid.app/mcp"),
  },
  {
    id: "framer",
    title: "Framer",
    description: "Edit Framer sites and CMS content.",
    docsUrl: "https://www.framer.com",
    category: "design",
    connect: oauth("https://mcp.framer.com/mcp"),
  },
  {
    id: "excalidraw",
    title: "Excalidraw",
    description: "Draw hand-drawn style diagrams.",
    docsUrl: "https://excalidraw.com",
    category: "design",
    connect: { transport: "http", url: "https://mcp.excalidraw.com/mcp" },
  },
  {
    id: "heygen",
    title: "HeyGen",
    description: "Make videos with AI avatars.",
    docsUrl: "https://www.heygen.com",
    category: "design",
    connect: oauth("https://mcp.heygen.com/mcp/v1/"),
  },
  {
    id: "vimeo",
    title: "Vimeo",
    description: "Manage and search your videos.",
    docsUrl: "https://vimeo.com",
    category: "design",
    connect: oauth("https://mcp.vimeo.com/mcp"),
  },
  {
    id: "lovable",
    title: "Lovable",
    description: "Build and change apps in Lovable.",
    docsUrl: "https://lovable.dev",
    category: "design",
    connect: oauth("https://mcp.lovable.dev/mcp", { auth: "loopback" }),
  },
  // 开发 (added 2026-11-21)
  {
    id: "prisma",
    title: "Prisma",
    description: "Create and manage Prisma Postgres databases.",
    docsUrl: "https://www.prisma.io",
    category: "dev",
    connect: oauth("https://mcp.prisma.io/mcp"),
  },
  {
    id: "railway",
    title: "Railway",
    description: "Deploy services and read logs.",
    docsUrl: "https://railway.com",
    category: "dev",
    connect: oauth("https://mcp.railway.com"),
  },
  {
    id: "digitalocean",
    title: "DigitalOcean",
    description: "Manage apps, droplets and databases.",
    docsUrl: "https://www.digitalocean.com",
    category: "dev",
    connect: oauth("https://mcp.digitalocean.com/mcp"),
  },
  {
    id: "postman",
    title: "Postman",
    description: "Work with collections, APIs and environments.",
    docsUrl: "https://www.postman.com",
    category: "dev",
    connect: oauth("https://mcp.postman.com/mcp"),
  },
  {
    id: "buildkite",
    title: "Buildkite",
    description: "See pipelines, builds and job logs.",
    docsUrl: "https://buildkite.com",
    category: "dev",
    connect: oauth("https://mcp.buildkite.com/mcp"),
  },
  {
    id: "semgrep",
    title: "Semgrep",
    description: "Scan code for security issues.",
    docsUrl: "https://semgrep.dev",
    category: "dev",
    connect: oauth("https://mcp.semgrep.ai/mcp"),
  },
  {
    id: "jam",
    title: "Jam",
    description: "Read bug reports with logs and recordings.",
    docsUrl: "https://jam.dev",
    category: "dev",
    connect: oauth("https://mcp.jam.dev/mcp"),
  },
  {
    id: "replicate",
    title: "Replicate",
    description: "Run open-source AI models.",
    docsUrl: "https://replicate.com",
    category: "dev",
    connect: oauth("https://mcp.replicate.com/mcp"),
  },
  {
    id: "sanity",
    title: "Sanity",
    description: "Query and edit structured content.",
    docsUrl: "https://www.sanity.io",
    category: "dev",
    connect: oauth("https://mcp.sanity.io"),
  },
  {
    id: "contentful",
    title: "Contentful",
    description: "Manage entries, assets and content types.",
    docsUrl: "https://www.contentful.com",
    category: "dev",
    connect: oauth("https://mcp.contentful.com/mcp"),
  },
  {
    id: "launchdarkly",
    title: "LaunchDarkly",
    description: "Manage feature flags.",
    docsUrl: "https://launchdarkly.com",
    category: "dev",
    connect: oauth("https://mcp.launchdarkly.com/mcp"),
  },
  // 数据与监控 (added 2026-11-21)
  {
    id: "mixpanel",
    title: "Mixpanel",
    description: "Query events, funnels and retention.",
    docsUrl: "https://mixpanel.com",
    category: "data",
    connect: oauth("https://mcp.mixpanel.com/mcp"),
  },
  {
    id: "amplitude",
    title: "Amplitude",
    description: "Query charts, cohorts and experiments.",
    docsUrl: "https://amplitude.com",
    category: "data",
    connect: oauth("https://mcp.amplitude.com/mcp"),
  },
  {
    id: "grafana",
    title: "Grafana",
    description: "Search dashboards, metrics and logs.",
    docsUrl: "https://grafana.com",
    category: "data",
    connect: oauth("https://mcp.grafana.com/mcp"),
  },
  {
    id: "honeycomb",
    title: "Honeycomb",
    description: "Query traces and observability data.",
    docsUrl: "https://www.honeycomb.io",
    category: "data",
    connect: oauth("https://mcp.honeycomb.io/mcp"),
  },
  {
    id: "axiom",
    title: "Axiom",
    description: "Query logs and events.",
    docsUrl: "https://axiom.co",
    category: "data",
    connect: oauth("https://mcp.axiom.co/mcp"),
  },
  // 商业与客户 (added 2026-11-21)
  {
    id: "attio",
    title: "Attio",
    description: "Read and update CRM records.",
    docsUrl: "https://attio.com",
    category: "business",
    connect: oauth("https://mcp.attio.com/mcp"),
  },
  {
    id: "close",
    title: "Close",
    description: "Work with leads, contacts and deals.",
    docsUrl: "https://www.close.com",
    category: "business",
    connect: oauth("https://mcp.close.com/mcp"),
  },
  {
    id: "apollo",
    title: "Apollo.io",
    description: "Find people and companies, manage sequences.",
    docsUrl: "https://www.apollo.io",
    category: "business",
    connect: oauth("https://mcp.apollo.io/mcp"),
  },
  {
    id: "klaviyo",
    title: "Klaviyo",
    description: "Read campaigns, flows and audiences.",
    docsUrl: "https://www.klaviyo.com",
    category: "business",
    connect: oauth("https://mcp.klaviyo.com/mcp"),
  },
  {
    id: "resend",
    title: "Resend",
    description: "Send email and manage audiences.",
    docsUrl: "https://resend.com",
    category: "business",
    connect: oauth("https://mcp.resend.com/mcp"),
  },
  // 支付与财务 (added 2026-11-21)
  {
    id: "mercury",
    title: "Mercury",
    description: "See accounts, balances and transactions.",
    docsUrl: "https://mercury.com",
    category: "finance",
    connect: oauth("https://mcp.mercury.com/mcp"),
  },
  {
    id: "ramp",
    title: "Ramp",
    description: "Look up spend, cards and bills.",
    docsUrl: "https://ramp.com",
    category: "finance",
    connect: oauth("https://mcp.ramp.com/mcp"),
  },
  {
    id: "coingecko",
    title: "CoinGecko",
    description: "Crypto prices, market caps and volume.",
    docsUrl: "https://www.coingecko.com",
    category: "finance",
    connect: { transport: "http", url: "https://mcp.coingecko.com/mcp" },
  },
  // 资料与搜索 (added 2026-11-21)
  {
    id: "tavily",
    title: "Tavily",
    description: "Search the web and extract pages.",
    docsUrl: "https://tavily.com",
    category: "knowledge",
    connect: oauth("https://mcp.tavily.com/mcp"),
  },
  {
    id: "brave-search",
    title: "Brave Search",
    description: "Search the web, news, images and videos.",
    docsUrl: "https://github.com/brave/brave-search-mcp-server",
    category: "knowledge",
    secret: {
      label: "API key",
      placeholder: "BSA…",
      helpUrl: "https://api-dashboard.search.brave.com/app/keys",
    },
    connect: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "@brave/brave-search-mcp-server"],
      env: "BRAVE_API_KEY",
    },
  },
  {
    id: "perplexity",
    title: "Perplexity",
    description: "Search and research with cited answers.",
    docsUrl: "https://github.com/perplexityai/modelcontextprotocol",
    category: "knowledge",
    connect: oauth("https://api.perplexity.ai/mcp", {
      scopes: ["perplexity_api", "offline_access"],
    }),
  },
  {
    id: "firecrawl",
    title: "Firecrawl",
    description: "Scrape, crawl and search websites.",
    docsUrl: "https://github.com/firecrawl/firecrawl-mcp-server",
    category: "knowledge",
    connect: oauth("https://mcp.firecrawl.dev/v2/mcp-oauth"),
  },
  {
    id: "apify",
    title: "Apify",
    description: "Run web scrapers and automation actors.",
    docsUrl: "https://apify.com",
    category: "knowledge",
    connect: oauth("https://mcp.apify.com"),
  },
  {
    id: "aws-knowledge",
    title: "AWS Knowledge",
    description: "Search AWS documentation and guidance.",
    docsUrl: "https://awslabs.github.io/mcp/servers/aws-knowledge-mcp-server",
    category: "knowledge",
    connect: { transport: "http", url: "https://knowledge-mcp.global.api.aws" },
  },
  {
    id: "cloudflare-docs",
    title: "Cloudflare Docs",
    description: "Search Cloudflare's documentation.",
    docsUrl: "https://developers.cloudflare.com",
    category: "knowledge",
    connect: { transport: "http", url: "https://docs.mcp.cloudflare.com/mcp" },
  },
  // 生活出行 (added 2026-11-21)
  {
    id: "kiwi",
    title: "Kiwi.com",
    description: "Search flights and fares.",
    docsUrl: "https://www.kiwi.com",
    category: "life",
    connect: { transport: "http", url: "https://mcp.kiwi.com" },
  },
  {
    id: "amap",
    title: "AMap",
    description: "Places, routes and weather in China.",
    docsUrl: "https://lbs.amap.com/api/mcp-server/summary",
    category: "life",
    secret: { label: "API key", helpUrl: "https://console.amap.com/dev/key/app" },
    connect: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "@amap/amap-maps-mcp-server"],
      env: "AMAP_MAPS_API_KEY",
    },
  },
  {
    id: "baidu-map",
    title: "Baidu Maps",
    description: "Places, routes and geocoding in China.",
    docsUrl: "https://lbsyun.baidu.com/faq/api?title=mcpserver/base",
    category: "life",
    secret: { label: "API key (AK)", helpUrl: "https://lbsyun.baidu.com/apiconsole/key" },
    connect: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "@baidumap/mcp-server-baidu-map"],
      env: "BAIDU_MAP_API_KEY",
    },
  },
  {
    id: "google-docs",
    title: "Google Docs",
    description: "Read and edit Google documents.",
    docsUrl: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    category: "google",
    connect: oauth("https://docsmcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: ["https://www.googleapis.com/auth/documents"],
    }),
  },
  {
    id: "google-sheets",
    title: "Google Sheets",
    description: "Analyze data and update spreadsheets.",
    docsUrl: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    category: "google",
    connect: oauth("https://sheetsmcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    }),
  },
  {
    id: "google-slides",
    title: "Google Slides",
    description: "Read and build presentations.",
    docsUrl: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    category: "google",
    connect: oauth("https://slidesmcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: ["https://www.googleapis.com/auth/presentations"],
    }),
  },
  {
    id: "google-tasks",
    title: "Google Tasks",
    description: "Review your task lists and update tasks.",
    docsUrl: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    category: "google",
    connect: oauth("https://tasksmcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: ["https://www.googleapis.com/auth/tasks"],
    }),
  },
  {
    id: "google-chat",
    title: "Google Chat",
    description: "Find conversations and send messages in spaces.",
    docsUrl: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    category: "google",
    connect: oauth("https://chatmcp.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: [
        "https://www.googleapis.com/auth/chat.spaces.readonly",
        "https://www.googleapis.com/auth/chat.memberships.readonly",
        "https://www.googleapis.com/auth/chat.messages.readonly",
        "https://www.googleapis.com/auth/chat.messages.create",
      ],
    }),
  },
  {
    id: "google-contacts",
    title: "Google Contacts",
    description: "Look up contacts and directory entries.",
    docsUrl: "https://developers.google.com/people/api/mcp",
    category: "google",
    connect: oauth("https://people.googleapis.com/mcp/v1", {
      auth: "google",
      scopes: [
        "https://www.googleapis.com/auth/directory.readonly",
        "https://www.googleapis.com/auth/userinfo.profile",
        "https://www.googleapis.com/auth/contacts.readonly",
      ],
    }),
  },
  {
    id: "google-maps",
    title: "Google Maps",
    description: "Find places, routes and travel times.",
    docsUrl: "https://developers.google.com/maps/architecture/grounding-with-maps-mcp",
    category: "life",
    secret: { label: "API key", helpUrl: "https://console.cloud.google.com/apis/credentials" },
    connect: {
      transport: "http",
      url: "https://mapstools.googleapis.com/mcp",
      header: "X-Goog-Api-Key",
    },
  },
  {
    id: "instacart",
    title: "Instacart",
    description: "Find groceries and turn recipes into shopping lists.",
    docsUrl: "https://docs.instacart.com/developer_platform_api/guide/tutorials/mcp/",
    category: "life",
    secret: {
      label: "API key",
      helpUrl: "https://docs.instacart.com/developer_platform_api/guide/tutorials/mcp/",
    },
    connect: {
      transport: "http",
      url: "https://mcp.instacart.com/mcp",
      header: "Authorization",
      valuePrefix: "Bearer ",
    },
  },
  {
    id: "elevenlabs",
    title: "ElevenLabs",
    description: "Generate speech, music and sound effects.",
    docsUrl: "https://elevenlabs.io/blog/get-started-with-elevenlabs-mcp",
    category: "design",
    connect: oauth("https://api.elevenlabs.io/v1/mcp"),
  },
  {
    id: "tripo",
    title: "Tripo AI",
    description: "Generate and edit 3D models from images or text.",
    docsUrl: "https://github.com/Tripo-Developer/Tripo-Studio-MCP",
    category: "design",
    connect: oauth("https://msapi.tripo3d.ai/mcp"),
  },
  {
    id: "kling",
    title: "Kling AI",
    description: "Create images and videos from prompts.",
    docsUrl: "https://kling.ai/app/mcp/guide",
    category: "design",
    connect: oauth("https://kling.ai/mcp"),
  },
  {
    id: "mobbin",
    title: "Mobbin",
    description: "Search app screens and user flows.",
    docsUrl: "https://mobbin.com/mcp",
    category: "design",
    connect: oauth("https://api.mobbin.com/mcp"),
  },
  {
    id: "braze",
    title: "Braze (US)",
    description: "Review campaigns, audiences and engagement.",
    docsUrl: "https://www.braze.com/docs/user_guide/brazeai/mcp_server/setup/",
    category: "business",
    connect: oauth("https://mcp.braze.com/mcp"),
  },
  {
    id: "braze-eu",
    title: "Braze (EU)",
    description: "Review campaigns, audiences and engagement.",
    docsUrl: "https://www.braze.com/docs/user_guide/brazeai/mcp_server/setup/",
    category: "business",
    connect: oauth("https://mcp.braze.eu/mcp"),
  },
  {
    id: "hubspot",
    title: "HubSpot",
    description: "Find contacts, companies and deals.",
    docsUrl: "https://developers.hubspot.com/ai-tools/mcp",
    category: "business",
    connect: oauth("https://mcp.hubspot.com"),
  },
  {
    id: "asana",
    title: "Asana",
    description: "Plan projects, assign tasks and track progress.",
    docsUrl: "https://developers.asana.com/go/docs/integrating-with-asanas-mcp-server",
    category: "work",
    connect: oauth("https://mcp.asana.com/v2/mcp"),
  },
  {
    id: "trello",
    title: "Trello",
    description: "Manage boards, lists and cards.",
    docsUrl: "https://github.com/cursor/plugins/tree/main/third_party/trello",
    category: "work",
    connect: oauth("https://mcp.trello.com/v1"),
  },
  {
    id: "mailchimp",
    title: "Mailchimp",
    description: "Manage email campaigns and audiences.",
    docsUrl: "https://github.com/cursor/plugins/tree/main/third_party/mailchimp",
    category: "business",
    connect: oauth("https://mcp.mailchimp.com/mcp"),
  },
  {
    id: "buffer",
    title: "Buffer",
    description: "Schedule posts and review social media performance.",
    docsUrl: "https://github.com/cursor/plugins/tree/main/third_party/buffer",
    category: "business",
    connect: oauth("https://mcp.buffer.com/mcp"),
  },
  {
    id: "typeform",
    title: "Typeform",
    description: "Build forms and analyze responses.",
    docsUrl: "https://github.com/cursor/plugins/tree/main/third_party/typeform",
    category: "business",
    connect: oauth("https://api.typeform.com/mcp"),
  },
  {
    id: "xero",
    title: "Xero",
    description: "Review invoices, payments and financial reports.",
    docsUrl: "https://github.com/cursor/plugins/tree/main/third_party/xero",
    category: "finance",
    connect: oauth("https://mcp.xero.com/mcp"),
  },
  {
    id: "capital-com-mcp",
    title: "Capital.com",
    description: "Connect a demo account to explore markets. Trading is disabled.",
    category: "finance",
    docsUrl:
      "https://github.com/capital-com-sv/capital-mcp/tree/3207be418ac7d9f8b8b0aeedb0cdda19ef746e50",
    connect: {
      transport: "stdio",
      command: "uv",
      args: [
        "run",
        "--no-config",
        "--no-project",
        "--no-env-file",
        "--isolated",
        "--with",
        "capital-mcp@https://github.com/capital-com-sv/capital-mcp/archive/3207be418ac7d9f8b8b0aeedb0cdda19ef746e50.tar.gz#sha256=dac168c2194ecefb49f8da2d81f43ad8a9f763a3a83c0219ba862ffa860a3161",
        "python",
        "-m",
        "capital_mcp.server",
      ],
      credentials: [
        { name: "CAP_IDENTIFIER", field: "email" },
        { name: "CAP_API_KEY", field: "apiKey" },
        { name: "CAP_API_PASSWORD", field: "apiPassword" },
      ],
      defaults: {
        CAP_ENV: "demo",
        CAP_ALLOW_TRADING: "false",
        CAP_DRY_RUN: "true",
        CAP_WS_ENABLED: "false",
      },
    },
  },
  {
    id: "zoho-mail",
    title: "Zoho Mail",
    description: "Read, search and draft your mail.",
    docsUrl: "https://claude.com/marketplace/plugins/zohomail",
    category: "work",
    connect: zohoOAuth("mail"),
  },
  {
    id: "zoho-crm",
    title: "Zoho CRM",
    description: "Find contacts, companies and deals.",
    docsUrl: "https://claude.com/marketplace/plugins/zohocrm",
    category: "business",
    connect: zohoOAuth("crm"),
  },
  {
    id: "zoho-desk",
    title: "Zoho Desk",
    description: "Manage support tickets and customer conversations.",
    docsUrl: "https://claude.com/marketplace/plugins/zohodesk",
    category: "business",
    connect: zohoOAuth("desk"),
  },
  {
    id: "zoho-books",
    title: "Zoho Books",
    description: "Review invoices, payments and financial reports.",
    docsUrl: "https://claude.com/marketplace/plugins/zohobooks",
    category: "finance",
    connect: zohoOAuth("books"),
  },
];
