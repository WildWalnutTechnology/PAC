// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- The standalone gateway owns its cache and release retry timer.
import type { IngressConfig } from "../ingress/client.ts";
import { readIngressConfig } from "../ingress/module.ts";
import type { PacLogger, PacTool } from "../module.ts";
import { isRecord, KeyedMutex, PacHttpError, requireString } from "../util.ts";
import { startAppDomainGateway } from "./appDomainGateway.ts";
import { isAppPathSlug } from "./appPath.ts";
import type { AppsService } from "./manager.ts";

export interface AppDomainOptions {
  config?: IngressConfig | null;
  fetch?: typeof fetch;
  port?: number;
}

const descriptions = {
  status:
    "Check the private URL of an installed custom Docker app on this computer's existing domain. Only ready means the URL is usable.",
  bind: "Bind a private path on this computer's existing HTTPS domain to an installed custom Docker app. Requires user approval and the computer owner's PAC sign-in. Check pac_app_domain_status until ready.",
  unbind:
    "Release a custom app's private path and revoke browser sessions, even after uninstall. Requires user approval. Keeps the computer's domain and app data.",
};
type Action = keyof typeof descriptions;
const ID = /^custom\.[a-z0-9][a-z0-9._-]{0,55}$/;
const STATUS_TTL_MS = 15_000;

export function appDomainTools(current: () => AppDomains | undefined): PacTool[] {
  return (["status", "bind", "unbind"] as const).map((action) => ({
    name: `pac_app_domain_${action}`,
    description: descriptions[action],
    keywords: ["域名", "应用网址", "绑定域名", "应用路径", "自建应用"],
    readOnly: action === "status",
    approval: action === "status" ? "never" : "always",
    inputSchema: {
      type: "object",
      properties: {
        appId: {
          type: "string",
          pattern: ID.source,
          description:
            action === "unbind"
              ? "Custom app ID, including a removed app."
              : "Installed custom app ID from pac_app_list.",
        },
        ...(action === "bind"
          ? {
              slug: {
                type: "string",
                maxLength: 34,
                pattern: "^/?[a-z0-9]+(?:-[a-z0-9]+)*/?$",
                description:
                  "One path segment such as /journal, journal or /journal/. Use 1–32 lowercase letters, digits and single hyphens. PAC routes such as /apps and /api are reserved.",
              },
            }
          : {}),
      },
      required: action === "bind" ? ["appId", "slug"] : ["appId"],
      additionalProperties: false,
    },
    handler: async (args: Record<string, unknown>) => {
      const domains = current();
      if (!domains) throw new PacHttpError(503, "unavailable", "App manager is not running.");
      const { bindingId: _internal, ...result } = await domains.run(action, args);
      return result;
    },
  }));
}

function unavailable() {
  return new PacHttpError(
    502,
    "domain_unavailable",
    "Cannot verify this app's private URL with PAC. Retry the status check.",
  );
}

function parseDomain(value: unknown, appId: string) {
  if (!isRecord(value) || value.appId !== appId) throw unavailable();
  const { slug, host, state, bindingId = null } = value;
  if (bindingId !== null && (typeof bindingId !== "string" || !/^[a-f0-9]{32}$/.test(bindingId)))
    throw unavailable();
  if (state !== "ready" && state !== "pending" && state !== "error" && state !== "unbound")
    throw unavailable();
  // An older grant can become a reserved route. Allow its error response through
  // for cleanup, never a functional address or a new grant.
  if (
    slug !== null &&
    !isAppPathSlug(slug) &&
    !(
      state === "error" &&
      typeof slug === "string" &&
      slug.length <= 32 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
    )
  )
    throw unavailable();
  if (
    host !== null &&
    (!slug ||
      typeof host !== "string" ||
      host.length > 253 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/.test(host) ||
      host
        .split(".")
        .some((label, index) =>
          index === 0 ? label.length < 3 || label.length > 32 : label.length > 63,
        ))
  )
    throw unavailable();
  const url = host ? `https://${host}/${slug}/` : null;
  if (
    value.url !== url ||
    (state === "ready" && !host) ||
    (state === "unbound" && (slug !== null || bindingId !== null))
  )
    throw unavailable();
  return {
    appId,
    bindingId,
    slug,
    host,
    url,
    state,
    error: state === "error" ? "PAC could not activate this path." : null,
  };
}

type Domain = ReturnType<typeof parseDomain>;
interface Grant {
  slug: string | null;
  lookup?: { expires: number; result: Promise<Domain> };
}

// The control plane owns the computer's domain. A separate local grant ties the path to
// this installation, so delayed routing updates never expose a replacement app.
export class AppDomains {
  private readonly apps: AppsService;
  private readonly log: PacLogger;
  private readonly options: AppDomainOptions;
  private readonly config: IngressConfig | undefined;
  private gateway?: Awaited<ReturnType<typeof startAppDomainGateway>>;
  private readonly grants = new Map<string, Grant>();
  private readonly mutations = new KeyedMutex();
  private readonly pending = new Set<Promise<unknown>>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(apps: AppsService, log: PacLogger, options: AppDomainOptions = {}) {
    this.apps = apps;
    this.log = log;
    this.options = options;
    this.config =
      options.config === undefined ? readIngressConfig() : (options.config ?? undefined);
  }

  get port() {
    return this.gateway?.port;
  }

  async start() {
    const config = this.config;
    if (!config) return;
    this.resumeReleases();
    for (const row of this.apps.db.all<{ app_id: string; slug: string }>(
      "SELECT app_id, slug FROM app_domains WHERE server_id=?",
      config.serverId,
    ))
      if (isAppPathSlug(row.slug)) this.grants.set(row.app_id, { slug: row.slug });
    try {
      this.gateway = await startAppDomainGateway({
        apps: this.apps,
        serverId: config.serverId,
        controlPlaneUrl: config.controlPlaneUrl,
        ...(this.options.port !== undefined ? { port: this.options.port } : {}),
        resolve: (appId) => this.resolve(appId),
        redeem: async (input) => {
          const result = await this.request("/api/runtime/app-login/redeem", { ...input });
          if (!isRecord(result) || result.ok !== true) throw unavailable();
        },
      });
    } catch {
      this.log.warn("Private app domains unavailable: could not start the loopback gateway.");
    }
  }

  async close() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    await this.gateway?.close();
    await Promise.allSettled(this.pending);
    this.grants.clear();
  }

  private async request(path: string, args: Record<string, unknown>): Promise<unknown> {
    const config = this.config;
    if (!config)
      throw new PacHttpError(
        503,
        "not_configured",
        "Private app domains require a PAC cloud computer with web access configured.",
      );
    try {
      const endpoint = new URL(path, config.controlPlaneUrl);
      if (
        endpoint.protocol !== "https:" &&
        !(
          endpoint.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
        )
      )
        throw unavailable();
      const response = await (this.options.fetch ?? fetch)(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ ...args, serverId: config.serverId }),
      });
      if (response.status === 409)
        throw new PacHttpError(
          409,
          "domain_conflict",
          "Check this computer's web address and existing app paths. Unbind an existing path before changing it.",
        );
      if (!response.ok) throw unavailable();
      return await response.json();
    } catch (error) {
      if (error instanceof PacHttpError) throw error;
      // Never include the request, machine credential, login code or upstream error in tool results.
      throw unavailable();
    }
  }

  private async remote(action: Action, appId: string, slug?: string, expectedBindingId?: string) {
    return parseDomain(
      await this.request("/api/runtime/app-domain", { action, appId, slug, expectedBindingId }),
      appId,
    );
  }

  // A busy page must not spend the machine's status quota on each asset.
  private async resolve(appId: string) {
    const grant = this.grants.get(appId);
    const denied = { host: null, slug: null, state: "unbound" };
    if (!grant?.slug || this.closed) return denied;
    if (!grant.lookup || grant.lookup.expires <= Date.now()) {
      grant.lookup = { expires: Date.now() + STATUS_TTL_MS, result: this.remote("status", appId) };
    }
    const lookup = grant.lookup;
    const domain = await lookup.result;
    return this.grants.get(appId) === grant && grant.lookup === lookup && domain.slug === grant.slug
      ? domain
      : denied;
  }

  private serialize<T>(appId: string, task: () => Promise<T>) {
    const result = this.mutations.run(appId, task);
    this.pending.add(result);
    const done = () => this.pending.delete(result);
    void result.then(done, done);
    return result;
  }

  private resumeReleases() {
    if (!this.config || this.closed) return;
    for (const row of this.apps.db.all<{ app_id: string }>(
      "SELECT app_id FROM app_domain_releases WHERE server_id=?",
      this.config.serverId,
    ))
      this.releaseInBackground(row.app_id);
  }

  private retryLater() {
    if (this.retryTimer || this.closed) return;
    this.retryTimer = setTimeout(() => {
      delete this.retryTimer;
      this.resumeReleases();
    }, 60_000);
    this.retryTimer.unref();
  }

  private releaseInBackground(appId: string) {
    void this.serialize(appId, () => this.release(appId)).catch(() => {
      this.log.warn("Private app access revoked locally. Domain removal still pending.", { appId });
      this.retryLater();
    });
  }

  private clearRelease(appId: string) {
    this.apps.db.run(
      "DELETE FROM app_domain_releases WHERE server_id=? AND app_id=?",
      this.config!.serverId,
      appId,
    );
  }

  // Re-read the durable request inside the app lock. A queued retry can outlive
  // an explicit release and a subsequent install of the same ID.
  private async release(appId: string, manual = false) {
    const serverId = this.config!.serverId;
    const pending = this.apps.db.get<{ slug: string; binding_id: string | null }>(
      "SELECT slug, binding_id FROM app_domain_releases WHERE server_id=? AND app_id=?",
      serverId,
      appId,
    );
    if (!pending && !manual) return;
    let id = pending?.binding_id;
    if (!id) {
      // Recover older grants or an interrupted bind. Pin the remote identity before
      // sending a deletion, so even a lost response cannot affect a later binding.
      const current = await this.remote("status", appId);
      if (current.state === "unbound" || (pending && current.slug !== pending.slug)) {
        this.clearRelease(appId);
        return current;
      }
      if (!current.bindingId || !current.slug) throw unavailable();
      id = current.bindingId;
      this.apps.db.run(
        "INSERT OR REPLACE INTO app_domain_releases (server_id,app_id,slug,binding_id) VALUES (?,?,?,?)",
        serverId,
        appId,
        current.slug,
        id,
      );
    }
    const result = await this.remote("unbind", appId, undefined, id);
    if (result.state !== "unbound" && (!result.bindingId || result.bindingId === id))
      throw unavailable();
    this.clearRelease(appId);
    return result;
  }

  removed(appId: string) {
    // The uninstall transaction has already revoked access and queued the release.
    this.grants.delete(appId);
    this.gateway?.revoke(appId);
    if (this.config && ID.test(appId)) this.releaseInBackground(appId);
  }

  async run(action: Action, args: Record<string, unknown>) {
    const appId = requireString(args, "appId");
    const slug =
      action === "bind" ? requireString(args, "slug").replace(/^\/|\/$/g, "") : undefined;
    if (
      !ID.test(appId) ||
      (action === "bind" && !isAppPathSlug(slug)) ||
      Object.keys(args).some((k) => k !== "appId" && !(action === "bind" && k === "slug"))
    )
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Use a custom app ID and, for bind, one non-reserved path segment such as /journal.",
      );
    const app = this.apps.get(appId);
    if (app ? app.source !== "custom" || app.kind !== "docker" : action !== "unbind")
      throw new PacHttpError(404, "not_found", "Install a custom Docker app first.");
    const config = this.config;
    if (!config)
      throw new PacHttpError(
        503,
        "not_configured",
        "Private app domains require a PAC cloud computer with web access configured.",
      );
    if (this.closed || (!this.gateway && action === "bind"))
      throw new PacHttpError(503, "gateway_unavailable", "Private app gateway is unavailable.");
    if (action === "status") {
      const current = this.grants.get(appId);
      const status = await this.remote(action, appId);
      if (current && current === this.grants.get(appId)) {
        // An explicit refresh can make a pending address usable before the cache expires.
        if (status.state !== "ready" || current.slug !== status.slug) this.gateway?.revoke(appId);
        current.lookup = { expires: Date.now() + STATUS_TTL_MS, result: Promise.resolve(status) };
      }
      if (
        status.slug &&
        (!this.gateway || current !== this.grants.get(appId) || current?.slug !== status.slug)
      )
        return {
          ...status,
          state: "error",
          url: null,
          error: this.gateway
            ? "This installation has no local approval. Bind again or unbind the old address."
            : "Private app gateway is unavailable.",
        };
      return status;
    }
    const grant = this.grants.get(appId) ?? { slug: null };
    this.grants.set(appId, grant);
    return this.serialize(appId, async () => {
      const check = () => {
        if (this.grants.get(appId) !== grant)
          throw new PacHttpError(
            409,
            "app_changed",
            "Application changed, check its domain again.",
          );
      };
      check();
      if (action === "unbind") {
        this.apps.db.run("DELETE FROM app_domains WHERE app_id = ?", appId);
        grant.slug = null;
        delete grant.lookup;
        this.gateway?.revoke(appId);
        const removed = await this.release(appId, true).catch((cause) => {
          this.retryLater();
          throw cause;
        });
        if (removed?.state !== "unbound")
          throw new PacHttpError(
            409,
            "app_changed",
            "A newer binding was retained. Check the current path.",
          );
        return removed;
      }
      // A reinstallation must first finish the previous release. Remember the intended
      // path until the new grant commits, including when the process exits mid-request.
      await this.release(appId);
      check();
      if (!grant.slug)
        this.apps.db.run(
          "INSERT INTO app_domain_releases (server_id,app_id,slug) VALUES (?,?,?)",
          config.serverId,
          appId,
          slug!,
        );
      const result = await this.remote(action, appId, slug).catch((cause) => {
        if (!grant.slug && cause instanceof PacHttpError && cause.code === "domain_conflict")
          this.clearRelease(appId);
        else this.retryLater();
        throw cause;
      });
      if (!result.slug || result.slug !== slug) {
        this.retryLater();
        throw unavailable();
      }
      if (this.grants.get(appId) !== grant) {
        this.apps.db.run(
          "UPDATE app_domain_releases SET binding_id=? WHERE server_id=? AND app_id=? AND slug=? AND binding_id IS NULL",
          result.bindingId,
          config.serverId,
          appId,
          result.slug,
        );
        check();
      }
      this.apps.db.transaction(() => {
        this.apps.db.run(
          "INSERT OR REPLACE INTO app_domains (app_id, server_id, slug, binding_id) VALUES (?, ?, ?, ?)",
          appId,
          config.serverId,
          slug!,
          result.bindingId,
        );
        this.clearRelease(appId);
      });
      grant.slug = result.slug;
      delete grant.lookup;
      return result;
    });
  }
}
