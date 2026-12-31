/** 06 应用: app gateway, app manager and catalog. */
import { PAC_SLIDES_APP, PAC_SLIDES_LOCAL_APP } from "./files.ts";
import retiredCatalogApps from "./retiredCatalogApps.json" with { type: "json" };
import type { PacProgress } from "./system.ts";

export const APPS = {
  list: "/pac/apps", // GET ?revision=1 -> { apps: InstalledApp[], revision?: string }
  workspace: "/pac/apps/workspace", // POST AppWorkspaceRequest -> AppWorkspaceResponse
  catalog: "/pac/apps/catalog", // GET -> CatalogResponse
  updatePolicy: "/pac/apps/update-policy", // POST { autoUpdate: boolean }
  progress: "/pac/apps/progress", // GET -> AppProgressResponse (installs and upgrades in flight)
  install: "/pac/apps/install", // POST AppInstallRequest -> InstalledApp (202, state "installing"; ?wait=1 waits for health)
  action: (id: string, action: "start" | "stop" | "stop-if-unused" | "restart" | "uninstall") =>
    `/pac/apps/${encodeURIComponent(id)}/${action}`, // POST -> InstalledApp | { ok: true } | { inUse: true }
  open: (id: string) => `/pac/apps/${encodeURIComponent(id)}/open`, // POST { target?, warmup? } -> AppOpenResponse. Warm-up never starts a stopped app.
  logs: (id: string) => `/pac/apps/${encodeURIComponent(id)}/logs`, // GET ?tail= -> { lines: string[] }
  status: (id: string) => `/pac/apps/${encodeURIComponent(id)}/status`, // GET -> InstalledApp & { container?, target?, events? }. ?verifyStopped=1 checks every Compose service.
  upgrade: (id: string) => `/pac/apps/${encodeURIComponent(id)}/upgrade`, // POST { version?, approval? } -> InstalledApp & { upgradedFrom } (snapshot, roll back on failure)
  events: (id: string) => `/pac/apps/${encodeURIComponent(id)}/events`, // GET -> { events: AppEvent[] } (restarts, OOM, upgrades, idle stops)
  tools: (id: string) => `/pac/apps/${encodeURIComponent(id)}/tools`, // GET ?refresh=1 -> { tools } (app MCP tools/list)
} as const;

export interface AppWorkspaceRequest {
  name: string;
  /** Before ACO tracked the project, the creating client saved its ID. */
  legacyProjectId?: string;
}

export interface AppWorkspaceResponse {
  projectId: string;
  commitError?: string;
}

/**
 * Gateway: http://<slug>.<scope>.localhost:<port>/... (ticket, then a cookie), or the path form
 * /pac/app/<appId>/~s/<session>/... that carries the session in the path (for cross-site embedding).
 */
export const APP_GATEWAY_PATH_PREFIX = "/pac/app/";
export const APP_TICKET_QUERY = "pac_ticket";
export const APP_VISITOR_HEADER = "x-pac-visitor"; // JSON {kind:"user"|"thread"|"bot"|"guest", id, label}
/** The public address of an app's guest entry (`ui.guests`), when the computer has one. */
export const APP_GUEST_URL_HEADER = "x-pac-guest-url";
/**
 * JSON `AppPublicAccess`: whether the computer has a public web address yet and where its owner sets
 * one. Sent with `APP_GUEST_URL_HEADER` to apps with `ui.guests`, never on a guest's request.
 */
export const APP_PUBLIC_ACCESS_HEADER = "x-pac-public-access";
export type AppPublicAccessState = "none" | "pending" | "error" | "ready";
export interface AppPublicAccess {
  state: AppPublicAccessState;
  /** The computer's page on the website, where its owner sets the web address. */
  setupUrl: string;
}

const normalizeHostname = (hostname: string) =>
  hostname
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "");

/** `<slug>.<scope>.localhost`: an app's own gateway origin (never bare `localhost`). */
export function isAppSubdomainHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return host !== "localhost" && host.endsWith(".localhost");
}

export function isAppSubdomainUrl(raw: string): boolean {
  try {
    return isAppSubdomainHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

/** Loopback names the computer's runtime and its app origins are reached on. */
export function isLoopbackHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return (
    host === "127.0.0.1" || host === "::1" || host === "localhost" || host.endsWith(".localhost")
  );
}

/** A local web address. Desktop tools and dev servers can omit the scheme or print a wildcard. */
function parseDevBrowserUrl(url: string): URL | undefined {
  const value = url.trim();
  // A bare host:port parses as a custom scheme. Only supply HTTP for an actual host, never a URI like mailto:user@localhost.
  const bare = /^(?:[\w.-]+|\[[\da-f:.]+\])(?::\d+)?(?:[/?#]|$)/i.test(value);
  const page = URL.parse(
    value.startsWith("//") ? `http:${value}` : bare ? `http://${value}` : value,
  );
  return page && isDevBrowserLocation(page) ? page : undefined;
}

/** Also runs inside Chrome's isolated world. Keep this and the callback check self-contained. */
export function isDevBrowserLocation(page: URL): boolean {
  if (page.protocol !== "http:" && page.protocol !== "https:") return false;
  const host = page.hostname.replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^(?:127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])$/.test(host)
  );
}

export const devBrowserUrl = (url: string) => parseDevBrowserUrl(url)?.href;
export const isDevBrowserUrl = (url: string) => parseDevBrowserUrl(url) !== undefined;

/** Reject credentials before a local address can reach a client, a history entry or a log. */
export function hasDevBrowserCredentials(url: string): boolean {
  if (!url.includes("@")) return false;
  // A bare user:password@host is otherwise interpreted as a custom protocol or a search.
  const value = url.trim();
  const page = parseDevBrowserUrl(/^[^/?#\s]+@/.test(value) ? `http://${value}` : value);
  return !!(page?.username || page?.password);
}

/** A loopback sign-in response must return to the browser that started it. */
export function isDevBrowserAuthCallback(url: string): boolean {
  const page = URL.parse(url);
  if (!page) return false;
  const callback = /\/(?:oauth2?|auth|callback|login)(?:[./_-]|$)/i.test(page.pathname);
  return [page.searchParams, new URLSearchParams(page.hash.slice(1))].some(
    (params) =>
      (callback || params.has("state")) &&
      (params.has("code") ||
        params.has("error") ||
        params.has("id_token") ||
        params.has("access_token")),
  );
}

/**
 * A cookie set on an app's `<slug>.<scope>.localhost` origin, rewritten so it stays host-only (never
 * `Domain=localhost`, which would reach every app) and is sent inside the PAC App's cross-site
 * iframe (`SameSite=None; Secure`; Chromium treats `*.localhost` as secure over http).
 */
export function crossSiteAppCookie(cookie: string): string {
  const parts = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return cookie;
  const [nameValue, ...attrs] = parts;
  const next: string[] = [nameValue!];
  let hasSecure = false;
  for (const attr of attrs) {
    if (/^(domain|samesite)=/i.test(attr)) continue;
    if (/^secure$/i.test(attr)) hasSecure = true;
    next.push(attr);
  }
  next.push("SameSite=None");
  if (!hasSecure) next.push("Secure");
  return next.join("; ");
}

/**
 * How an app runs and shows (06 · 6.6): "web" a Docker web service (default); "linux" one Linux
 * desktop program whose container streams its window as a web page; "link" an online service run
 * elsewhere whose address opens in the browser.
 */
export const APP_KINDS = ["web", "linux", "link"] as const;
export type AppKind = (typeof APP_KINDS)[number];

/** The kind of a manifest, "web" when it does not say. */
export const appKindOf = (manifest: Pick<AppManifest, "kind"> | undefined): AppKind =>
  manifest?.kind ?? "web";

/** Where every "linux" app sees the same files (inside its container). */
export const LINUX_APP_SHARED_DIR = "/config/Pac";

/**
 * App ↔ ACO contract version (gateway paths, visitor header, MCP endpoint, storage SDK); a manifest
 * names what it needs in `appApi` (absent = 1). Raise APP_API_OLDEST only when ACO drops part of
 * it: installed apps below it stop starting until updated (see aco/apps/README.md).
 */
export const APP_API_VERSION = 1;
export const APP_API_OLDEST = 1;

/**
 * Capabilities an app can declare in `provides`, so ACO finds the app by what it does instead of
 * by its id. Each names a tool contract the app's MCP endpoint implements.
 *
 * - `agenda.v1`: tool `events.list` with `{ from, to, limit }` (ISO times) returning
 *   `{ events: [{ id, title, start, allDay? }] }`, shown in the desktop agenda widget.
 */
export const APP_CAPABILITIES = ["agenda.v1"] as const;
export type AppCapability = (typeof APP_CAPABILITIES)[number];

/** Declared guarantees for one MCP action. They never grant access to a tool or an object. */
export interface AppAction {
  object: string;
  version: "none" | "optional" | "required" | "agent-required";
  versionFields?: string[];
  /** Tool names are local to this app and still subject to their own policy. */
  preview: string | false;
  receipt: string[];
  undo: string | false;
  userOnly?: boolean;
}

export interface AppManifest {
  id: string; // "pac.sheets"
  version: string;
  description?: string;
  kind?: AppKind;
  /** Minimum ACO release required to install or upgrade to this app version. */
  minAcoVersion?: string;
  /** The app ↔ ACO contract version this app needs (APP_API_VERSION); absent means 1. */
  appApi?: number;
  /** Capabilities ACO may use this app for (APP_CAPABILITIES). */
  provides?: string[];
  /** File extensions the app opens from 文件 (".xlsx"); the open-with list shows `ui.title`. */
  opens?: string[];
  ui?: {
    title: string;
    icon?: string;
    entry?: string;
    /** Searchable aliases (e.g. Chinese names and product nicknames for @ mentions and tool discovery). */
    aliases?: string[];
    /**
     * One window for the app: opening another target switches the open window in place instead of
     * adding a window. The page announces `{ type: "pac.app.ready", navigate: true }` to its parent
     * and then follows `{ type: "pac.app.navigate", target }` without reloading.
     */
    singleWindow?: boolean;
    /**
     * People without a PAC session may open the app's guest entry, `/pac/app/<id>/~guest/`, and
     * reach it as a `{ kind: "guest" }` visitor. Honored only for first-party apps (source "pac");
     * the app decides what a guest may see (Docs: documents shared with anyone who has the link).
     * The gateway tells the app its public guest entry in `x-pac-guest-url`.
     */
    guests?: boolean;
  };
  /** "link" apps: the service's web address (https). */
  link?: { url: string };
  /** Every kind but "link". */
  runtime?: {
    image?: string; // single-container apps
    compose?: string; // or a compose file next to the manifest
    service?: string;
    /** Lightweight built-in runner for local/Agent-authored apps (no Dockerfile or build wait). */
    runner?: "node";
    /** Entrypoint file relative to the app folder when `runner` is set (default "server.mjs"). */
    entry?: string;
    port: number; // container port serving the web UI
    health?: string; // e.g. "/healthz"
    env?: Record<string, string>;
  };
  mcp?: { endpoint: string; tools?: string[] };
  data?: { volumes?: string[]; mounts?: string[] };
  needs?: {
    memory_mb?: number;
    network?: "none" | "egress";
    idle_stop?: string;
    /** Shared memory for the container (/dev/shm); "linux" apps get 1024 when unset. */
    shm_mb?: number;
  };
  permissions?: Record<
    string,
    { effect: "read" | "write"; approval?: "never" | "by-policy" | "always"; action?: AppAction }
  >;
}
export type AppState =
  | "not-installed"
  | "installing"
  | "stopped"
  | "starting"
  | "running"
  | "error";
export interface InstalledApp {
  id: string;
  title: string;
  icon?: string;
  version: string;
  /** docker = a container ("web" or "linux" manifest); link = a web address; native = App-built UI (设置/文件); computer = Agent 电脑 */
  kind: "docker" | "link" | "native" | "computer";
  state: AppState;
  error?: string;
  /** The initial catalog install failed. Retrying by id still requires the original release. */
  retryableInstall?: boolean;
  source: "pac" | "catalog" | "custom";
  manifest?: AppManifest;
  /** Times docker restarted the container (crash or memory limit). */
  restarts?: number;
  /** Version before the last upgrade. */
  previousVersion?: string;
  /** The installed version uses an app ↔ ACO contract this ACO no longer serves: update it. */
  updateRequired?: boolean;
}
/** 6.9: what the app manager keeps a record of. */
export interface AppEvent {
  at: string;
  kind: "oom" | "restart" | "upgraded" | "upgrade-failed" | "snapshot" | "idle-stop" | "isolation";
  detail: string;
}
/** 应用中心 categories (06 · 6.7), in the order the side bar lists them. */
export const APP_CATEGORIES = [
  "productivity", // 效率办公
  "developer", // 开发工具
  "ai", // AI 与模型
  "design", // 设计与创作
  "data", // 数据与自动化
  "network", // 网络与安全
] as const;
export type AppCategory = (typeof APP_CATEGORIES)[number];

/** The 应用中心 banner: an editorial pick written in the catalog entry itself. */
export interface CatalogFeature {
  headline: string;
  body: string;
}

/** A curated group of catalog apps (精选合集): every app whose `tags` contain `tag`. */
export interface CatalogCollection {
  id: string;
  title: string;
  description: string;
  tag: string;
}

export interface CatalogApp {
  id: string;
  title: string;
  description: string;
  icon?: string;
  version: string;
  source: "pac" | "catalog";
  installed: boolean;
  /** Keep an installed app available for updates without advertising it in the App Center. */
  unlisted?: boolean;
  /** Installed version, when it is installed (differs from `version` when an upgrade is available). */
  installedVersion?: string;
  category?: AppCategory;
  tags?: string[];
  featured?: CatalogFeature;
  /** Memory the app needs (`needs.memory_mb`), so the app center can warn on small computers. */
  memoryMb?: number;
  /** Home folders the app can read/write (`data.mounts`, e.g. "~/文档"), shown before install. */
  mounts?: string[];
  /** Tool-only app: no window, only tools for agents (6.7). */
  toolOnly?: boolean;
  /** File extensions the app opens (`opens`), for 文件 · 打开方式 before it is installed. */
  opens?: string[];
  /** "linux" and "link" apps say so; absent means a Docker web app. */
  kind?: Exclude<AppKind, "web">;
  /** "link" apps: the address the icon opens. */
  linkUrl?: string;
  homepage?: string;
}

/** The browser for development: a headless Chrome on the computer, apart from the Agent 电脑. */
export const PAC_DEV_BROWSER_APP = "pac.dev-browser";
/** The desktop terminal has no chat panel. Its local preview requests belong to desktop DEV. */
export const DESKTOP_TERMINAL_THREAD_ID = "pac-desktop-terminal";
/** Desktop DEV owns these tabs. Chat DEV tabs retain their source conversation instead. */
export const DEV_BROWSER_THREAD_ID = "pac-desktop-browser";

/** Older desktops stored public egress as a separate native app. */
export function canonicalDesktopAppId(id: string): string {
  return id === "pac.egress" ? "pac.network" : id;
}

// The first name is current. Older catalogs, registry rows and pinned shortcuts keep their originals.
const APP_TITLES = new Map<string, readonly string[]>([
  [
    "pac.network",
    ["网络管理", "公网出口", "直连网络", "Network management", "Public egress", "Direct network"],
  ],
  ["pac.paper", ["PAC Design", "OpenPaper", "Paper Design", "PAC Paper"]],
  ["pac.docs", ["PAC Docs", "Docs", "Documents", "文档", "云文档", "PAC 文档"]],
  ["pac.board", ["PAC Board", "Board", "画板", "白板", "PAC 画板"]],
  ["pac.sheets", ["PAC Sheets", "Sheets", "表格", "PAC 表格"]],
  [
    PAC_SLIDES_APP,
    ["PAC PPT", "PAC Slides", "PAC Slides 演示文稿", "Slides", "PPT", "演示文稿", "幻灯片"],
  ],
  ["pac.vlc", ["VLC", "VLC 媒体播放器"]],
  ["catalog.vaultwarden", ["Vaultwarden", "密码"]],
]);

export function appTitleAliases(id: string): readonly string[] {
  return (
    APP_TITLES.get(id === PAC_SLIDES_LOCAL_APP ? PAC_SLIDES_APP : canonicalDesktopAppId(id)) ?? []
  );
}

/** Preserve custom titles and file names, even when the app ID is known. */
export function appDisplayTitle(id: string, title?: string): string {
  const aliases = appTitleAliases(id);
  const current = aliases[0];
  if (title === undefined) return current ?? id;
  if (!current || title === current) return title;
  const key = title.trim().toLowerCase();
  return aliases.some((alias) => alias.toLowerCase() === key) ? current : title;
}

/** Old catalogs also put the former product name at the start of the design app's summary. */
export function appDisplayDescription(id: string, description: string): string {
  return id === "pac.paper"
    ? description.replace(/^OpenPaper\b/, appDisplayTitle(id))
    : description;
}

/** GET APPS.catalog */
/** Compare catalog release numbers numerically. Old catalogs also used labels such as "latest". */
export function hasAppUpdate(installed: string, published: string): boolean {
  if (installed === published) return false;
  const numeric = /^\d+(?:\.\d+)*$/;
  if (!numeric.test(installed) || !numeric.test(published)) return true;
  const a = installed.split(".").map(Number);
  const b = published.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (b[i] ?? 0) - (a[i] ?? 0);
    if (delta !== 0) return delta > 0;
  }
  return false;
}

/** An App Center copy of an app made on another computer. */
export function isCommunityAppId(id: string): boolean {
  return /^catalog\.community-[0-9a-f]{24}$/.test(id);
}

/** Withdrawn from App Center, independent of what is still installed on a computer. */
export const isRetiredCatalogApp = (id: string) => retiredCatalogApps.includes(id);

/** Third-party picks for official snapshots and ACO versions predating the discovery list. */
export const DEFAULT_APP_DISCOVER_IDS: readonly string[] = [
  "catalog.opentv",
  "catalog.freshrss",
  "catalog.excalidraw",
];

/** Keep unlisted manifests available for existing installations and capabilities. */
export function isAppListed(
  id: string,
  source: InstalledApp["source"],
  discover: readonly string[] | null,
): boolean {
  // Older official snapshots can still advertise the retired hosting app.
  if (id === "pac.git") return false;
  if (discover === null || source === "custom") return true;
  if (isRetiredCatalogApp(id)) return false;
  return source === "pac" || discover.includes(id);
}

export interface CatalogResponse {
  stale?: boolean;
  /** Third-party IDs. An explicitly unrestricted custom catalog sends null. Older ACOs omit this. */
  discover?: readonly string[] | null;
  /** Absent when connected to an older server. */
  autoUpdate?: boolean;
  apps: CatalogApp[];
  collections?: CatalogCollection[];
}
export interface CustomAppInstallInput {
  name: string;
  /** A single image... */
  image?: string;
  /** ...or a compose file (YAML text) and the service that serves the web page. */
  compose?: string;
  service?: string;
  port: number;
  env?: Record<string, string>;
  memoryMb?: number;
  /** "none": no internet for the app. Default "egress". */
  network?: "none" | "egress";
  description?: string;
  icon?: string;
  aliases?: string[];
  health?: string;
  singleWindow?: boolean;
  volumes?: string[];
  mcp?: { endpoint: string; tools?: string[] };
}

export type AppInstallRequest =
  | { id: string } // from catalog
  | {
      /** App Center only. Acknowledge the exact unclaimed volumes shown by legacy_app_data. */
      legacyData?: { action: "restore" | "fresh"; confirmation: string };
      custom: CustomAppInstallInput;
    }
  | {
      /** Install (or update when `replace` is true) a local PAC App folder containing `pac-app.json`. */
      dir: string;
      replace?: boolean;
    };
export interface AppOpenResponse {
  appId: string;
  state: AppState;
  /** Isolated origin per app and computer (`http://<slug>.<scope>.localhost:<port>/...`, ticket included); preferred on loopback. */
  url: string;
  /** Path-form fallback (`/pac/app/<id>/~s/<session>/...`) when the computer is reached on a non-loopback host. */
  pathUrl: string;
  /** A "link" app: `url` is the service's own address, to open in the user's browser, not a frame. */
  external?: boolean;
}

export interface AppProgress extends PacProgress {
  /** Older ACOs omit this. Both operations can be starting a new container. */
  operation?: "install" | "upgrade";
}

/** GET APPS.progress: current installations and upgrades, by app id. */
export interface AppProgressResponse {
  progress: Record<string, AppProgress>;
}

/** Navigation data from embedded apps. Only fixed internal object references cross the bridge. */
export interface AppSourceReference {
  appId: "pac.docs" | "pac.sheets" | "pac.calendar";
  id: string;
  sheetId?: string;
  revision?: string | number;
  range?: string;
}
export function parseAppSource(value: unknown): AppSourceReference | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { appId, id, sheetId, revision, range } = value as Record<string, unknown>;
  const valid = (v: unknown): v is string =>
    typeof v === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(v);
  if ((appId !== "pac.docs" && appId !== "pac.sheets" && appId !== "pac.calendar") || !valid(id))
    return;
  if (
    revision !== undefined &&
    (appId === "pac.docs"
      ? typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)
      : typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1)
  )
    return;
  if (sheetId !== undefined && (appId !== "pac.sheets" || !valid(sheetId))) return;
  if (
    range !== undefined &&
    (!sheetId ||
      typeof range !== "string" ||
      !/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/.test(range))
  )
    return;
  return {
    appId,
    id,
    ...(typeof revision === "string" || typeof revision === "number" ? { revision } : {}),
    ...(sheetId !== undefined ? { sheetId } : {}),
    ...(range !== undefined ? { range } : {}),
  };
}
