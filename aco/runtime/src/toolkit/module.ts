// oxlint-disable effecttsgo/global-timers -- Probe timers, outside Effect.
/**
 * 08 MCP 工具管理: TOOLS / TOOLKIT routes, the always-on pac_tools_search /
 * pac_tools_describe / pac_call, third-party MCP servers (McpStore + ConnectorSecrets,
 * called directly), stdio processes and OAuth tokens.
 */
import {
  PAC_UI_DEFAULT_LOCALE,
  pacUiLocaleFromAcceptLanguage,
  TOOLKIT,
  TOOLS,
  type McpOAuthStart,
  type McpServerAdd,
  type McpServerDetail,
  type ToolPolicy,
} from "@t3tools/pac-contracts";
import { uiMessage } from "../locale/messages.ts";

import { ConnectorSecrets } from "./connectorSecrets.ts";
import { migrateLegacyConnectorsIfNeeded } from "./legacyConnectorMigration.ts";
import { McpStore } from "./mcpStore.ts";
import { json, type PacModule, type PacRuntimeContext, type PacTool } from "../module.ts";
import {
  capabilityUsable,
  harnessConnectors as harnessConnectorList,
} from "../harness-capabilities/catalog.ts";
import { computerTargetGuard } from "../computer-link/computerUse.ts";
import type { PacToolkitService } from "../runtime.ts";
import { isRecord, PacHttpError, readJson, requireString } from "../util.ts";
import { ToolkitRegistry, type ToolkitOptions } from "./registry.ts";
import { McpServerRegistry, type McpServerRegistryOptions } from "./servers.ts";
import { StdioBridges } from "./stdioBridge.ts";
import { readIngressConfig, type IngressService } from "../ingress/module.ts";
import { callbackPage, listToolsDirect, McpOAuth } from "./oauth.ts";
import { controlPlaneBroker, type OAuthBroker } from "./oauthBroker.ts";

export type { ToolkitRegistry } from "./registry.ts";

/** Healthy servers on the internet are probed this often; all others on every tick. */
const HEALTHY_REMOTE_PROBE_MS = 15 * 60_000;

export interface ToolkitModuleOptions extends Pick<ToolkitOptions, "autoApprove"> {
  fetch?: typeof fetch;
  /** Background health probe interval; 0 turns the timers off (tests). */
  intervalMs?: number;
  /** A server's tools are read again once they are this old; 0 leaves it to 同步. Default: a day. */
  autoSyncMs?: number;
  previewClient?: McpServerRegistryOptions["previewClient"];
  /** Seams for tests. */
  oauthCallback?: () => { url: string; serverId: string } | undefined;
  googleClient?: () => { id: string; secret?: string } | undefined;
  oauthBroker?: OAuthBroker;
}

export interface ToolkitService extends PacToolkitService {
  registry: ToolkitRegistry;
  servers: McpServerRegistry;
  releaseIdle: StdioBridges["releaseIdle"];
  store: McpStore;
  secrets: ConnectorSecrets;
  oauth: McpOAuth;
}

export function createToolkitModule(options: ToolkitModuleOptions = {}): PacModule {
  let service: ToolkitService | undefined;
  let timer: NodeJS.Timeout | undefined;
  let firstTick: NodeJS.Timeout | undefined;
  const toolkit = () => {
    if (!service) throw new PacHttpError(503, "unavailable", "The PAC toolkit is not running.");
    return service;
  };

  /**
   * Connectors a Harness was given directly whose name the query mentions. Their tools are not
   * PAC tools, so a search that finds nothing here still tells the Agent where they are.
   */
  const harnessConnectors = async (ctx: PacRuntimeContext, query: string) => {
    const words = query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2);
    if (words.length === 0) return [];
    return (await harnessConnectorList(ctx))
      .filter(
        (entry) =>
          entry.managedBy === "harness" &&
          capabilityUsable(entry) &&
          words.some((word) => entry.name.toLowerCase().includes(word)),
      )
      .slice(0, 5)
      .map((entry) => ({ name: entry.name, harnesses: entry.harnesses ?? [] }));
  };

  const tools = (ctx: PacRuntimeContext): PacTool[] => [
    {
      name: "pac_tools_search",
      description:
        "Find PAC tools by what you want to do (apps, devices, files, bots, third-party services). Returns names and one-line summaries; read a tool's full description and input schema with pac_tools_describe, then call it with pac_call. harnessConnectors, when present, names matching connectors installed directly in a Harness: use them as that Harness's own MCP tools, not through pac_call.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What you want to do, e.g. 'write a range in a spreadsheet'.",
          },
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
        required: ["query"],
        additionalProperties: false,
      },
      readOnly: true,
      approval: "never",
      core: true,
      handler: async (args, caller) => {
        const query = requireString(args, "query");
        const [hits, connectors] = await Promise.all([
          toolkit().registry.search(
            query,
            caller,
            typeof args.limit === "number" ? args.limit : 10,
          ),
          harnessConnectors(ctx, query),
        ]);
        return { tools: hits, ...(connectors.length > 0 ? { harnessConnectors: connectors } : {}) };
      },
    },
    {
      name: "pac_tools_describe",
      description:
        "Show a PAC tool's full input schema, whether it is read-only and whether it needs approval.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
        additionalProperties: false,
      },
      readOnly: true,
      approval: "never",
      core: true,
      handler: async (args, caller) =>
        toolkit().registry.describe(requireString(args, "name"), caller),
    },
    {
      name: "pac_call",
      description:
        "Call any PAC tool by name (see pac_tools_search / pac_tools_describe) with its arguments. Policy and approvals apply as for named tools.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Tool name, e.g. pac_sheets_range_read." },
          arguments: { type: "object", description: "Arguments matching the tool's input schema." },
        },
        required: ["name"],
        additionalProperties: false,
      },
      readOnly: false,
      approval: "never",
      core: true,
      handler: async (args, caller) => {
        const name = requireString(args, "name");
        if (name === "pac_call")
          throw new PacHttpError(400, "invalid_argument", "pac_call cannot call itself.");
        const inner = args.arguments === undefined ? {} : args.arguments;
        if (!isRecord(inner))
          throw new PacHttpError(400, "invalid_argument", "arguments must be an object.");
        return toolkit().registry.call(name, inner, caller);
      },
    },
  ];

  const pendingNames = (server: string) => {
    const svc = toolkit();
    return svc.servers
      .tools()
      .filter((tool) => tool.provider === server && svc.registry.pendingReason(tool) !== undefined)
      .map((tool) => tool.name);
  };

  const pendingOf = (server: string) => pendingNames(server).length;

  const registerConfirmed = async (input: McpServerAdd) => {
    const svc = toolkit();
    const added = await svc.servers.add(input);
    const detail: McpServerDetail = await svc.servers.detail(added.server, pendingOf);
    return detail;
  };

  return {
    name: "toolkit",
    async start(ctx: PacRuntimeContext) {
      const fetchImpl = options.fetch ?? fetch;
      let servers: McpServerRegistry | undefined;
      const bridges = new StdioBridges({
        resolve: (name) => servers!.bridgeSpec(name),
        log: ctx.log,
      });
      const moduleTools = async () => (ctx.allTools ? ctx.allTools() : []);
      type ServerStates = Pick<McpServerRegistry, "isDisabled" | "healthOf">;
      const providerState = (states: () => ServerStates | undefined) => ({
        providerDisabled: (tool: PacTool) =>
          tool.source === "mcp" && states()?.isDisabled(tool.provider ?? "") === true,
        healthOf: (tool: PacTool) =>
          tool.source === "mcp" ? (states()?.healthOf(tool.provider ?? "") ?? "unknown") : "ok",
      });
      const registry = new ToolkitRegistry({
        ...(ctx.t3?.threadPermissionMode
          ? { threadPermissionMode: ctx.t3.threadPermissionMode }
          : {}),
        ...(ctx.t3?.threadStartedByUser ? { threadStartedByUser: ctx.t3.threadStartedByUser } : {}),
        dataDir: ctx.dataDir,
        tools: async () => {
          const own = await moduleTools();
          await servers?.refresh().catch(() => undefined);
          return [...own, ...(servers?.tools() ?? [])];
        },
        ...(options.autoApprove === undefined ? {} : { autoApprove: options.autoApprove }),
        ...providerState(() => servers),
        providerSnapshot: () => {
          let states: ServerStates | undefined;
          return providerState(() => (states ??= servers?.stateSnapshot()));
        },
      });
      registry.registerInterceptor(computerTargetGuard(ctx));
      const secrets = new ConnectorSecrets({
        db: registry.db,
        dataDir: ctx.dataDir,
        onUndecryptable: (key) =>
          ctx.log.warn("A connector credential could not be decrypted (connectors.key changed?)", {
            key,
          }),
      });
      const store = new McpStore({ db: registry.db, secrets });
      const oauth = new McpOAuth({
        db: registry.db,
        credentials: secrets,
        log: ctx.log,
        fetch: fetchImpl,
        publicCallback:
          options.oauthCallback ??
          (() => ctx.getService<IngressService>("ingress")?.oauthCallback()),
        googleClient:
          options.googleClient ??
          (() => {
            const id = process.env.PAC_GOOGLE_OAUTH_CLIENT_ID?.trim();
            const secret = process.env.PAC_GOOGLE_OAUTH_CLIENT_SECRET?.trim();
            return id ? { id, ...(secret ? { secret } : {}) } : undefined;
          }),
        broker: options.oauthBroker ?? controlPlaneBroker(() => readIngressConfig(), fetchImpl),
        listTools: async (url, headers) => {
          if (options.previewClient) {
            const client = options.previewClient(url, headers);
            try {
              return ((await client.listTools()) as { name: string; description?: string }[]).map(
                (tool) => ({
                  name: tool.name,
                  readOnly: false,
                  ...(tool.description ? { description: tool.description } : {}),
                }),
              );
            } finally {
              await client.close();
            }
          }
          return listToolsDirect(url, headers, fetchImpl);
        },
      });
      servers = new McpServerRegistry({
        db: registry.db,
        store,
        credentials: secrets,
        fetch: fetchImpl,
        bridges,
        log: ctx.log,
        oauth: () => oauth,
        confirmDefinitions: (catalog, server) => registry.confirmDefinitions(catalog, server),
        ...(options.previewClient ? { previewClient: options.previewClient } : {}),
      });
      await migrateLegacyConnectorsIfNeeded({
        homeDir: ctx.homeDir,
        db: registry.db,
        store,
        credentials: secrets,
        fetchImpl,
        log: ctx.log,
      });
      registry.confirmDefinitions(servers.tools());
      service = {
        registry,
        servers,
        releaseIdle: (canRelease) => bridges.releaseIdle(canRelease),
        store,
        secrets,
        oauth,
        call: (name, args, caller) => registry.call(name, args, caller),
        isEnabled: (name, caller) => registry.isEnabled(name, caller),
        canCallWithoutApproval: async (name, caller) => {
          const tool = await registry.find(name);
          return tool !== undefined && registry.runsWithoutApproval(tool, caller);
        },
        canList: (tool, caller) => registry.usable(tool, caller),
        approvalFor: async (name, args, caller) => {
          const inner = name === "pac_call" && typeof args.name === "string";
          return registry.approvalFor(
            inner ? (args.name as string) : name,
            inner && isRecord(args.arguments) ? args.arguments : inner ? {} : args,
            caller,
          );
        },
      };
      const intervalMs = options.intervalMs ?? 60_000;
      const autoSyncMs = options.autoSyncMs ?? 24 * 60 * 60_000;
      if (intervalMs > 0) {
        const tick = () => {
          if (service?.servers !== servers) return; // stopped
          void servers!
            .probe(HEALTHY_REMOTE_PROBE_MS)
            .then(() => (autoSyncMs > 0 ? servers!.syncStale(autoSyncMs) : []))
            .catch(() => undefined);
        };
        firstTick = setTimeout(tick, 5_000);
        firstTick.unref();
        timer = setInterval(tick, intervalMs);
        timer.unref();
      }
    },
    async stop() {
      if (timer) clearInterval(timer);
      if (firstTick) clearTimeout(firstTick);
      timer = undefined;
      await service?.servers.close();
      service?.registry.close();
      service = undefined;
    },
    service: (): ToolkitService | undefined => service,
    tools,
    routes: () => [
      {
        method: "GET",
        path: TOOLS.list,
        handle: async () => json({ tools: await toolkit().registry.list() }),
      },
      {
        method: "PUT",
        path: "/pac/tools/:name/policy",
        handle: async (request, { params }) =>
          json(
            await toolkit().registry.setPolicy(params.name!, await readJson<ToolPolicy>(request)),
          ),
      },
      {
        method: "POST",
        path: "/pac/tools/:name/confirm",
        handle: async (_request, { params }) =>
          json(await toolkit().registry.confirm(params.name!)),
      },
      {
        method: "GET",
        path: TOOLS.calls,
        handle: async (_request, { url }) =>
          json({
            calls: toolkit().registry.calls({
              limit: Number(url.searchParams.get("limit")) || 200,
              ...(url.searchParams.get("deliveryId")
                ? { deliveryId: url.searchParams.get("deliveryId")! }
                : {}),
              ...(url.searchParams.get("tool") ? { tool: url.searchParams.get("tool")! } : {}),
              ...(url.searchParams.get("threadId")
                ? { threadId: url.searchParams.get("threadId")! }
                : {}),
              ...(url.searchParams.get("botId") ? { botId: url.searchParams.get("botId")! } : {}),
            }),
          }),
      },
      {
        method: "GET",
        path: TOOLKIT.popular,
        handle: async () => json(await toolkit().registry.popularPlugins()),
      },
      {
        method: "GET",
        path: TOOLKIT.usage,
        handle: async () => json({ usage: toolkit().registry.usage() }),
      },
      {
        method: "GET",
        path: "/pac/tools/:name/usage",
        handle: async (_request, { params }) =>
          json(
            toolkit().registry.usage(params.name!)[0] ?? {
              tool: params.name!,
              count: 0,
              failed: 0,
              threads: [],
            },
          ),
      },
      {
        method: "GET",
        path: TOOLKIT.servers,
        handle: async () => {
          const { registry, servers } = toolkit();
          const counts = new Map<string, { pending: number; enabled: number }>();
          for (const tool of servers.tools()) {
            if (!tool.provider) continue;
            const count = counts.get(tool.provider) ?? { pending: 0, enabled: 0 };
            const info = registry.info(tool);
            if (info.state === "pending") count.pending++;
            if (info.enabled) count.enabled++;
            counts.set(tool.provider, count);
          }
          const list = await servers.list((name) => counts.get(name)?.pending ?? 0);
          return json({
            servers: list.map((server) => ({
              ...server,
              enabledToolCount: counts.get(server.name)?.enabled ?? 0,
            })),
          });
        },
      },
      {
        method: "POST",
        path: TOOLKIT.validate,
        handle: async (request) =>
          json(await toolkit().servers.validate(await readJson<McpServerAdd>(request))),
      },
      {
        method: "POST",
        path: TOOLKIT.servers,
        // You confirmed this list in the 确认 step: record its definitions and the chosen scope.
        handle: async (request) =>
          json(await registerConfirmed(await readJson<McpServerAdd>(request)), 201),
      },
      // 连接器 by signing in (oauth.ts).
      {
        method: "GET",
        path: TOOLKIT.oauthConfig,
        handle: async () => json(toolkit().oauth.config()),
      },
      {
        method: "POST",
        path: TOOLKIT.oauthStart,
        handle: async (request) => {
          const svc = toolkit();
          const input = await readJson<McpOAuthStart>(request);
          if ((await svc.servers.list(pendingOf)).some((server) => server.name === input.name))
            throw new PacHttpError(
              409,
              "server_exists",
              PacHttpError.text`${input.name} is already added.`,
            );
          return json(await svc.oauth.start(input));
        },
      },
      {
        method: "GET",
        path: "/pac/tools/oauth/sessions/:id",
        handle: async (_request, { params }) => {
          const oauth = toolkit().oauth;
          return json(oauth.view(oauth.session(params.id!)));
        },
      },
      {
        method: "DELETE",
        path: "/pac/tools/oauth/sessions/:id",
        handle: async (_request, { params }) => {
          toolkit().oauth.cancel(params.id!);
          return json({ ok: true });
        },
      },
      {
        method: "POST",
        path: TOOLKIT.oauthComplete,
        handle: async (request) => {
          const body = await readJson<{ callbackUrl?: unknown }>(request);
          let url: URL;
          try {
            url = new URL(String(body.callbackUrl ?? ""));
          } catch {
            throw new PacHttpError(400, "invalid_argument", "callbackUrl must be a URL.");
          }
          const oauth = toolkit().oauth;
          try {
            return json(oauth.view(await oauth.complete(url.searchParams)));
          } catch (error) {
            throw new PacHttpError(404, "unknown_session", (error as Error).message);
          }
        },
      },
      {
        method: "POST",
        path: "/pac/tools/oauth/sessions/:id/register",
        handle: async (_request, { params }) => {
          const svc = toolkit();
          const session = svc.oauth.session(params.id!);
          if (session.status === "registered")
            return json(await svc.servers.detail(session.name, pendingOf));
          if (session.reauthorize) {
            await svc.oauth.persist(session);
            svc.servers.markSignedIn(session.name);
            return json(await svc.servers.detail(session.name, pendingOf));
          }
          await svc.oauth.persist(session);
          try {
            return json(
              await registerConfirmed({
                name: session.name,
                transport: "http",
                url: session.url,
              }),
              201,
            );
          } catch (error) {
            await svc.oauth.forget(session.name);
            session.status = "authorized";
            throw error;
          }
        },
      },
      {
        method: "POST",
        path: "/pac/tools/servers/:server/reauthorize",
        handle: async (_request, { params }) =>
          json(await toolkit().oauth.reauthorize(params.server!)),
      },
      // The browser lands here after signing in (relayed by the control plane over ingress).
      {
        method: "GET",
        path: "/pac/tools/oauth/callback",
        auth: false,
        handle: async (request, { url }) => {
          const locale =
            pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")) ??
            PAC_UI_DEFAULT_LOCALE;
          try {
            const session = await toolkit().oauth.complete(url.searchParams);
            return session.status === "authorized" || session.status === "registered"
              ? callbackPage(
                  locale,
                  true,
                  uiMessage(locale, "Authorized"),
                  uiMessage(
                    locale,
                    "{0} is authorized for PAC. Go back to PAC to finish connecting. You can close this page.",
                    session.name,
                  ),
                )
              : callbackPage(
                  locale,
                  false,
                  uiMessage(locale, "Authorization failed"),
                  session.error ?? uiMessage(locale, "Go back to PAC and try again."),
                );
          } catch (error) {
            return callbackPage(
              locale,
              false,
              uiMessage(locale, "Authorization failed"),
              (error as Error).message,
            );
          }
        },
      },
      {
        method: "GET",
        path: "/pac/tools/servers/:server",
        handle: async (_request, { params }) =>
          json(await toolkit().servers.detail(params.server!, pendingOf)),
      },
      {
        method: "POST",
        path: "/pac/tools/servers/:server/sync",
        handle: async (_request, { params }) => {
          const { tools: _definitions, ...result } = await toolkit().servers.sync(params.server!);
          return json({ ...result, pending: pendingNames(params.server!) });
        },
      },
      {
        method: "DELETE",
        path: "/pac/tools/servers/:server",
        handle: async (_request, { params }) => {
          const svc = toolkit();
          const removed = await svc.servers.remove(params.server!);
          svc.registry.forget(removed);
          return json({ ok: true, removedTools: removed });
        },
      },
    ],
  };
}

export const toolkitModule = createToolkitModule();
