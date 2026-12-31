// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/extends-native-error -- OAuth flows talk to outside services with fetch, outside Effect.
/**
 * 08 · 连接器 by signing in (MCP authorization 2025-06-18): discovery, self-registration, PKCE
 * sign-in returning via the computer's public ingress (or the App's 127.0.0.1 catcher), and
 * tokens kept in ConnectorSecrets and added directly on upstream requests.
 */
import * as NodeCrypto from "node:crypto";

import type {
  McpOAuthConfig,
  McpOAuthSession,
  McpOAuthStart,
  McpServerPreview,
  PacUiLocale,
} from "@t3tools/pac-contracts";
import {
  htmlLanguageTag,
  MCP_OAUTH_LOOPBACK_CALLBACK,
  MCP_SERVER_NAME,
} from "@t3tools/pac-contracts";

import type { PacLogger } from "../module.ts";
import type { PacDb } from "../store/sqlite.ts";
import { PacHttpError, randomId } from "../util.ts";
import type { CredentialStore } from "./connectorSecrets.ts";
import { McpHttpClient } from "./mcpHttpClient.ts";
import { brokerProvider, type OAuthBroker } from "./oauthBroker.ts";

const PRIVACY_CATEGORY = "credential";
const privacyKey = (server: string) => `mcp-oauth-${server}`;
const SESSION_TTL_MS = 15 * 60_000;
/** Refresh this long before the access token runs out. */
const REFRESH_EARLY_MS = 60_000;
const GOOGLE = {
  issuer: "https://accounts.google.com",
  authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
  token_endpoint: "https://oauth2.googleapis.com/token",
  token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
  code_challenge_methods_supported: ["S256"],
} satisfies AuthServerMeta;
const PROVIDER_NAMES = {
  github: "GitHub",
  slack: "Slack",
  asana: "Asana",
  hubspot: "HubSpot",
  google: "Google",
} as const;

export interface AuthServerMeta {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
  client_id_metadata_document_supported?: boolean;
}

export interface Discovery {
  /** The canonical MCP resource (RFC 8707 `resource`). */
  resource: string;
  server: AuthServerMeta;
  scopes?: string[];
}

/**
 * "broker": Pac's own app; the control plane adds its secret (oauthBroker.ts).
 * "metadata": Pac's client ID metadata document; no secret.
 */
type AuthMethod = "none" | "client_secret_post" | "client_secret_basic" | "broker" | "metadata";

interface ClientInfo {
  clientId: string;
  clientSecret?: string;
  authMethod: AuthMethod;
}

interface TokenSet {
  access_token: string;
  refresh_token?: string;
  /** epoch ms; absent = does not expire (or unknown). */
  expires_at?: number;
}

interface OAuthRow {
  server: string;
  url: string;
  resource: string;
  issuer: string;
  token_endpoint: string;
  client_id: string;
  auth_method: string;
  scopes: string | null;
  redirect_uri: string;
  proxy_token: string;
  send_resource: number;
  needs_signin: number;
  created_at: string;
}

interface Session {
  id: string;
  nonce: string;
  state: string;
  name: string;
  url: string;
  verifier: string;
  redirectUri: string;
  callback: "public" | "loopback";
  discovery: Discovery;
  client: ClientInfo;
  scopes: string[];
  sendResource: boolean;
  authorizeUrl: string;
  status: McpOAuthSession["status"];
  error?: string;
  tokens?: TokenSet;
  preview?: McpServerPreview;
  reauthorize: boolean;
  expiresAt: number;
}

export class OAuthError extends Error {}
/** The service refused the grant itself, so only signing in again helps. Anything else may pass. */
class GrantRefusedError extends OAuthError {}
const TEMPORARY_ERRORS = new Set([
  "temporarily_unavailable",
  "server_error",
  "slow_down",
  // Slack answers these with HTTP 200.
  "ratelimited",
  "internal_error",
  "fatal_error",
  "service_unavailable",
  "request_timeout",
]);

export const OAUTH_MIGRATION = `
  CREATE TABLE mcp_oauth (
    server TEXT PRIMARY KEY, url TEXT NOT NULL, resource TEXT NOT NULL, issuer TEXT NOT NULL,
    token_endpoint TEXT NOT NULL, client_id TEXT NOT NULL, auth_method TEXT NOT NULL, scopes TEXT,
    redirect_uri TEXT NOT NULL, proxy_token TEXT NOT NULL, send_resource INTEGER NOT NULL DEFAULT 1,
    needs_signin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
  CREATE TABLE mcp_oauth_client (
    issuer TEXT NOT NULL, redirect_uri TEXT NOT NULL, client_id TEXT NOT NULL, client_secret TEXT,
    auth_method TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (issuer, redirect_uri)
  );
`;

const b64url = (buffer: Buffer) => buffer.toString("base64url");

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(NodeCrypto.randomBytes(32));
  const challenge = b64url(NodeCrypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** `Bearer resource_metadata="…", scope="…"` → its parameters (lower-case keys). */
export function parseWwwAuthenticate(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const match of header.matchAll(
    /([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g,
  )) {
    out[match[1]!.toLowerCase()] = (match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1");
  }
  return out;
}

/** RFC 8414 §3.1 (path inserted after the well-known prefix), then the OIDC variants. */
export function authServerMetadataUrls(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/, "");
  const origin = url.origin;
  return path
    ? [
        `${origin}/.well-known/oauth-authorization-server${path}`,
        `${origin}/.well-known/openid-configuration${path}`,
        `${origin}${path}/.well-known/openid-configuration`,
        `${origin}${path}/.well-known/oauth-authorization-server`,
      ]
    : [
        `${origin}/.well-known/oauth-authorization-server`,
        `${origin}/.well-known/openid-configuration`,
      ];
}

export function protectedResourceUrls(mcpUrl: string, fromHeader?: string): string[] {
  const url = new URL(mcpUrl);
  const path = url.pathname.replace(/\/+$/, "");
  return [
    ...(fromHeader ? [fromHeader] : []),
    ...(path ? [`${url.origin}/.well-known/oauth-protected-resource${path}`] : []),
    `${url.origin}/.well-known/oauth-protected-resource`,
  ];
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page the browser shows after the sign-in came back. */
export function callbackPage(
  locale: PacUiLocale,
  ok: boolean,
  title: string,
  detail: string,
): Response {
  const color = ok ? "#1f9d55" : "#c0392b";
  const lang = htmlLanguageTag(locale);
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PAC</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#fafafa;color:#1a1a1a}
.card{max-width:420px;padding:32px 36px;border-radius:16px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.08)}h1{font-size:18px;margin:0 0 8px;color:${color}}p{margin:0;font-size:14px;line-height:1.6;color:#555}</style></head>
<body><div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></div>
<script>try{window.opener&&window.opener.postMessage({type:"pac-oauth-done",ok:${ok}},"*")}catch(e){}${ok ? "setTimeout(function(){window.close()},1500)" : ""}</script></body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export interface McpOAuthOptions {
  db: PacDb;
  credentials: CredentialStore;
  log: PacLogger;
  fetch?: typeof fetch;
  /** Public callback and this computer's id (ingress); undefined when ingress is off. */
  publicCallback: () => { url: string; serverId: string } | undefined;
  /** A Google OAuth client for Workspace (PAC_GOOGLE_OAUTH_CLIENT_ID / _SECRET). */
  googleClient?: () => { id: string; secret?: string } | undefined;
  /** Pac's own OAuth apps, held by the control plane. */
  broker?: OAuthBroker;
  /** Lists the tools of a server through a header set (preview before registering). */
  listTools: (url: string, headers: Record<string, string>) => Promise<McpServerPreview["tools"]>;
  now?: () => number;
}

export class McpOAuth {
  private readonly options: McpOAuthOptions;
  private readonly sessions = new Map<string, Session>();
  private readonly tokens = new Map<string, TokenSet>();
  private readonly refreshing = new Map<string, Promise<TokenSet>>();

  constructor(options: McpOAuthOptions) {
    this.options = options;
  }

  private get db() {
    return this.options.db;
  }

  private get fetch() {
    return this.options.fetch ?? fetch;
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  config(): McpOAuthConfig {
    const callback = this.options.publicCallback();
    return {
      ...(callback ? { callbackUrl: callback.url } : {}),
      loopbackCallbackUrl: MCP_OAUTH_LOOPBACK_CALLBACK,
      googleClient: this.options.googleClient?.() !== undefined,
    };
  }

  row(server: string): OAuthRow | undefined {
    return this.db.get<OAuthRow>("SELECT * FROM mcp_oauth WHERE server = ?", server);
  }

  isOAuth(server: string): boolean {
    return this.row(server) !== undefined;
  }

  needsSignIn(server: string): boolean {
    return this.row(server)?.needs_signin === 1;
  }

  upstreamUrl(server: string): string | undefined {
    return this.row(server)?.url;
  }

  private async getJson(
    url: string,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown> | undefined> {
    try {
      const response = await this.fetch(url, {
        headers: { accept: "application/json", "mcp-protocol-version": "2025-06-18" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as unknown;
      return body && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Probe for a challenge or a matching protected resource, without executing any tools. */
  async discover(mcpUrl: string, hint?: "google"): Promise<Discovery | null> {
    let header: Record<string, string> | undefined;
    let probeFailure: OAuthError | undefined;
    // Some servers allow initialize and only challenge tools/list. Probe the first
    // page without credentials and always release the short-lived MCP session.
    const probe = new McpHttpClient(
      mcpUrl,
      {},
      async (input, init) => {
        const response = await this.fetch(input, init);
        if (init?.method === "POST" && (response.status === 401 || response.status === 403)) {
          header = parseWwwAuthenticate(response.headers.get("www-authenticate"));
        }
        return response;
      },
      20_000,
    );
    try {
      await probe.request("tools/list");
    } catch (error) {
      if (!header) {
        // A service may terminate an anonymous stream before delivering a
        // challenge. Only exact resource metadata can recover that case.
        probeFailure = new OAuthError(
          `Could not reach ${new URL(mcpUrl).host}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      await probe.close();
    }
    let resource = mcpUrl;
    let issuer: string | undefined;
    let scopes: string[] | undefined = header?.scope ? header.scope.split(/\s+/) : undefined;
    for (const candidate of protectedResourceUrls(mcpUrl, header?.resource_metadata)) {
      const meta = await this.getJson(candidate, header ? 15_000 : 5_000);
      const servers = meta?.authorization_servers;
      if (Array.isArray(servers) && typeof servers[0] === "string") {
        // Some services challenge only tools/call. On explicit sign-in, accept
        // their RFC 9728 metadata only for this exact resource, never a sibling
        // endpoint at the same host. Leave optional scopes to the provider.
        if (!header) {
          const id = typeof meta?.resource === "string" ? URL.parse(meta.resource) : null;
          const auth = URL.parse(servers[0]);
          if (
            id?.href !== new URL(mcpUrl).href ||
            auth?.protocol !== "https:" ||
            auth.username ||
            auth.password ||
            auth.hash ||
            auth.search
          )
            continue;
        }
        issuer = servers[0];
        if (typeof meta?.resource === "string") resource = meta.resource;
        if (header && !scopes && Array.isArray(meta?.scopes_supported))
          scopes = (meta.scopes_supported as unknown[]).filter(
            (scope): scope is string => typeof scope === "string",
          );
        break;
      }
    }
    if (!header && !issuer) {
      if (probeFailure) throw probeFailure;
      return null;
    }
    if (hint === "google" && (!issuer || new URL(issuer).host.endsWith("google.com")))
      return { resource, server: GOOGLE, ...(scopes ? { scopes } : {}) };
    issuer ??= new URL(mcpUrl).origin;
    for (const candidate of authServerMetadataUrls(issuer)) {
      const meta = await this.getJson(candidate);
      if (
        meta &&
        typeof meta.authorization_endpoint === "string" &&
        typeof meta.token_endpoint === "string"
      ) {
        if (!header) {
          const advertised = typeof meta.issuer === "string" ? URL.parse(meta.issuer) : null;
          const endpoints = [meta.authorization_endpoint, meta.token_endpoint];
          if (typeof meta.registration_endpoint === "string")
            endpoints.push(meta.registration_endpoint);
          if (
            advertised?.href !== new URL(issuer).href ||
            endpoints.some((value) => {
              const endpoint = URL.parse(value);
              return (
                endpoint?.protocol !== "https:" ||
                endpoint.username ||
                endpoint.password ||
                endpoint.hash
              );
            })
          )
            continue;
        }
        return {
          resource,
          server: { ...(meta as unknown as AuthServerMeta), issuer: String(meta.issuer ?? issuer) },
          ...(scopes ? { scopes } : {}),
        };
      }
    }
    if (!header)
      throw new OAuthError("Could not verify the authorization server for this resource.");
    // 2025-03-26 fallback: default endpoints at the server's origin.
    const origin = new URL(issuer).origin;
    return {
      resource,
      server: {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
      },
      ...(scopes ? { scopes } : {}),
    };
  }

  private async register(server: AuthServerMeta, redirectUri: string): Promise<ClientInfo> {
    const cached = this.db.get<{
      client_id: string;
      client_secret: string | null;
      auth_method: string;
    }>(
      "SELECT * FROM mcp_oauth_client WHERE issuer = ? AND redirect_uri = ?",
      server.issuer,
      redirectUri,
    );
    if (cached)
      return {
        clientId: cached.client_id,
        ...(cached.client_secret ? { clientSecret: cached.client_secret } : {}),
        authMethod: cached.auth_method as AuthMethod,
      };
    if (!server.registration_endpoint)
      throw new OAuthError(
        `${new URL(server.issuer).host} does not let apps register themselves. Enter a client ID from its developer settings.`,
      );
    const response = await this.fetch(server.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        client_name: "PAC",
        client_uri: "https://www.pac.computer",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
      signal: AbortSignal.timeout(20_000),
    }).catch((error: unknown) => {
      throw new OAuthError(`Client registration failed: ${String(error)}`);
    });
    const text = await response.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // keep the text for the message
    }
    if (!response.ok || typeof body.client_id !== "string") {
      const code = typeof body.error === "string" ? body.error : `HTTP ${response.status}`;
      const detail =
        typeof body.error_description === "string" ? body.error_description : text.slice(0, 200);
      throw new OAuthError(`Client registration refused (${code}): ${detail}`);
    }
    const method = body.token_endpoint_auth_method;
    const clientSecret = typeof body.client_secret === "string" ? body.client_secret : undefined;
    const client: ClientInfo = {
      clientId: body.client_id,
      ...(clientSecret ? { clientSecret } : {}),
      authMethod:
        method === "client_secret_basic" || method === "client_secret_post"
          ? method
          : clientSecret
            ? "client_secret_post"
            : "none",
    };
    this.db.run(
      "INSERT OR REPLACE INTO mcp_oauth_client (issuer, redirect_uri, client_id, client_secret, auth_method, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      server.issuer,
      redirectUri,
      client.clientId,
      client.clientSecret ?? null,
      client.authMethod,
      new Date(this.now()).toISOString(),
    );
    return client;
  }

  private presetClient(input: McpOAuthStart, server: AuthServerMeta): ClientInfo | undefined {
    const own = input.clientId?.trim()
      ? { id: input.clientId.trim(), secret: input.clientSecret?.trim() || undefined }
      : input.auth === "google"
        ? this.options.googleClient?.()
        : undefined;
    if (!own) return undefined;
    const methods = server.token_endpoint_auth_methods_supported ?? [];
    return {
      clientId: own.id,
      ...(own.secret ? { clientSecret: own.secret } : {}),
      authMethod: !own.secret
        ? "none"
        : methods.includes("client_secret_post") || methods.length === 0
          ? "client_secret_post"
          : "client_secret_basic",
    };
  }

  private purge() {
    const now = this.now();
    for (const [id, session] of this.sessions)
      if (session.expiresAt < now) this.sessions.delete(id);
  }

  async start(input: McpOAuthStart, reauthorize = false): Promise<McpOAuthSession> {
    this.purge();
    if (typeof input?.name !== "string" || !MCP_SERVER_NAME.test(input.name))
      throw new PacHttpError(
        400,
        "invalid_argument",
        "name: letters, digits, _ and - only, up to 64.",
      );
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      throw new PacHttpError(400, "invalid_argument", "url must be an https URL.");
    }
    if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
      throw new PacHttpError(400, "invalid_argument", "url must be an https URL.");
    if (!reauthorize && this.isOAuth(input.name))
      throw new PacHttpError(
        409,
        "server_exists",
        PacHttpError.text`${input.name} is already added.`,
      );

    // Only bundled Google endpoints may use the computer's Google client.
    const provider = brokerProvider(url.href);
    const google = provider === "google";
    if (input.auth === "google" && !google)
      throw new PacHttpError(400, "invalid_argument", "Unknown Google MCP endpoint.");
    let discovery: Discovery | null;
    try {
      if (google) discovery = { resource: url.href, server: GOOGLE };
      else discovery = await this.discover(url.href);
    } catch (error) {
      throw new PacHttpError(422, "oauth_discovery_failed", (error as Error).message);
    }
    if (discovery === null)
      throw new PacHttpError(
        409,
        "oauth_not_needed",
        "This server does not ask you to sign in; add it without OAuth.",
      );

    const pub = this.options.publicCallback();
    const wantLoopback = input.auth === "loopback" || !pub;
    let callback: Session["callback"] = wantLoopback ? "loopback" : "public";
    let redirectUri = wantLoopback ? MCP_OAUTH_LOOPBACK_CALLBACK : pub!.url;
    let client = this.presetClient(google ? { ...input, auth: "google" } : input, discovery.server);
    const unexpectedServer = () =>
      new PacHttpError(
        422,
        "oauth_discovery_failed",
        PacHttpError.text`Unexpected ${provider ? PROVIDER_NAMES[provider] : "OAuth"} authorization server.`,
      );
    const prefix = `PAC_${provider?.toUpperCase()}_OAUTH_CLIENT_`;
    const id = process.env[`${prefix}ID`]?.trim();
    const secret = process.env[`${prefix}SECRET`]?.trim();
    if ((provider === "github" || provider === "slack") && !client && id && secret) {
      // Send the deployment's client secret only to the provider's official token endpoint.
      const trusted =
        provider === "github"
          ? [
              "https://github.com/login/oauth/authorize",
              "https://github.com/login/oauth/access_token",
            ]
          : [
              "https://slack.com/oauth/v2_user/authorize",
              "https://slack.com/api/oauth.v2.user.access",
            ];
      if (
        discovery.server.authorization_endpoint !== trusted[0] ||
        discovery.server.token_endpoint !== trusted[1]
      )
        throw unexpectedServer();
      client = { clientId: id, clientSecret: secret, authMethod: "client_secret_post" };
    }
    const methods = discovery.server.token_endpoint_auth_methods_supported;
    const readsMetadata =
      !discovery.server.registration_endpoint &&
      discovery.server.client_id_metadata_document_supported === true &&
      (!methods || methods.includes("none"));
    if (!client && pub && this.options.broker && (provider || readsMetadata)) {
      const broker = await this.options.broker.clients().catch((error: unknown) => {
        this.options.log.warn("PAC OAuth apps unavailable", { error: String(error) });
        throw new PacHttpError(
          502,
          "oauth_broker_unavailable",
          "Could not reach the PAC sign-in service. Try again.",
        );
      });
      const app = provider && broker?.clients[provider];
      if (app) {
        if (
          discovery.server.authorization_endpoint !== app.authorizationEndpoint ||
          discovery.server.token_endpoint !== app.tokenEndpoint
        )
          throw unexpectedServer();
        client = { clientId: app.clientId, authMethod: "broker" };
      } else if (broker && readsMetadata) {
        client = { clientId: broker.clientMetadataUrl, authMethod: "metadata" };
      }
      if (broker && client) {
        // Registered once for all computers, so the address cannot name this one; `state` does.
        callback = "public";
        redirectUri = broker.callbackUrl;
      }
    }
    if (!client && google)
      throw new PacHttpError(
        412,
        "google_client_missing",
        "Ask your PAC administrator to configure the Google OAuth app.",
      );
    if (!client && provider)
      throw new PacHttpError(
        412,
        "oauth_client_missing",
        PacHttpError.text`Ask your PAC administrator to configure the ${PROVIDER_NAMES[provider]} OAuth app.`,
      );
    if (!client) {
      try {
        client = await this.register(discovery.server, redirectUri);
      } catch (error) {
        // Some services only accept 127.0.0.1: try again with the App's loopback catcher.
        if (callback === "public" && /redirect/i.test((error as Error).message)) {
          callback = "loopback";
          redirectUri = MCP_OAUTH_LOOPBACK_CALLBACK;
          client = await this.register(discovery.server, redirectUri).catch((again: unknown) => {
            throw new PacHttpError(422, "oauth_register_failed", (again as Error).message);
          });
        } else throw new PacHttpError(422, "oauth_register_failed", (error as Error).message);
      }
    }
    if (
      discovery.server.code_challenge_methods_supported &&
      !discovery.server.code_challenge_methods_supported.includes("S256")
    )
      throw new PacHttpError(
        422,
        "oauth_unsupported",
        "This service does not support PKCE (S256), which PAC requires.",
      );

    const { verifier, challenge } = pkcePair();
    const nonce = randomId(24);
    const state = pub && callback === "public" ? `${pub.serverId}.${nonce}` : nonce;
    const scopes = input.scopes?.length ? input.scopes : (discovery.scopes ?? []);
    const sendResource = !google;
    const authorize = new URL(discovery.server.authorization_endpoint);
    const params: Record<string, string> = {
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      ...(scopes.length ? { scope: scopes.join(" ") } : {}),
      ...(sendResource ? { resource: discovery.resource } : {}),
      // Never include_granted_scopes: all services share one client, and each token must cover only its own.
      ...(google ? { access_type: "offline", prompt: "consent" } : {}),
    };
    for (const [key, value] of Object.entries(params)) authorize.searchParams.set(key, value);

    const session: Session = {
      id: randomId(12),
      nonce,
      state,
      name: input.name,
      url: url.toString(),
      verifier,
      redirectUri,
      callback,
      discovery,
      client,
      scopes,
      sendResource,
      authorizeUrl: authorize.toString(),
      status: "waiting",
      reauthorize,
      expiresAt: this.now() + SESSION_TTL_MS,
    };
    this.sessions.set(session.id, session);
    return this.view(session);
  }

  /** Sign in again for a connected server (grant revoked or expired), with the same client. */
  async reauthorize(server: string): Promise<McpOAuthSession> {
    const row = this.row(server);
    if (!row)
      throw new PacHttpError(
        404,
        "unknown_server",
        PacHttpError.text`${server} is not connected by sign-in.`,
      );
    const secret = await this.storedSecret(server);
    const google = new URL(row.issuer).host.endsWith("google.com");
    const loopback = row.redirect_uri === MCP_OAUTH_LOOPBACK_CALLBACK;
    // A self-registered client is cached and found again; a preconfigured one is passed along.
    const registered = this.db.get(
      "SELECT client_id FROM mcp_oauth_client WHERE issuer = ? AND client_id = ?",
      row.issuer,
      row.client_id,
    );
    return this.start(
      {
        name: server,
        url: row.url,
        ...(row.scopes ? { scopes: row.scopes.split(" ") } : {}),
        auth: google ? "google" : loopback ? "loopback" : "dcr",
        // Pac's own app, or its metadata document: looked up again.
        ...(registered || row.auth_method === "broker" || row.auth_method === "metadata"
          ? {}
          : { clientId: row.client_id, ...(secret ? { clientSecret: secret } : {}) }),
      },
      true,
    );
  }

  view(session: Session): McpOAuthSession {
    return {
      id: session.id,
      name: session.name,
      url: session.url,
      status: session.status,
      authorizeUrl: session.authorizeUrl,
      callback: session.callback,
      redirectUri: session.redirectUri,
      authHost: new URL(session.discovery.server.authorization_endpoint).host,
      ...(session.error ? { error: session.error } : {}),
      ...(session.preview ? { preview: session.preview } : {}),
      ...(session.reauthorize ? { reauthorize: true } : {}),
      expiresAt: new Date(session.expiresAt).toISOString(),
    };
  }

  session(id: string): Session {
    this.purge();
    const session = this.sessions.get(id);
    if (!session)
      throw new PacHttpError(404, "unknown_session", "This sign-in has expired. Start again.");
    return session;
  }

  cancel(id: string) {
    this.sessions.delete(id);
  }

  private sessionByState(state: string): Session | undefined {
    const nonce = state.includes(".") ? state.slice(state.lastIndexOf(".") + 1) : state;
    for (const session of this.sessions.values())
      if (session.nonce === nonce && session.state === state) return session;
    return undefined;
  }

  /** The browser came back (public callback over ingress, or the URL the App caught). */
  async complete(params: URLSearchParams): Promise<Session> {
    this.purge();
    const state = params.get("state") ?? "";
    const session = this.sessionByState(state);
    if (!session)
      throw new OAuthError("This sign-in is unknown or has expired. Start again in PAC.");
    if (session.status !== "waiting") return session;
    const error = params.get("error");
    if (error) {
      session.status = "failed";
      session.error =
        error === "access_denied"
          ? "You declined access."
          : `${error}${params.get("error_description") ? `: ${params.get("error_description")}` : ""}`;
      return session;
    }
    const code = params.get("code");
    if (!code) {
      session.status = "failed";
      session.error = "The service returned no authorization code.";
      return session;
    }
    try {
      session.tokens = await this.exchange(session, {
        grant_type: "authorization_code",
        code,
        redirect_uri: session.redirectUri,
        code_verifier: session.verifier,
      });
      const tools = await this.options.listTools(session.url, {
        Authorization: `Bearer ${session.tokens.access_token}`,
      });
      if (!tools.length)
        throw new OAuthError("No tools available. Check your account permissions.");
      session.preview = { name: session.name, transport: "http", valid: true, tools };
      session.status = "authorized";
    } catch (cause) {
      session.status = "failed";
      session.error = cause instanceof Error ? cause.message : String(cause);
      this.options.log.warn("PAC OAuth sign-in failed", {
        server: session.name,
        error: session.error,
      });
    }
    return session;
  }

  private async exchange(
    target: {
      discovery?: Discovery;
      client?: ClientInfo;
      sendResource: boolean;
      url: string;
      tokenEndpoint?: string;
      resource?: string;
    },
    form: Record<string, string>,
  ): Promise<TokenSet> {
    const client = target.client!;
    const tokenEndpoint = target.tokenEndpoint ?? target.discovery!.server.token_endpoint;
    const resource = target.resource ?? target.discovery?.resource;
    const body = new URLSearchParams(form);
    if (target.sendResource && resource) body.set("resource", resource);
    if (client.authMethod === "broker") {
      const provider = brokerProvider(target.url);
      if (!provider || !this.options.broker)
        throw new OAuthError("PAC's OAuth app is not available on this computer.");
      const answer = await this.options.broker.token(provider, Object.fromEntries(body));
      return this.tokenSet(answer.status, answer.body);
    }
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    };
    if (client.authMethod === "client_secret_basic" && client.clientSecret) {
      headers.authorization = `Basic ${Buffer.from(
        `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`,
      ).toString("base64")}`;
    } else {
      body.set("client_id", client.clientId);
      if (client.clientSecret) body.set("client_secret", client.clientSecret);
    }
    const response = await this.fetch(tokenEndpoint, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = Object.fromEntries(new URLSearchParams(text));
    }
    return this.tokenSet(response.status, data);
  }

  private tokenSet(status: number, data: Record<string, unknown>): TokenSet {
    if (status < 200 || status > 299 || typeof data.access_token !== "string") {
      const code = typeof data.error === "string" ? data.error : `HTTP ${status}`;
      const detail =
        typeof data.error_description === "string" ? `: ${data.error_description}` : "";
      const message = `Token request refused (${code})${detail}`;
      const refused =
        typeof data.error === "string"
          ? status < 500 && status !== 408 && status !== 429 && !TEMPORARY_ERRORS.has(data.error)
          : status === 400 || status === 401;
      throw refused ? new GrantRefusedError(message) : new OAuthError(message);
    }
    const expiresIn = Number(data.expires_in);
    return {
      access_token: data.access_token,
      ...(typeof data.refresh_token === "string" ? { refresh_token: data.refresh_token } : {}),
      ...(Number.isFinite(expiresIn) && expiresIn > 0
        ? { expires_at: this.now() + expiresIn * 1000 }
        : {}),
    };
  }

  private async saveTokens(server: string, tokens: TokenSet, clientSecret?: string) {
    const previous = this.tokens.get(server);
    const merged: TokenSet = {
      ...tokens,
      // Most services keep the refresh token when they do not rotate it.
      ...(tokens.refresh_token
        ? {}
        : previous?.refresh_token
          ? { refresh_token: previous.refresh_token }
          : {}),
    };
    this.tokens.set(server, merged);
    const values: Record<string, string> = { access_token: merged.access_token };
    if (merged.refresh_token) values.refresh_token = merged.refresh_token;
    if (merged.expires_at) values.expires_at = String(merged.expires_at);
    const secret = clientSecret ?? (await this.storedSecret(server));
    if (secret) values.client_secret = secret;
    await this.options.credentials.put(PRIVACY_CATEGORY, privacyKey(server), values);
  }

  private async storedValues(server: string): Promise<Record<string, string>> {
    return this.options.credentials.get(PRIVACY_CATEGORY, privacyKey(server)).catch(() => ({}));
  }

  private async storedSecret(server: string): Promise<string | undefined> {
    return (await this.storedValues(server)).client_secret;
  }

  /** Persists a finished sign-in before registering the MCP server. */
  async persist(session: Session): Promise<void> {
    if (session.status !== "authorized" || !session.tokens)
      throw new PacHttpError(409, "not_authorized", "Sign in first.");
    const existing = this.row(session.name);
    this.db.run(
      `INSERT OR REPLACE INTO mcp_oauth (server, url, resource, issuer, token_endpoint, client_id, auth_method, scopes,
        redirect_uri, proxy_token, send_resource, needs_signin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      session.name,
      session.url,
      session.discovery.resource,
      session.discovery.server.issuer,
      session.discovery.server.token_endpoint,
      session.client.clientId,
      session.client.authMethod,
      session.scopes.join(" ") || null,
      session.redirectUri,
      existing?.proxy_token ?? "",
      session.sendResource ? 1 : 0,
      existing?.created_at ?? new Date(this.now()).toISOString(),
    );
    this.tokens.delete(session.name);
    await this.saveTokens(session.name, session.tokens, session.client.clientSecret);
    session.status = "registered";
  }

  async forget(server: string) {
    if (!this.isOAuth(server)) return;
    this.db.run("DELETE FROM mcp_oauth WHERE server = ?", server);
    this.tokens.delete(server);
    await this.options.credentials
      .delete(PRIVACY_CATEGORY, privacyKey(server))
      .catch(() => undefined);
  }

  private async current(server: string): Promise<TokenSet | undefined> {
    const cached = this.tokens.get(server);
    if (cached) return cached;
    const values = await this.storedValues(server);
    if (!values.access_token) return undefined;
    const tokens: TokenSet = {
      access_token: values.access_token,
      ...(values.refresh_token ? { refresh_token: values.refresh_token } : {}),
      ...(values.expires_at ? { expires_at: Number(values.expires_at) } : {}),
    };
    this.tokens.set(server, tokens);
    return tokens;
  }

  /** A usable access token, refreshed when it is about to run out (or `force`). */
  async accessToken(server: string, force = false): Promise<string | undefined> {
    const tokens = await this.current(server);
    if (!tokens) return undefined;
    const fresh = !tokens.expires_at || tokens.expires_at - REFRESH_EARLY_MS > this.now();
    if (fresh && !force) return tokens.access_token;
    if (!tokens.refresh_token) return force ? undefined : tokens.access_token;
    let task = this.refreshing.get(server);
    if (!task) {
      task = this.refresh(server, tokens.refresh_token).finally(() =>
        this.refreshing.delete(server),
      );
      this.refreshing.set(server, task);
    }
    try {
      return (await task).access_token;
    } catch (error) {
      // An early refresh may fail for a moment; the token still works until it runs out.
      const usable = !force && tokens.expires_at !== undefined && tokens.expires_at > this.now();
      if (usable && !(error instanceof GrantRefusedError)) return tokens.access_token;
      throw error;
    }
  }

  private async refresh(server: string, refreshToken: string): Promise<TokenSet> {
    const row = this.row(server);
    if (!row) throw new OAuthError(`${server} is not connected by sign-in.`);
    const secret = await this.storedSecret(server);
    try {
      const tokens = await this.exchange(
        {
          client: {
            clientId: row.client_id,
            ...(secret ? { clientSecret: secret } : {}),
            authMethod: row.auth_method as AuthMethod,
          },
          sendResource: row.send_resource === 1,
          url: row.url,
          tokenEndpoint: row.token_endpoint,
          resource: row.resource,
        },
        { grant_type: "refresh_token", refresh_token: refreshToken },
      );
      await this.saveTokens(server, tokens);
      if (row.needs_signin)
        this.db.run("UPDATE mcp_oauth SET needs_signin = 0 WHERE server = ?", server);
      return this.tokens.get(server)!;
    } catch (error) {
      if (error instanceof GrantRefusedError)
        this.db.run("UPDATE mcp_oauth SET needs_signin = 1 WHERE server = ?", server);
      throw error;
    }
  }

  /** A `fetch` wrapper that attaches the current OAuth token and refreshes once on 401. */
  authorizedFetch(server: string): typeof fetch {
    return async (input, init) => {
      let token: string | undefined;
      try {
        token = await this.accessToken(server);
      } catch (error) {
        return this.refreshFailed(server, error);
      }
      if (!token) return this.signInNeeded(server);
      const send = (accessToken: string) => {
        const headers = new Headers(input instanceof Request ? input.headers : undefined);
        if (init?.headers) {
          new Headers(init.headers).forEach((value, key) => headers.set(key, value));
        }
        headers.set("authorization", `Bearer ${accessToken}`);
        return this.fetch(input, { ...init, headers });
      };
      let response = await send(token);
      if (response.status === 401) {
        await response.body?.cancel().catch(() => undefined);
        let again: string | undefined;
        try {
          again = await this.accessToken(server, true);
        } catch (error) {
          return this.refreshFailed(server, error);
        }
        if (!again) return this.signInNeeded(server);
        response = await send(again);
        if (response.status === 401) {
          this.db.run("UPDATE mcp_oauth SET needs_signin = 1 WHERE server = ?", server);
        }
      }
      return response;
    };
  }

  /** Asks to sign in again only when the grant was refused; an outage keeps the connector as it is. */
  private refreshFailed(server: string, error: unknown): Response {
    if (error instanceof GrantRefusedError) return this.signInNeeded(server, error);
    this.options.log.warn("PAC OAuth refresh failed", { server, error: String(error) });
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32002,
          message: `${server}: could not renew the sign-in right now. Try again shortly.`,
        },
      },
      { status: 503 },
    );
  }

  private signInNeeded(server: string, error?: unknown): Response {
    this.db.run("UPDATE mcp_oauth SET needs_signin = 1 WHERE server = ?", server);
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32001,
          message: `${server}: sign in again in 设置 · 连接器.${error ? ` (${error instanceof Error ? error.message : String(error)})` : ""}`,
        },
      },
      { status: 401 },
    );
  }
}

/** Lists tools straight from a server, for the preview. */
export async function listToolsDirect(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<McpServerPreview["tools"]> {
  const client = new McpHttpClient(url, headers, fetchImpl, 60_000);
  try {
    const tools = (await client.listTools()) as {
      name: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }[];
    return tools.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      readOnly:
        tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true,
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
    }));
  } finally {
    await client.close();
  }
}
