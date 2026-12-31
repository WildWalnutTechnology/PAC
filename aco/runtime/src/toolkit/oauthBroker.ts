/**
 * Pac's own OAuth apps, for services that do not let apps register themselves. The control plane
 * keeps the client secrets and calls the token endpoints (platform/control-plane/worker/
 * connectorOAuth.js); this computer only ever sees client IDs and its own tokens.
 */
import { MCP_SERVER_PRESETS } from "@t3tools/pac-contracts";

import type { IngressConfig } from "../ingress/client.ts";

export type BrokerProvider = "github" | "slack" | "asana" | "hubspot" | "google";

const PROVIDER_URLS: Readonly<Record<string, BrokerProvider>> = {
  "https://api.githubcopilot.com/mcp/": "github",
  "https://mcp.slack.com/mcp": "slack",
  "https://mcp.asana.com/v2/mcp": "asana",
  "https://mcp.hubspot.com/": "hubspot",
};

/** The provider of a built-in service; undefined for every other address. */
export function brokerProvider(mcpUrl: string): BrokerProvider | undefined {
  const href = URL.parse(mcpUrl)?.href;
  if (!href) return undefined;
  if (Object.hasOwn(PROVIDER_URLS, href)) return PROVIDER_URLS[href];
  return MCP_SERVER_PRESETS.some(
    ({ connect }) =>
      connect.transport === "oauth" && connect.auth === "google" && connect.url === href,
  )
    ? "google"
    : undefined;
}

export interface BrokerClients {
  /** One callback for every computer; the server id in `state` leads back to this one. */
  callbackUrl: string;
  /** Pac's client ID for services that support client ID metadata documents. */
  clientMetadataUrl: string;
  clients: Partial<
    Record<
      BrokerProvider,
      { clientId: string; authorizationEndpoint: string; tokenEndpoint: string }
    >
  >;
}

export interface OAuthBroker {
  /** Undefined when this computer has no control plane, or one without this feature. */
  clients(): Promise<BrokerClients | undefined>;
  /** Trades a code or refresh token; answers with the provider's status and body. */
  token(
    provider: BrokerProvider,
    form: Record<string, string>,
  ): Promise<{ status: number; body: Record<string, unknown> }>;
}

export function controlPlaneBroker(
  config: () => IngressConfig | undefined,
  fetchImpl: typeof fetch = fetch,
): OAuthBroker {
  const post = async (payload: Record<string, unknown>) => {
    const target = config();
    if (!target) return undefined;
    return fetchImpl(new URL("/api/runtime/connector-oauth", target.controlPlaneUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${target.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ serverId: target.serverId, ...payload }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  };
  return {
    async clients() {
      const response = await post({ action: "clients" });
      // 404: a control plane from before this feature.
      if (!response || response.status === 404) return undefined;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as Partial<BrokerClients>;
      if (typeof body.callbackUrl !== "string" || typeof body.clientMetadataUrl !== "string")
        throw new Error("Invalid response");
      return {
        callbackUrl: body.callbackUrl,
        clientMetadataUrl: body.clientMetadataUrl,
        clients: body.clients ?? {},
      };
    },
    async token(provider, form) {
      const response = await post({ action: "token", provider, form });
      if (!response?.ok) throw new Error(response ? `HTTP ${response.status}` : "Not configured");
      return (await response.json()) as { status: number; body: Record<string, unknown> };
    },
  };
}
