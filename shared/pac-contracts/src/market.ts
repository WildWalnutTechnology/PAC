import { marketCliPackage, PAC_CLI_INSTALL_CATALOG } from "./cliTools.ts";
import { MCP_SERVER_NAME, type McpServerPreset } from "./toolkit.ts";

export { MARKET_STARS } from "./marketStars.ts";
export const MARKET_MIN_STARS = 1000;

export function marketRepository(url: unknown) {
  if (typeof url !== "string") return;
  const match = /^(?:git\+)?https:\/\/github\.com\/([\w-]+\/[\w.-]+)(?:[/?#]|$)/iu.exec(url);
  const repo = match?.[1]?.replace(/\.git$/iu, "").toLowerCase();
  return repo && !repo.endsWith(".") && !repo.endsWith("/") ? repo : undefined;
}

export const MARKET_PATH = "/aios-market/catalog.json";

export interface MarketSkill {
  name: string;
  description: string;
  gitUrl: string;
  updatedAt: string;
  installs?: number;
  mcpIds: string[];
  cliIds: string[];
}

export interface MarketMcp {
  repository?: string;
  id: string;
  title: string;
  description: string;
  updatedAt: string;
  endpoint?: string;
  runner?: "npx" | "uvx";
  packageName?: string;
  secret?: string;
}

export interface MarketCli {
  repository?: string;
  id: string;
  command: string;
  description: string;
  updatedAt: string;
  installs?: number;
}

export interface MarketCatalog {
  stars?: Record<string, number>;
  updatedAt: string;
  skills: MarketSkill[];
  mcps: MarketMcp[];
  clis: MarketCli[];
}

export function marketSkillUrl(value: string) {
  return (
    /^https:\/\/github\.com\/[\w-]+\/[\w.-]+(?:\/tree\/[\w][\w.-]*(?:\/[\w.-]+)+)?$/u.test(value) &&
    !/\s/u.test(value) &&
    value.split("/").every((part) => !part.endsWith(".") && part.toLowerCase() !== ".git")
  );
}

// A prefix like "awslabs." in a feed does not establish the publisher.
const awsPackages = new Set(
  [
    "amazon-sns-sqs",
    "amazon-translate",
    "aurora-dsql",
    "aws-appsync",
    "aws-dataprocessing",
    "aws-documentation",
    "aws-iac",
    "aws-iot-sitewise",
    "aws-location",
    "aws-pricing",
    "aws-serverless",
    "bedrock-kb-retrieval",
    "billing-cost-management",
    "cloudtrail",
    "cloudwatch-applicationsignals",
    "cloudwatch",
    "dynamodb",
    "eks",
    "elasticache",
    "redshift",
    "s3-tables",
    "sagemaker-ai",
  ].map((name) => "awslabs." + name + "-mcp-server"),
);

/** A feed can identify a package or endpoint, never supply executable commands or argv. */
export function marketPreset(item: MarketMcp): McpServerPreset | undefined {
  if (
    typeof item.id !== "string" ||
    !item.id.startsWith("market-") ||
    !MCP_SERVER_NAME.test(item.id) ||
    typeof item.title !== "string" ||
    !item.title ||
    typeof item.description !== "string"
  )
    return;
  const { id, title, description, secret, runner, packageName } = item;
  const base = { id, title, description, category: "dev" as const };
  if (typeof item.endpoint === "string") {
    const url = URL.parse(item.endpoint);
    if (
      !url ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hash ||
      !/^[a-z\d.-]+\.[a-z]{2,}$/iu.test(url.hostname) ||
      /[{}\s\\]/u.test(item.endpoint) ||
      /\.(?:localhost|local|internal)$/iu.test(url.hostname)
    )
      return;
    if (
      secret &&
      (typeof secret !== "string" || !/^(authorization|x-api-key|api-key)$/iu.test(secret))
    )
      return;
    return {
      ...base,
      docsUrl: url.origin,
      ...(secret ? { secret: { label: secret } } : {}),
      connect: {
        transport: "http",
        url: url.href,
        ...(secret
          ? {
              header: secret,
              valuePrefix: secret.toLowerCase() === "authorization" ? "Bearer " : "",
            }
          : {}),
      },
    };
  }
  if (typeof packageName !== "string" || !packageName) return;
  const npm = runner === "npx";
  if (
    npm
      ? !marketCliPackage("npm:" + packageName)
      : runner !== "uvx" || !/^[a-zA-Z0-9][\w.-]{0,127}$/u.test(packageName)
  )
    return;
  if (
    secret &&
    (typeof secret !== "string" ||
      !/^[A-Z][A-Z0-9_]{0,80}_(?:KEY|TOKEN|SECRET|PASSWORD)$/u.test(secret))
  )
    return;
  // These packages default to interactive agent CLIs. Only the locally
  // reviewed subcommands below enter stdio mode. Never accept feed argv.
  const bernstein = !npm && packageName === "bernstein";
  const nx = npm && packageName === "nx-mcp";
  const profile = !npm && awsPackages.has(packageName);
  const stdioArgs = bernstein
    ? ["mcp", "--transport", "stdio"]
    : packageName === "praisonai"
      ? ["mcp", "serve", "--transport", "stdio"]
      : [];
  // Bernstein lists tools without contacting its task server. Calls to that
  // server need the same token as the foreground service, even on loopback.
  const env = bernstein ? "BERNSTEIN_AUTH_TOKEN" : nx || profile ? undefined : secret;
  return {
    ...base,
    ...(bernstein ? { title: "Bernstein" } : {}),
    docsUrl: (npm ? "https://www.npmjs.com/package/" : "https://pypi.org/project/") + packageName,
    ...(env ? { secret: { label: env } } : {}),
    connect: {
      transport: "stdio",
      command: npm ? "npx" : "uvx",
      args: npm
        ? ["-y", packageName, ...(nx ? ["--no-minimal", "--disableTelemetry"] : [])]
        : [packageName, ...stdioArgs],
      ...(nx ? ({ setup: "nx", defaults: { NX_LOAD_DOT_ENV_FILES: "false" } } as const) : {}),
      ...(profile ? ({ setup: "aws" } as const) : {}),
      ...(env ? { env } : {}),
    },
  };
}

export function marketMcpId(source: string) {
  let hash = 0;
  for (const char of source) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return "market-" + source.replace(/[^a-z0-9_-]+/giu, "-").slice(-46) + "-" + hash.toString(36);
}

/** Only declarative HTTPS or single-package launches from a repository's .mcp.json. */
export function repositoryMcps(source: string, data: unknown): MarketMcp[] {
  if (!data || typeof data !== "object") return [];
  const servers = "mcpServers" in data ? data.mcpServers : data;
  if (!servers || typeof servers !== "object") return [];
  const result: MarketMcp[] = [];
  for (const [title, spec] of Object.entries(servers).slice(0, 16) as [string, unknown][]) {
    if (!MCP_SERVER_NAME.test(title) || !spec || typeof spec !== "object") continue;
    const base = {
      id: marketMcpId(source + "/" + title),
      title,
      description: source,
      updatedAt: "",
    };
    if (
      "url" in spec &&
      typeof spec.url === "string" &&
      !("headers" in spec) &&
      (!("type" in spec) || spec.type === "http" || spec.type === "streamable-http")
    ) {
      const item = { ...base, endpoint: spec.url };
      if (marketPreset(item)) result.push(item);
    } else if (
      "command" in spec &&
      (spec.command === "npx" || spec.command === "uvx") &&
      "args" in spec &&
      Array.isArray(spec.args) &&
      !("env" in spec)
    ) {
      const args = spec.args[0] === "-y" && spec.command === "npx" ? spec.args.slice(1) : spec.args;
      if (args.length !== 1 || typeof args[0] !== "string") continue;
      const item: MarketMcp = { ...base, runner: spec.command, packageName: args[0] };
      if (marketPreset(item)) result.push(item);
    }
  }
  return result;
}

export function marketCompanions(name: string, markdown = "") {
  const service =
    /^(github|gh|figma|linear|notion|sentry|cloudflare|vercel|supabase|playwright|slack|stripe|gitlab|netlify)(?:-|$)/iu
      .exec(name)?.[1]
      ?.toLowerCase();
  const mcpIds = service ? [service === "gh" ? "github" : service] : [];
  const commands = new Set<string>();
  if (
    service === "gh" ||
    service === "playwright" ||
    service === "vercel" ||
    service === "supabase"
  )
    commands.add(service);
  if (service === "cloudflare") commands.add("wrangler");
  for (const block of markdown.matchAll(
    /^`{3}(?:bash|shell|sh|zsh|console)?[ \t]*\r?\n([\s\S]*?)^`{3}/gimu,
  )) {
    for (const line of block[1]!.split("\n")) {
      const command = /^\s*(?:\$\s+)?(?:npx\s+)?([\w-]+)(?:\s|$)/u.exec(line)?.[1];
      if (command) commands.add(command);
    }
  }
  const cliIds = PAC_CLI_INSTALL_CATALOG.filter((item) => commands.has(item.command)).map(
    (item) => item.id,
  );
  return { mcpIds, cliIds };
}
