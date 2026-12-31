// oxlint-disable effecttsgo/global-date -- The gateway expires tickets and sessions outside Effect.
/**
 * 06 · 6.3 应用网关: subdomains exchange tickets for cookies. Cross-site frames without cookies
 * carry the session in `/pac/app/<id>/~s/<session>/...`. For first-party apps with `ui.guests`,
 * `~guest/` issues an app-only guest session. The app controls what that visitor can see.
 */
import {
  APP_GUEST_URL_HEADER,
  APP_PUBLIC_ACCESS_HEADER,
  APP_TICKET_QUERY,
  APP_VISITOR_HEADER,
  htmlLanguageTag,
  PAC_UI_DEFAULT_LOCALE,
  pacUiLocaleFromAcceptLanguage,
  pacUiLocaleFromTag,
  type PacUiLocale,
  crossSiteAppCookie,
  isLoopbackHostname,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import { localizedAppFailure } from "../locale/routeErrors.ts";
import { uiMessage, type UiMessage } from "../locale/messages.ts";

import type { AppImagesService } from "../llm/images.ts";
import type { createArtGateway } from "./artGateway.ts";
import {
  json,
  pacWebSocketProxy,
  type PacCaller,
  type PacHostRoute,
  type PacHttpRoute,
} from "../module.ts";
import { PacHttpError, randomId, readBoundedJson, sha256, sleep } from "../util.ts";
import type { AppsService, AppVisitor } from "./manager.ts";
import { appSlug } from "./manifest.ts";
import { asciiJson } from "./mcpClient.ts";
import type { PublicAddress } from "./publicAddress.ts";

export const GATEWAY_COOKIE_PREFIX = "pac_gw_";

/** A browser path shares the desktop's origin. Third-party containers need the native app's isolated origin. */
export function requiresNativeApp(request: Request, url: URL, app: InstalledApp): boolean {
  return (
    app.kind === "docker" &&
    app.source !== "pac" &&
    (request.headers.get("x-pac-web-access") === "1" || url.hostname.endsWith(".pac.computer"))
  );
}

export const NATIVE_APP_REQUIRED = "Connect to this computer in PAC, then open the app.";

/** How long a stop waits for saves that are already on their way. */
const SAVE_WAIT_MS = 3000;

/** Guest sessions held at once across all apps; more visitors wait until old ones expire. */
export const MAX_GUEST_SESSIONS = 2000;

/**
 * Only first-party apps that ask for it take guests: a guest entry puts the app in front of anyone
 * who has the computer's web address, so the app must check every request itself.
 */
export function allowsGuests(app: InstalledApp): boolean {
  return app.kind === "docker" && app.source === "pac" && app.manifest?.ui?.guests === true;
}

// Path-form apps share the ACO host. Only the gateway may receive or set its credentials.
function isAppCookie(name: string): boolean {
  const key = name.toLowerCase();
  return (
    !key.startsWith(GATEWAY_COOKIE_PREFIX) &&
    !key.startsWith("__host-pac-app-") &&
    !key.startsWith("t3_session") &&
    !key.startsWith("t3_dev_session") &&
    key !== "pac_session" &&
    key !== "pac_oauth"
  );
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);
/** Headers that prevent the Pac desktop/settings shell from embedding an app in its own iframe. */
const FRAME_BLOCKING_HEADERS = new Set(["x-frame-options", "cross-origin-resource-policy"]);
const CSP_HEADERS = new Set(["content-security-policy", "content-security-policy-report-only"]);

/**
 * Strips only the `frame-ancestors` directive from a Content-Security-Policy header so container
 * apps (such as Vaultwarden) can render inside Pac's iframe while keeping all other CSP rules.
 */
export function stripCspFrameAncestors(value: string): string | null {
  const kept: string[] = [];
  for (const raw of value.split(";")) {
    const part = raw.trim();
    if (part.length === 0) continue;
    if (/^frame-ancestors(?:\s|$)/i.test(part)) {
      const comma = part.indexOf(",");
      if (comma !== -1) {
        const rest = part.slice(comma + 1).trim();
        if (rest.length > 0) kept.push(rest);
      }
      continue;
    }
    kept.push(part);
  }
  return kept.length > 0 ? kept.join("; ") : null;
}

interface Ticket {
  appId: string;
  visitor: AppVisitor;
  expiresAt: number;
}
interface GatewaySession {
  appId: string;
  readonly locale?: PacUiLocale | undefined;
  visitor: AppVisitor;
  expiresAt: number;
}

export interface GatewayOptions {
  environmentId?: string;
  ticketTtlMs?: number;
  sessionTtlMs?: number;
  now?: () => number;
  fetch?: typeof fetch;
  /**
   * The computer's public web address (https://<name>.pac.computer). While it is unknown (null)
   * the gateway uses the origin of the last request that came in through the web proxy.
   */
  publicAddress?: () => PublicAddress | null;
  /** Image generation for the built-in design app, whose container has no network. */
  images?: () => AppImagesService | undefined;
  art?: ReturnType<typeof createArtGateway>;
}

/** Apps whose page may spend the owner's image credit. Only built-in ones. */
const IMAGE_APPS = new Set(["pac.paper"]);
const IMAGE_REQUEST_BYTES = 40 * 1024 * 1024;

// Also consume obsolete hostnames here so an old iframe never falls through to the ACO UI.
const HOST_PATTERN = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-f0-9]{32})?\.localhost$/;

export class AppGateway {
  private readonly tickets = new Map<string, Ticket>();
  private readonly sessions = new Map<string, GatewaySession>();
  /** appId + visitor -> the path-form session token handed out for them. */
  private readonly pathSessions = new Map<string, string>();
  private readonly stopping = new Map<string, Promise<InstalledApp>>();
  /** Requests that can change something and have no answer yet, by app. */
  private readonly writes = new Map<string, number>();
  private readonly ticketTtlMs: number;
  private readonly sessionTtlMs: number;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;

  private readonly apps: AppsService;
  private readonly environmentId: string;
  private readonly publicAddress: GatewayOptions["publicAddress"];
  private readonly images: GatewayOptions["images"];
  private readonly art: GatewayOptions["art"];
  private learnedOrigin: string | null = null;

  constructor(apps: AppsService, options: GatewayOptions = {}) {
    this.apps = apps;
    this.environmentId = options.environmentId || randomId(24);
    this.ticketTtlMs = options.ticketTtlMs ?? 60_000;
    this.sessionTtlMs = options.sessionTtlMs ?? 12 * 3600_000;
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetch ?? fetch;
    this.publicAddress = options.publicAddress;
    this.images = options.images;
    this.art = options.art;
  }

  /** `~pac/images` under the app's own origin. See `appImages.ts` in pac-contracts. */
  private async serveImages(
    request: Request,
    app: InstalledApp,
    visitor: AppVisitor,
    rest: string,
  ) {
    const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    try {
      if (app.source !== "pac" || !IMAGE_APPS.has(app.id))
        throw new PacHttpError(404, "not_found", "This app cannot generate images.");
      if (visitor.kind !== "user")
        throw new PacHttpError(403, "forbidden", "Only the owner can generate images.");
      const images = this.images?.();
      if (!images) throw new PacHttpError(503, "unavailable", "Image generation is unavailable.");
      const caller: PacCaller = { kind: "user" };
      const [, id, file] = /^\/(pac-media-[A-Za-z0-9_-]{1,64})(\/file)?$/.exec(rest) ?? [];
      if (rest === "" && request.method === "GET")
        return json(await images.catalog(), 200, headers);
      if (rest === "" && request.method === "POST") {
        // Another site can only send this type after a CORS preflight, which never succeeds here.
        if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? ""))
          throw new PacHttpError(415, "unsupported_media_type", "Expected JSON.");
        const body = await readBoundedJson(request, IMAGE_REQUEST_BYTES);
        return json(await images.start(body, caller), 200, headers);
      }
      if (!id || request.method !== "GET")
        throw new PacHttpError(404, "not_found", "Unknown image request.");
      if (!file) return json(await images.status(id, caller), 200, headers);
      const { bytes, mimeType } = await images.file(id, caller);
      return new Response(new Uint8Array(bytes), {
        headers: { ...headers, "content-type": mimeType },
      });
    } catch (error) {
      if (!(error instanceof PacHttpError)) throw error;
      return json({ error: error.code, message: error.message }, error.status, headers);
    }
  }

  /** Caddy sets `x-pac-web-access` on everything it forwards from the computer's web address. */
  private notePublicOrigin(request: Request, url: URL) {
    if (url.protocol === "https:" && request.headers.get("x-pac-web-access") === "1")
      this.learnedOrigin = url.origin;
  }

  /** The public address of the app's guest entry, or undefined when it has none. */
  guestUrl(app: InstalledApp): string | undefined {
    if (!allowsGuests(app)) return undefined;
    const known = this.publicAddress?.() ?? null;
    const origin = known ? known.origin : this.learnedOrigin;
    return origin ? `${origin}/pac/app/${encodeURIComponent(app.id)}/~guest/` : undefined;
  }

  private cookieName(app: InstalledApp): string {
    return `${GATEWAY_COOKIE_PREFIX}${appSlug(app.id).replaceAll("-", "_")}`;
  }

  /**
   * `/pac/app/<id>/~guest/<rest>`: a browser without a session for this app gets a guest session
   * (a cookie scoped to the app's path) and goes on to `/pac/app/<id>/<rest>`. A browser that
   * already has a session, such as the owner's, keeps it.
   */
  private guestEntry(
    request: Request,
    url: URL,
    app: InstalledApp,
    prefix: string,
    rest: string,
  ): Response {
    if (!allowsGuests(app))
      return page(
        request,
        404,
        say(request, "Page not found"),
        say(request, "This app cannot be opened with a guest link."),
      );
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD")
      return page(
        request,
        405,
        say(request, "Request refused"),
        say(request, "A guest link can only be opened in a browser."),
      );
    if (this.stopping.has(app.id))
      return page(
        request,
        503,
        say(request, "The app is stopping"),
        say(request, "Open the link again in a moment."),
      );
    this.notePublicOrigin(request, url);
    const cookieName = this.cookieName(app);
    const location = `${prefix}/${rest.replace(/^\/+/, "")}${url.search}`;
    const headers = { location, "cache-control": "no-store", "referrer-policy": "no-referrer" };
    const current = this.sessions.get(
      parseCookies(request.headers.get("cookie")).get(cookieName) ?? "",
    );
    if (current && current.appId === app.id && current.expiresAt > this.now())
      return new Response(null, { status: 302, headers });
    const guest = this.guestSession(url, app, `${prefix}/`);
    if (!guest) return tooManyGuests(request);
    return new Response(null, {
      status: 302,
      headers: { ...headers, "set-cookie": guest.setCookie },
    });
  }

  /** A new guest session for this app, or null while too many are open. */
  private guestSession(url: URL, app: InstalledApp, cookiePath: string) {
    this.sweep();
    let guests = 0;
    for (const session of this.sessions.values()) if (session.visitor.kind === "guest") guests++;
    if (guests >= MAX_GUEST_SESSIONS) return null;
    const token = randomId(24);
    this.sessions.set(token, {
      appId: app.id,
      locale: urlLocale(url),
      visitor: { kind: "guest", id: `guest-${randomId(12)}`, label: "访客" },
      expiresAt: this.now() + this.sessionTtlMs,
    });
    const cookie = `${this.cookieName(app)}=${token}`;
    const secure = url.protocol === "https:" ? "; Secure" : "";
    return {
      cookie,
      setCookie: `${cookie}; Path=${cookiePath}; HttpOnly; SameSite=Lax${secure}; Max-Age=${Math.floor(this.sessionTtlMs / 1000)}`,
    };
  }

  /** Cookies ignore tunnel ports. Each app needs a distinct parent domain on each computer. */
  appHostname(slug: string): string {
    const scope = sha256(`${this.environmentId}\0${slug}`).slice(0, 32);
    return `${slug}.${scope}.localhost`;
  }

  issueTicket(appId: string, visitor: AppVisitor): string {
    if (this.stopping.has(appId)) {
      throw new PacHttpError(409, "app_stopping", "The app is stopping. Open it again shortly.");
    }
    this.sweep();
    const ticket = randomId(24);
    this.tickets.set(ticket, { appId, visitor, expiresAt: this.now() + this.ticketTtlMs });
    return ticket;
  }

  /**
   * The path-form session for this visitor of this app: the one already handed out while it is
   * valid, so the window's URLs stay the same from one open to the next and the browser can keep
   * the app's scripts and styles in its cache.
   */
  private pathSessionFor(appId: string, visitor: AppVisitor, locale?: PacUiLocale): string {
    // openUrls just swept the maps when issuing the host ticket.
    // A later open in another language must not change this window’s requests.
    const key = `${appId}\n${locale ?? ""}\n${asciiJson(visitor)}`;
    const existing = this.pathSessions.get(key);
    const live = existing === undefined ? undefined : this.sessions.get(existing);
    // Reused only with most of its lifetime left: a window may stay open for hours.
    if (existing !== undefined && live && live.expiresAt - this.now() > this.sessionTtlMs / 2) {
      return existing;
    }
    const token = randomId(24);
    this.sessions.set(token, { appId, visitor, locale, expiresAt: this.now() + this.sessionTtlMs });
    this.pathSessions.set(key, token);
    return token;
  }

  /** Retire old windows on an explicit stop. Idle stops and restarts keep their sessions. */
  stopApp(appId: string): Promise<InstalledApp> {
    const pending = this.stopping.get(appId);
    if (pending) return pending;
    const task = this.finishWrites(appId)
      .then(() => this.apps.stop(appId))
      .then((app) => {
        if (app.state === "stopped") this.sweep(appId);
        return app;
      })
      .finally(() => this.stopping.delete(appId));
    this.stopping.set(appId, task);
    return task;
  }

  async stopIfUnused(appId: string): Promise<InstalledApp | null> {
    await this.finishWrites(appId);
    return this.apps.stopIfUnused(appId, () => this.sweep(appId));
  }

  /** An editor saves as its window closes, and the container would not wait for that. */
  private async finishWrites(appId: string): Promise<void> {
    for (let waited = 0; this.writes.has(appId) && waited < SAVE_WAIT_MS; waited += 50)
      await sleep(50);
  }

  private beginWrite(appId: string): () => void {
    this.writes.set(appId, (this.writes.get(appId) ?? 0) + 1);
    return () => {
      const left = (this.writes.get(appId) ?? 1) - 1;
      if (left > 0) this.writes.set(appId, left);
      else this.writes.delete(appId);
    };
  }

  private sweep(revokeAppId?: string) {
    const now = this.now();
    for (const [key, ticket] of this.tickets)
      if (ticket.expiresAt <= now || ticket.appId === revokeAppId) this.tickets.delete(key);
    for (const [key, session] of this.sessions)
      if (session.expiresAt <= now || session.appId === revokeAppId) this.sessions.delete(key);
    for (const [key, token] of this.pathSessions)
      if (!this.sessions.has(token)) this.pathSessions.delete(key);
  }

  /**
   * Builds the URLs the App loads in the window. The host form carries a one-use ticket that the
   * gateway swaps for a cookie. The path form goes straight to the session path: the answer comes
   * from an authenticated call, and the session ends up in that path anyway, so skipping the
   * ticket's redirect saves a round trip to the computer on every open.
   */
  openUrls(
    app: InstalledApp,
    origin: URL,
    visitor: AppVisitor,
    target?: string,
    locale?: PacUiLocale,
  ) {
    const rawEntry = app.manifest?.ui?.entry ?? "/";
    const entry = rawEntry.startsWith("/") ? rawEntry : `/${rawEntry}`;
    const port = origin.port ? `:${origin.port}` : "";
    const extra = [
      target ? `pac_target=${encodeURIComponent(target)}` : "",
      locale ? `pac_lang=${encodeURIComponent(locale)}` : "",
    ]
      .filter((part) => part.length > 0)
      .join("&");
    const hostTicket = this.issueTicket(app.id, visitor);
    const separator = (value: string) => (value.includes("?") ? "&" : "?");
    const url = `http://${this.appHostname(appSlug(app.id))}${port}${entry}${separator(entry)}${APP_TICKET_QUERY}=${hostTicket}${extra ? `&${extra}` : ""}`;
    const session = this.pathSessionFor(app.id, visitor, locale);
    const pathEntry = `/pac/app/${encodeURIComponent(app.id)}/~s/${session}${entry}`;
    const pathUrl = `${origin.origin}${pathEntry}${extra ? `${separator(pathEntry)}${extra}` : ""}`;
    return { url, pathUrl };
  }

  hostRoute(): PacHostRoute {
    return {
      match: (hostname) => {
        const match = HOST_PATTERN.exec(hostname);
        return match ? { slug: match[1]!, hostname } : null;
      },
      handle: async (request, { params, url }) => {
        if (params.hostname !== this.appHostname(params.slug!))
          return page(
            request,
            404,
            say(request, "This app address is no longer valid"),
            say(request, "Open the app again from this cloud computer's desktop."),
          );
        const app = this.apps.bySlug(params.slug!);
        if (!app || app.kind !== "docker")
          return page(
            request,
            404,
            say(request, "App not found"),
            say(request, "It may have been uninstalled. Open it again from the PAC desktop."),
          );
        if (isForeignLoopbackWrite(request, url))
          return page(
            request,
            403,
            say(request, "Request refused"),
            say(request, "Another local page cannot act for this app."),
          );
        return this.serve(request, url, app, {
          prefix: "",
          cookiePath: "/",
          forwardPath: url.pathname,
        });
      },
    };
  }

  pathRoute(): PacHttpRoute {
    return {
      method: "*",
      path: "/pac/app/:id/*",
      auth: false,
      handle: async (request, { params, url }) => {
        const id = params.id!;
        const app = this.apps.get(id);
        if (!app || app.kind !== "docker")
          return page(
            request,
            404,
            say(request, "App not found"),
            say(request, "It may have been uninstalled. Open it again from the PAC desktop."),
          );
        // Check even a previously issued ticket or path session before exchanging or using it.
        if (requiresNativeApp(request, url, app))
          return page(
            request,
            403,
            say(request, "Open it in PAC"),
            say(request, NATIVE_APP_REQUIRED),
          );
        const prefix = `/pac/app/${encodeURIComponent(id)}`;
        let rest = params["*"] ?? "";
        if (rest === "" && !url.pathname.endsWith("/")) {
          return new Response(null, {
            status: 302,
            headers: { location: `${prefix}/${url.search}` },
          });
        }
        const guest = /^~guest(?:\/(.*))?$/s.exec(rest);
        if (guest) return this.guestEntry(request, url, app, prefix, guest[1] ?? "");
        // The path form carries the session in the path (/pac/app/<id>/~s/<session>/...): the
        // window that embeds it (the App's agentcloudos:// page) is cross-site to the runtime's
        // loopback origin, where a SameSite cookie is not sent. Relative URLs keep the prefix.
        const carried = /^~s\/([A-Za-z0-9_-]{16,64})(?:\/(.*))?$/s.exec(rest);
        let pathSession: string | undefined;
        if (carried) {
          pathSession = carried[1]!;
          if (carried[2] === undefined) {
            return new Response(null, {
              status: 302,
              headers: { location: `${prefix}/~s/${pathSession}/${url.search}` },
            });
          }
          rest = carried[2];
        }
        return this.serve(request, url, app, {
          prefix: pathSession ? `${prefix}/~s/${pathSession}` : prefix,
          cookiePath: `${prefix}/`,
          forwardPath: `/${rest}`,
          pathForm: true,
          ...(pathSession ? { pathSession } : {}),
        });
      },
    };
  }

  private async serve(
    request: Request,
    url: URL,
    app: InstalledApp,
    form: {
      prefix: string;
      cookiePath: string;
      forwardPath: string;
      pathForm?: boolean;
      pathSession?: string;
    },
  ): Promise<Response> {
    // Validate the presented token below. Issuing tickets and guest sessions collects
    // expired entries, so an asset request need not scan every open window.
    this.notePublicOrigin(request, url);
    const cookieName = this.cookieName(app);

    // 1. Ticket -> cookie -> redirect without the ticket.
    const ticketValue = url.searchParams.get(APP_TICKET_QUERY);
    if (ticketValue !== null) {
      const ticket = this.tickets.get(ticketValue);
      this.tickets.delete(ticketValue);
      if (!ticket || ticket.expiresAt <= this.now() || ticket.appId !== app.id) {
        return page(
          request,
          401,
          say(request, "This link has expired"),
          say(request, "Open this app again from the PAC desktop."),
        );
      }
      const token = randomId(24);
      this.sessions.set(token, {
        appId: app.id,
        visitor: ticket.visitor,
        locale: urlLocale(url),
        expiresAt: this.now() + this.sessionTtlMs,
      });
      const clean = new URL(url);
      clean.searchParams.delete(APP_TICKET_QUERY);
      const location = form.pathForm
        ? `${form.cookiePath}~s/${token}${form.forwardPath}${clean.search}`
        : `${clean.pathname}${clean.search}`;
      // Host form runs inside Pac App's cross-site iframe, where SameSite=Lax cookies are withheld;
      // Chromium treats *.localhost as potentially trustworthy, so SameSite=None; Secure works over http.
      const sameSite = form.pathForm ? "SameSite=Lax" : "SameSite=None; Secure";
      return new Response(null, {
        status: 302,
        headers: {
          location,
          "set-cookie": `${cookieName}=${token}; Path=${form.cookiePath}; HttpOnly; ${sameSite}; Max-Age=${Math.floor(this.sessionTtlMs / 1000)}`,
          "cache-control": "no-store",
        },
      });
    }

    // 2. Cookie.
    const cookies = parseCookies(request.headers.get("cookie"));
    const sessionToken = form.pathSession ?? cookies.get(cookieName);
    const session = sessionToken ? this.sessions.get(sessionToken) : undefined;
    if (!sessionToken || !session || session.appId !== app.id || session.expiresAt <= this.now()) {
      // The address bar shows the page a guest link led to. Reloaded after the session ended, or
      // sent on to someone else, that address has to open like the link itself.
      if (
        allowsGuests(app) &&
        form.pathForm &&
        !form.pathSession &&
        form.forwardPath === "/" &&
        url.search !== "" &&
        request.method === "GET" &&
        request.headers.get("accept")?.includes("text/html") &&
        !this.stopping.has(app.id)
      ) {
        const guest = this.guestSession(url, app, form.cookiePath);
        if (!guest) return tooManyGuests(request);
        cookies.set(cookieName, guest.cookie.slice(cookieName.length + 1));
        const headers = new Headers(request.headers);
        headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
        const response = await this.serve(
          new Request(request.url, { headers, signal: request.signal }),
          url,
          app,
          form,
        );
        response.headers.append("set-cookie", guest.setCookie);
        return response;
      }
      return page(
        request,
        401,
        say(request, "Open it from the PAC desktop"),
        say(request, "This app only opens in a window on the PAC desktop."),
      );
    }
    // Relative requests and redirects often omit pac_lang. An explicit override
    // applies to this request only, never to another window's session.
    const locale = urlLocale(url) ?? session.locale;
    const sessionNotice = (status: number, title: UiMessage, body: UiMessage) => {
      const language = locale ?? requestLocale(request);
      return page(
        request,
        status,
        uiMessage(language, title),
        uiMessage(language, body),
        undefined,
        language,
      );
    };
    if (this.stopping.has(app.id))
      return sessionNotice(503, "The app is stopping", "Open the app again in a moment.");
    if (session.visitor.kind === "guest") {
      // The app may have been replaced by one that does not take guests.
      const installed = this.apps.get(app.id);
      if (!installed || !allowsGuests(installed)) {
        this.sessions.delete(sessionToken);
        return sessionNotice(
          401,
          "This link has expired",
          "This app can no longer be opened with a guest link.",
        );
      }
      // Agent tools are for the owner's threads and bots, never for guests.
      const mcp = installed.manifest?.mcp?.endpoint;
      if (mcp && (form.forwardPath === mcp || form.forwardPath.startsWith(`${mcp}/`)))
        return sessionNotice(403, "Request refused", "Guests cannot use this endpoint.");
    }
    session.expiresAt = this.now() + this.sessionTtlMs;
    this.apps.touch(app.id);
    const art = /^\/~pac\/art(\/.*)?$/.exec(form.forwardPath);
    if (art) {
      if (app.id !== "pac.art" || app.source !== "pac" || !this.art)
        return json({ error: "not_found" }, 404);
      if (session.visitor.kind !== "user") return json({ error: "forbidden" }, 403);
      return this.art.handle(request, art[1] ?? "");
    }
    const images = /^\/~pac\/images(\/.*)?$/.exec(form.forwardPath);
    if (images) return this.serveImages(request, app, session.visitor, images[1] ?? "");

    // A real frame can use its first authenticated GET when the container becomes ready.
    // Keep polling clients, subresources, guest links and writes on the immediate response path.
    let current = app;
    if (
      (current.state === "stopped" || current.state === "starting") &&
      session.visitor.kind !== "guest" &&
      request.method === "GET" &&
      (request.headers.get("sec-fetch-dest") === "document" ||
        request.headers.get("sec-fetch-dest") === "iframe") &&
      request.headers.get("accept")?.includes("text/html") &&
      !request.headers.has("upgrade")
    ) {
      await this.apps.waitForWindowStart(app.id, request.signal);
      current = this.apps.get(app.id) ?? current;
      if (current.state !== "running") return startingResponse(request, current, locale);
    }
    if (this.apps.isIdleStopping(app.id)) {
      void this.apps.ensureRunning(app.id).catch(() => undefined);
      return startingResponse(request, current, locale);
    }
    if (current.state !== "running") {
      if (current.state === "stopped" || current.state === "error")
        void this.apps.ensureRunning(app.id).catch(() => undefined);
      return startingResponse(request, current, locale);
    }
    const base = await this.apps.target(app.id).catch(() => null);
    // The stop may have finished while the gateway was looking up the container.
    if (this.sessions.get(sessionToken) !== session || session.expiresAt <= this.now())
      return sessionNotice(
        401,
        "This link has expired",
        "Open this app again from the PAC desktop.",
      );
    if (this.stopping.has(app.id))
      return sessionNotice(503, "The app is stopping", "Open the app again in a moment.");
    if (!base) {
      void this.apps.ensureRunning(app.id).catch(() => undefined);
      return startingResponse(request, current, locale);
    }

    // 4. Forward.
    const upstream = new URL(`${base}${form.forwardPath}`);
    upstream.search = url.search;
    const headers = new Headers();
    request.headers.forEach((value, key) => {
      const name = key.toLowerCase();
      if (
        HOP_BY_HOP.has(name) ||
        name === "authorization" ||
        name === "x-pac-web-access" ||
        name.startsWith("x-pac-edit-") ||
        name === APP_VISITOR_HEADER ||
        name === APP_GUEST_URL_HEADER ||
        name === APP_PUBLIC_ACCESS_HEADER ||
        name === "cookie"
      )
        return;
      if (name.startsWith("sec-websocket-")) return;
      headers.set(key, value);
    });
    if (locale) headers.set("accept-language", htmlLanguageTag(locale));
    const appCookies = [...cookies].filter(([name]) => isAppCookie(name));
    if (appCookies.length > 0)
      headers.set("cookie", appCookies.map(([name, value]) => `${name}=${value}`).join("; "));
    headers.set(APP_VISITOR_HEADER, asciiJson(session.visitor));
    const guestUrl = this.guestUrl(app);
    if (guestUrl) headers.set(APP_GUEST_URL_HEADER, guestUrl);
    if (session.visitor.kind !== "guest" && allowsGuests(app)) {
      const known = this.publicAddress?.();
      if (known)
        headers.set(
          APP_PUBLIC_ACCESS_HEADER,
          asciiJson({ state: known.state, setupUrl: known.setupUrl }),
        );
    }
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
    if (form.prefix) headers.set("x-forwarded-prefix", form.prefix);

    if ((request.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
      const wsHeaders: Record<string, string> = {
        [APP_VISITOR_HEADER]: asciiJson(session.visitor),
      };
      if (locale) wsHeaders["accept-language"] = htmlLanguageTag(locale);
      if (appCookies.length > 0) wsHeaders.cookie = headers.get("cookie")!;
      const protocol = request.headers.get("sec-websocket-protocol");
      if (protocol) wsHeaders["sec-websocket-protocol"] = protocol;
      return pacWebSocketProxy(upstream.toString().replace(/^http/, "ws"), wsHeaders, {
        onConnect: () => this.apps.beginUse(app.id),
      });
    }

    const method = request.method.toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD" && request.body !== null;
    let response: Response;
    // Long-running writes also hold a lease before the first response headers arrive.
    const done = this.apps.beginUse(app.id);
    const written = method === "GET" || method === "HEAD" ? undefined : this.beginWrite(app.id);
    try {
      response = await this.fetchImpl(upstream, {
        method,
        headers,
        redirect: "manual",
        signal: request.signal,
        ...(hasBody ? { body: request.body, duplex: "half" } : {}),
      } as RequestInit);
    } catch {
      done();
      if (!request.signal.aborted) {
        this.apps.forgetTarget(app.id);
        void this.apps.status(app.id).catch(() => undefined);
      }
      return startingResponse(request, current, locale);
    } finally {
      written?.();
    }

    // The lease spans the live response. A cancelled reader or failed upstream never calls flush.
    let body: ReadableStream<Uint8Array> | null = null;
    if (method === "HEAD" || response.body === null) {
      done();
    } else {
      const stream = new TransformStream<Uint8Array, Uint8Array>();
      void response.body.pipeTo(stream.writable, { signal: request.signal }).then(done, done);
      body = stream.readable;
    }

    const out = new Headers();
    response.headers.forEach((value, key) => {
      const name = key.toLowerCase();
      if (
        HOP_BY_HOP.has(name) ||
        FRAME_BLOCKING_HEADERS.has(name) ||
        name.startsWith("x-pac-edit-") ||
        name === "content-encoding" ||
        name === "content-length" ||
        name === "set-cookie"
      )
        return;
      if (CSP_HEADERS.has(name)) {
        const cleaned = stripCspFrameAncestors(value);
        if (cleaned !== null) out.set(key, cleaned);
        return;
      }
      if (name === "location" && form.prefix && value.startsWith("/") && !value.startsWith("//")) {
        // Apps that honor X-Forwarded-Prefix already include the gateway session path.
        const prefixed =
          value.startsWith(`${form.prefix}/`) || value.split(/[?#]/, 1)[0] === form.prefix;
        out.set(key, prefixed ? value : `${form.prefix}${value}`);
        return;
      }
      out.set(key, value);
    });
    for (const cookie of response.headers.getSetCookie()) {
      const name = /^([^;=\s]+)\s*=/.exec(cookie)?.[1];
      if (!name || !isAppCookie(name)) continue;
      out.append(
        "set-cookie",
        form.prefix ? scopeCookie(cookie, form.prefix) : crossSiteAppCookie(cookie),
      );
    }
    const contentType = out.get("content-type");
    const cacheControl =
      method === "GET" && (form.pathSession || !form.pathForm)
        ? staticCacheControl(response, contentType)
        : response.headers.get("cache-control");
    // Let ACO negotiate compression for public build assets. Keep live responses unbuffered.
    const buildAsset =
      app.source === "pac" &&
      method === "GET" &&
      response.status === 200 &&
      /^(?:text\/(?:css|javascript)|application\/javascript)(?:;|$)/i.test(contentType ?? "") &&
      ((/^\/assets\/[\w.-]+\.(?:js|css)$/.test(form.forwardPath) &&
        (cacheControl === "public, max-age=31536000, immutable" ||
          (cacheControl === "public, max-age=3600" &&
            /-[\w-]{8,16}\.(?:js|css)$/.test(form.forwardPath)))) ||
        (app.id === "pac.slides" &&
          cacheControl === "public, max-age=31536000, immutable" &&
          /^\/_assets\/\d+\.\d+\.\d+\/[\w-]+\.(?:js|css)$/.test(form.forwardPath)));
    out.set("cache-control", buildAsset ? cacheControl : withNoTransform(cacheControl));
    // A session in the path must not leak to other sites through the Referer header.
    if (form.pathSession) out.set("referrer-policy", "same-origin");
    // A path-session entry is not the origin root. Keep launch assets inside
    // the session without exposing its token in JS, CSS or cacheable markup.
    const adaptEntry =
      form.pathSession &&
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      app.source === "catalog" &&
      method === "GET" &&
      (form.forwardPath === "/" || form.forwardPath === "/index.html") &&
      /^catalog\.(excalidraw|open-design|open-webui|open-notebook|it-tools)$/.test(app.id) &&
      /\bPAC-iPhone\//.test(request.headers.get("user-agent") ?? "") &&
      response.status === 200 &&
      /^text\/html(?:\s*;\s*charset=["']?utf-8["']?)?$/i.test(contentType ?? "") &&
      !response.headers.has("content-disposition") &&
      !response.headers.has("content-range");
    if (adaptEntry && body) {
      body = phoneCatalogEntry(body);
      out.delete("etag");
      out.delete("last-modified");
      out.set("cache-control", "private, no-store");
    }
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: out,
    });
  }
}

// Limit edits to the exact src/href token. Attribute-like text in data-*,
// script bodies and quoted examples is not a network request.
function phoneAssetTag(name: string, tag: string): string {
  const attribute =
    /[\t\n\f\r ]+([^\s/"'=<>]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gy;
  const attrs = new Map<string, string>();
  const target = name === "link" ? "href" : "src";
  let pathOffset = -1;
  for (;;) {
    const match = attribute.exec(tag);
    if (!match) break;
    const key = match[1]!.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (attrs.has(key)) return tag;
    attrs.set(key, value);
    if (key === target) pathOffset = match.index + match[0].lastIndexOf(value);
  }
  // Validate encoded brackets/parentheses used by Next without decoding
  // separators or altering the original request bytes.
  const path = attrs
    .get(target)
    ?.split(/[?#]/, 1)[0]
    ?.replace(/%(?:5[bd]|2[89])/gi, "_");
  if (
    !path ||
    /\/\.{1,2}\//.test(path) ||
    !/^\/(?:(?:assets|static|_next|_app|build|dist|js|css|fonts|images)\/(?:[\w()[\].-]+\/)*)?[\w()[\].-]+\.(?:m?js|css|svg|png|jpe?g|webp|ico|woff2?|ttf)$/i.test(
      path,
    )
  )
    return tag;
  if (
    name === "script" &&
    (!/\.m?js$/i.test(path) ||
      !/^(?:module|(?:text|application)\/javascript)?$/i.test(attrs.get("type") ?? ""))
  )
    return tag;
  if (name === "img" && !/\.(?:svg|png|jpe?g|webp|ico)$/i.test(path)) return tag;
  if (
    name === "link" &&
    !/^(?:stylesheet|modulepreload|preload|icon|apple-touch-icon)$/i.test(attrs.get("rel") ?? "")
  )
    return tag;
  return tag.slice(0, pathOffset) + "." + tag.slice(pathOffset);
}

function rebasePhoneEntry(html: string): string {
  // A relative prefix would point elsewhere under a <base>. Leave ambiguous
  // markup intact rather than change where an authenticated resource loads.
  const start = /<!--|<([a-z][\w:-]*)(?=[\t\n\f\r />])/gi;
  const tail = /(?:[^"'<>]|"[^"]*"|'[^']*')*>/y;
  const parts: string[] = [];
  let offset = 0;
  for (;;) {
    const token = start.exec(html);
    if (!token) break;
    if (!token[1]) {
      const end = html.indexOf("-->", start.lastIndex);
      if (end < 0) return html;
      start.lastIndex = end + 3;
      continue;
    }
    const name = token[1].toLowerCase();
    if (name === "base" || name === "plaintext") return html;
    tail.lastIndex = start.lastIndex;
    const head = tail.exec(html);
    if (!head) return html;
    if (name === "script" || name === "link" || name === "img") {
      const updated = phoneAssetTag(name, head[0]);
      if (updated !== head[0]) {
        parts.push(html.slice(offset, head.index), updated);
        offset = tail.lastIndex;
      }
    }
    start.lastIndex = tail.lastIndex;
    if (/^(?:script|style|textarea|title|noscript|xmp|iframe|noembed|noframes)$/.test(name)) {
      const close = new RegExp("</" + name + "\\s*>", "gi");
      close.lastIndex = start.lastIndex;
      if (!close.test(html)) return html;
      start.lastIndex = close.lastIndex;
    }
  }
  parts.push(html.slice(offset));
  return parts.join("");
}

// Only rebase static launch references. Leave script bodies, CSP, integrity,
// API routes, external URLs and links untouched. Never buffer an unbounded page.
function phoneCatalogEntry(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const pending: Uint8Array[] = [];
  let size = 0;
  const limit = 512 * 1024;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size <= limit) {
          pending.push(chunk);
          return;
        }
        for (const part of pending) controller.enqueue(part);
        pending.length = 0;
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (!pending.length) return;
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        let html: string;
        try {
          html =
            pending.map((bytes) => decoder.decode(bytes, { stream: true })).join("") +
            decoder.decode();
        } catch {
          for (const part of pending) controller.enqueue(part);
          return;
        }
        const result = rebasePhoneEntry(html);
        controller.enqueue(new TextEncoder().encode(result));
      },
    }),
  );
}

/** Kinds of files that are the app's code and look rather than its data. */
const STATIC_TYPE = /^(text\/css|(text|application)\/javascript|font\/|image\/|application\/wasm)/i;

/**
 * Scripts, styles, fonts and images under a path session (whose URLs stay the same from one open to
 * the next) are shown from the browser's cache at once and checked again in the background, unless
 * the app asked for something stricter or longer itself. Without this every open would wait one
 * round trip to the computer per file just to hear "unchanged".
 */
export function staticCacheControl(response: Response, contentType: string | null): string | null {
  const own = response.headers.get("cache-control");
  if (response.status !== 200 || !contentType || !STATIC_TYPE.test(contentType)) return own;
  if (own && /no-store|private|immutable|stale-while-revalidate|max-age=[1-9]/i.test(own))
    return own;
  return "max-age=0, stale-while-revalidate=604800";
}

function withNoTransform(value: string | null): string {
  if (!value) return "no-transform";
  return /no-transform/i.test(value) ? value : `${value}, no-transform`;
}

/** Path-form cookies from the app are confined to the app's prefix on the runtime origin. */
function scopeCookie(cookie: string, prefix: string): string {
  const parts = cookie.split(";").map((part) => part.trim());
  const pathIndex = parts.findIndex((part) => /^path=/i.test(part));
  const path = pathIndex >= 0 ? parts[pathIndex]!.slice(5) : "/";
  const scoped = `Path=${prefix}${path.startsWith("/") ? path : `/${path}`}`;
  if (pathIndex >= 0) parts[pathIndex] = scoped;
  else parts.push(scoped);
  return parts.filter((part) => !/^domain=/i.test(part)).join("; ");
}

/**
 * Host-form cookies are `SameSite=None` (the PAC App embeds apps cross-site), so the browser no
 * longer stops another page from sending them. Writes and WebSocket upgrades whose `Origin` is a
 * different loopback origin (another app's subdomain, the runtime's path form) are
 * refused: that is the cross-app CSRF / WebSocket hijacking the cookies would otherwise allow.
 */
export function isForeignLoopbackWrite(request: Request, url: URL): boolean {
  const method = request.method.toUpperCase();
  const isUpgrade = (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";
  if (!isUpgrade && (method === "GET" || method === "HEAD" || method === "OPTIONS")) return false;
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return true;
  }
  return parsed.origin !== url.origin && isLoopbackHostname(parsed.hostname);
}

export function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return cookies;
}

function tooManyGuests(request: Request): Response {
  return page(
    request,
    429,
    say(request, "Too many people have it open"),
    say(request, "Open this link again in a few minutes."),
  );
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );

function urlLocale(url: URL): PacUiLocale | undefined {
  return pacUiLocaleFromTag(url.searchParams.get("pac_lang"));
}

function requestLocale(request: Request): PacUiLocale {
  return (
    urlLocale(new URL(request.url)) ??
    pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")) ??
    PAC_UI_DEFAULT_LOCALE
  );
}

function say(request: Request, message: UiMessage, value?: string): string {
  return uiMessage(requestLocale(request), message, value);
}

function page(
  request: Request,
  status: number,
  title: string,
  body: string,
  refreshSeconds?: number,
  locale = requestLocale(request),
): Response {
  const html = `<!doctype html><html lang="${htmlLanguageTag(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${
    refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ""
  }<title>${escapeHtml(title)}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans CJK SC",sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;color:#18181b;background:#fafafa}main{text-align:center;max-width:28rem;padding:1rem}h1{font-size:1.1rem;font-weight:600;margin:0 0 .5rem}p{color:#71717a;font-size:.9rem;margin:0}.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;background:#a1a1aa;margin:0 .15rem;animation:b 1.2s infinite}.dot:nth-child(2){animation-delay:.2s}.dot:nth-child(3){animation-delay:.4s}@keyframes b{0%,80%,100%{opacity:.2}40%{opacity:1}}@media (prefers-color-scheme:dark){body{background:#18181b;color:#fafafa}}</style></head><body><main><h1>${escapeHtml(
    title,
  )}</h1><p>${escapeHtml(body)}</p>${refreshSeconds ? '<p style="margin-top:1rem"><span class="dot"></span><span class="dot"></span><span class="dot"></span></p>' : ""}</main></body></html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

function startingResponse(
  request: Request,
  app: InstalledApp,
  locale = requestLocale(request),
): Response {
  const wantsHtml =
    request.method === "GET" &&
    (request.headers.get("accept") ?? "text/html").includes("text/html");
  if (app.state === "error") {
    const localized = app.error && localizedAppFailure(locale, app.error);
    return wantsHtml
      ? page(
          request,
          503,
          uiMessage(locale, "{0} did not start", app.title),
          uiMessage(
            locale,
            "{0}. Refresh the page to retry.",
            (localized || app.error || uiMessage(locale, "Try again in a moment")).replace(
              /[.。]$/u,
              "",
            ),
          ),
          undefined,
          locale,
        )
      : new Response(
          JSON.stringify({
            error: "app_error",
            message: app.error ?? uiMessage(locale, "App failed to start."),
            ...(localized && localized !== app.error ? { localizedMessage: localized } : {}),
          }),
          {
            status: 503,
            headers: { "content-type": "application/json", "retry-after": "5" },
          },
        );
  }
  return wantsHtml
    ? page(
        request,
        200,
        uiMessage(locale, "Starting {0}…", app.title),
        uiMessage(locale, "The app opens when it is ready."),
        2,
        locale,
      )
    : new Response(
        JSON.stringify({
          error: "app_starting",
          message: uiMessage(locale, "The app is starting."),
        }),
        {
          status: 503,
          headers: { "content-type": "application/json", "retry-after": "2" },
        },
      );
}
