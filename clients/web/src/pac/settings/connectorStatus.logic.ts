import {
  MCP_SERVER_PRESETS,
  type McpServerInfo,
  type McpServerPreset,
} from "@t3tools/pac-contracts";

type Target = McpServerPreset["connect"];

/** A server name is user-defined. Never identify a published service by the name alone. */
export function matchesServer(server: McpServerInfo, target: Target) {
  if (!server.endpoint) return false;
  if (target.transport === "stdio") {
    return (
      server.transport === "stdio" && server.endpoint === [target.command, ...target.args].join(" ")
    );
  }
  if (server.transport !== "http") return false;
  if (target.transport === "oauth" && target.regions)
    return target.regions.some((region) => region.url === server.endpoint);
  // OAuth persists the canonical URL. A bare host gains a trailing slash,
  // while distinct paths, queries and ports must keep their own identities.
  const url = URL.parse(target.url);
  return !!url && URL.parse(server.endpoint)?.href === url.href;
}

const reserved = new Set(MCP_SERVER_PRESETS.map(({ id }) => id.toLowerCase()));

// A custom server called "github" should not inherit GitHub's logo.
export function serverIconId(name: string, presetId?: string) {
  return presetId ?? (reserved.has(name.toLowerCase()) ? "custom:" + name : name);
}

export function serverStatus(server: McpServerInfo) {
  if (server.disabled) return "removing";
  if (server.needsSignIn) return "signin";
  if (server.health === "down") return "down";
  if (server.pendingTools) return "pending";
  if (server.health !== "ok") return "checking";
  if (!server.toolCount || server.enabledToolCount === 0) return "inactive";
  return "connected";
}

export function availableServerName(name: string, servers: readonly McpServerInfo[]) {
  const names = new Set(servers.map((server) => server.name));
  let candidate = name;
  for (let index = 2; names.has(candidate); index++) {
    const suffix = "-" + index;
    candidate = name.slice(0, 64 - suffix.length) + suffix;
  }
  return candidate;
}
