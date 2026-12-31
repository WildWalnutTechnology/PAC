import { runtimeReleaseOfProcess } from "../maintenance/module.ts";
import { canSleepAutomatically, energyPolicy } from "../system/energy.ts";
import { recordSystemEvent } from "../system/events.ts";
/** 06 应用: APPS routes, the app gateway, pac_app_* tools and the apps' own MCP tools. */
import {
  APPS,
  canonicalDesktopAppId,
  isFinishedAgentWindow,
  pacUiLocaleFromAcceptLanguage,
  PAC_UI_DEFAULT_LOCALE,
  spaceComputerDesktopId,
  type AppInstallRequest,
  type AppProgressResponse,
  type CatalogResponse,
  type InstalledApp,
  PAC_DEV_BROWSER_APP,
} from "@t3tools/pac-contracts";
import { uiMessage } from "../locale/messages.ts";

import type { ComputerModuleService } from "../computer/module.ts";
import type { DesktopShellService } from "../desktop-shell/service.ts";
import type { FilesService } from "../files/service.ts";
import { readIngressConfig } from "../ingress/module.ts";
import type { AppImagesService } from "../llm/images.ts";
import type { ArtMediaService } from "../llm/art.ts";
import { createArtGateway } from "./artGateway.ts";
import {
  json,
  type PacCaller,
  type PacReleaseCounts,
  type PacModule,
  type PacRuntimeContext,
  type PacTool,
} from "../module.ts";
import { optionalString, PacHttpError, readJson, requireString } from "../util.ts";
import { locatePacAssetDir } from "../assets.ts";
import { appPublicationTools } from "./appPublication.ts";
import { AppDomains, appDomainTools, type AppDomainOptions } from "./appDomains.ts";
import { devBrowserIsForUser, installedAppsRevision } from "./builtin.ts";
import { DEFAULT_APP_CATALOG_URL } from "./catalog.ts";
import type { Exec } from "./docker.ts";
import { AppGateway, NATIVE_APP_REQUIRED, requiresNativeApp } from "./gateway.ts";
import { AppsService, OWNER_VISITOR, visitorForCaller } from "./manager.ts";
import { appToolName } from "./manifest.ts";
import { PublicAddressLookup } from "./publicAddress.ts";

export type { AppsService } from "./manager.ts";
export type { AppGateway } from "./gateway.ts";

export interface AppsModuleOptions {
  appDomains?: AppDomainOptions;
  exec?: Exec;
  catalogDir?: string;
  network?: string;
  resolveTarget?: (app: InstalledApp) => Promise<string | null>;
  healthTimeoutMs?: number;
  healthIntervalMs?: number;
  idleStop?: boolean;
  fetch?: typeof fetch;
  /** Reconcile container states with docker at start (default true). */
  reconcile?: boolean;
  factoryAppsFile?: string;
}

export interface AppsModuleService {
  apps: AppsService;
  gateway: AppGateway;
  releaseIdle?(canRelease: () => Promise<boolean>): Promise<PacReleaseCounts>;
  listInstalled(): Promise<InstalledApp[]>;
  activateApp(id: string, threadId?: string): ReturnType<AppsService["activateApp"]>;
  promoteAppForThread(threadId: string, appId: string): void;
  eagerToolsForThread(threadId: string): string[];
  cachedInstructions(id: string): string | undefined;
}

export function createAppsModule(options: AppsModuleOptions = {}): PacModule {
  let apps: AppsService | undefined;
  let gateway: AppGateway | undefined;
  let art: ReturnType<typeof createArtGateway> | undefined;
  let domains: AppDomains | undefined;
  let runtime: PacRuntimeContext | undefined;
  const service = () => {
    if (!apps || !gateway)
      throw new PacHttpError(503, "unavailable", "The app manager is not running.");
    return { apps, gateway };
  };
  const desktop = () => runtime?.getService<DesktopShellService>("desktop-shell");
  const hasWindow = (id: string) => {
    const shell = desktop();
    if (!shell) return true;
    return shell
      .windows()
      .some(
        (win) =>
          win.appId === id &&
          !(
            win.openedBy === "agent" &&
            win.spaceId &&
            isFinishedAgentWindow(win, shell.space(win.spaceId))
          ),
      );
  };
  const changeAppState = (id: string, action: "start" | "stop" | "restart") => {
    const { apps, gateway } = service();
    if (action === "stop") return gateway.stopApp(id);
    return action === "start" ? apps.start(id) : apps.restart(id);
  };

  const openForAgent = async (
    appId: string,
    requestedTarget: string | undefined,
    caller: PacCaller,
    requestedSpaceId?: string,
    taskId?: string,
  ) => {
    const { apps } = service();
    const app = apps.get(appId);
    if (!app)
      throw new PacHttpError(
        404,
        "not_found",
        `App ${appId} is not installed. pac_app_list shows what is.`,
      );
    if (caller.kind !== "user" && appId === PAC_DEV_BROWSER_APP) throw devBrowserIsForUser();
    if ((caller.kind === "bot" || caller.botId) && appId === "pac.browser") {
      throw new PacHttpError(
        400,
        "invalid_argument",
        'Use pac_computer_launch with program "chrome" to open the browser on your assigned desktop.',
      );
    }
    const shell = desktop();
    const needsComputer = caller.kind !== "user" && app.kind === "computer";
    const computers = needsComputer
      ? runtime?.getService<ComputerModuleService>("computer")
      : undefined;
    if (needsComputer && !computers)
      throw new PacHttpError(503, "computer_unavailable", "Agent 电脑暂不可用。");
    const space =
      caller.kind !== "user"
        ? shell?.claimSpace?.({
            caller,
            appId,
            ...(requestedSpaceId ? { spaceId: requestedSpaceId } : {}),
            ...(taskId ? { taskId } : {}),
            ...(requestedTarget ? { target: requestedTarget } : {}),
            actionLabel: `正在打开 ${app.title}`,
          })
        : undefined;
    const spaceId = space?.spaceId ?? requestedSpaceId;
    let target = requestedTarget;
    if (computers) {
      target =
        spaceId && !caller.botId && caller.kind === "thread"
          ? spaceComputerDesktopId(spaceId)
          : computers.computerForCaller(caller).desktopId;
    }
    if (caller.threadId && app.kind === "docker") {
      apps.promoteAppForThread(caller.threadId, appId);
    }
    if (app.kind === "docker") {
      void apps
        .ensureRunning(appId)
        .then(() => {
          if (app.manifest?.mcp && apps.cachedTools(appId).length === 0) {
            return apps.refreshTools(appId);
          }
          return undefined;
        })
        .catch(() => undefined);
    }
    const window = shell
      ? await shell.openWindow({
          appId,
          ...(target ? { target } : {}),
          ...(spaceId ? { spaceId } : {}),
          openedBy: caller.kind === "user" ? "user" : "agent",
          ...(caller.botId ? { botId: caller.botId } : {}),
          ...(caller.threadId ? { threadId: caller.threadId } : {}),
        })
      : undefined;
    const instructions = apps.cachedInstructions(appId);
    const appTools = app.manifest?.mcp
      ? apps.cachedTools(appId).map((tool) => tool.name)
      : undefined;
    return {
      appId,
      state: apps.get(appId)?.state ?? app.state,
      link: `pac-app:${appId}${target === undefined ? "" : `?target=${encodeURIComponent(target)}`}`,
      ...(spaceId ? { spaceId } : {}),
      ...(window ? { window } : { note: "No desktop service; the App was not notified." }),
      ...(instructions ? { instructions } : {}),
      ...(appTools && appTools.length > 0 ? { mcpTools: appTools } : {}),
    };
  };

  const appIdSchema = {
    type: "string",
    description: "App id, e.g. pac.sheets (see pac_app_list).",
  };
  const tools = (): PacTool[] => [
    ...appDomainTools(() => domains),
    ...appPublicationTools(() => service().apps, options.appDomains),
    {
      name: "pac_app_list",
      description:
        "List the apps on the user's PAC desktop (installed, with state) and the apps that can be installed.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      approval: "never",
      core: true,
      handler: async () => {
        const { apps } = service();
        // The local registry is authoritative even on a cold start without App Center.
        let catalogUnavailable = false;
        try {
          await apps.refreshCatalog();
        } catch (error) {
          if (!(error instanceof PacHttpError && error.code === "catalog_unavailable")) throw error;
          catalogUnavailable = true;
        }
        const installed = await apps.listInstalled();
        return {
          installed: installed.map(({ manifest, ...app }) => ({
            ...app,
            ...(manifest?.data?.mounts?.length
              ? { mounts: manifest.data.mounts.map((entry) => entry.split(":", 1)[0]!) }
              : {}),
          })),
          available: catalogUnavailable ? [] : apps.catalog().filter((entry) => !entry.installed),
          ...(catalogUnavailable ? { catalogUnavailable } : {}),
        };
      },
    },
    {
      name: "pac_app_open",
      description:
        "Open an app window on the user's PAC desktop, optionally at an object inside the app (e.g. a document path). Starts the app if needed. Agent opens use a background task desktop. Supply taskId for parallel tasks or spaceId to resume. The result's `link` is a `pac-app:` URL; put it in your reply as a Markdown link with a readable label (e.g. `[打开《标题》](pac-app:pac.docs?target=abc123)`) so the user can open the app at that object in the side panel.",
      inputSchema: {
        type: "object",
        properties: {
          appId: appIdSchema,
          target: { type: "string", description: "Object to open inside the app." },
          spaceId: { type: "string", description: "Optional Space id to open the window in." },
          taskId: {
            type: "string",
            description: "Stable key for this task within the conversation.",
          },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      readOnly: true,
      approval: "never",
      core: true,
      handler: async (args, caller) =>
        openForAgent(
          canonicalDesktopAppId(requireString(args, "appId")),
          optionalString(args, "target"),
          caller,
          optionalString(args, "spaceId"),
          optionalString(args, "taskId"),
        ),
    },
    ...(["start", "stop", "restart"] as const).map((action): PacTool => ({
      name: `pac_app_${action}`,
      description: `${action[0]!.toUpperCase()}${action.slice(1)} an installed app's container.`,
      inputSchema: {
        type: "object",
        properties: { appId: appIdSchema },
        required: ["appId"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "by-policy",
      handler: async (args) => {
        const app = await changeAppState(requireString(args, "appId"), action);
        const { manifest: _manifest, ...rest } = app;
        return rest;
      },
    })),
    {
      name: "pac_app_install",
      description:
        'Install a PAC app from: (1) catalog `{ id }`, (2) local folder `{ dir: "~/pac-apps/<slug>", replace?: true }` containing `pac-app.json` (supports fast `runtime.runner: "node"` with bundled `@t3tools/pac-app-sdk` + `/mcp`, or a Dockerfile), or (3) custom Docker/Compose `{ custom: { name, image|compose, port, mcp?: { endpoint: "/mcp" }, ... } }`. Needs the user\'s approval unless this session has full access. Check any `mounts` first and tell the user before installing.',
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Catalog app id." },
          dir: {
            type: "string",
            description:
              "Local app directory inside the user's home folder containing pac-app.json (e.g. ~/pac-apps/my-app).",
          },
          replace: {
            type: "boolean",
            description:
              "When installing from `dir`, update an existing custom app in place while keeping its /data volume.",
          },
          custom: {
            type: "object",
            description:
              "A Docker web service: an image and its web port, or a compose file (YAML text) and the service that serves the page. Optionally declare mcp: { endpoint: '/mcp' }, description, aliases, icon, health, singleWindow, and volumes.",
            properties: {
              name: { type: "string" },
              image: { type: "string" },
              compose: { type: "string" },
              service: { type: "string" },
              port: { type: "integer" },
              env: { type: "object", additionalProperties: { type: "string" } },
              memoryMb: { type: "integer", minimum: 64 },
              network: { type: "string", enum: ["none", "egress"] },
              description: { type: "string" },
              icon: { type: "string" },
              aliases: { type: "array", items: { type: "string" } },
              health: { type: "string" },
              singleWindow: { type: "boolean" },
              volumes: { type: "array", items: { type: "string" } },
              mcp: {
                type: "object",
                properties: {
                  endpoint: { type: "string" },
                  tools: { type: "array", items: { type: "string" } },
                },
                required: ["endpoint"],
                additionalProperties: false,
              },
            },
            required: ["name", "port"],
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      readOnly: false,
      approval: "always",
      keywords: ["app", "install", "create", "custom", "mcp", "安装应用", "创建应用", "自建应用"],
      handler: async (args) => {
        if ("legacyData" in args) {
          throw new PacHttpError(403, "user_required", "Review older app data in App Center.");
        }
        const app = await service().apps.install(args as unknown as AppInstallRequest, {
          wait: true,
        });
        const { manifest, ...rest } = app;
        const tools = service()
          .apps.cachedTools(app.id)
          .map((tool) => appToolName(app.id, tool.name));
        return {
          ...rest,
          ...(tools.length > 0 ? { tools } : {}),
          ...(manifest?.data?.mounts?.length
            ? { mounts: manifest.data.mounts.map((entry) => entry.split(":", 1)[0]!) }
            : {}),
        };
      },
    },
    {
      name: "pac_app_upgrade",
      description:
        "Upgrade an installed app to the catalog's version, or to a given version (image tag). Data volumes are kept and snapshotted first; if the new version does not start, the app is rolled back. Needs the user's approval unless this session has full access. If the new version adds `mounts` (home folders such as \"~/文档\"), the app gains read/write access to them. Tell the user before upgrading.",
      inputSchema: {
        type: "object",
        properties: {
          appId: appIdSchema,
          version: {
            type: "string",
            description: "For custom apps, pass only the new tag, e.g. v2 for localhost/my-app:v2.",
          },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "always",
      handler: async (args) => {
        const version = optionalString(args, "version");
        const { manifest, ...rest } = await service().apps.upgrade(
          requireString(args, "appId"),
          version ? { version } : {},
        );
        return {
          ...rest,
          ...(manifest?.data?.mounts?.length
            ? { mounts: manifest.data.mounts.map((entry) => entry.split(":", 1)[0]!) }
            : {}),
        };
      },
    },
    {
      name: "pac_app_uninstall",
      description:
        "Uninstall an app. Its data volume is kept unless deleteData is true. Needs the user's approval unless this session has full access.",
      inputSchema: {
        type: "object",
        properties: { appId: appIdSchema, deleteData: { type: "boolean" } },
        required: ["appId"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "always",
      handler: async (args) =>
        service().apps.uninstall(requireString(args, "appId"), {
          deleteData: args.deleteData === true,
        }),
    },
    {
      name: "pac_app_logs",
      description: "Recent log lines of an app's container, for troubleshooting.",
      inputSchema: {
        type: "object",
        properties: { appId: appIdSchema, tail: { type: "integer", minimum: 1, maximum: 5000 } },
        required: ["appId"],
        additionalProperties: false,
      },
      readOnly: true,
      approval: "never",
      handler: async (args) => ({
        lines: await service().apps.logs(
          requireString(args, "appId"),
          typeof args.tail === "number" ? args.tail : 200,
        ),
      }),
    },
    {
      name: "pac_app_status",
      description:
        "Health and container state of an app, with recent restarts, memory-limit kills and upgrades.",
      inputSchema: {
        type: "object",
        properties: { appId: appIdSchema },
        required: ["appId"],
        additionalProperties: false,
      },
      readOnly: true,
      approval: "never",
      handler: async (args) => {
        const { manifest: _manifest, ...rest } = await service().apps.status(
          requireString(args, "appId"),
        );
        return rest;
      },
    },
  ];

  const action = (name: "start" | "stop" | "stop-if-unused" | "restart" | "uninstall") => ({
    method: "POST" as const,
    path: `/pac/apps/:id/${name}`,
    handle: async (request: Request, { params }: { params: Record<string, string> }) => {
      const id = params.id!;
      if (name === "uninstall") {
        const body = await readJson<{ deleteData?: unknown }>(request);
        return json(await service().apps.uninstall(id, { deleteData: body.deleteData === true }));
      }
      if (name === "stop-if-unused") {
        return json((await service().gateway.stopIfUnused(id)) ?? { inUse: true });
      }
      return json(await changeAppState(id, name));
    },
  });

  return {
    name: "apps",
    async start(ctx) {
      runtime = ctx;
      const network = options.network ?? (process.env.PAC_APPS_NETWORK?.trim() || undefined);
      const localCatalog = options.catalogDir ?? locatePacAssetDir("pac-apps");
      const catalogUrl = options.catalogDir || process.env.PAC_COMMUNITY === "1"
        ? undefined
        : process.env.PAC_APPS_CATALOG_URL || (!localCatalog ? DEFAULT_APP_CATALOG_URL : undefined);
      apps = new AppsService({
        onRestart: (oom) => recordSystemEvent(ctx, oom ? "appOutOfMemory" : "appRestarted"),
        acoVersion: () => runtimeReleaseOfProcess(process.execPath, process.env),
        dataDir: ctx.dataDir,
        homeDir: ctx.homeDir,
        log: ctx.log,
        ...(options.exec ? { exec: options.exec } : {}),
        ...(localCatalog ? { catalogDir: localCatalog } : {}),
        ...(catalogUrl ? { catalogUrl } : {}),
        ...(network ? { network } : {}),
        ...(options.resolveTarget ? { resolveTarget: options.resolveTarget } : {}),
        ...(options.healthTimeoutMs ? { healthTimeoutMs: options.healthTimeoutMs } : {}),
        ...(options.healthIntervalMs ? { healthIntervalMs: options.healthIntervalMs } : {}),
        ...(options.idleStop !== undefined ? { idleStop: options.idleStop } : {}),
        hasWindow,
        energy: {
          idleMs: () => energyPolicy(ctx)?.idleMs ?? Infinity,
          canRelease: () => canSleepAutomatically(ctx),
        },
        factoryAppsFile: options.factoryAppsFile ??
          (process.env.PAC_COMMUNITY === "1" ? "/dev/null" : "/opt/pac/default-apps.txt"),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        resolveFile: async (path, caller) => {
          const files = ctx.getService<FilesService>("files");
          if (!files)
            throw new PacHttpError(503, "files_unavailable", "文件服务不可用，暂时读不到图片。");
          return (await files.resolveForCaller(path, caller, "read")).abs;
        },
        images: () => ctx.getService<AppImagesService>("llm"),
        onRemoved: (id, resource) => {
          if (resource === undefined) domains?.removed(id);
        },
        onChange: () =>
          void desktop()
            ?.refresh()
            .catch(() => undefined),
      });
      const publicConfig =
        options.appDomains?.config === undefined
          ? readIngressConfig()
          : (options.appDomains.config ?? undefined);
      const publicAddress = publicConfig
        ? new PublicAddressLookup(
            publicConfig,
            options.appDomains?.fetch ? { fetch: options.appDomains.fetch } : {},
          )
        : undefined;
      art = createArtGateway({
        dataDir: ctx.dataDir,
        agent: ctx.t3?.artAgent,
        media: () => ctx.getService<{ art: ArtMediaService }>("llm")?.art,
      });
      gateway = new AppGateway(apps, {
        art,
        ...(publicAddress ? { publicAddress: () => publicAddress.current() } : {}),
        ...(ctx.environmentId ? { environmentId: ctx.environmentId } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        images: () => ctx.getService<AppImagesService>("llm"),
      });
      domains = new AppDomains(apps, ctx.log, options.appDomains);
      await domains.start();
      apps.startIdleStop();
      const started = apps;
      const reconciled = options.reconcile === false ? Promise.resolve() : started.reconcile();
      void reconciled
        .catch((error: unknown) =>
          ctx.log.warn("PAC app reconcile failed", { error: String(error) }),
        )
        .then(() => (apps === started ? started.registerFactoryApps() : undefined))
        .catch((error: unknown) =>
          ctx.log.warn("PAC factory apps failed", { error: String(error) }),
        )
        .then(() => {
          if (apps === started) started.startAutoUpdates();
        });
    },
    async stop() {
      const drained = apps?.drainUpdates();
      await domains?.close();
      domains = undefined;
      await drained;
      apps?.close();
      apps = undefined;
      art?.close();
      art = undefined;
      gateway = undefined;
    },
    service: (): AppsModuleService | undefined =>
      apps && gateway
        ? {
            apps,
            gateway,
            releaseIdle: (canRelease) => apps!.releaseIdle(canRelease, hasWindow),
            listInstalled: () => apps!.listInstalled(),
            activateApp: (id, threadId) => apps!.activateApp(id, threadId),
            promoteAppForThread: (threadId, appId) => apps!.promoteAppForThread(threadId, appId),
            eagerToolsForThread: (threadId) => apps!.eagerToolsForThread(threadId),
            cachedInstructions: (id) => apps!.cachedInstructions(id),
          }
        : undefined,
    tools,
    dynamicTools: async () => (apps ? apps.appTools() : []),
    hostRoutes: () => (gateway ? [gateway.hostRoute()] : []),
    routes: () => [
      {
        method: "POST",
        auth: "session",
        path: APPS.workspace,
        handle: async (request) => {
          const body = await readJson<{ name?: unknown; legacyProjectId?: unknown }>(request);
          const name = typeof body?.name === "string" ? body.name.trim() : "";
          const legacyProjectId = body?.legacyProjectId;
          if (!name || name.length > 200 || /[\x00-\x1f]/.test(name))
            throw new PacHttpError(400, "invalid_argument", "Invalid workspace name.");
          if (
            legacyProjectId !== undefined &&
            (typeof legacyProjectId !== "string" ||
              !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(legacyProjectId))
          )
            throw new PacHttpError(400, "invalid_argument", "Invalid project ID.");
          if (!runtime) throw new PacHttpError(503, "unavailable", "ACO is starting.");
          return json(
            await service().apps.ensureWorkspace(runtime, {
              name,
              ...(legacyProjectId ? { legacyProjectId } : {}),
            }),
          );
        },
      },
      {
        method: "GET",
        path: APPS.list,
        handle: async (_request, { url }) => {
          const apps = await service().apps.listInstalled();
          return json(
            url.searchParams.get("revision") === "1"
              ? { apps, revision: installedAppsRevision(apps) }
              : { apps },
          );
        },
      },
      {
        method: "GET",
        path: APPS.catalog,
        handle: async () => {
          const { apps } = service();
          const stale = await apps.refreshCatalog(true);
          return json({
            stale,
            ...apps.catalogResponse(),
            autoUpdate: apps.autoUpdateEnabled(),
          } satisfies CatalogResponse);
        },
      },
      {
        method: "GET",
        path: APPS.progress,
        handle: async () =>
          json({ progress: service().apps.upgradeProgress() } satisfies AppProgressResponse),
      },
      {
        method: "POST",
        path: APPS.updatePolicy,
        handle: async (request) => {
          const body = await readJson<{ autoUpdate?: unknown }>(request);
          if (typeof body?.autoUpdate !== "boolean")
            throw new PacHttpError(400, "invalid_argument", "autoUpdate must be boolean.");
          return json(service().apps.setAutoUpdate(body.autoUpdate));
        },
      },
      {
        method: "POST",
        path: APPS.install,
        handle: async (request, { url }) => {
          const wait = url.searchParams.get("wait") === "1";
          const app = await service().apps.install(await readJson<AppInstallRequest>(request), {
            wait,
            locale: pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")),
          });
          return json(app, wait ? 200 : 202);
        },
      },
      action("start"),
      action("stop"),
      action("stop-if-unused"),
      action("restart"),
      action("uninstall"),
      {
        method: "POST",
        path: "/pac/apps/:id/open",
        handle: async (request, { params, url }) => {
          const { apps, gateway } = service();
          const app = apps.get(params.id!);
          if (!app)
            throw new PacHttpError(
              404,
              "not_found",
              PacHttpError.text`App ${params.id} is not installed.`,
            );
          const link = app.kind === "link" ? app.manifest?.link?.url : undefined;
          if (link) {
            // Opens in the user's browser: the service runs elsewhere and usually refuses frames.
            return json({
              appId: app.id,
              state: app.state,
              url: link,
              pathUrl: link,
              external: true,
            });
          }
          if (app.kind !== "docker") {
            throw new PacHttpError(
              400,
              "not_a_docker_app",
              PacHttpError.text`${app.title} opens with the App's own UI, not the gateway.`,
            );
          }
          // The desktop also calls this route speculatively on hover.
          if (requiresNativeApp(request, url, app)) {
            throw new PacHttpError(
              403,
              "native_app_required",
              uiMessage(
                pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")) ??
                  PAC_UI_DEFAULT_LOCALE,
                NATIVE_APP_REQUIRED,
              ),
            );
          }
          const body = await readJson<{ target?: unknown; warmup?: unknown }>(request);
          // Hover and ticket refresh can arrive from a different device after a manual stop.
          if (body.warmup === true && apps.get(app.id)?.state !== "running") {
            throw new PacHttpError(409, "app_not_running", "Open the app to start it.");
          }
          const urls = gateway.openUrls(
            app,
            url,
            OWNER_VISITOR,
            typeof body.target === "string" ? body.target : undefined,
            pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")),
          );
          if (body.warmup !== true) void apps.ensureRunning(app.id).catch(() => undefined);
          return json({ appId: app.id, state: apps.get(app.id)?.state ?? app.state, ...urls });
        },
      },
      {
        method: "POST",
        path: "/pac/apps/:id/upgrade",
        handle: async (request, { params }) => {
          const body = await readJson<{ version?: unknown; approval?: unknown }>(request);
          return json(
            await service().apps.upgrade(params.id!, {
              ...(typeof body.version === "string" ? { version: body.version } : {}),
              ...(typeof body.approval === "string" ? { approval: body.approval } : {}),
            }),
          );
        },
      },
      {
        method: "GET",
        path: "/pac/apps/:id/events",
        handle: async (_request, { params }) => {
          const { apps } = service();
          apps.require(params.id!);
          return json({ events: apps.events(params.id!) });
        },
      },
      {
        method: "GET",
        path: "/pac/apps/:id/logs",
        handle: async (_request, { params, url }) =>
          json({
            lines: await service().apps.logs(
              params.id!,
              Number(url.searchParams.get("tail")) || 200,
            ),
          }),
      },
      {
        method: "GET",
        path: "/pac/apps/:id/status",
        handle: async (_request, { params, url }) =>
          json(
            await service().apps.status(params.id!, url.searchParams.get("verifyStopped") === "1"),
          ),
      },
      {
        method: "GET",
        path: "/pac/apps/:id/tools",
        handle: async (_request, { params, url }) => {
          const { apps } = service();
          const tools =
            url.searchParams.get("refresh") === "1"
              ? await apps.refreshTools(params.id!)
              : apps.cachedTools(params.id!);
          return json({ tools });
        },
      },
      ...(gateway ? [gateway.pathRoute()] : []),
    ],
  };
}

export const appsModule = createAppsModule();
export { visitorForCaller };
