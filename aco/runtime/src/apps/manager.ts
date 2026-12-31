// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- The app manager runs Docker and probes containers outside Effect.
/**
 * 06 · 6.8 应用管理: installed apps (registry.sqlite), container lifecycle
 * through the docker CLI, health checks, idle stop, and the apps' MCP tools.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  APP_API_OLDEST,
  APP_FAILURES,
  APP_API_VERSION,
  appDisplayTitle,
  appKindOf,
  hasAppUpdate,
  isRetiredCatalogApp,
  type AppAction,
  type AppEvent,
  type AppInstallRequest,
  type AppManifest,
  type AppProgress,
  type AppState,
  type AppWorkspaceRequest,
  type AppWorkspaceResponse,
  type CatalogApp,
  type InstalledApp,
  PAC_UI_LOCALES,
  type PacUiLocale,
  type PacProgress,
} from "@t3tools/pac-contracts";

import { dispatchPaused, trackDispatch } from "../maintenance/dispatch.ts";
import {
  PAC_IDLE_GRACE_MS,
  type PacCaller,
  type PacLogger,
  type PacRuntimeContext,
  type PacTool,
} from "../module.ts";
import { locatePacAssetDir } from "../assets.ts";
import { readImageFile, type AppImagesService } from "../llm/images.ts";
import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { memoryCeilingBytes } from "../system/container.ts";
import {
  isRecord,
  KeyedMutex,
  PacHttpError,
  parseDurationMs,
  sha256,
  sleep,
  stableJson,
} from "../util.ts";
import { BUILTIN_APPS, isBuiltinApp } from "./builtin.ts";
import { PublishedCatalog, readImageRelease } from "./publishedCatalog.ts";
import { loadCatalog, loadCatalogPresentation, type CatalogEntry } from "./catalog.ts";
import { ComposeError, composeServices, parseCompose } from "./compose.ts";
import { customInstallId, inspectCustomData } from "./customAppData.ts";
import {
  DockerDriver,
  dockerExec,
  isCompose,
  isInternal,
  ISOLATION_UNAVAILABLE,
  isNetworkSetupError,
  needsPublish,
  reachByAddress,
  requiresIsolation,
  uiContainer,
  type DockerLayout,
  type Exec,
  type SnapshotPlan,
} from "./docker.ts";
import { pullImageViaSocket } from "./dockerPull.ts";
import { AppStartQueue } from "./startQueue.ts";
import {
  appAliases,
  appApiOf,
  appOpens,
  appSlug,
  appToolName,
  containerName,
  customManifest,
  requireRuntime,
  readManifestDir,
  validateManifest,
} from "./manifest.ts";

/** Resolves and validates a local app directory inside the user's home folder. */
function resolveLocalAppDir(rawDir: string, homeDir: string | undefined): string {
  const trimmed = rawDir.trim();
  if (!trimmed) throw new PacHttpError(400, "invalid_argument", "dir is required.");
  const base = homeDir ? NodePath.resolve(homeDir) : undefined;
  if (!base) {
    throw new PacHttpError(400, "invalid_argument", "Local directory install requires homeDir.");
  }
  const expanded =
    trimmed === "~" || trimmed.startsWith("~/")
      ? NodePath.resolve(base, trimmed.slice(2))
      : NodePath.isAbsolute(trimmed)
        ? NodePath.resolve(trimmed)
        : NodePath.resolve(base, trimmed);
  const rel = NodePath.relative(base, expanded);
  if (!rel || rel === "." || rel.startsWith("..") || NodePath.isAbsolute(rel)) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Local app dir must be a subfolder inside your home directory (e.g. ~/pac-apps/my-app).",
    );
  }
  const segments = rel.split(NodePath.sep);
  if (segments.some((segment) => segment === "" || segment === ".." || segment.startsWith("."))) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Local app dir must not contain hidden or '..' path segments.",
    );
  }
  let realBase = base;
  let realExpanded = expanded;
  try {
    realBase = NodeFS.realpathSync(base);
    realExpanded = NodeFS.realpathSync(expanded);
  } catch {
    throw new PacHttpError(
      404,
      "not_found",
      PacHttpError.text`Local app directory does not exist: ${trimmed}`,
    );
  }
  const realRel = NodePath.relative(realBase, realExpanded);
  if (!realRel || realRel === "." || realRel.startsWith("..") || NodePath.isAbsolute(realRel)) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Local app dir must resolve inside your home directory.",
    );
  }
  if (!NodeFS.statSync(realExpanded).isDirectory()) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      PacHttpError.text`Local app path is not a directory: ${trimmed}`,
    );
  }
  return realExpanded;
}

/** A "link" app: a web address only, nothing runs on the computer. */
const APP_UPDATE_REQUIRED = APP_FAILURES.update;

const isLinkRow = (row: { manifest: string }) =>
  appKindOf(JSON.parse(row.manifest) as AppManifest) === "link";
import { asciiJson, McpHttpClient, type McpTool } from "./mcpClient.ts";

const MIGRATIONS = [
  `
  CREATE TABLE apps (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, icon TEXT, version TEXT NOT NULL,
    source TEXT NOT NULL, manifest TEXT NOT NULL, manifest_dir TEXT, state TEXT NOT NULL, error TEXT,
    installed_at TEXT NOT NULL, last_used_ms INTEGER NOT NULL
  );
  CREATE TABLE app_tools (app_id TEXT PRIMARY KEY, tools TEXT NOT NULL, fetched_ms INTEGER NOT NULL);
  `,
  `
  ALTER TABLE apps ADD COLUMN restart_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE apps ADD COLUMN previous_version TEXT;
  ALTER TABLE apps ADD COLUMN network_mode TEXT NOT NULL DEFAULT 'legacy';
  CREATE TABLE app_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL
  );
  CREATE INDEX app_events_app ON app_events (app_id, id);
  `,
  `CREATE TABLE update_policy (id INTEGER PRIMARY KEY CHECK(id = 1), enabled INTEGER NOT NULL);`,
  `ALTER TABLE app_tools ADD COLUMN instructions TEXT;`,
  // Keep only the identity of a retained volume, never its image, environment or credentials.
  `CREATE TABLE retained_custom_apps (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, compose INTEGER NOT NULL
  );`,
  // A private URL belongs to this installation only. Retaining a volume never retains access.
  `CREATE TABLE app_domains (
    app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
    server_id TEXT NOT NULL, slug TEXT NOT NULL
  );`,
  `CREATE TABLE app_workspace (
    id INTEGER PRIMARY KEY CHECK(id = 1), project_id TEXT NOT NULL
  );`,
  // A crash between removing the app and contacting the control plane must not lose the release.
  `ALTER TABLE app_domains ADD COLUMN binding_id TEXT;
   CREATE TABLE app_domain_releases (
     server_id TEXT NOT NULL, app_id TEXT NOT NULL, slug TEXT NOT NULL, binding_id TEXT,
     PRIMARY KEY (server_id, app_id)
   );
   CREATE TRIGGER queue_app_domain_release AFTER DELETE ON app_domains BEGIN
     INSERT OR REPLACE INTO app_domain_releases (server_id, app_id, slug, binding_id)
       VALUES (OLD.server_id, OLD.app_id, OLD.slug, OLD.binding_id);
   END;`,
  // Persist the installer's choice across container recreation. The signed manifest stays intact.
  `ALTER TABLE apps ADD COLUMN install_locale TEXT;`,
  // Factory apps are registered once. An app the user removed later stays removed.
  `CREATE TABLE factory_apps (id TEXT PRIMARY KEY);`,
  // Keep one interrupted or failed switch per app across ACO restarts.
  `CREATE TABLE app_update_holds (app_id TEXT PRIMARY KEY, version TEXT NOT NULL);`,
];

export interface AppVisitor {
  /** "guest": someone without a PAC session who came in through an app's guest entry (`ui.guests`). */
  kind: "user" | "thread" | "bot" | "guest";
  id: string;
  label: string;
  threadId?: string;
  botId?: string;
  /** The Harness of a thread or bot visitor: `{ driver: "claudeAgent" | "codex" | …, instanceId, name? }`. */
  agent?: { driver: string; instanceId: string; name?: string };
}

export const OWNER_VISITOR: AppVisitor = { kind: "user", id: "owner", label: "你" };

// Pre-versioned Docs accepts and ignores unknown arguments, including expectedRevision.
const DOCS_READ_OR_CREATE = new Set([
  "doc.list",
  "doc.search",
  "doc.outline",
  "doc.read",
  "doc.create",
  "doc.import",
  "doc.export",
  "block.preview",
  "comment.list",
  "history.list",
  // Adds a content-addressed image. Placing it in a document still needs a versioned block write.
  "asset.upload",
]);
const DOCS_IMAGE_BYTES = 10 * 1024 * 1024;
const DESIGN_IMAGE_BYTES = 30 * 1024 * 1024;

/** Apps cannot see the user's files, so the runtime sends the image an Agent names by path. */
async function imageArgument(path: string, limit: number) {
  const { bytes, mimeType } = await readImageFile(path, limit);
  return { base64: bytes.toString("base64"), mimeType };
}
// Preserve actionable write failures across pac_call. Arbitrary application errors stay generic.
const WRITE_FAILURES = new Map([
  ["version_required", 428],
  ["version_conflict", 409],
  ["save_unconfirmed", 409],
  ["user_required", 403],
]);

function actionFor(manifest: AppManifest, tool: McpTool): AppAction | undefined {
  const permission = manifest.permissions?.[tool.name];
  const action = permission?.action;
  const fields = tool.inputSchema?.properties;
  if (
    !action ||
    action.versionFields?.some((name) => !isRecord(fields) || !Object.hasOwn(fields, name)) ||
    !NodeUtil.isDeepStrictEqual(tool._meta?.["pac/action"], {
      ...action,
      effect: permission.effect,
    })
  )
    return undefined;
  return {
    ...action,
    preview: action.preview && appToolName(manifest.id, action.preview),
    undo: action.undo && appToolName(manifest.id, action.undo),
  };
}

export const visitorForCaller = (caller: PacCaller): AppVisitor => {
  if (caller.kind === "user")
    return { ...OWNER_VISITOR, ...(caller.label ? { label: caller.label } : {}) };
  const botId = caller.botId;
  const kind = botId ? "bot" : "thread";
  return {
    kind,
    id: botId ?? caller.threadId ?? "unknown",
    label: caller.label ?? (botId ? botId : "会话"),
    ...(caller.threadId ? { threadId: caller.threadId } : {}),
    ...(botId ? { botId } : {}),
    ...(caller.agent ? { agent: caller.agent } : {}),
  };
};

interface AppRow {
  id: string;
  slug: string;
  title: string;
  icon: string | null;
  version: string;
  source: string;
  manifest: string;
  manifest_dir: string | null;
  state: string;
  error: string | null;
  installed_at: string;
  install_locale: string | null;
  last_used_ms: number;
  restart_count: number;
  previous_version: string | null;
  /** own: own network (internal without egress); open: own, never internal; shared: the runtime's network. */
  network_mode: "own" | "open" | "shared" | "legacy"; // legacy: installed before per-app networks (on the shared one when there is one)
}

export interface AppsServiceOptions {
  onRestart?: (outOfMemory: boolean) => void;
  dataDir: string;
  /** PAC user's home: `data.mounts` "~/…" host paths resolve below it (bind mounts). */
  homeDir?: string | undefined;
  log: PacLogger;
  exec?: Exec;
  catalogDir?: string;
  catalogUrl?: string;
  /**
   * The runtime runs in a docker container on this network (PAC_APPS_NETWORK, the test machines).
   * Apps still get their own networks; the runtime's container joins each one.
   */
  network?: string | undefined;
  /** Name or id of the runtime's own container (default: PAC_APPS_RUNTIME_CONTAINER, else the hostname). */
  runtimeContainer?: string | undefined;
  /** false (PAC_APPS_ISOLATE=0): the old layout, every app on the shared network. */
  isolate?: boolean;
  healthTimeoutMs?: number;
  healthIntervalMs?: number;
  /** PAC_APPS_IDLE_STOP=1/0 forces periodic cleanup on or off. */
  idleStop?: boolean;
  energy?: {
    idleMs: () => number;
    canRelease: () => Promise<boolean>;
  };
  /** A reader can keep a window open without generating any gateway traffic. */
  hasWindow?: (id: string) => boolean;
  /** Overrides how the runtime reaches an app (tests: a local stub server). */
  resolveTarget?: (app: InstalledApp) => Promise<string | null>;
  fetch?: typeof fetch;
  now?: () => number;
  acoVersion?: () => string | undefined;
  /** App ids, one per line, that a new cloud computer lists as installed. Only factory disks have it. */
  factoryAppsFile?: string;
  /** Checks that the caller may read this file and returns its absolute path. */
  resolveFile?: (path: string, caller: PacCaller) => Promise<string>;
  /** Pictures generated by pac_media_generate, which the design app takes by job id. */
  images?: () => AppImagesService | undefined;
  onChange?: () => void;
  onRemoved?: (id: string, resource?: string) => void;
  onCalendarRevision?: (event: string, revision: number) => void;
}

export class AppsService {
  readonly db: PacDb;
  readonly docker: DockerDriver;
  private readonly log: PacLogger;
  private readonly options: AppsServiceOptions;
  private readonly published: PublishedCatalog | undefined;
  private autoTimer: ReturnType<typeof setInterval> | undefined;
  private autoRun: Promise<void> | undefined;
  private readonly pendingUpdates = new Set<Promise<void>>();
  private closing = false;
  private readonly locks = new KeyedMutex();
  private readonly targets = new Map<string, Promise<string | null>>();
  private readonly statusChecks = new Map<string, Promise<string | undefined>>();
  private readonly discovering = new Map<string, Promise<McpTool[]>>();
  private readonly pendingUsage = new Map<string, number>();
  private usageTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly progressByApp = new Map<string, AppProgress>();
  private readonly startQueue = new AppStartQueue();
  private readonly starting = new Map<string, Promise<InstalledApp>>();
  private readonly idleStopping = new Set<string>();
  /** Open gateway responses per app (an open window's live updates count as use). */
  private readonly inUse = new Map<string, number>();
  /** Per-thread apps whose MCP tools are promoted into direct eager exposure. */
  private readonly promotedApps = new Map<string, Set<string>>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private idleTimer: ReturnType<typeof setInterval> | undefined;
  private monitorTimer: ReturnType<typeof setInterval> | undefined;
  private retryReconcile = false;
  private retryFactoryApps = false;
  private factoryRun: Promise<void> | undefined;

  constructor(options: AppsServiceOptions) {
    this.options = options;
    this.published = options.catalogUrl
      ? new PublishedCatalog(options.dataDir, options.catalogUrl, options.fetch)
      : undefined;
    this.log = options.log;
    this.db = openPacDb(options.dataDir, "registry.sqlite", "apps", MIGRATIONS);
    this.docker = new DockerDriver(
      options.exec ?? dockerExec(),
      (m, meta) => options.log.warn(m, meta ?? {}),
      options.fetch,
      options.exec ? undefined : pullImageViaSocket,
    );
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? (() => Date.now());
    if (this.published) this.pinLegacyCompose();
  }

  /** Old rows pointed into /opt/pac/runtime/<version>/pac-apps, which pac-agent eventually prunes. */
  private pinLegacyCompose() {
    for (const row of this.rows()) {
      const source = (JSON.parse(row.manifest) as AppManifest).runtime?.compose;
      if (!source || row.source === "custom" || !row.manifest_dir) continue;
      const parts = /^(.*)\/[^/]+\/pac-apps\/(.+)$/.exec(row.manifest_dir);
      if (!parts || !parts[1] || !parts[2]) continue;
      try {
        const releases = NodeFS.readdirSync(parts[1], { withFileTypes: true });
        const candidates = [
          row.manifest_dir,
          ...releases
            .filter((d) => d.isDirectory())
            .map((d) => NodePath.join(parts[1]!, d.name, "pac-apps", parts[2]!)),
        ];
        const dir = candidates.find((d) => {
          const result = readManifestDir(d);
          return (
            result?.ok && result.manifest.id === row.id && result.manifest.version === row.version
          );
        });
        if (!dir) continue;
        const raw = NodeFS.readFileSync(NodePath.join(dir, source), "utf8");
        parseCompose(raw);
        const dest = NodePath.join(this.appDir(row.slug), "installed-compose");
        const file = NodePath.join(dest, source);
        NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
        NodeFS.writeFileSync(file + ".new", raw);
        NodeFS.renameSync(file + ".new", file);
        this.db.run("UPDATE apps SET manifest_dir = ? WHERE id = ?", dest, row.id);
      } catch (cause) {
        this.log.warn("PAC could not preserve the installed Compose file", {
          app: row.id,
          error: errorText(cause),
        });
      }
    }
  }

  private beginUpdate() {
    const { dataDir } = this.options;
    if (this.closing || dispatchPaused(dataDir))
      throw new PacHttpError(409, "update_in_progress", "ACO 正在维护，请稍后再安装或更新应用。");
    const release = trackDispatch(dataDir, "apps");
    const done = Promise.withResolvers<void>();
    this.pendingUpdates.add(done.promise);
    return () => {
      release();
      this.pendingUpdates.delete(done.promise);
      done.resolve();
    };
  }

  async drainUpdates() {
    this.closing = true;
    if (this.autoTimer) clearInterval(this.autoTimer);
    await Promise.all([this.autoRun, ...this.pendingUpdates]);
  }

  close() {
    this.closing = true;
    if (this.autoTimer) clearInterval(this.autoTimer);
    if (this.idleTimer) clearInterval(this.idleTimer);
    if (this.monitorTimer) clearInterval(this.monitorTimer);
    this.flushUsage();
    this.db.close();
  }

  private changed() {
    try {
      this.options.onChange?.();
    } catch {
      // listeners must not break app management
    }
  }

  async refreshCatalog(force = false) {
    await this.published?.refresh(force);
    return this.published?.stale ?? false;
  }

  ensureWorkspace(
    ctx: Pick<PacRuntimeContext, "getProject" | "t3" | "t3BaseDir">,
    input: AppWorkspaceRequest,
  ): Promise<AppWorkspaceResponse> {
    return this.locks.run("workspace:apps", async () => {
      if (!ctx.getProject || !ctx.t3?.createAppProject)
        throw new PacHttpError(503, "unavailable", "The project service is not available.");
      const saved = this.db.get<{ project_id: string }>(
        "SELECT project_id FROM app_workspace WHERE id = 1",
      );
      const remember = (id: string) =>
        this.db.run("INSERT OR REPLACE INTO app_workspace(id, project_id) VALUES (1, ?)", id);
      if (saved) {
        if (await ctx.getProject(saved.project_id)) return { projectId: saved.project_id };
      } else if (input.legacyProjectId) {
        // The old client knew the exact ID. Never infer ownership from a title or a folder name.
        const project = await ctx.getProject(input.legacyProjectId);
        if (
          project &&
          NodePath.dirname(project.path) === NodePath.resolve(ctx.t3BaseDir, "projects")
        ) {
          remember(project.id);
          return { projectId: project.id };
        }
      }
      // Record the ID first. If a commit succeeds but its reply is lost, the retry finds it above.
      const id = NodeCrypto.randomUUID();
      remember(id);
      return ctx.t3.createAppProject(input.name, id);
    });
  }

  autoUpdateEnabled() {
    return (
      this.db.get<{ enabled: number }>("SELECT enabled FROM update_policy WHERE id = 1")
        ?.enabled === 1
    );
  }

  setAutoUpdate(enabled: boolean) {
    this.db.run(
      "INSERT OR REPLACE INTO update_policy (id, enabled) VALUES (1, ?)",
      enabled ? 1 : 0,
    );
    if (enabled) void this.runAutoUpdates();
    return { autoUpdate: enabled };
  }

  startAutoUpdates() {
    if (this.closing) return;
    this.autoTimer = setInterval(() => void this.runAutoUpdates(), 15 * 60_000);
    this.autoTimer.unref();
    void this.runAutoUpdates();
  }

  /** Installed versions this ACO no longer serves (appApi below APP_API_OLDEST). */
  private needsRequiredUpdate(row: AppRow) {
    return appApiOf(JSON.parse(row.manifest) as AppManifest) < APP_API_OLDEST;
  }

  /** Automatic updates run when the user turned them on, and for apps that must be updated. */
  private mayUpdateAutomatically(row?: AppRow) {
    if (this.autoUpdateEnabled()) return true;
    return row
      ? this.needsRequiredUpdate(row)
      : this.rows().some((r) => this.needsRequiredUpdate(r));
  }

  runAutoUpdates() {
    if (this.closing || dispatchPaused(this.options.dataDir) || !this.mayUpdateAutomatically())
      return Promise.resolve();
    this.autoRun ??= this.updateInstalled()
      .catch((cause: unknown) => {
        this.log.warn("PAC automatic app updates unavailable", { error: errorText(cause) });
      })
      .finally(() => {
        this.autoRun = undefined;
      });
    return this.autoRun;
  }

  private async updateInstalled() {
    if (await this.refreshCatalog()) return;
    for (const entry of this.catalogEntries()) {
      if (this.closing) break;
      const row = this.row(entry.manifest.id);
      if (!row || !hasAppUpdate(row.version, entry.manifest.version)) continue;
      if (!this.mayUpdateAutomatically(row)) continue;
      if (dispatchPaused(this.options.dataDir)) break;
      try {
        await this.upgrade(row.id, { automatic: true });
      } catch (cause) {
        this.log.warn("PAC automatic app update deferred", {
          app: row.id,
          error: errorText(cause),
        });
      }
    }
  }

  private readCatalog() {
    const dir = this.published?.dir ?? this.options.catalogDir;
    const presentation = loadCatalogPresentation(dir, this.log, this.published?.url);
    // Validate complete snapshots, including the manifests retained by installed apps.
    // Only the curated App Center excludes retired IDs from installs and updates.
    const entries = loadCatalog(dir, this.log, presentation.discover);
    return {
      presentation,
      entries:
        presentation.discover === null
          ? entries
          : entries.filter((entry) => !isRetiredCatalogApp(entry.manifest.id)),
    };
  }

  catalogEntries(): CatalogEntry[] {
    return this.readCatalog().entries;
  }

  catalog(): CatalogApp[] {
    return this.catalogResponse().apps;
  }

  catalogResponse() {
    const { presentation, entries } = this.readCatalog();
    const versions = new Map(this.rows().map((row) => [row.id, row.version]));
    const listed = entries.filter((entry) => !entry.unlisted || versions.has(entry.manifest.id));
    const apps = listed.map((entry) => ({
      ...(entry.unlisted ? { unlisted: true } : {}),
      ...(versions.has(entry.manifest.id)
        ? { installedVersion: versions.get(entry.manifest.id)! }
        : {}),
      id: entry.manifest.id,
      title: entry.title,
      description: entry.description,
      ...(entry.icon ? { icon: entry.icon } : {}),
      version: entry.manifest.version,
      source: entry.source,
      installed: versions.has(entry.manifest.id),
      ...(entry.category ? { category: entry.category } : {}),
      ...(entry.tags ? { tags: entry.tags } : {}),
      ...(entry.featured ? { featured: entry.featured } : {}),
      ...(entry.homepage ? { homepage: entry.homepage } : {}),
      ...(entry.manifest.needs?.memory_mb ? { memoryMb: entry.manifest.needs.memory_mb } : {}),
      ...(entry.manifest.data?.mounts?.length
        ? {
            mounts: entry.manifest.data.mounts.map((entry) => entry.split(":", 1)[0]!),
          }
        : {}),
      ...(entry.manifest.ui === undefined ? { toolOnly: true } : {}),
      ...(appOpens(entry.manifest).length ? { opens: appOpens(entry.manifest) } : {}),
      ...(appKindOf(entry.manifest) !== "web"
        ? { kind: appKindOf(entry.manifest) as "linux" | "link" }
        : {}),
      ...(entry.manifest.link ? { linkUrl: entry.manifest.link.url } : {}),
    }));
    return { ...presentation, apps };
  }

  private rows(): AppRow[] {
    return this.db.all<AppRow>("SELECT * FROM apps ORDER BY installed_at");
  }

  private row(id: string): AppRow | undefined {
    return this.db.get<AppRow>("SELECT * FROM apps WHERE id = ?", id);
  }

  private toApp(row: AppRow): InstalledApp {
    const manifest = JSON.parse(row.manifest) as AppManifest;
    return {
      id: row.id,
      title: appDisplayTitle(row.id, row.title),
      ...(row.icon ? { icon: row.icon } : {}),
      version: row.version,
      kind: appKindOf(manifest) === "link" ? "link" : "docker",
      state: row.state as AppState,
      ...(row.error ? { error: row.error } : {}),
      ...(row.source !== "custom" && this.failedInstall(row) ? { retryableInstall: true } : {}),
      source: row.source as InstalledApp["source"],
      manifest,
      ...(row.restart_count > 0 ? { restarts: row.restart_count } : {}),
      ...(row.previous_version ? { previousVersion: row.previous_version } : {}),
      ...(appApiOf(manifest) < APP_API_OLDEST ? { updateRequired: true } : {}),
    };
  }

  /** Work folder of an app in the PAC data dir (generated and custom compose files). */
  appDir(slug: string): string {
    return NodePath.join(this.options.dataDir, "apps", slug);
  }

  private runtimeContainer(): string | undefined {
    if (this.options.isolate === false || !this.options.network) return undefined;
    return (
      this.options.runtimeContainer ??
      (process.env.PAC_APPS_RUNTIME_CONTAINER?.trim() || NodeOS.hostname())
    );
  }

  private layout(
    row: AppRow,
    manifest = JSON.parse(row.manifest) as AppManifest,
    manifestDir = row.manifest_dir ?? undefined,
  ): DockerLayout {
    const legacyShared =
      this.options.isolate === false ||
      ((row.network_mode === "shared" || row.network_mode === "legacy") && this.options.network)
        ? this.options.network
        : undefined;
    const published = this.published;
    return {
      networkMode: row.network_mode === "open" ? "open" : "own",
      id: row.id,
      slug: row.slug,
      manifest,
      installLocale:
        row.source === "custom"
          ? undefined
          : PAC_UI_LOCALES.find((locale) => locale === row.install_locale),
      sharedNetwork: legacyShared,
      runtimeContainer: this.runtimeContainer(),
      hasTargetResolver: this.options.resolveTarget !== undefined,
      manifestDir,
      sdkDir: locatePacAssetDir("pac-app-sdk"),
      catalogUrl: published?.url,
      resolveImageRelease:
        manifest.runtime?.image && published?.requiresArchive(row.source, manifest.runtime.image)
          ? () => published.findImageRelease(manifest)
          : undefined,
      workDir: this.appDir(row.slug),
      homeDir: this.options.homeDir,
    };
  }

  upgradeProgress(): Record<string, AppProgress> {
    return Object.fromEntries(this.progressByApp);
  }

  // A queued update must not replace or clear the active operation's progress.
  private withProgress<A>(
    id: string,
    operation: NonNullable<AppProgress["operation"]>,
    run: (report: (progress: PacProgress) => void) => Promise<A>,
  ) {
    return this.locks.run(id, async () => {
      const report = (progress: PacProgress) => {
        this.progressByApp.set(id, { ...progress, operation });
      };
      report({ phase: "preparing" });
      try {
        return await run(report);
      } finally {
        this.progressByApp.delete(id);
      }
    });
  }

  // An error alone can also mean a failed start, stop or rollback. Keep an internal event only
  // until the next state transition, so those errors can never authorize container replacement.
  private failedInstall(row: AppRow) {
    if (row.state !== "error" || row.previous_version) return;
    return this.db.get<{ detail: string }>(
      "SELECT detail FROM app_events WHERE app_id = ? AND kind = 'install-failed' ORDER BY id DESC LIMIT 1",
      row.id,
    )?.detail;
  }

  private setState(id: string, state: AppState, error?: string, failedInstall?: string) {
    this.db.transaction(() => {
      this.db.run("DELETE FROM app_events WHERE app_id = ? AND kind = 'install-failed'", id);
      this.db.run("UPDATE apps SET state = ?, error = ? WHERE id = ?", state, error ?? null, id);
      if (failedInstall)
        this.db.run(
          "INSERT INTO app_events (app_id, at, kind, detail) VALUES (?, ?, 'install-failed', ?)",
          id,
          new Date(this.now()).toISOString(),
          failedInstall,
        );
    });
    if (state !== "running") this.invalidateContainer(id);
    this.changed();
  }

  async listInstalled(): Promise<InstalledApp[]> {
    return [...BUILTIN_APPS, ...this.rows().map((row) => this.toApp(row))];
  }

  get(id: string): InstalledApp | undefined {
    const builtin = BUILTIN_APPS.find((app) => app.id === id);
    if (builtin) return builtin;
    const row = this.row(id);
    return row ? this.toApp(row) : undefined;
  }

  bySlug(slug: string): InstalledApp | undefined {
    const row = this.db.get<AppRow>("SELECT * FROM apps WHERE slug = ?", slug);
    return row ? this.toApp(row) : undefined;
  }

  require(id: string): AppRow {
    if (isBuiltinApp(id))
      throw new PacHttpError(
        400,
        "not_a_docker_app",
        PacHttpError.text`${id} is built into PAC and has no container.`,
      );
    const row = this.row(id);
    if (!row)
      throw new PacHttpError(404, "not_found", PacHttpError.text`App ${id} is not installed.`);
    return row;
  }

  touch(id: string) {
    if (this.closing) return;
    this.pendingUsage.set(id, this.now());
    if (this.usageTimer) return;
    // Page assets and tool calls share one WAL commit. Idle checks still see the last use.
    this.usageTimer = setTimeout(() => this.flushUsage(), 2_000);
    this.usageTimer.unref?.();
  }

  private flushUsage() {
    if (this.usageTimer) clearTimeout(this.usageTimer);
    this.usageTimer = undefined;
    if (!this.pendingUsage.size) return;
    try {
      this.db.transaction(() => {
        for (const [id, at] of this.pendingUsage) {
          this.db.run("UPDATE apps SET last_used_ms = ? WHERE id = ?", at, id);
        }
      });
      this.pendingUsage.clear();
    } catch (error) {
      // Keep these apps ineligible for idle stop until the next successful flush.
      this.log.warn("PAC app usage update failed", { error: errorText(error) });
    }
  }

  private installDigest(
    source: string,
    manifest: AppManifest,
    dir: string | null | undefined,
    composeText?: string,
  ) {
    try {
      const compose = manifest.runtime?.compose;
      const yaml =
        composeText ??
        (compose && dir ? NodeFS.readFileSync(NodePath.join(dir, compose), "utf8") : undefined);
      if (compose && !yaml) return undefined;
      const release =
        this.published && manifest.runtime?.image && dir ? readImageRelease(dir) : undefined;
      if (
        manifest.runtime?.image &&
        this.published?.requiresArchive(source, manifest.runtime.image) &&
        release?.image !== manifest.runtime.image
      )
        return undefined;
      return sha256(stableJson([source, manifest, yaml, release]));
    } catch {
      // Missing or unreadable release files cannot establish the identity of an installation.
      return undefined;
    }
  }

  /**
   * Lists the disk's preloaded apps as installed without creating a container. The first open
   * starts one, like any stopped app, so a new computer spends no memory on apps nobody uses.
   */
  registerFactoryApps(): Promise<void> {
    this.factoryRun ??= this.registerFactoryAppsNow().finally(() => {
      this.factoryRun = undefined;
    });
    return this.factoryRun;
  }

  private async registerFactoryAppsNow(): Promise<void> {
    this.retryFactoryApps = false;
    const file = this.options.factoryAppsFile;
    if (!file || !NodeFS.existsSync(file)) return;
    const known = new Set(
      this.db.all<{ id: string }>("SELECT id FROM factory_apps").map((row) => row.id),
    );
    const pending = NodeFS.readFileSync(file, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((id) => id && !id.startsWith("#") && !known.has(id));
    if (pending.length === 0) return;
    let finish: (() => void) | undefined;
    try {
      finish = this.beginUpdate();
      await this.refreshCatalog();
      const available = new Set(this.catalogEntries().map((entry) => entry.manifest.id));
      for (const id of pending) {
        if (this.closing) return;
        if (!available.has(id)) {
          this.log.warn("PAC factory app is not in the catalog", { app: id });
          continue;
        }
        try {
          if (!this.row(id)) await this.prepareInstall({ id }, undefined, true);
          this.db.run("INSERT OR IGNORE INTO factory_apps (id) VALUES (?)", id);
        } catch (error) {
          this.log.warn("PAC factory app registration failed", {
            app: id,
            error: errorText(error),
          });
        }
      }
    } catch (error) {
      // No network yet on first boot, or maintenance. The next monitor tick tries again.
      this.retryFactoryApps = !this.closing;
      this.log.warn("PAC factory apps deferred", { error: errorText(error) });
    } finally {
      finish?.();
    }
  }

  /** A factory app nobody has opened: no container and no data to protect. */
  private async neverStarted(row: AppRow): Promise<boolean> {
    return (
      row.state === "stopped" &&
      row.last_used_ms === 0 &&
      !this.pendingUsage.has(row.id) &&
      (await this.docker.stopStatus(this.layout(row))) === "missing"
    );
  }

  /**
   * Validates the request and records the app as "installing", or as "stopped" and never used
   * when `registerOnly` leaves the container to the first open.
   */
  private async prepareInstall(
    request: AppInstallRequest,
    locale?: PacUiLocale,
    registerOnly = false,
  ) {
    let manifest: AppManifest;
    let source: InstalledApp["source"];
    let manifestDir: string | undefined;
    let composeText: string | undefined;
    let title: string;
    let icon: string | undefined;
    let allowReplace = false;
    if (isRecord(request) && typeof (request as { dir?: unknown }).dir === "string") {
      const rawDir = (request as { dir: string; replace?: unknown }).dir;
      allowReplace = (request as { replace?: unknown }).replace === true;
      const resolvedDir = resolveLocalAppDir(rawDir, this.options.homeDir);
      const loaded = readManifestDir(resolvedDir);
      if (!loaded) {
        throw new PacHttpError(
          400,
          "invalid_manifest",
          PacHttpError.text`No pac-app.json (or manifest.json/yaml) found in ${rawDir}.`,
        );
      }
      if (!loaded.ok) {
        throw new PacHttpError(400, "invalid_manifest", loaded.errors.join("; "), {
          errors: loaded.errors,
        });
      }
      if (!loaded.manifest.id.startsWith("custom.")) {
        throw new PacHttpError(
          400,
          "invalid_manifest",
          PacHttpError.text`Local app id "${loaded.manifest.id}" must start with "custom." (e.g. "custom.${appSlug(loaded.manifest.id)}").`,
        );
      }
      if (loaded.manifest.runtime?.runner === "node") {
        const entry = loaded.manifest.runtime.entry?.trim() || "server.mjs";
        const entryPath = NodePath.resolve(resolvedDir, entry);
        if (
          !entryPath.startsWith(resolvedDir + NodePath.sep) ||
          !NodeFS.existsSync(entryPath) ||
          !NodeFS.statSync(entryPath).isFile()
        ) {
          throw new PacHttpError(
            400,
            "invalid_manifest",
            PacHttpError.text`Runner entrypoint "${entry}" does not exist in ${rawDir}.`,
          );
        }
      }
      manifest = loaded.manifest;
      source = "custom";
      manifestDir = resolvedDir;
      title = manifest.ui?.title ?? manifest.id;
      icon = manifest.ui?.icon;
    } else if (isRecord(request) && "custom" in request && isRecord(request.custom)) {
      const custom = request.custom;
      if (typeof custom.name !== "string" || custom.name.trim() === "") {
        throw new PacHttpError(400, "invalid_argument", "custom.name is required.");
      }
      const hasCompose = typeof custom.compose === "string" && custom.compose.trim() !== "";
      if (!hasCompose && (typeof custom.image !== "string" || custom.image.trim() === "")) {
        throw new PacHttpError(
          400,
          "invalid_argument",
          "custom.image (or custom.compose) is required.",
        );
      }
      let service: string | undefined;
      if (hasCompose) {
        // 6.7: a pasted compose file. Checked here (no host access), rewritten at start.
        try {
          const doc = parseCompose(custom.compose as string);
          const services = composeServices(doc);
          service =
            typeof custom.service === "string" && custom.service.trim() !== ""
              ? custom.service.trim()
              : services[0];
          if (!service || !services.includes(service)) {
            throw new ComposeError([
              `service ${String(custom.service)} is not in the compose file (${services.join(", ")})`,
            ]);
          }
        } catch (error) {
          if (error instanceof ComposeError)
            throw new PacHttpError(400, "invalid_compose", error.message, { errors: error.errors });
          throw error;
        }
        composeText = custom.compose;
      }
      const rawMcp = isRecord(custom.mcp) ? custom.mcp : undefined;
      const mcp =
        rawMcp && typeof rawMcp.endpoint === "string" && rawMcp.endpoint.trim() !== ""
          ? {
              endpoint: rawMcp.endpoint.trim(),
              ...(Array.isArray(rawMcp.tools)
                ? { tools: rawMcp.tools.filter((item): item is string => typeof item === "string") }
                : {}),
            }
          : undefined;
      const aliases = Array.isArray(custom.aliases)
        ? custom.aliases.filter(
            (item): item is string => typeof item === "string" && item.trim() !== "",
          )
        : undefined;
      const volumes = Array.isArray(custom.volumes)
        ? custom.volumes.filter(
            (item): item is string => typeof item === "string" && item.trim() !== "",
          )
        : undefined;
      manifest = customManifest({
        name: custom.name.trim(),
        ...(hasCompose
          ? { compose: "docker-compose.yml", ...(service ? { service } : {}) }
          : { image: String(custom.image).trim() }),
        port: Number(custom.port),
        ...(isRecord(custom.env) ? { env: custom.env as Record<string, string> } : {}),
        ...(typeof custom.memoryMb === "number" ? { memoryMb: custom.memoryMb } : {}),
        ...(custom.network === "none" ? { network: "none" as const } : {}),
        ...(typeof custom.description === "string" ? { description: custom.description } : {}),
        ...(typeof custom.icon === "string" ? { icon: custom.icon } : {}),
        ...(aliases && aliases.length > 0 ? { aliases } : {}),
        ...(typeof custom.health === "string" ? { health: custom.health } : {}),
        ...(custom.singleWindow === true ? { singleWindow: true } : {}),
        ...(volumes && volumes.length > 0 ? { volumes } : {}),
        ...(mcp ? { mcp } : {}),
      });
      const valid = validateManifest(manifest);
      if (!valid.ok)
        throw new PacHttpError(400, "invalid_manifest", valid.errors.join("; "), {
          errors: valid.errors,
        });
      source = "custom";
      title = custom.name.trim();
      const legacyVolumes = await inspectCustomData(this.docker.exec, title);
      const id = customInstallId(this.db, custom, legacyVolumes, request.legacyData);
      manifest = { ...manifest, id };
      icon = manifest.ui?.icon;
    } else if (isRecord(request) && typeof (request as { id?: unknown }).id === "string") {
      const id = (request as { id: string }).id;
      const entry = this.catalogEntries().find((candidate) => candidate.manifest.id === id);
      if (!entry)
        throw new PacHttpError(404, "not_found", PacHttpError.text`No app ${id} in the catalog.`);
      manifest = entry.manifest;
      source = entry.source;
      manifestDir = entry.dir;
      title = entry.title;
      icon = entry.icon;
    } else {
      throw new PacHttpError(
        400,
        "invalid_argument",
        "Pass { id } from the catalog, { dir } for a local app folder, or { custom: { name, image, port } }.",
      );
    }
    const existing = this.row(manifest.id);
    const digest = this.installDigest(source, manifest, manifestDir, composeText);
    // A local app folder may be reinstalled in place: the row is updated and the container recreated.
    const replacing = allowReplace && existing?.source === "custom";
    if (existing && !replacing) {
      if (
        !digest ||
        this.failedInstall(existing) !== digest ||
        existing.source !== source ||
        existing.version !== manifest.version ||
        !NodeUtil.isDeepStrictEqual(JSON.parse(existing.manifest), manifest) ||
        this.installDigest(source, manifest, existing.manifest_dir) !== digest
      ) {
        throw new PacHttpError(
          409,
          "already_installed",
          existing.source === "custom" && manifestDir !== undefined && composeText === undefined
            ? PacHttpError.text`${manifest.id} is already installed. Pass replace: true to update it in place.`
            : PacHttpError.text`${manifest.id} is already installed.`,
        );
      }
      this.requireCompatibleAco(manifest);
      this.setState(existing.id, "installing");
      return { app: this.get(existing.id)!, digest };
    }
    this.requireCompatibleAco(manifest);
    const slug = appSlug(manifest.id);
    const clash = this.db.get<{ id: string }>(
      "SELECT id FROM apps WHERE slug = ? AND id != ?",
      slug,
      manifest.id,
    );
    if (clash)
      throw new PacHttpError(
        409,
        "conflict",
        PacHttpError.text`Another app (${clash.id}) already uses the name ${slug}.`,
      );
    // A duplicate install or pending data confirmation must not overwrite a working Compose file.
    if (composeText !== undefined) {
      manifestDir = this.appDir(slug);
      NodeFS.mkdirSync(manifestDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(manifestDir, "docker-compose.yml"), composeText);
    }
    this.db.run(
      `INSERT INTO apps (id, slug, title, icon, version, source, manifest, manifest_dir, state, error, installed_at, last_used_ms, network_mode, install_locale)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'own', ?)
       ON CONFLICT(id) DO UPDATE SET slug = excluded.slug, title = excluded.title, icon = excluded.icon, version = excluded.version,
         source = excluded.source, manifest = excluded.manifest, manifest_dir = excluded.manifest_dir, state = excluded.state, error = NULL,
         network_mode = 'own', install_locale = excluded.install_locale`,
      manifest.id,
      slug,
      title,
      icon ?? null,
      manifest.version,
      source,
      JSON.stringify(manifest),
      manifestDir ?? null,
      registerOnly ? "stopped" : "installing",
      new Date(this.now()).toISOString(),
      registerOnly ? 0 : this.now(),
      source === "custom" ? null : (locale ?? null),
    );
    this.changed();
    return { app: this.toApp(this.row(manifest.id)!), digest };
  }

  /** Only allow the legacy network fallback when the app's approved permissions permit it. */
  private async createWithFallback(
    id: string,
    onProgress?: (progress: PacProgress) => void,
  ): Promise<void> {
    for (;;) {
      const row = this.require(id);
      const layout = this.layout(row);
      try {
        await this.docker.create(layout, onProgress);
        return;
      } catch (error) {
        if (!isNetworkSetupError(error)) throw error;
        if (requiresIsolation(layout)) throw new Error(ISOLATION_UNAVAILABLE, { cause: error });
        const next =
          row.network_mode === "own" && isInternal(layout)
            ? "open"
            : row.network_mode !== "shared" && this.options.network
              ? "shared"
              : undefined;
        if (!next) throw error;
        this.db.run("UPDATE apps SET network_mode = ? WHERE id = ?", next, id);
        this.event(
          id,
          "isolation",
          next === "open"
            ? "这台云电脑建不了不出网的网络，应用用自己的网络、可以出网"
            : "这台云电脑建不了独立网络，应用和其他应用共用一个网络",
        );
        this.log.warn("PAC app network isolation unavailable; falling back", {
          app: id,
          mode: next,
        });
      }
    }
  }

  /** Pulls/builds, creates and starts the container, then waits for health. */
  private async completeInstall(id: string, digest: string | undefined): Promise<InstalledApp> {
    return this.withProgress(id, "install", async (report) => {
      const row = this.require(id);
      if (row.state !== "installing") return this.toApp(row);
      if (isLinkRow(row)) {
        // Nothing to pull or start: the icon opens the address.
        this.setState(id, "running");
        return this.get(id)!;
      }
      try {
        await this.createWithFallback(id, report);
        report({ phase: "starting" });
        this.setState(id, "starting");
        await this.waitHealthy(id);
        this.setState(id, "running");
        void this.refreshTools(id);
      } catch (error) {
        this.setState(id, "error", errorText(error), digest);
        this.log.warn("PAC app install failed", { app: id, error: errorText(error) });
      }
      return this.get(id)!;
    });
  }

  async install(
    request: AppInstallRequest,
    options: { wait?: boolean; locale?: PacUiLocale | undefined } = {},
  ): Promise<InstalledApp> {
    const finish = this.beginUpdate();
    let prepared: { app: InstalledApp; digest: string | undefined };
    try {
      if (isRecord(request) && "id" in request) await this.refreshCatalog();
      prepared = await this.prepareInstall(request, options.locale);
    } catch (error) {
      finish();
      throw error;
    }
    // HTTP 202 acknowledges the registry entry. The switch must wait through container startup.
    const done = this.completeInstall(prepared.app.id, prepared.digest).finally(finish);
    if (options.wait) return done;
    void done.catch((error: unknown) =>
      this.log.warn("PAC app install failed", { app: prepared.app.id, error: errorText(error) }),
    );
    return prepared.app;
  }

  /** Starts a stopped app and waits until it is healthy. Concurrent callers share one start. */
  ensureRunning(id: string): Promise<InstalledApp> {
    const row = this.require(id);
    if (isLinkRow(row)) return Promise.resolve(this.toApp(row));
    if (row.state === "running" && !this.idleStopping.has(id)) {
      this.touch(id);
      return Promise.resolve(this.toApp(row));
    }
    const pending = this.starting.get(id);
    if (pending) return pending;
    const task = this.locks
      .run(id, async () => {
        const current = this.require(id);
        if (current.state === "running") return this.toApp(current);
        if (this.needsRequiredUpdate(current)) {
          this.setState(id, "error", APP_UPDATE_REQUIRED);
          return this.get(id)!;
        }
        this.setState(id, "starting");
        try {
          await this.startQueue.run(async () => {
            if (!this.closing) await this.docker.start(this.layout(current));
          });
          if (this.closing) return this.toApp(current);
          await this.waitHealthy(id);
          this.setState(id, "running");
          this.touch(id);
          void this.refreshTools(id);
        } catch (error) {
          this.setState(id, "error", errorText(error));
        }
        return this.get(id)!;
      })
      .finally(() => this.starting.delete(id));
    this.starting.set(id, task);
    return task;
  }

  /** Let the first navigation join a cold start without tying slow installs to an HTTP request. */
  async waitForWindowStart(id: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const start =
      this.starting.get(id) ?? (this.get(id)?.state === "stopped" ? this.ensureRunning(id) : null);
    if (!start) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const cancel = () => resolve();
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 8_000);
    try {
      await Promise.race([start.catch(() => undefined), promise]);
      signal.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }

  async start(id: string): Promise<InstalledApp> {
    return this.ensureRunning(id);
  }

  async stop(id: string): Promise<InstalledApp> {
    return this.locks.run(id, () => this.stopRow(this.require(id)));
  }

  /** Closing a window must not interrupt an open stream, a tool call or another window. */
  async stopIfUnused(id: string, retireSessions: () => void): Promise<InstalledApp | null> {
    // Allow the closing page's streams to disconnect before testing for other readers.
    for (let i = 0; i < 20 && this.inUse.has(id); i++) await sleep(50);
    return this.locks.run(id, async () => {
      const row = this.require(id);
      if (row.state === "stopped") return this.toApp(row);
      if (
        row.state !== "running" ||
        isLinkRow(row) ||
        this.closing ||
        this.progressByApp.has(id) ||
        this.inUse.has(id) ||
        this.options.hasWindow?.(id) !== false
      )
        return null;
      // As in idle recovery, a concurrent open must wait for the stop, then start afresh.
      this.idleStopping.add(id);
      try {
        // Retire only pre-close pages. A fresh open while Docker drains gets its own ticket.
        retireSessions();
        return await this.stopRow(row, true);
      } finally {
        this.idleStopping.delete(id);
      }
    });
  }

  private async stopRow(row: AppRow, verify = false): Promise<InstalledApp> {
    if (isLinkRow(row)) return this.toApp(row);
    const layout = this.layout(row);
    try {
      await this.docker.stop(layout);
    } catch (error) {
      this.setState(row.id, "error", errorText(error));
      throw new PacHttpError(502, "docker_failed", errorText(error));
    }
    if (verify) {
      const state = await this.docker.stopStatus(layout).catch(() => undefined);
      if (!state || !["exited", "created", "dead", "missing"].includes(state)) {
        if (state !== "running") this.setState(row.id, "error", APP_FAILURES.stop);
        throw new PacHttpError(502, "docker_failed", APP_FAILURES.stop);
      }
    }
    this.setState(row.id, "stopped");
    return this.get(row.id)!;
  }

  async restart(id: string): Promise<InstalledApp> {
    await this.stop(id);
    const app = await this.ensureRunning(id);
    if (app.state === "running") {
      await this.refreshTools(id).catch(() => undefined);
    }
    return this.get(id) ?? app;
  }

  private requireCompatibleAco(manifest: AppManifest) {
    if (appApiOf(manifest) > APP_API_VERSION)
      throw new PacHttpError(
        409,
        "aco_update_required",
        "这个应用版本需要更新的 ACO，请先更新系统。",
      );
    if (appApiOf(manifest) < APP_API_OLDEST)
      throw new PacHttpError(409, "app_update_required", APP_UPDATE_REQUIRED);
    const minimum = manifest.minAcoVersion;
    if (!minimum) return;
    const current = this.options.acoVersion?.();
    if (!current || hasAppUpdate(current, minimum))
      throw new PacHttpError(
        409,
        "aco_update_required",
        PacHttpError.text`请先更新到 ACO ${minimum} 或更高版本。`,
      );
  }

  /**
   * 6.8 升级: pull the new image, snapshot the data volumes, stop the old
   * container, start the new one and wait for health. If the new version
   * does not come up, the data goes back to the snapshot and the old
   * container runs again. Data volumes are kept either way.
   */
  async upgrade(
    id: string,
    options: { version?: string; automatic?: boolean; approval?: string } = {},
  ): Promise<InstalledApp & { upgradedFrom: string }> {
    const finish = this.beginUpdate();
    try {
      return await this.upgradeNow(id, options);
    } finally {
      finish();
    }
  }

  private async upgradeNow(
    id: string,
    options: { version?: string; automatic?: boolean; approval?: string },
  ): Promise<InstalledApp & { upgradedFrom: string }> {
    return this.withProgress(id, "upgrade", async (report) => {
      if (!options.version || this.require(id).source !== "custom") await this.refreshCatalog();
      const row = this.require(id);
      const title = appDisplayTitle(row.id, row.title);
      const current = JSON.parse(row.manifest) as AppManifest;
      const entry =
        row.source === "custom"
          ? undefined
          : this.catalogEntries().find((candidate) => candidate.manifest.id === id);
      if (
        options.automatic &&
        (this.closing ||
          !this.mayUpdateAutomatically(row) ||
          !entry ||
          !hasAppUpdate(row.version, entry.manifest.version) ||
          this.db.get(
            "SELECT 1 FROM app_update_holds WHERE app_id = ? AND version = ?",
            id,
            entry.manifest.version,
          ) ||
          row.source === "custom" ||
          !["running", "stopped"].includes(row.state) ||
          this.inUse.has(id))
      ) {
        return { ...this.get(id)!, upgradedFrom: row.version };
      }
      if (entry && !options.version && !hasAppUpdate(row.version, entry.manifest.version)) {
        throw new PacHttpError(
          409,
          "up_to_date",
          PacHttpError.text`${title} is already up to date.`,
        );
      }
      if (isLinkRow(row) && !entry) return this.upgradeLink(row, entry);
      let next: AppManifest;
      let nextDir = row.manifest_dir ?? undefined;
      if (!isLinkRow(row) && options.version && options.version !== entry?.manifest.version) {
        const image = current.runtime?.image;
        if (!image || image.startsWith("sha256:"))
          throw new PacHttpError(
            400,
            "invalid_argument",
            "Only single-image apps can be moved to an arbitrary version.",
          );
        const base = image.replace(/@sha256:[0-9a-f]+$/, "").replace(/:[^:/]+$/, "");
        // An agent can copy the build result (registry:port/repo:tag) into version.
        // Accept the exact installed repository only. Never redirect an upgrade to another image.
        const version =
          row.source === "custom" && options.version.startsWith(base + ":")
            ? options.version.slice(base.length + 1)
            : options.version;
        if (row.source === "custom" && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(version)) {
          throw new PacHttpError(
            400,
            "invalid_argument",
            "Pass the new tag only (for example v2) from this app's current image repository.",
          );
        }
        next = {
          ...current,
          version,
          runtime: { ...requireRuntime(current), image: `${base}:${version}` },
        };
      } else if (entry) {
        next = entry.manifest;
        nextDir = entry.dir;
      } else {
        throw new PacHttpError(
          400,
          "no_upgrade",
          PacHttpError.text`${title} is not in the catalog; pass a version (image tag).`,
        );
      }
      if (
        next.version === row.version &&
        NodeUtil.isDeepStrictEqual(next.runtime, current.runtime)
      ) {
        throw new PacHttpError(
          409,
          "up_to_date",
          PacHttpError.text`${title} is already at ${row.version}.`,
        );
      }
      const valid = validateManifest(next);
      if (!valid.ok) throw new PacHttpError(400, "invalid_manifest", valid.errors.join("; "));
      if (isLinkRow(row) !== (appKindOf(next) === "link")) {
        throw new PacHttpError(
          409,
          "app_kind_changed",
          "应用类型已改变。请保留数据并重新安装应用。",
        );
      }
      const changes: PacHttpError["text"][] = [];
      const mounts = next.data?.mounts?.filter((mount) => !current.data?.mounts?.includes(mount));
      if (mounts?.length)
        changes.push(
          PacHttpError.text`新增可读写目录：${mounts.map((mount) => mount.split(":", 1)[0]).join("、")}`,
        );
      if (current.needs?.network === "none" && next.needs?.network !== "none")
        changes.push("允许访问外部网络");
      if (appKindOf(current) !== appKindOf(next)) changes.push("应用运行方式发生变化");
      const currentTools = current.mcp?.tools;
      const nextTools = next.mcp?.tools;
      if (
        next.mcp &&
        (!current.mcp ||
          (currentTools !== undefined &&
            (nextTools === undefined || nextTools.some((tool) => !currentTools.includes(tool)))))
      ) {
        changes.push("新增 Agent 可调用的 MCP 工具");
      }
      if (!NodeUtil.isDeepStrictEqual(current.permissions ?? {}, next.permissions ?? {}))
        changes.push("MCP 工具权限发生变化");
      if (changes.length) {
        if (options.automatic) return { ...this.get(id)!, upgradedFrom: row.version };
        const approval = NodeCrypto.createHash("sha256")
          .update(JSON.stringify([current, next]))
          .digest("hex");
        if (options.approval !== approval) {
          throw new PacHttpError(
            409,
            "upgrade_approval_required",
            PacHttpError.lines([...changes, "请单独确认更新。"]),
            {
              approval,
            },
          );
        }
      }
      this.requireCompatibleAco(next);
      if (isLinkRow(row)) return this.upgradeLink(row, entry);
      const oldLayout = this.layout(row);
      const newLayout = this.layout(row, next, nextDir);
      if (isCompose(oldLayout) !== isCompose(newLayout))
        throw new PacHttpError(
          409,
          "app_layout_changed",
          "应用部署方式已改变。请保留数据并重新安装应用。",
        );
      if (await this.neverStarted(row)) {
        // Nothing to stop, snapshot or roll back. The first open fetches and starts this version.
        this.db.run(
          "UPDATE apps SET manifest = ?, manifest_dir = ?, version = ? WHERE id = ?",
          JSON.stringify(next),
          nextDir ?? null,
          next.version,
          id,
        );
        this.changed();
        this.event(id, "upgraded", `从 ${row.version} 升级到 ${next.version}`);
        return { ...this.get(id)!, upgradedFrom: row.version };
      }
      const previous = `${containerName(row.slug)}-previous`;
      this.setState(id, "starting");
      // 1. A missing app image or snapshot helper must not interrupt the running app.
      let snapshot: SnapshotPlan;
      let preparingSnapshot = false;
      try {
        if (!isCompose(newLayout)) await this.docker.ensureImage(newLayout, report);
        preparingSnapshot = true;
        snapshot = await this.docker.prepareSnapshot(oldLayout, report);
      } catch (error) {
        this.setState(id, row.state === "running" ? "running" : "stopped");
        throw new PacHttpError(
          502,
          "upgrade_failed",
          preparingSnapshot
            ? PacHttpError.text`Could not snapshot the data before upgrading: ${errorText(error)}`
            : PacHttpError.text`Could not get ${next.runtime?.image ?? next.version}: ${errorText(error)}`,
        );
      }
      // Network and image preparation failures above are safe to retry. Once
      // downtime begins, only a manual retry or a different release may try again.
      this.db.run(
        "INSERT OR REPLACE INTO app_update_holds (app_id, version) VALUES (?, ?)",
        id,
        next.version,
      );
      // 2. Snapshot the data with the app stopped (consistent copy).
      report({ phase: "backingUp" });
      try {
        if (isCompose(oldLayout)) await this.docker.stop(oldLayout);
        else await this.docker.stopContainer(containerName(row.slug));
        await this.docker.snapshot(snapshot, row.version);
        this.event(id, "snapshot", `升级前给数据卷留了快照（${row.version}）`);
      } catch (error) {
        if (row.state !== "stopped") {
          report({ phase: "rollingBack" });
          try {
            await this.docker.start(oldLayout);
            await this.waitHealthy(id);
          } catch (restoreError) {
            const detail = PacHttpError.text`未能保存升级快照，也未能重新启动 ${row.version}：${errorText(restoreError)}`;
            this.setState(id, "error", detail.original);
            this.event(id, "upgrade-failed", detail.original);
            throw new PacHttpError(502, "rollback_failed", detail);
          }
        }
        this.setState(id, row.state === "stopped" ? "stopped" : "running");
        throw new PacHttpError(
          502,
          "upgrade_failed",
          PacHttpError.text`Could not snapshot the data before upgrading: ${errorText(error)}`,
        );
      }
      // 3. New version under the usual name, old one kept aside until the new one is healthy.
      this.db.run(
        "UPDATE apps SET manifest = ?, manifest_dir = ?, version = ? WHERE id = ?",
        JSON.stringify(next),
        nextDir ?? null,
        next.version,
        id,
      );
      this.invalidateContainer(id);
      let oldContainerRenamed = false;
      try {
        if (isCompose(newLayout)) {
          report({ phase: "downloading" });
          await this.docker.composePull(newLayout, report);
          report({ phase: "starting" });
          await this.docker.composeUp(newLayout);
        } else {
          report({ phase: "starting" });
          await this.docker.rename(containerName(row.slug), previous);
          oldContainerRenamed = true;
          await this.docker.runNew(newLayout);
        }
        await this.waitHealthy(id);
      } catch (error) {
        // 4. Roll back: old manifest, data from the snapshot, old container.
        report({ phase: "rollingBack" });
        const reason = errorText(error);
        this.db.run(
          "UPDATE apps SET manifest = ?, manifest_dir = ?, version = ? WHERE id = ?",
          row.manifest,
          row.manifest_dir,
          row.version,
          id,
        );
        this.invalidateContainer(id);
        try {
          if (isCompose(newLayout)) {
            await this.docker.stop(newLayout).catch(() => undefined);
            await this.docker.restore(snapshot);
            await this.docker.composeUp(oldLayout);
          } else {
            if (oldContainerRenamed) {
              await this.docker.removeContainer(containerName(row.slug));
              await this.docker.restore(snapshot);
              await this.docker.rename(previous, containerName(row.slug));
            }
            await this.docker.startContainer(oldLayout);
          }
          await this.waitHealthy(id);
          if (row.state === "stopped") await this.docker.stop(oldLayout);
          this.setState(id, row.state === "stopped" ? "stopped" : "running");
        } catch (rollbackError) {
          const restoreReason = errorText(rollbackError);
          this.setState(id, "error", `升级失败，退回也没成功：${restoreReason}`);
          this.event(
            id,
            "upgrade-failed",
            `升级到 ${next.version} 失败，恢复 ${row.version} 也失败：${restoreReason}`,
          );
          throw new PacHttpError(
            502,
            "rollback_failed",
            PacHttpError.text`${title} ${next.version} 未能启动：${reason}。恢复 ${row.version} 也失败：${restoreReason}`,
          );
        }
        this.event(
          id,
          "upgrade-failed",
          `升级到 ${next.version} 失败，已退回 ${row.version}：${reason}`,
        );
        throw new PacHttpError(
          502,
          "upgrade_failed",
          PacHttpError.text`${title} ${next.version} did not start (${reason}); rolled back to ${row.version}.`,
        );
      }
      this.db.run("DELETE FROM app_update_holds WHERE app_id = ?", id);
      if (!isCompose(newLayout)) await this.docker.removeContainer(previous);
      this.db.run(
        "UPDATE apps SET previous_version = ?, restart_count = 0 WHERE id = ?",
        row.version,
        id,
      );
      if (options.automatic && row.state === "stopped") {
        await this.docker.stop(newLayout);
        this.setState(id, "stopped");
      } else this.setState(id, "running");
      this.touch(id);
      this.event(id, "upgraded", `从 ${row.version} 升级到 ${next.version}`);
      if (this.get(id)?.state === "running") void this.refreshTools(id);
      return { ...this.get(id)!, upgradedFrom: row.version };
    });
  }

  /** A link app's "upgrade" is its new catalog entry (address, title); nothing to pull. */
  private upgradeLink(
    row: AppRow,
    entry: CatalogEntry | undefined,
  ): InstalledApp & { upgradedFrom: string } {
    if (!entry || NodeUtil.isDeepStrictEqual(entry.manifest, JSON.parse(row.manifest)))
      throw new PacHttpError(
        409,
        "up_to_date",
        PacHttpError.text`${row.title} is already at ${row.version}.`,
      );
    this.db.run(
      "UPDATE apps SET manifest = ?, version = ?, title = ?, icon = ?, previous_version = ? WHERE id = ?",
      JSON.stringify(entry.manifest),
      entry.manifest.version,
      entry.title,
      entry.icon ?? null,
      row.version,
      row.id,
    );
    this.changed();
    this.event(row.id, "upgraded", `从 ${row.version} 升级到 ${entry.manifest.version}`);
    return { ...this.get(row.id)!, upgradedFrom: row.version };
  }

  async uninstall(
    id: string,
    options: { deleteData?: boolean } = {},
  ): Promise<{ ok: true; deletedData: boolean }> {
    return this.locks.run(id, async () => {
      const row = this.require(id);
      // Tools and entry go first, then the container (6.8: 先撤掉窗口入口和工具).
      this.db.transaction(() => {
        if (row.source === "custom") {
          if (options.deleteData === true) {
            this.db.run("DELETE FROM retained_custom_apps WHERE id = ?", id);
          } else {
            this.db.run(
              `INSERT OR REPLACE INTO retained_custom_apps (id, slug, title, compose)
               VALUES (?, ?, ?, ?)`,
              id,
              row.slug,
              row.title,
              Number(isCompose(this.layout(row))),
            );
          }
        }
        this.db.run("DELETE FROM app_tools WHERE app_id = ?", id);
        this.db.run("DELETE FROM app_update_holds WHERE app_id = ?", id);
        this.db.run("DELETE FROM apps WHERE id = ?", id);
      });
      this.options.onRemoved?.(id);
      this.invalidateContainer(id);
      this.pendingUsage.delete(id);
      this.changed();
      try {
        if (!isLinkRow(row))
          await this.docker.remove(this.layout(row), options.deleteData === true);
      } catch (error) {
        this.log.warn("PAC app container removal failed", { app: id, error: errorText(error) });
      }
      this.db.run("DELETE FROM app_events WHERE app_id = ?", id);
      if (options.deleteData === true)
        NodeFS.rmSync(this.appDir(row.slug), { recursive: true, force: true });
      return { ok: true as const, deletedData: options.deleteData === true };
    });
  }

  async logs(id: string, tail = 200): Promise<string[]> {
    const row = this.require(id);
    if (isLinkRow(row)) return [];
    try {
      return await this.docker.logs(this.layout(row), Math.min(Math.max(1, tail), 5000));
    } catch (error) {
      throw new PacHttpError(502, "docker_failed", errorText(error));
    }
  }

  /** Live status: docker's container state next to the recorded one. */
  async status(
    id: string,
    verifyStopped = false,
  ): Promise<InstalledApp & { container?: string; target?: string | null; events?: AppEvent[] }> {
    const builtin = BUILTIN_APPS.find((app) => app.id === id);
    if (builtin) return builtin;
    const row = this.require(id);
    if (isLinkRow(row)) return { ...this.toApp(row), target: null, events: this.events(id, 20) };
    if (verifyStopped) {
      const container = await this.docker.stopStatus(this.layout(row)).catch(() => undefined);
      // The live probe is a postcondition check. Do not let a surviving sidecar mark the UI running.
      return { ...this.toApp(this.require(id)), ...(container ? { container } : {}) };
    }
    // During a managed launch only waitHealthy can declare the app ready. Polls from every
    // window would otherwise spawn docker inspect repeatedly alongside the startup probe.
    if ((row.state === "starting" || row.state === "installing") && this.locks.isBusy(id)) {
      return { ...this.toApp(row), target: null, events: this.events(id, 20) };
    }
    const container = await this.checkContainer(row);
    const app = this.toApp(this.require(id));
    const target = app.state === "running" ? await this.target(id).catch(() => null) : null;
    return { ...app, ...(container ? { container } : {}), target, events: this.events(id, 20) };
  }

  private checkContainer(row: AppRow) {
    const { id } = row;
    const current = this.statusChecks.get(id);
    if (current) return current;
    const pending: Promise<string | undefined> = this.docker
      .status(this.layout(row))
      .catch(() => undefined)
      .then((container) => {
        // A stop, restart or upgrade may have replaced this container during docker inspect.
        if (this.statusChecks.get(id) !== pending || this.locks.isBusy(id)) return undefined;
        if (row.state === "running" && container !== undefined && container !== "running")
          this.setState(id, "stopped");
        if ((row.state === "stopped" || row.state === "error") && container === "running")
          this.setState(id, "running");
        return container;
      })
      .finally(() => {
        if (this.statusChecks.get(id) === pending) this.statusChecks.delete(id);
      });
    this.statusChecks.set(id, pending);
    return pending;
  }

  /** Re-reads every container's state after a runtime restart. */
  async reconcile(): Promise<void> {
    const rows = this.rows();
    const health = await this.docker
      .health(rows.filter((row) => !isLinkRow(row)).map((row) => this.layout(row)))
      .catch((error: unknown) => {
        this.retryReconcile = true;
        throw error;
      });
    if (this.closing) return;
    this.retryReconcile = false;
    for (const row of rows) {
      if (this.locks.isBusy(row.id)) continue;
      if (isLinkRow(row)) {
        if (row.state !== "running") this.setState(row.id, "running");
        continue;
      }
      const container = health.get(row.id)?.status;
      let next: AppState;
      let error: string | undefined;
      if (container === "running") next = "running";
      else if (container !== undefined) next = "stopped";
      else if (row.state === "installing" || row.state === "error") {
        next = "error";
        error = row.error ?? APP_FAILURES.interrupted;
      } else next = "stopped"; // docker start recreates a missing container
      if (next !== row.state) {
        const current = this.row(row.id);
        if (current?.state === row.state && current.installed_at === row.installed_at) {
          this.setState(row.id, next, error);
        }
      }
    }
  }

  /** Base URL of the app's web service (no trailing slash), or null when unknown. */
  target(id: string): Promise<string | null> {
    const cached = this.targets.get(id);
    if (cached) return cached;
    const pending: Promise<string | null> = this.resolveTarget(id).then(
      (base) => {
        if (this.targets.get(id) !== pending) return null;
        if (!base) this.targets.delete(id);
        return base;
      },
      (error: unknown) => {
        if (this.targets.get(id) === pending) this.targets.delete(id);
        throw error;
      },
    );
    this.targets.set(id, pending);
    return pending;
  }

  private async resolveTarget(id: string): Promise<string | null> {
    const app = this.get(id);
    if (!app || app.kind !== "docker") return null;
    let base: string | null = null;
    if (this.options.resolveTarget) {
      base = await this.options.resolveTarget(app);
    } else {
      const row = this.require(id);
      const layout = this.layout(row);
      if (needsPublish(layout)) {
        const address = await this.docker.publishedAddress(layout);
        base = address ? `http://${address}` : null;
      } else if (reachByAddress(layout)) {
        const address = await this.docker.networkAddress(layout);
        base = address ? `http://${address}:${requireRuntime(layout.manifest).port}` : null;
      } else {
        base = `http://${uiContainer(layout)}:${requireRuntime(layout.manifest).port}`;
      }
    }
    return base ? base.replace(/\/+$/, "") : null;
  }

  forgetTarget(id: string) {
    this.targets.delete(id);
  }

  // Concurrent gateway failures can invalidate an address while sharing one live status check.
  private invalidateContainer(id: string) {
    this.forgetTarget(id);
    this.statusChecks.delete(id);
    this.discovering.delete(id);
  }

  private async waitHealthy(id: string): Promise<void> {
    const timeout =
      this.options.healthTimeoutMs ?? (Number(process.env.PAC_APPS_HEALTH_TIMEOUT_MS) || 120_000);
    // Checked often: the window waits on this, and a container usually answers within a second.
    const interval = this.options.healthIntervalMs ?? 200;
    const deadline = Date.now() + timeout;
    const app = this.get(id)!;
    const health = app.manifest?.runtime?.health;
    let lastError = "no answer";
    this.invalidateContainer(id);
    // The network is normally ready well before the HTTP listener. A refused connection
    // should not spawn another Docker CLI for every 200 ms probe.
    const refreshEvery = Math.min(2_000, timeout / 2);
    let refreshAt = Date.now() + refreshEvery;
    while (Date.now() < deadline) {
      const base = await this.target(id).catch(() => null);
      if (base) {
        try {
          const response = await this.fetchImpl(
            `${base}${health ?? app.manifest?.ui?.entry ?? "/"}`,
            {
              signal: AbortSignal.timeout(Math.min(3000, timeout)),
              redirect: "manual",
            },
          );
          await response.body?.cancel().catch(() => undefined);
          if (health ? response.status >= 200 && response.status < 400 : response.status < 500)
            return;
          lastError = `health check answered ${response.status}`;
        } catch (error) {
          lastError = errorText(error);
          if (Date.now() + interval >= refreshAt) {
            this.forgetTarget(id);
            refreshAt = Date.now() + refreshEvery;
          }
        }
      }
      await sleep(interval);
    }
    throw new Error(`App did not become healthy in ${Math.round(timeout / 1000)}s (${lastError}).`);
  }

  startIdleStop(intervalMs = 60_000) {
    this.monitorTimer = setInterval(() => void this.monitor().catch(() => undefined), intervalMs);
    this.monitorTimer.unref?.();
    if (!this.idleStopEnabled()) return;
    this.idleTimer = setInterval(() => void this.idleSweep(), intervalMs);
    this.idleTimer.unref?.();
  }

  /** Standalone app managers without an energy policy keep the small-machine default. */
  idleStopEnabled(totalMemory = memoryCeilingBytes()): boolean {
    if (this.options.idleStop !== undefined) return this.options.idleStop;
    const env = process.env.PAC_APPS_IDLE_STOP;
    if (env === "1") return true;
    if (env === "0") return false;
    return !!this.options.energy || totalMemory <= 4.5 * 1024 ** 3;
  }

  /** The gateway marks an app in use while a response (e.g. a live-update stream) is open. */
  beginUse(id: string): () => void {
    this.inUse.set(id, (this.inUse.get(id) ?? 0) + 1);
    this.touch(id);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (this.inUse.get(id) ?? 1) - 1;
      if (left <= 0) this.inUse.delete(id);
      else this.inUse.set(id, left);
      this.touch(id);
    };
  }

  private event(id: string, kind: AppEvent["kind"], detail: string) {
    this.db.run(
      "INSERT INTO app_events (app_id, at, kind, detail) VALUES (?, ?, ?, ?)",
      id,
      new Date(this.now()).toISOString(),
      kind,
      detail,
    );
    this.db.run(
      "DELETE FROM app_events WHERE app_id = ? AND id NOT IN (SELECT id FROM app_events WHERE app_id = ? ORDER BY id DESC LIMIT 200)",
      id,
      id,
    );
  }

  events(id: string, limit = 50): AppEvent[] {
    return this.db
      .all<{ at: string; kind: string; detail: string }>(
        "SELECT at, kind, detail FROM app_events WHERE app_id = ? AND kind != 'install-failed' ORDER BY id DESC LIMIT ?",
        id,
        limit,
      )
      .map((row) => ({ at: row.at, kind: row.kind as AppEvent["kind"], detail: row.detail }));
  }

  /** Notices containers that docker restarted (crash or over the memory limit) and keeps a record. */
  async monitor(): Promise<void> {
    if (this.retryFactoryApps) await this.registerFactoryApps();
    // If Docker was unavailable at startup, use the next regular tick to recover all states.
    if (this.retryReconcile) return this.reconcile();
    const rows = this.rows().filter((row) => row.state === "running" && !isLinkRow(row));
    const containers = await this.docker.health(rows.map((row) => this.layout(row)));
    if (this.closing) return;
    let changed = false;
    for (const row of rows) {
      const health = containers.get(row.id);
      if (!health) continue;
      if (health.restartCount > row.restart_count) {
        const limit = (JSON.parse(row.manifest) as AppManifest).needs?.memory_mb;
        const detail = health.oomKilled
          ? `超过内存上限${limit ? ` ${limit} MB` : ""}，容器被重启（第 ${health.restartCount} 次）`
          : `容器退出后被重启（第 ${health.restartCount} 次）`;
        this.event(row.id, health.oomKilled ? "oom" : "restart", detail);
        this.options.onRestart?.(health.oomKilled === true);
        this.log.warn("PAC app container restarted", {
          app: row.id,
          restarts: health.restartCount,
          oom: health.oomKilled,
        });
      }
      if (health.restartCount !== row.restart_count) {
        this.db.run("UPDATE apps SET restart_count = ? WHERE id = ?", health.restartCount, row.id);
        changed = true;
      }
    }
    if (changed) this.changed();
  }

  async idleSweep(): Promise<string[]> {
    return (await this.sweepIdle()).stopped;
  }

  isIdleStopping(id: string): boolean {
    return this.idleStopping.has(id);
  }

  async releaseIdle(canRelease: () => Promise<boolean>, hasWindow: (id: string) => boolean) {
    const { stopped, skipped, failed } = await this.sweepIdle({ canRelease, hasWindow });
    return { released: stopped.length, skipped, failed };
  }

  private async sweepIdle(onDemand?: {
    canRelease: () => Promise<boolean>;
    hasWindow: (id: string) => boolean;
  }) {
    this.flushUsage();
    const stopped: string[] = [];
    let skipped = 0;
    let failed = 0;
    const hasWindow = onDemand?.hasWindow ?? this.options.hasWindow;
    const probe = onDemand?.canRelease ?? this.options.energy?.canRelease;
    const candidates = this.rows();
    // A pressure sweep stops as soon as memory recovers. Keep the most recently used apps warm.
    if (onDemand) candidates.sort((a, b) => a.last_used_ms - b.last_used_ms);
    for (const row of candidates) {
      if (row.state !== "running" || isLinkRow(row)) continue;
      try {
        const manifest = JSON.parse(row.manifest) as AppManifest;
        const idleMs = parseDurationMs(manifest.needs?.idle_stop);
        const due = () =>
          idleMs &&
          this.now() - row.last_used_ms >=
            Math.min(
              idleMs,
              onDemand ? PAC_IDLE_GRACE_MS : (this.options.energy?.idleMs() ?? idleMs),
            );
        // A third-party worker or Linux app may have unsaved work outside the gateway.
        if (
          !due() ||
          this.inUse.has(row.id) ||
          this.pendingUsage.has(row.id) ||
          this.locks.isBusy(row.id) ||
          (probe && (row.source !== "pac" || appKindOf(manifest) !== "web"))
        ) {
          skipped++;
          continue;
        }
        const released = await this.locks.run(row.id, async () => {
          if (hasWindow?.(row.id)) return false;
          if (
            probe &&
            ((await this.docker.stopStatus(this.layout(row))) !== "running" || !(await probe()))
          )
            return false;
          if (this.closing || this.inUse.has(row.id) || this.progressByApp.has(row.id))
            return false;
          const current = this.row(row.id);
          if (
            current?.state !== "running" ||
            this.pendingUsage.has(row.id) ||
            current.last_used_ms !== row.last_used_ms ||
            current.installed_at !== row.installed_at ||
            current.manifest !== row.manifest ||
            !due() ||
            hasWindow?.(row.id)
          )
            return false;
          // A concurrent open waits behind this lock, then restarts the same app with its data.
          this.idleStopping.add(row.id);
          try {
            await this.stopRow(current, !!probe);
            return true;
          } finally {
            this.idleStopping.delete(row.id);
          }
        });
        if (!released) {
          skipped++;
          continue;
        }
        stopped.push(row.id);
        this.event(row.id, "idle-stop", "闲置后停止，下次打开时再启动");
        this.log.info("PAC app stopped after idling", { app: row.id });
      } catch (error) {
        failed++;
        this.log.warn("PAC idle stop failed", { app: row.id, error: errorText(error) });
      }
    }
    return { stopped, skipped, failed };
  }

  private mcpClient(app: InstalledApp, base: string, visitor: AppVisitor): McpHttpClient {
    const endpoint = app.manifest?.mcp?.endpoint ?? "/mcp";
    return new McpHttpClient(
      `${base}${endpoint}`,
      { "x-pac-visitor": asciiJson(visitor) },
      this.fetchImpl,
    );
  }

  /** Fetches tools/list from the app's MCP endpoint and caches it in registry.sqlite. */
  refreshTools(id: string): Promise<McpTool[]> {
    const current = this.discovering.get(id);
    if (current) return current;
    const pending: Promise<McpTool[]> = this.discoverTools(
      id,
      () => this.discovering.get(id) === pending,
    ).finally(() => {
      if (this.discovering.get(id) === pending) this.discovering.delete(id);
    });
    this.discovering.set(id, pending);
    return pending;
  }

  private async discoverTools(id: string, isCurrent: () => boolean): Promise<McpTool[]> {
    const app = this.get(id);
    if (!app?.manifest?.mcp) return [];
    try {
      const base = await this.target(id);
      if (!base || !isCurrent()) return [];
      const client = this.mcpClient(app, base, OWNER_VISITOR);
      const tools = await client.listTools().finally(() => client.close());
      if (!isCurrent()) return [];
      if (this.closing) return tools;
      this.db.run(
        "INSERT OR REPLACE INTO app_tools (app_id, tools, fetched_ms, instructions) VALUES (?, ?, ?, ?)",
        id,
        JSON.stringify(tools),
        this.now(),
        client.serverInstructions ?? null,
      );
      return tools;
    } catch (error) {
      this.log.warn("PAC app tools/list failed", { app: id, error: errorText(error) });
      return [];
    }
  }

  cachedTools(id: string): McpTool[] {
    const row = this.db.get<{ tools: string }>("SELECT tools FROM app_tools WHERE app_id = ?", id);
    if (!row) return [];
    try {
      return JSON.parse(row.tools) as McpTool[];
    } catch {
      return [];
    }
  }

  cachedInstructions(id: string): string | undefined {
    const row = this.db.get<{ instructions: string | null }>(
      "SELECT instructions FROM app_tools WHERE app_id = ?",
      id,
    );
    const value = row?.instructions?.trim();
    return value && value.length > 0 ? value : undefined;
  }

  promoteAppForThread(threadId: string, appId: string): void {
    if (!threadId || !appId) return;
    let set = this.promotedApps.get(threadId);
    if (!set) {
      set = new Set();
      this.promotedApps.set(threadId, set);
    }
    set.add(appId);
  }

  promotedAppsForThread(threadId: string): string[] {
    return [...(this.promotedApps.get(threadId) ?? [])];
  }

  /** PAC tool names (`pac_<app>_<tool>`) promoted for direct exposure on this thread. */
  eagerToolsForThread(threadId: string): string[] {
    const appIds = this.promotedApps.get(threadId);
    if (!appIds || appIds.size === 0) return [];
    const names: string[] = [];
    for (const appId of appIds) {
      const app = this.get(appId);
      const manifest = app?.manifest;
      if (!manifest?.mcp) continue;
      const allowed = manifest.mcp.tools ? new Set(manifest.mcp.tools) : undefined;
      for (const tool of this.cachedTools(appId)) {
        if (allowed && !allowed.has(tool.name)) continue;
        names.push(appToolName(appId, tool.name));
      }
    }
    return names;
  }

  /** Ensure an app is running and its MCP tool definitions + instructions are cached. */
  async activateApp(
    id: string,
    threadId?: string,
  ): Promise<{
    app: InstalledApp;
    tools: {
      name: string;
      description: string;
      inputSchema: unknown;
      readOnly: boolean;
      action: AppAction | null;
    }[];
    instructions?: string;
    aliases: string[];
  }> {
    let app = this.get(id);
    if (!app) {
      throw new PacHttpError(
        404,
        "not_found",
        `App ${id} is not installed. pac_app_list shows what is.`,
      );
    }
    if (app.kind === "docker") {
      try {
        app = await this.ensureRunning(id);
      } catch {
        app = this.get(id) ?? app;
      }
      if (app.manifest?.mcp) {
        const cached = this.cachedTools(id);
        const instructions = this.cachedInstructions(id);
        if (cached.length === 0 || !instructions) {
          await this.refreshTools(id);
        }
      }
    }
    if (threadId) this.promoteAppForThread(threadId, id);
    const manifest = app.manifest;
    const allowed = manifest?.mcp?.tools ? new Set(manifest.mcp.tools) : undefined;
    const tools = manifest?.mcp
      ? this.cachedTools(id)
          .filter((tool) => !allowed || allowed.has(tool.name))
          .map((tool) => {
            const permission = manifest.permissions?.[tool.name];
            const readOnly = permission
              ? permission.effect === "read"
              : tool.annotations?.readOnlyHint === true;
            return {
              name: appToolName(id, tool.name),
              description: tool.description ?? tool.name,
              inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
              readOnly,
              action: actionFor(manifest, tool) ?? null,
            };
          })
      : [];
    const instructions = this.cachedInstructions(id);
    const aliases = manifest ? appAliases(manifest) : [];
    return {
      app,
      tools,
      ...(instructions ? { instructions } : {}),
      aliases,
    };
  }

  /** Every installed app's MCP tools as non-core PAC tools named pac_<app>_<tool>. */
  appTools(): PacTool[] {
    const tools: PacTool[] = [];
    for (const row of this.rows()) {
      const manifest = JSON.parse(row.manifest) as AppManifest;
      if (!manifest.mcp) continue;
      const allowed = manifest.mcp.tools ? new Set(manifest.mcp.tools) : undefined;
      const title = appDisplayTitle(row.id, row.title);
      const keywords = [
        title,
        ...appAliases(manifest),
        ...(manifest.description ? [manifest.description] : []),
      ];
      for (const tool of this.cachedTools(row.id)) {
        if (allowed && !allowed.has(tool.name)) continue;
        const permission = manifest.permissions?.[tool.name];
        const action = actionFor(manifest, tool);
        const readOnly = permission
          ? permission.effect === "read"
          : tool.annotations?.readOnlyHint === true;
        tools.push({
          name: appToolName(row.id, tool.name),
          description: `[${title}] ${tool.description ?? tool.name}`,
          inputSchema: tool.inputSchema ?? { type: "object" },
          readOnly,
          ...(action ? { action } : {}),
          approval: permission?.approval ?? (readOnly ? "never" : "by-policy"),
          core: false,
          source: "app",
          ...(row.source === "pac" && appKindOf(manifest) === "web" ? { firstPartyApp: true } : {}),
          provider: row.id,
          keywords,
          handler: (args, caller) => this.callAppTool(row.id, tool.name, args, caller),
        });
      }
    }
    return tools;
  }

  async callAppTool(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    caller: PacCaller,
  ): Promise<unknown> {
    const done = this.beginUse(id);
    try {
      return await this.invokeAppTool(id, tool, args, caller);
    } finally {
      done();
    }
  }

  private async invokeAppTool(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    caller: PacCaller,
  ): Promise<unknown> {
    if (caller.threadId) this.promoteAppForThread(caller.threadId, id);
    const app = await this.ensureRunning(id);
    if (app.state !== "running") {
      throw new PacHttpError(
        503,
        "app_unavailable",
        PacHttpError.text`${app.title} could not start: ${app.error ?? app.state}`,
      );
    }
    if (caller.kind !== "user" && app.manifest?.permissions?.[tool]?.action?.userOnly)
      throw new PacHttpError(403, "user_required", "请在应用中人工完成此操作。");
    const base = await this.target(id);
    if (!base)
      throw new PacHttpError(
        503,
        "app_unavailable",
        PacHttpError.text`${app.title} is not reachable.`,
      );
    const client = this.mcpClient(app, base, visitorForCaller(caller));
    try {
      if (id === "pac.sheets" && tool === "range.read" && args.localOnly === true) {
        const live = (await client.listTools()).find((entry) => entry.name === tool);
        const fields = live?.inputSchema?.properties;
        if (!isRecord(fields) || !isRecord(fields.localOnly) || fields.localOnly.type !== "boolean")
          throw new PacHttpError(
            409,
            "app_update_required",
            "请更新表格应用后再使用仅限本工作簿的读取。",
          );
      }
      // A custom image tag can retain the previous manifest. Check the running app, not the cache.
      if (caller.kind !== "user" && id === "pac.docs" && !DOCS_READ_OR_CREATE.has(tool)) {
        const live = (await client.listTools()).find((entry) => entry.name === tool);
        const action = live && app.manifest ? actionFor(app.manifest, live) : undefined;
        if (action?.version !== "agent-required" && action?.version !== "required") {
          throw new PacHttpError(
            409,
            "app_update_required",
            "此版本的文档无法核对并发修改。请先在应用中心升级，或用 doc.create 另存草稿。",
            { next: "draft", appId: id },
          );
        }
        const missing = action.versionFields?.filter(
          (field) => args[field] == null || args[field] === "",
        );
        if (missing?.length) {
          throw new PacHttpError(428, "version_required", "请先重读文档并核对修改。", {
            missing,
            next: "reread",
            fallback: "draft",
          });
        }
      }
      let input = args;
      if (id === "pac.docs" && tool === "asset.upload" && args.path != null) {
        if (typeof args.path !== "string" || !args.path.trim())
          throw new PacHttpError(400, "invalid_args", "path 要填图片文件的路径。");
        if (!this.options.resolveFile)
          throw new PacHttpError(503, "files_unavailable", "文件服务不可用，暂时读不到图片。");
        const { path, ...rest } = args;
        input = {
          ...rest,
          ...(await imageArgument(
            await this.options.resolveFile(path as string, caller),
            DOCS_IMAGE_BYTES,
          )),
        };
      }
      if (
        (id === "pac.paper" || id === "pac.art") &&
        app.source === "pac" &&
        tool === "place_image"
      ) {
        const { path, job, ...rest } = args;
        if (path != null && job != null)
          throw new PacHttpError(400, "invalid_args", "path 和 job 只填一个。");
        if (typeof job === "string" && job) {
          const images = this.options.images?.();
          if (!images) throw new PacHttpError(503, "unavailable", "生图服务不可用。");
          const { bytes, mimeType } = await images.file(job, caller);
          input = { ...rest, base64: bytes.toString("base64"), mimeType };
        } else if (typeof path === "string" && path.trim()) {
          if (!this.options.resolveFile)
            throw new PacHttpError(503, "files_unavailable", "文件服务不可用，暂时读不到图片。");
          const file = await this.options.resolveFile(path, caller);
          input = { ...rest, ...(await imageArgument(file, DESIGN_IMAGE_BYTES)) };
        }
      }
      const result = await client.callTool(tool, input);
      if (result?.isError) {
        const text = (result.content ?? [])
          .map((item) => item.text ?? "")
          .join("\n")
          .trim();
        const failure = result.structuredContent;
        if (isRecord(failure) && typeof failure.error === "string") {
          const status = WRITE_FAILURES.get(failure.error);
          if (status) {
            throw new PacHttpError(
              status,
              failure.error,
              typeof failure.message === "string" ? failure.message : text || `${tool} failed.`,
              isRecord(failure.details) ? failure.details : failure,
            );
          }
        }
        throw new PacHttpError(
          502,
          "app_tool_error",
          text || `${tool} failed.`,
          result.structuredContent,
        );
      }
      if (id === "pac.calendar" && app.source === "pac" && typeof args.id === "string") {
        const saved = result?.structuredContent;
        if (tool === "events.delete") this.options.onRemoved?.(id, args.id);
        if (
          tool === "events.update" &&
          isRecord(saved) &&
          saved.id === args.id &&
          typeof saved.version === "number"
        )
          this.options.onCalendarRevision?.(args.id, saved.version);
      }
      return result?.structuredContent ?? { content: result?.content ?? [] };
    } finally {
      await client.close();
    }
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
