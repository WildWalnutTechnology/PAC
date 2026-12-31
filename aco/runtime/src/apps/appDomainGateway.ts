// oxlint-disable effecttsgo/node-builtin-import -- Loopback HTTP server with short-lived browser grants, outside Effect.
import * as NodeHttp from "node:http";

import { APP_TICKET_QUERY, type InstalledApp } from "@t3tools/pac-contracts";

import { randomId, sha256 } from "../util.ts";
import { isAppPathSlug } from "./appPath.ts";
import type { AppsService } from "./manager.ts";

interface Binding {
  appId: string;
  host: string;
  slug: string;
}

export interface AppDomainGatewayOptions {
  apps: Pick<AppsService, "get" | "ensureRunning" | "target" | "beginUse">;
  serverId: string;
  controlPlaneUrl: string;
  resolve(appId: string): Promise<{ host: string | null; slug: string | null; state: string }>;
  redeem(input: Binding & { code: string; state: string }): Promise<void>;
  port?: number;
  now?: () => number;
}

interface Grant extends Binding {
  expiresAt: number;
}

interface AppView {
  session: Grant;
  controller: AbortController;
  signal: AbortSignal;
}

const LOGIN_SECONDS = 120;
const SESSION_SECONDS = 900;
const DOMAIN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const COOKIE_FLAGS = "Path=/; Secure; HttpOnly; SameSite=Lax";

function cookie(request: NodeHttp.IncomingMessage, name: string): string {
  const prefix = name + "=";
  const values = (request.headers.cookie ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(prefix));
  return values.length === 1 ? values[0]!.slice(prefix.length) : "";
}

function isCustom(app: InstalledApp | undefined, id: string) {
  return app?.id === id && app.kind === "docker" && app.source === "custom";
}

function deny(response: NodeHttp.ServerResponse, status: number) {
  if (response.headersSent) response.destroy();
  else response.writeHead(status).end();
}

// Only this fixed wrapper runs on the computer's origin. The iframe gets neither a
// same-origin grant nor access to the owner's browser session. Even its own navigation
// is restricted to the per-view path by the parent's frame-src.
function shell(response: NodeHttp.ServerResponse, session: Grant, token: string) {
  const root = `/${session.slug}/_pac/`;
  const src = `${root}view/${token}/`;
  const nonce = randomId(18);
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-src https://${session.host}${src}`,
      "connect-src 'self'",
      "style-src 'unsafe-inline'",
      `script-src 'nonce-${nonce}'`,
    ].join("; "),
  );
  response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${session.slug}</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style>
<iframe credentialless sandbox="allow-scripts" title="${session.slug}" referrerpolicy="no-referrer" src="${src}"></iframe>
<script nonce="${nonce}">addEventListener("pagehide",e=>{if(!e.persisted)navigator.sendBeacon("${root}close/${token}")})</script>`);
}

// The untrusted frame has an opaque origin. A valid per-view token is mandatory on
// every request, including OPTIONS. Never grant credentialed CORS or expose cookies.
// Apply the sandbox on *every* response, even direct navigation to a copied asset URL.
function viewHeaders(response: NodeHttp.ServerResponse, base: string, prefix: string) {
  const source = base + prefix;
  response.setHeader(
    "Content-Security-Policy",
    [
      "sandbox allow-scripts",
      "default-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "worker-src 'none'",
      `frame-ancestors ${base}`,
      `connect-src ${source}`,
      `script-src 'unsafe-inline' ${source}`,
      `style-src 'unsafe-inline' ${source}`,
      `img-src data: blob: ${source}`,
      `font-src data: ${source}`,
      `media-src ${source}`,
    ].join("; "),
  );
  response.setHeader("Access-Control-Allow-Origin", "null");
  response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
}

const REQUEST_HEADERS = ["accept", "accept-language", "content-type", "content-length", "range"];
const RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-encoding",
  "content-disposition",
  "content-range",
  "accept-ranges",
];

/** The target comes from AppsService. Redirects cannot leave this frame's private URL prefix. */
function forward(
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  target: string,
  url: URL,
  prefix: string,
  signal: AbortSignal,
) {
  const headers: NodeHttp.OutgoingHttpHeaders = {};
  for (const key of REQUEST_HEADERS) {
    const value = request.headers[key];
    if (value !== undefined) headers[key] = value;
  }
  const upstream = NodeHttp.request(target, {
    method: request.method,
    path: url.pathname.slice(prefix.length - 1) + url.search,
    headers,
    signal,
    agent: false,
  });
  response.once("close", () => upstream.destroy());
  upstream.setTimeout(90_000, () => upstream.destroy(new Error("App timed out")));
  upstream.on("error", () => deny(response, 502));
  upstream.on("response", (source) => {
    source.on("error", () => response.destroy());
    const status = source.statusCode ?? 502;
    if (status < 200 || status > 599) {
      source.destroy();
      return deny(response, 502);
    }
    const location = source.headers.location;
    if (location && status >= 300 && status < 400) {
      const next = URL.parse(location, url.href);
      if (
        !next ||
        next.origin !== url.origin ||
        next.username ||
        next.password ||
        !next.pathname.startsWith(prefix) ||
        next.searchParams.has(APP_TICKET_QUERY)
      ) {
        source.destroy();
        return deny(response, 502);
      }
      response.setHeader("Location", next.href);
    }
    // No Set-Cookie, CORS grants, Clear-Site-Data, reporting endpoints or Refresh.
    for (const key of RESPONSE_HEADERS) {
      const value = source.headers[key];
      if (value !== undefined) response.setHeader(key, value);
    }
    response.writeHead(status);
    source.pipe(response);
  });
  request.pipe(upstream);
}

/** Caddy pins Host, X-Pac-App-Id and X-Pac-App-Slug. No route to ACO or desktop sessions. */
export async function startAppDomainGateway(options: AppDomainGatewayOptions) {
  const { apps, now = Date.now } = options;
  const logins = new Map<string, Grant>();
  const sessions = new Map<string, Grant>();
  const views = new Map<string, AppView>();
  function closeView(key: string) {
    views.get(key)?.controller.abort();
    views.delete(key);
  }
  const sweep = (appId?: string) => {
    const expired = (grant: Grant) => grant.appId === appId || grant.expiresAt <= now();
    for (const [key, grant] of logins) if (expired(grant)) logins.delete(key);
    for (const [key, grant] of sessions) if (expired(grant)) sessions.delete(key);
    for (const [key, view] of views) if (expired(view.session)) closeView(key);
  };

  async function handle(request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");

    const { host, origin } = request.headers;
    const appId = request.headers["x-pac-app-id"];
    const slug = request.headers["x-pac-app-slug"];
    if (
      !host ||
      host.length > 253 ||
      !DOMAIN.test(host) ||
      !isAppPathSlug(slug) ||
      typeof appId !== "string" ||
      !/^custom\.[a-z0-9][a-z0-9._-]{0,55}$/.test(appId) ||
      !isCustom(apps.get(appId), appId)
    )
      return deny(response, 404);
    const base = `https://${host}`;
    const path = request.url ?? "";
    const url = URL.parse(path, base);
    const root = `/${slug}/`;
    if (
      !url ||
      url.origin !== base ||
      !path.startsWith("/") ||
      path.includes("\\") ||
      !path.startsWith(url.pathname) ||
      /%(?:2f|5c|2e|25)/i.test(url.pathname) ||
      url.pathname.includes("//") ||
      url.searchParams.has(APP_TICKET_QUERY)
    )
      return deny(response, 400);
    const method = request.method ?? "";
    const dest = request.headers["sec-fetch-dest"];
    if (
      (!METHODS.has(method) && method !== "OPTIONS") ||
      request.headers.upgrade ||
      request.headers["service-worker"] ||
      dest === "serviceworker"
    )
      return deny(response, 405);
    if (url.pathname === `/${slug}` && method === "GET")
      return response.writeHead(308, { Location: root }).end();
    if (!url.pathname.startsWith(root)) return deny(response, 404);
    const local = url.pathname.slice(root.length);
    const route = /^_pac\/(view|close)\/([a-zA-Z0-9_-]{43})(\/.*)?$/.exec(local);
    if (local !== "" && local !== "_pac/auth" && !route) return deny(response, 404);

    sweep();
    const binding = await options.resolve(appId);
    if (binding.host !== host || binding.slug !== slug || binding.state !== "ready") {
      if (binding.state !== "ready") sweep(appId);
      return deny(response, 404);
    }
    if (response.destroyed) return;
    const matches = (grant?: Grant) =>
      grant?.appId === appId &&
      grant.host === host &&
      grant.slug === slug &&
      grant.expiresAt > now();
    const sessionCookie = `__Host-pac-app-session-${slug}`;
    const loginCookie = `__Host-pac-app-login-${slug}`;
    if (route) {
      const token = route[2]!;
      const view = views.get(token);
      if (!view || !matches(view.session)) return deny(response, 403);
      if (route[1] === "close") {
        if (
          route[3] ||
          method !== "POST" ||
          origin !== base ||
          sessions.get(cookie(request, sessionCookie)) !== view.session
        )
          return deny(response, 403);
        closeView(token);
        return response.writeHead(204).end();
      }
      const read = method === "GET" || method === "HEAD";
      if (
        !route[3] ||
        dest === "document" ||
        ((!read || origin !== undefined) && origin !== "null")
      )
        return deny(response, 403);
      const prefix = `${root}_pac/view/${token}/`;
      viewHeaders(response, base, prefix);
      if (method === "OPTIONS") {
        const requested = request.headers["access-control-request-method"];
        const headers = request.headers["access-control-request-headers"];
        if (
          typeof requested !== "string" ||
          !METHODS.has(requested) ||
          (headers !== undefined &&
            (typeof headers !== "string" || headers.toLowerCase() !== "content-type"))
        )
          return deny(response, 403);
        response.setHeader("Access-Control-Allow-Methods", requested);
        response.setHeader("Access-Control-Allow-Headers", "Content-Type");
        return response.writeHead(204).end();
      }
      const app = await apps.ensureRunning(appId);
      if (!isCustom(app, appId) || app.state !== "running") return deny(response, 503);
      const target = await apps.target(appId);
      if (!target || view.signal.aborted || !matches(view.session)) return deny(response, 503);
      if (response.destroyed) return;
      response.once("close", apps.beginUse(appId));
      return forward(request, response, target, url, prefix, view.signal);
    }

    // Account redirects and cookies are exclusive to a top-level document.
    if (
      method !== "GET" ||
      (dest && dest !== "document") ||
      (origin !== undefined && origin !== base)
    )
      return deny(response, 403);
    if (local === "_pac/auth") {
      const nonce = cookie(request, loginCookie);
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const challenge = logins.get(nonce);
      if (
        !matches(challenge) ||
        state !== sha256(nonce).slice(0, 32) ||
        !/^[0-9a-f]{64}$/.test(code)
      )
        return deny(response, 403);
      try {
        await options.redeem({ appId, host, slug, code, state });
      } catch {
        return deny(response, 403);
      }
      if (!logins.delete(nonce) || !matches(challenge)) return deny(response, 403);
      const token = randomId(32);
      sessions.set(token, { appId, host, slug, expiresAt: now() + SESSION_SECONDS * 1000 });
      response.setHeader("Set-Cookie", [
        `${loginCookie}=; ${COOKIE_FLAGS}; Max-Age=0`,
        `${sessionCookie}=${token}; ${COOKIE_FLAGS}; Max-Age=${SESSION_SECONDS}`,
      ]);
      return response.writeHead(303, { Location: root }).end();
    }
    const session = sessions.get(cookie(request, sessionCookie));
    if (!session || !matches(session)) {
      if (logins.size >= 512) return deny(response, 429);
      const nonce = randomId(32);
      const login = new URL(
        `/api/servers/${encodeURIComponent(options.serverId)}/app-login`,
        options.controlPlaneUrl,
      );
      login.searchParams.set("host", host);
      login.searchParams.set("slug", slug);
      login.searchParams.set("state", sha256(nonce).slice(0, 32));
      logins.set(nonce, { appId, host, slug, expiresAt: now() + LOGIN_SECONDS * 1000 });
      response.setHeader(
        "Set-Cookie",
        `${loginCookie}=${nonce}; ${COOKIE_FLAGS}; Max-Age=${LOGIN_SECONDS}`,
      );
      return response.writeHead(302, { Location: login.href }).end();
    }

    if (views.size >= 512) return deny(response, 429);
    const token = randomId(32);
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(Math.max(1, session.expiresAt - now())),
    ]);
    views.set(token, { session, controller, signal });
    shell(response, session, token);
  }

  const server = NodeHttp.createServer((request, response) => {
    void handle(request, response).catch(() => deny(response, 503));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 17469, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing app gateway port");
  return {
    port: address.port,
    revoke: (appId: string) => sweep(appId),
    close: () =>
      new Promise<void>((resolve) => {
        logins.clear();
        sessions.clear();
        for (const key of views.keys()) closeView(key);
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
