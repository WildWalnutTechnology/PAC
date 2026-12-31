// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/abort-controller-in-effect, effecttsgo/process-env-in-effect, effecttsgo/global-json-in-effect -- The adapter bridges plain TypeScript PAC modules, web requests and environment switches into the host server.
/**
 * This adapter and t3ThreadEvents.ts access server internals. The adapter runs the
 * modules with the server (`layer`), mounts /pac/* and host routes (`layerRoutes`) and hands the
 * core tools to McpHttpServer (`pacMcpRegistrations`). README.md has auth, scopes and env vars.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type AuthSessionId,
  CommandId,
  ProjectId,
  type OrchestrationV2ThreadProjection,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { CLOUD_SIMULATOR, COMPUTER, SPACE, externalDesktopOwner } from "@t3tools/pac-contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Socket from "effect/socket/Socket";
import { mobileAccessRoutes } from "./mobileAccessRoutes.ts";
import { McpSchema } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import { upstreamWebSocketConstructor } from "../device/DeviceHubProxy.ts";
import { handleStaticAndDevRequest } from "../http.ts";
import * as McpClientInput from "../mcp/McpClientInput.ts";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { requestUrl } from "../requestUrl.ts";
import { activity, counts, discard, retry } from "@t3tools/pac-aco-runtime/memory/digestQueue.ts";
import {
  botCapabilitiesForRequest,
  capabilityDiscoveryTools,
} from "@t3tools/pac-aco-runtime/bots/capabilities.ts";
import { pacMentionForAgent } from "@t3tools/pac-contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { registerRecordlessContextFormatter } from "@t3tools/shared/composerContextReferences";
import packageJson from "../../package.json" with { type: "json" };
import { setPacThreadCapabilityGranted } from "@t3tools/pac-aco-runtime/capability.ts";
import {
  botDesktopTools,
  directDesktopDefinition,
  validGuiLaunch,
} from "@t3tools/pac-aco-runtime/computer/mcpTools.ts";
import { providePacCloudLinks } from "./cloudLinks.ts";
import { screenShareRoutes } from "./computer-link/screenShareRoutes.ts";
import { bindConnectionEvents, withMediaSession } from "./mobileDisconnect.ts";
import { recordSystemEvent } from "@t3tools/pac-aco-runtime/system/events.ts";
import { threadScreenTargets } from "./computer-link/screenTargets.ts";
import { makeActivityOwners } from "./activityOwners.ts";
import { attachPreviewCleanup } from "./previewCleanup.ts";
import { attachTaskPreview } from "./taskPreview.ts";
import { attachSpeechCleanup } from "./speechCleanup.ts";
import { isLocalCliScope, LOCAL_CLI_LABEL } from "./localCli.ts";
import { ensurePacliInstance } from "./pacliInstance.ts";
import { makeLoginEnvironment } from "./harness/loginEnvironment.ts";
import { screenToolExposure } from "@t3tools/pac-aco-runtime/computer-link/computerUse.ts";
import type { AppsModuleService } from "@t3tools/pac-aco-runtime/apps/module.ts";
import type { ComputerLinkService } from "@t3tools/pac-aco-runtime/computer-link/service.ts";
import type { DesktopShellService } from "@t3tools/pac-aco-runtime/desktop-shell/service.ts";
import {
  PAC_MCP_CONTENT,
  PAC_WS_PROXY_HEADER,
  pacError,
  pacMcpText,
  pacWebSocketProxyHooks,
  type PacBotLookup,
  type PacCaller,
  type PacLogger,
  type PacPendingRequest,
  type PacProject,
  type PacT3Access,
  type PacTool,
  type PacWebSocketProxyHooks,
} from "@t3tools/pac-aco-runtime/module.ts";
import { pacModules } from "@t3tools/pac-aco-runtime/modules.ts";
import { errorText, localizeFailure } from "@t3tools/pac-aco-runtime/locale/routeErrors.ts";
import { PacRuntime } from "@t3tools/pac-aco-runtime/runtime.ts";
import {
  makeProjectHasThread,
  makeProjectThreadFacts,
  workRequests,
} from "./projectThreadFacts.ts";
import { makeArtAgent } from "./artAgent.ts";
import { makeBotSessionBridge, startedByUser } from "./botSessionBridge.ts";
import { makeWorkSummarizer } from "./workSummary.ts";
import { createThreadEventHub, followT3ThreadEvents } from "./t3ThreadEvents.ts";
import { errorResponse } from "@t3tools/pac-aco-runtime/util.ts";

export { PacRuntime } from "@t3tools/pac-aco-runtime/runtime.ts";
export {
  botCapabilitiesForRequest,
  botToolSelected,
  capabilityDiscoveryTools,
} from "@t3tools/pac-aco-runtime/bots/capabilities.ts";
export { botDesktopTools } from "@t3tools/pac-aco-runtime/computer/mcpTools.ts";

/** `PAC_MODULES=0` turns the PAC runtime off (upstream behaviour). */
const pacEnabled = (): boolean => process.env.PAC_MODULES !== "0";

if (pacEnabled()) {
  registerRecordlessContextFormatter(pacMentionForAgent);
}

export class PacRuntimeService extends Context.Service<
  PacRuntimeService,
  { readonly runtime: PacRuntime | undefined }
>()("t3/pac/PacRuntimeService") {}

let activePacRuntime: PacRuntime | undefined;
const pacDesktopClientSessions = new Set<string>();
let pacDesktopSessionsFile: string | undefined;

const loadPacDesktopSessions = (dataDir: string) => {
  pacDesktopSessionsFile = NodePath.join(dataDir, "pac-desktop-sessions.json");
  pacDesktopClientSessions.clear();
  try {
    const raw = JSON.parse(NodeFS.readFileSync(pacDesktopSessionsFile, "utf8")) as unknown;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string" && item.length > 0) pacDesktopClientSessions.add(item);
      }
    }
  } catch {
    // first start
  }
};

const recordPacDesktopSession = (sessionId: string) => {
  pacDesktopClientSessions.add(sessionId);
  if (!pacDesktopSessionsFile) return;
  try {
    NodeFS.mkdirSync(NodePath.dirname(pacDesktopSessionsFile), { recursive: true });
    NodeFS.writeFileSync(
      pacDesktopSessionsFile,
      JSON.stringify([...pacDesktopClientSessions].slice(-200)),
      "utf8",
    );
  } catch {
    // ignore disk errors
  }
};

export const isPacDesktopClientSession = (sessionId: string): boolean =>
  pacDesktopClientSessions.has(sessionId);

const makeLogger = (context: Context.Context<never>): PacLogger => {
  const run = (effect: Effect.Effect<void>) => void Effect.runForkWith(context)(effect);
  const annotate = (data?: Record<string, unknown>) => (effect: Effect.Effect<void>) =>
    data ? Effect.annotateLogs(effect, data) : effect;
  return {
    info: (message, data) => run(annotate(data)(Effect.logInfo(`[pac] ${message}`))),
    warn: (message, data) => run(annotate(data)(Effect.logWarning(`[pac] ${message}`))),
    error: (message, data) => run(annotate(data)(Effect.logError(`[pac] ${message}`))),
  };
};

/** Pending approvals and questions of a thread, with the prompt text from their timeline items. */
export const pendingRequestsOf = (
  projection: Pick<OrchestrationV2ThreadProjection, "runtimeRequests" | "turnItems">,
): PacPendingRequest[] =>
  projection.runtimeRequests
    .filter((request) => request.status === "pending")
    .map((request): PacPendingRequest => {
      const item = projection.turnItems.find(
        (turnItem) =>
          (turnItem.type === "approval_request" || turnItem.type === "user_input_request") &&
          turnItem.requestId === request.id,
      );
      const base: PacPendingRequest = {
        requestId: request.id,
        kind: request.kind,
        createdAt: DateTime.formatIso(request.createdAt),
        responseCapability: request.responseCapability.type,
        ...(item?.title ? { title: item.title } : {}),
      };
      if (item?.type === "approval_request") {
        const prompt = [item.prompt, item.reason].filter(Boolean).join("\n");
        return {
          ...base,
          ...(prompt ? { prompt } : {}),
          ...(item.options?.length
            ? {
                options: item.options.map((option) => ({
                  decision: option.decision,
                  label: option.label,
                  ...(option.warning ? { warning: option.warning } : {}),
                })),
              }
            : {}),
        };
      }
      if (item?.type === "user_input_request") {
        return {
          ...base,
          questions: item.questions.map((question) => ({
            id: question.id,
            ...(question.header ? { header: question.header } : {}),
            question: question.question,
            options: question.options.map((option) => ({
              label: option.label,
              ...(option.description ? { description: option.description } : {}),
              ...(option.value !== undefined ? { value: option.value } : {}),
              ...(option.preview !== undefined ? { preview: option.preview } : {}),
            })),
            ...(question.multiSelect ? { multiSelect: true } : {}),
            ...(question.minSelections !== undefined
              ? { minSelections: question.minSelections }
              : {}),
            ...(question.allowCustomAnswer !== undefined
              ? { allowCustomAnswer: question.allowCustomAnswer }
              : {}),
            ...(question.initialAnswer !== undefined
              ? { initialAnswer: question.initialAnswer }
              : {}),
            ...(question.required !== undefined ? { required: question.required } : {}),
          })),
          ...(item.responseMode === "message" || request.responseCapability.type === "message"
            ? { responseMode: "message" as const }
            : {}),
        };
      }
      return base;
    });

const loopbackHostOf = (host: string | undefined) =>
  host === undefined || host === "0.0.0.0" || host === "::" || host === ""
    ? "127.0.0.1"
    : host.includes(":")
      ? `[${host}]`
      : host;

export const layer = Layer.effect(
  PacRuntimeService,
  Effect.gen(function* () {
    if (!pacEnabled()) return { runtime: undefined };
    const config = yield* ServerConfig.ServerConfig;
    const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
    const environmentId = Option.isSome(environment)
      ? yield* environment.value.getEnvironmentId
      : undefined;
    const context = yield* Effect.context<never>();
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromiseWith(context)(effect);
    const logger = makeLogger(context);

    const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
    const projectFolders = yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders);
    const projects = Option.isSome(projectService)
      ? async (): Promise<PacProject[]> => {
          const out: PacProject[] = [];
          let cursor: number | null = 0;
          for (let page = 0; page < 10 && cursor !== null; page++) {
            const result: {
              readonly projects: ReadonlyArray<{
                id: string;
                title: string;
                workspaceRoot: string;
              }>;
              readonly nextCursor: number | null;
            } = await run(projectService.value.listPage({ cursor, limit: 100 }));
            for (const project of result.projects) {
              out.push({ id: project.id, title: project.title, path: project.workspaceRoot });
            }
            cursor = result.nextCursor;
          }
          return out;
        }
      : undefined;

    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const threadManagement = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
    const botSessions = yield* makeBotSessionBridge(pendingRequestsOf);
    const databaseContext = yield* Effect.context<Effect.Services<typeof counts>>();
    const ownershipDatabase = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeSqlite.DatabaseSync(config.dbPath, { readOnly: true })),
      (database) => Effect.sync(() => database.close()),
    );
    const readWorkRequests: NonNullable<PacT3Access["workRequests"]> = (
      project,
      thread,
      through,
      before,
    ) => workRequests(ownershipDatabase, project, thread, through, before);
    const summarizeWork = yield* makeWorkSummarizer(readWorkRequests);
    const idleAgents = (yield* ProviderSessionManagerV2).pacIdleAgents;
    const loginEnvironment = yield* makeLoginEnvironment;
    const activityOwners = yield* makeActivityOwners(ownershipDatabase);
    const artAgent = yield* makeArtAgent(botSessions.listSessionEngines);
    const { setPerformanceMode } = yield* AgentScope;
    const t3: PacT3Access = {
      ...(setPerformanceMode && {
        setAgentPerformanceMode: (enabled: boolean) => run(setPerformanceMode(enabled)),
      }),
      ...(artAgent && { artAgent }),
      ...loginEnvironment,
      ...summarizeWork,
      workRequests: readWorkRequests,
      ...botSessions,
      ...(idleAgents
        ? {
            releaseIdleAgents: () => Effect.runPromiseWith(databaseContext)(idleAgents.release),
            agentsIdle: () => Effect.runPromiseWith(databaseContext)(idleAgents.idle),
            agentThreadIdle: (threadId: string) =>
              Effect.runPromiseWith(databaseContext)(
                idleAgents.idleForThread(ThreadId.make(threadId)),
              ),
          }
        : {}),
      activityOwners: () => run(activityOwners),
      projectThreadFacts: makeProjectThreadFacts(ownershipDatabase),
      projectHasThread: makeProjectHasThread(ownershipDatabase),
      ...(Option.isSome(projectFolders)
        ? {
            createAppProject: async (name: string, id: string) => {
              const { projectId, commitError } = await run(
                projectFolders.value.createNamedProject({ name }, ProjectId.make(id)),
              );
              return { projectId, ...(commitError ? { commitError } : {}) };
            },
          }
        : {}),
      threadScreenTargets: threadScreenTargets(ownershipDatabase),
      memoryQueue: {
        counts: () => Effect.runPromiseWith(databaseContext)(counts),
        activity: (threadId) => Effect.runPromiseWith(databaseContext)(activity(threadId)),
        discard: (target) => Effect.runPromiseWith(databaseContext)(discard(target)),
        retry: () => Effect.runPromiseWith(databaseContext)(retry),
      },
      origin: `http://${loopbackHostOf(config.host)}:${config.port}`,
      // PAC: 网页访问地址 (aco/runtime/src/web-access): a browser the PAC account vouched for.
      issueBrowserPairingCredential: (label) =>
        run(auth.issuePairingCredential({ label }).pipe(Effect.map((issued) => issued.credential))),
      mcpAuthorization: (label, onIssued) =>
        run(
          auth
            .issueMcpClientSession({
              label,
              access: "full-access",
              peerLink: false,
              client: { deviceType: "bot" },
            })
            .pipe(
              Effect.map((issued) => {
                onIssued?.(issued.sessionId, DateTime.toEpochMillis(issued.expiresAt));
                return `Bearer ${issued.token}`;
              }),
            ),
        ),
      threadProjectId: async (threadId) => {
        if (Option.isNone(threadManagement)) return undefined;
        const projection = await run(
          threadManagement.value.getThreadRecords(ThreadId.make(threadId), []),
        );
        return projection.thread.projectId;
      },
      threadPermissionMode: async (threadId) => {
        if (Option.isNone(threadManagement)) return undefined;
        // A supervised action only needs the current policy, even in a long image-heavy thread.
        const projection = await run(
          threadManagement.value.getThreadRecords(ThreadId.make(threadId), []),
        );
        const mode = projection.thread.runtimeMode;
        return mode === "approval-required" ? "supervised" : mode;
      },
      threadStartedByUser: async (threadId) => {
        if (Option.isNone(threadManagement)) return false;
        const threads = threadManagement.value;
        return startedByUser(threadId, async (id) => {
          const { thread } = await run(threads.getThreadRecords(ThreadId.make(id), []));
          return {
            createdBy: thread.createdBy,
            parentThreadId: thread.lineage.parentThreadId,
          };
        });
      },
      pendingRequests: async (threadId) => {
        if (Option.isNone(threadManagement)) return [];
        return pendingRequestsOf(
          await run(
            threadManagement.value.getThreadRecords(
              ThreadId.make(threadId),
              ["runtimeRequests", "turnItems"],
              {
                runtimeRequestStatuses: ["pending"],
                turnItemTypes: ["approval_request", "user_input_request"],
              },
            ),
          ),
        );
      },
      issueExternalMcpToken: async (label, _capabilities) =>
        run(
          auth
            .issueMcpClientSession({
              label,
              access: "full-access",
              peerLink: false,
              client: { deviceType: "bot" },
            })
            .pipe(
              Effect.map((issued) => {
                recordPacDesktopSession(issued.sessionId);
                return {
                  token: issued.token,
                  sessionId: issued.sessionId,
                  expiresAt: DateTime.toEpochMillis(issued.expiresAt),
                };
              }),
            ),
        ),
      respond: async (threadId, requestId, response) => {
        if (Option.isNone(threadManagement)) return;
        await run(
          threadManagement.value.dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make(`pac:${requestId}:${NodeCrypto.randomUUID()}`),
            threadId: ThreadId.make(threadId),
            requestId: RuntimeRequestId.make(requestId),
            ...(response.decision ? { decision: response.decision } : {}),
            ...(response.answers ? { answers: response.answers } : {}),
          }),
        );
      },
    };

    const threadEvents = createThreadEventHub((error) =>
      logger.warn("thread event listener failed", { error: String(error) }),
    );
    const followingThreads = yield* followT3ThreadEvents(threadEvents);

    const pacDataDir = process.env.PAC_DATA_DIR?.trim() || NodePath.join(config.baseDir, "pac");
    loadPacDesktopSessions(pacDataDir);
    const runtime = new PacRuntime({
      modules: pacModules,
      homeDir: process.env.PAC_HOME_DIR?.trim() || NodeOS.homedir(),
      dataDir: pacDataDir,
      t3BaseDir: config.baseDir,
      t3StateDir: config.stateDir,
      serverPort: config.port,
      serverVersion: packageJson.version,
      ...(environmentId ? { environmentId } : {}),
      log: logger,
      ...(projects ? { projects } : {}),
      ...(Option.isSome(projectService)
        ? {
            getProject: async (id: string) => {
              const project = Option.getOrUndefined(
                await run(projectService.value.getById(ProjectId.make(id))),
              );
              if (!project || project.archivedAt) return undefined;
              return { id: project.id, title: project.title, path: project.workspaceRoot };
            },
          }
        : {}),
      t3,
      ...(followingThreads ? { threadEvents } : {}),
    });
    let withdrawCloudLinks: (() => void) | undefined;
    yield* Effect.acquireRelease(
      Effect.promise(() => runtime.start()).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            activePacRuntime = runtime;
            withdrawCloudLinks = providePacCloudLinks(() =>
              runtime.ctx.getService<ComputerLinkService>("computer-link"),
            );
            setPacThreadCapabilityGranted(true);
          }),
        ),
      ),
      () =>
        Effect.sync(() => {
          if (activePacRuntime === runtime) activePacRuntime = undefined;
          withdrawCloudLinks?.();
          setPacThreadCapabilityGranted(false);
        }).pipe(Effect.andThen(Effect.promise(() => runtime.stop()))),
    );
    yield* Effect.logInfo("[pac] runtime started", {
      modules: runtime.ctx.startedModules?.() ?? [],
      homeDir: runtime.ctx.homeDir,
      dataDir: runtime.ctx.dataDir,
      threadEvents: followingThreads,
    });
    return { runtime };
  }),
);

const USER_CALLER: PacCaller = { kind: "user", label: "你" };

const isWebSocketUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.upgrade?.toLowerCase() === "websocket";

// These failures occur before the runtime gets a chance to localize the response.
function webFailure(request: HttpServerRequest.HttpServerRequest, response: Response) {
  const url = requestUrl(request);
  return HttpServerResponse.fromWeb(
    localizeFailure(
      response,
      request.headers["accept-language"],
      Option.isSome(url) ? url.value.pathname : "",
    ),
  );
}

const pumpFrames =
  /* Frame pumping runs continuously; a span per frame stream adds no diagnostic value. */
  Effect.fnUntraced(function* (source: Socket.Socket, sink: Socket.Writer) {
    const { pull } = yield* source.reader;
    while (true) yield* sink.writeAll(yield* pull);
  });

/** Pipes an accepted client WebSocket to `url` (frames both ways). */
const proxyWebSocket = Effect.fn("pac.proxyWebSocket")(function* (
  request: HttpServerRequest.HttpServerRequest,
  url: string,
  headers: Record<string, string>,
  compress: boolean,
  onConnect?: PacWebSocketProxyHooks["onConnect"],
) {
  const protocols = (headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const { "sec-websocket-protocol": _protocol, ...rest } = headers;
  const incoming = NodeHttpServerRequest.toIncomingMessage(request);
  // Without the offer the server does not negotiate permessage-deflate for this socket.
  if (!compress) delete incoming.headers["sec-websocket-extensions"];
  const transport = incoming.socket;
  const client = yield* request.upgrade;
  const upstream = yield* Socket.makeWebSocket(url, {
    openTimeout: "10 seconds",
    ...(protocols.length > 0 ? { protocols } : {}),
    ...(Object.keys(rest).length > 0 ? { headers: rest } : {}),
  }).pipe(Effect.provide(upstreamWebSocketConstructor));
  yield* Effect.scoped(
    Effect.gen(function* () {
      if (onConnect) {
        yield* Effect.acquireRelease(
          Effect.sync(() => onConnect(() => transport.destroy())),
          (release) => Effect.sync(() => release?.()),
        );
        if (transport.destroyed) return;
      }
      const writeToClient = yield* client.writer;
      const writeToUpstream = yield* upstream.writer;
      return yield* Effect.raceFirst(
        pumpFrames(upstream, writeToClient),
        pumpFrames(client, writeToUpstream),
      );
    }),
  ).pipe(
    Effect.onInterrupt(() => Effect.sync(() => transport.destroy())),
    Effect.ignoreCause,
  );
  return HttpServerResponse.empty();
});

/** Runs a web-standard handler for the current Effect request, streaming both ways. */
const runWebHandler = Effect.fn("pac.runWebHandler")(function* (
  request: HttpServerRequest.HttpServerRequest,
  handle: (webRequest: Request) => Promise<Response>,
) {
  const controller = new AbortController();
  const webRequest = yield* HttpServerRequest.toWeb(request, { signal: controller.signal }).pipe(
    Effect.option,
  );
  if (Option.isNone(webRequest)) {
    return webFailure(request, pacError(400, "bad_request", "The request could not be read."));
  }
  const response = yield* Effect.promise(() => handle(webRequest.value)).pipe(
    Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
  );
  const wsProxy = response.headers.get(PAC_WS_PROXY_HEADER);
  if (wsProxy !== null) {
    if (!isWebSocketUpgrade(request)) {
      return webFailure(
        request,
        pacError(400, "websocket_required", "This route only accepts WebSocket upgrades."),
      );
    }
    const target = JSON.parse(wsProxy) as {
      url: string;
      headers?: Record<string, string>;
      compress?: boolean;
    };
    const hooks = pacWebSocketProxyHooks(response);
    return yield* proxyWebSocket(
      request,
      target.url,
      target.headers ?? {},
      target.compress !== false,
      hooks?.onConnect,
    );
  }
  return HttpServerResponse.fromWeb(response);
});

type AuthOutcome = { ok: true; sessionId: AuthSessionId } | { ok: false; response: Response };

/** Bearer, session cookie, or a media ticket (`?wsTicket=`) for <img>, EventSource and downloads. */
const authenticate = (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
  settingsWrite = false,
  direct?: "terminal" | "session" | "browser",
  writableMedia = false,
  requireOperator = false,
): Effect.Effect<AuthOutcome> =>
  (direct
    ? auth.authenticateHttpRequest(request)
    : auth.authenticateWebSocketUpgrade(request, "media")
  ).pipe(
    Effect.map((session): AuthOutcome => {
      if (
        direct === "browser" &&
        (session.method !== "browser-session-cookie" || request.headers.authorization !== undefined)
      ) {
        return {
          ok: false,
          response: pacError(403, "browser_required", "A browser session is required."),
        };
      }
      const readOnly = request.method === "GET" || request.method === "HEAD";
      const scope = readOnly
        ? AuthOrchestrationReadScope
        : settingsWrite
          ? AuthSettingsWriteScope
          : AuthOrchestrationOperateScope;
      if (direct === "terminal" && !session.scopes.includes(AuthTerminalOperateScope))
        return {
          ok: false,
          response: pacError(403, "scope_required", "This session lacks terminal access."),
        };
      // Input-capable desktop streams still require the normal GET read permission.
      const required =
        writableMedia || requireOperator ? [scope, AuthOrchestrationOperateScope] : [scope];
      const missing = required.find((item) => !session.scopes.includes(item));
      return missing
        ? {
            ok: false,
            response: pacError(
              403,
              "scope_required",
              errorText`This session lacks the ${missing} scope.`,
            ),
          }
        : { ok: true, sessionId: session.sessionId };
    }),
    Effect.catch((error) =>
      Effect.succeed<AuthOutcome>({
        ok: false,
        response: EnvironmentAuth.isServerAuthCredentialError(error)
          ? pacError(401, "unauthorized", "A valid PAC session is required.")
          : pacError(500, "auth_failed", "Authentication failed."),
      }),
    ),
  );

/** The App UI's own pages (clients/web/src/pac/pages.tsx) share the /pac prefix with the API. */
const UI_PAGE =
  /^\/pac(?:\/(?:bots|files|docs|desktop|settings|onboarding|space|create|memory|computers|remote)(?:\/[^?#]*)?)?\/?$/;

/** A top-level browser navigation to one of the App UI's /pac pages, not an API call. */
const isUiNavigation = (request: HttpServerRequest.HttpServerRequest, url: URL) =>
  (request.method === "GET" || request.method === "HEAD") &&
  request.headers["sec-fetch-mode"] === "navigate" &&
  (UI_PAGE.test(url.pathname) ||
    // browserStandaloneAppUrl opens a document with a title and a computer. The gateway
    // still owns iframe navigations, bare app links, trailing slashes and all descendants.
    (request.headers["sec-fetch-dest"] === "document" &&
      /^\/pac\/app\/[^/]+$/.test(url.pathname) &&
      url.searchParams.has("title") &&
      Boolean(url.searchParams.get("environmentId"))));

const handleRoute = Effect.fn("pac.handleRoute")(function* (
  runtime: PacRuntime,
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  sessions: SessionStore.SessionStore["Service"],
  registry: Option.Option<McpSessionRegistry.McpSessionRegistry["Service"]>,
  staticServices: Context.Context<ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) return webFailure(request, pacError(400, "bad_request", "Invalid URL."));

  // Dev helper (PAC_DEV_MCP_CREDENTIALS=1): mint a thread MCP credential to try PAC tools on /mcp.
  if (
    url.value.pathname === "/pac/dev/mcp-credential" &&
    process.env.PAC_DEV_MCP_CREDENTIALS === "1"
  ) {
    if (request.method !== "POST") {
      return webFailure(request, pacError(405, "method_not_allowed", "POST only."));
    }
    const authorized = yield* authenticate(auth, request);
    if (!authorized.ok) return webFailure(request, authorized.response);
    if (Option.isNone(registry)) {
      return webFailure(request, pacError(503, "unavailable", "No MCP session registry."));
    }
    const threadId = url.value.searchParams.get("threadId") || "pac-dev-thread";
    const issued = yield* registry.value.issue({
      threadId: ThreadId.make(threadId),
      providerInstanceId: ProviderInstanceId.make("pac-dev"),
      capabilities: new Set(),
    });
    return HttpServerResponse.jsonUnsafe({
      endpoint: issued.config.endpoint,
      authorization: issued.config.authorizationHeader,
      threadId,
      capabilities: [...(issued.config.capabilities ?? [])],
    });
  }

  if (isUiNavigation(request, url.value)) {
    return yield* handleStaticAndDevRequest(new Set(), new Map()).pipe(
      Effect.provide(staticServices),
    );
  }

  const lookup = runtime.findRoute(request.method, url.value.pathname);
  if (lookup.kind === "not-found") {
    return webFailure(
      request,
      pacError(404, "not_found", errorText`No PAC route ${url.value.pathname}.`),
    );
  }
  if (lookup.kind === "method-not-allowed") {
    return webFailure(
      request,
      pacError(405, "method_not_allowed", errorText`Allowed: ${lookup.allowed.join(", ")}.`),
    );
  }
  const { compiled, params } = lookup;
  const desktopMedia =
    compiled.route.path === COMPUTER.socket || compiled.route.path === COMPUTER.screen;
  let sessionId: AuthSessionId | undefined;
  let endBrowserSession: (() => Promise<readonly string[]>) | undefined;
  if (compiled.route.auth !== false) {
    const authorized = yield* authenticate(
      auth,
      request,
      compiled.route.path === CLOUD_SIMULATOR.status,
      typeof compiled.route.auth === "string" ? compiled.route.auth : undefined,
      desktopMedia && url.value.searchParams.has("expectedGeneration"),
      compiled.route.path === SPACE.factory,
    );
    if (!authorized.ok) return webFailure(request, authorized.response);
    sessionId = authorized.sessionId;
    if (compiled.route.auth === "browser") {
      const context = yield* Effect.context<never>();
      endBrowserSession = async () => {
        await Effect.runPromiseWith(context)(auth.revokeSession(authorized.sessionId));
        return sessions.legacyCookieName
          ? [sessions.cookieName, sessions.legacyCookieName]
          : [sessions.cookieName];
      };
    }
  }
  const serve = runWebHandler(request, (webRequest) =>
    runtime.dispatch(compiled.route.handle.bind(compiled.route), webRequest, {
      caller: USER_CALLER,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(endBrowserSession ? { endBrowserSession } : {}),
      params,
      // Preserve HTTPS at the TLS-terminating ACO web proxy, including app launch URLs.
      url: url.value,
    }),
  );
  if (sessionId && desktopMedia && isWebSocketUpgrade(request))
    return (yield* withMediaSession(sessions, sessionId, serve)) ?? HttpServerResponse.empty();
  return yield* serve;
});

const hostnameOf = (host: string | undefined) =>
  (host ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");

/** Host-based routes (`<slug>.localhost`) run before the server router and skip server session auth. */
const makeHostMiddleware = (runtime: PacRuntime) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const hostname = hostnameOf(request.headers.host);
        if (!hostname.endsWith(".localhost")) return yield* httpEffect;
        const match = runtime.findHostRoute(hostname);
        if (match === null) return yield* httpEffect;
        return yield* runWebHandler(request, (webRequest) =>
          runtime.dispatch(match.route.handle.bind(match.route), webRequest, {
            caller: USER_CALLER,
            params: match.params,
            url: new URL(webRequest.url),
          }),
        );
      }),
    { global: true },
  );

export const layerRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const { runtime } = yield* PacRuntimeService;
    if (!runtime) return Layer.empty;
    yield* attachPreviewCleanup(runtime.ctx.t3);
    yield* attachTaskPreview(runtime.ctx.t3);
    yield* attachSpeechCleanup(runtime.ctx.t3);
    yield* ensurePacliInstance(runtime.ctx.homeDir);
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const registry = yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry);
    const staticServices = yield* Effect.context<
      ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
    >();
    const sessions = yield* SessionStore.SessionStore;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        bindConnectionEvents(sessions, (online) =>
          recordSystemEvent(runtime.ctx, online ? "connected" : "disconnected"),
        ),
      ),
      (unbind) => Effect.sync(unbind),
    );
    const handler = handleRoute(runtime, auth, sessions, registry, staticServices);
    const links = runtime.ctx.getService<ComputerLinkService>("computer-link");
    const screenRoutes = links ? screenShareRoutes(links, auth, sessions) : Layer.empty;
    return Layer.mergeAll(
      // Also matches "/pac" itself (HttpRouter registers the bare prefix for "/*" routes).
      HttpRouter.add("*", "/pac/*", handler),
      makeHostMiddleware(runtime),
      screenRoutes,
      mobileAccessRoutes,
    );
  }),
);

export type PacMcpCallResult =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string; details?: unknown };

export interface PacMcpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  /** tools/list filter: the "pac" capability and the tool enabled by policy. */
  visible(scope: McpInvocationScope | undefined): boolean;
  /** The tool this call first asks the person about (审批 "always", or the thread's mode), if any. */
  approvalFor?(
    scope: McpInvocationScope,
    args: Record<string, unknown>,
  ): Promise<{ tool: string; provider?: string; required: boolean } | undefined>;
  /** `approved`: the tool the person just allowed for this one call. */
  call(
    scope: McpInvocationScope,
    args: Record<string, unknown>,
    approved?: string,
  ): Promise<PacMcpCallResult>;
}

const PAC_DESKTOP_DIRECT_CORE_TOOLS = new Set([
  "pac_desktop_list",
  "pac_desktop_claim",
  "pac_desktop_open",
  "pac_desktop_window",
  "pac_desktop_release",
  "pac_app_list",
  "pac_app_open",
  "pac_tools_search",
  "pac_tools_describe",
  "pac_call",
]);

const isPacDesktopScopedTool = (name: string, source?: PacTool["source"]): boolean =>
  PAC_DESKTOP_DIRECT_CORE_TOOLS.has(name) ||
  name.startsWith("pac_desktop_") ||
  name.startsWith("pac_app_") ||
  source === "app";

/** Whether a credential may use PAC tools. Outside OAuth clients need pac-desktop or PAC_MCP_CLIENTS=1. */
const pacMcpAllowed = (
  scope: McpInvocationScope | undefined,
  tool?: Pick<PacTool, "name" | "source">,
): boolean => {
  if (scope === undefined) return false;
  if (scope.thread !== undefined) return scope.capabilities.has("pac");
  if (isLocalCliScope(scope)) return scope.capabilities.has("pac");
  if (scope.capabilities.has("pac-desktop")) {
    return tool === undefined ? true : isPacDesktopScopedTool(tool.name, tool.source);
  }
  return (
    process.env.PAC_MCP_CLIENTS === "1" &&
    scope.client !== undefined &&
    scope.client.access !== "read-only"
  );
};

// Visibility runs per tool. Resolve project, desktop and app scopes once for
// this list request only. Dispatch always checks the current turn again.
interface ThreadToolListing {
  runtime: PacRuntime;
  threadId: string;
  names: ReadonlySet<string>;
  desktop: readonly string[];
}
const eagerByRequest = new WeakMap<object, ThreadToolListing>();
const threadToolListing = (
  runtime: PacRuntime,
  threadId: string,
  request?: object,
): ThreadToolListing => {
  const cached = request && eagerByRequest.get(request);
  if (cached?.runtime === runtime && cached.threadId === threadId) return cached;
  const names = new Set<string>();
  const linkEager = runtime.ctx
    .getService<{ eagerToolsForThread?: (id: string) => ReadonlySet<string> | null }>(
      "computer-link",
    )
    ?.eagerToolsForThread?.(threadId);
  if (linkEager) {
    for (const name of linkEager) names.add(name);
  }
  const appsEager = runtime.ctx
    .getService<AppsModuleService>("apps")
    ?.eagerToolsForThread?.(threadId);
  if (appsEager) {
    for (const name of appsEager) names.add(name);
  }
  // Only the desktop shell can expose a Work desktop after pac_desktop_open.
  // Keep its result separate from names also contributed by apps or devices.
  const desktop =
    runtime.ctx.getService<DesktopShellService>("desktop-shell")?.eagerToolsForThread?.(threadId) ??
    [];
  for (const name of desktop) names.add(name);
  const listing = { runtime, threadId, names, desktop };
  if (request) eagerByRequest.set(request, listing);
  return listing;
};

/** Used by McpHttpServer deferred listing so Codex/Claude Code/ACP see PAC core & promoted tools directly. */
export const pacDirectToolListed = (
  scope: McpInvocationScope | undefined,
  target: string,
  request?: object,
): boolean => {
  if (!target.startsWith("pac_")) return false;
  if (!pacMcpAllowed(scope)) return false;
  if (PAC_DESKTOP_DIRECT_CORE_TOOLS.has(target)) return true;
  if (target === "pac_media_generate" || target === "pac_llm_status")
    return scope?.capabilities.has("pac") === true;
  const threadId = scope?.thread?.threadId;
  if (!threadId || !activePacRuntime) return false;
  const screen = screenToolExposure(activePacRuntime.ctx, threadId, target, request);
  if (screen) return screen === "direct";
  return threadToolListing(activePacRuntime, threadId, request).names.has(target);
};

type BotLookup = Partial<PacBotLookup> & { lookupBotIdForThread?(id: string): string | undefined };

/** The caller a tool sees: the credential's thread (or bot, when the bots module knows one). */
const callerFor = async (runtime: PacRuntime, scope: McpInvocationScope): Promise<PacCaller> => {
  const caller = await callerIdentity(runtime, scope);
  const agent = await callerAgent(runtime, scope.thread?.providerInstanceId);
  return agent ? { ...caller, agent } : caller;
};

/** Who calls, without the Harness behind them: all that policy and approval look at. */
const callerIdentity = async (
  runtime: PacRuntime,
  scope: McpInvocationScope,
): Promise<PacCaller> => {
  const threadId = scope.thread?.threadId;
  // An external MCP client is never a viewer. Give each credential a private task
  // identity without exposing the underlying session id in desktop events.
  if (threadId === undefined) {
    const id = NodeCrypto.createHash("sha256").update(scope.requestNamespace).digest("hex");
    return {
      kind: "thread",
      threadId: externalDesktopOwner(id),
      label: scope.client?.label ?? (isLocalCliScope(scope) ? LOCAL_CLI_LABEL : "MCP client"),
    };
  }
  const bots = runtime.ctx.getService<BotLookup>("bots");
  const botId = bots?.botIdForThread
    ? await bots.botIdForThread(threadId)
    : bots?.lookupBotIdForThread?.(threadId);
  return { kind: botId ? "bot" : "thread", threadId, ...(botId ? { botId } : {}) };
};

/** The Harness behind a thread credential; never fails a tool call. */
const callerAgent = async (
  runtime: PacRuntime,
  instanceId: string | undefined,
): Promise<PacCaller["agent"]> => {
  if (!instanceId) return undefined;
  const info = await runtime.ctx.t3?.providerInstance?.(instanceId).catch(() => undefined);
  return {
    driver: info?.driver ?? instanceId,
    instanceId,
    ...(info?.name ? { name: info.name } : {}),
  };
};

/** Synchronous caller for tools/list filtering (the bots lookup is synchronous). */
const requestCallers = new WeakMap<object, PacCaller>();
const listingCaller = (
  runtime: PacRuntime,
  scope: McpInvocationScope,
  request?: object,
): PacCaller | undefined => {
  const threadId = scope.thread?.threadId;
  if (threadId === undefined) return undefined;
  const cached = request && requestCallers.get(request);
  if (cached) return cached;
  const botId = runtime.ctx.getService<BotLookup>("bots")?.lookupBotIdForThread?.(threadId);
  const caller: PacCaller = {
    kind: botId ? "bot" : "thread",
    threadId,
    ...(botId ? { botId } : {}),
  };
  if (request) requestCallers.set(request, caller);
  return caller;
};

const toolSpec = (runtime: PacRuntime, tool: PacTool): PacMcpToolSpec => ({
  name: tool.name,
  description: tool.description,
  inputSchema: tool.inputSchema,
  readOnly: tool.readOnly,
  // 08 · 8.9: a tool limited to some bots is not even listed for other threads.
  visible: (scope) => {
    if (!scope || !pacMcpAllowed(scope, tool)) return false;
    const fiber = Fiber.getCurrent();
    const request =
      fiber && Context.getOrUndefined(fiber.context, HttpServerRequest.HttpServerRequest);
    const caller = listingCaller(runtime, scope, request);
    const threadId = caller?.threadId;
    const screen = threadId && screenToolExposure(runtime.ctx, threadId, tool.name, request);
    if (screen === "hidden") return false;
    const selection = threadId && botCapabilitiesForRequest(threadId, request);
    if (selection) {
      if (!capabilityDiscoveryTools.has(tool.name) && !selection.tools.includes(tool.name))
        return false;
    } else if (
      !tool.core &&
      !botDesktopTools.has(tool.name) &&
      screen !== "direct" &&
      !(threadId && threadToolListing(runtime, threadId, request).names.has(tool.name)) &&
      !(scope.capabilities.has("pac-desktop") && tool.source === "app")
    ) {
      return false;
    }
    if (botDesktopTools.has(tool.name) && !caller?.botId) {
      if (!threadId || !threadToolListing(runtime, threadId, request).desktop.includes(tool.name))
        return false;
    }
    const toolkit = runtime.toolkit();
    return toolkit?.canList?.(tool, caller) ?? toolkit?.isEnabled?.(tool.name, caller) ?? true;
  },
  approvalFor: async (scope, args) => {
    if (!pacMcpAllowed(scope, tool)) return undefined;
    try {
      return await runtime
        .toolkit()
        ?.approvalFor?.(tool.name, args, await callerIdentity(runtime, scope));
    } catch {
      return undefined;
    }
  },
  call: async (scope, args, approved) => {
    if (!pacMcpAllowed(scope, tool)) {
      return {
        ok: false,
        code: "capability_denied",
        message: "This MCP credential does not grant the pac capability.",
      };
    }
    if (
      scope.capabilities.has("pac-desktop") &&
      !scope.capabilities.has("pac") &&
      tool.name === "pac_call"
    ) {
      const innerName = typeof args.name === "string" ? args.name : "";
      const innerTool = await runtime
        .allTools()
        .then((list) => list.find((t) => t.name === innerName));
      if (!isPacDesktopScopedTool(innerName, innerTool?.source)) {
        return {
          ok: false,
          code: "capability_denied",
          message: `This pac-desktop token only allows desktop and app tools, not ${innerName || "this tool"}.`,
        };
      }
    }
    try {
      const caller: PacCaller = {
        ...(await callerFor(runtime, scope)),
        ...(approved ? { approved } : {}),
      };
      if (
        botDesktopTools.has(tool.name) &&
        !caller.botId &&
        !runtime.ctx
          .getService<DesktopShellService>("desktop-shell")
          ?.hasComputerOpened?.(caller.threadId)
      )
        return {
          ok: false,
          code: "capability_denied",
          message:
            "Call pac_desktop_open with appId 'pac.computer' first, or run inside a Bot thread.",
        };
      if (tool.name === "pac_computer_launch" && !validGuiLaunch(args)) {
        return {
          ok: false,
          code: "invalid_argument",
          message:
            "Choose browser, files or terminal. Only the browser accepts an argument (a URL).",
        };
      }
      return { ok: true, value: await runtime.callTool(tool.name, args, caller) };
    } catch (error) {
      const response = errorResponse(error);
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        details?: unknown;
      };
      return {
        ok: false,
        code: body.error ?? "error",
        message: body.message ?? String(error),
        ...(body.details === undefined ? {} : { details: body.details }),
      };
    }
  },
});

const MAX_TOOL_TEXT = 60_000;

export const toCallToolResult = (result: PacMcpCallResult): McpSchema.CallToolResult => {
  if (!result.ok) {
    const error = {
      code: result.code,
      message: result.message,
      ...(result.details === undefined ? {} : { details: result.details }),
    };
    return new McpSchema.CallToolResult({
      isError: true,
      structuredContent: { error },
      content: [{ type: "text", text: `${result.code}: ${result.message}` }],
    });
  }
  let value = result.value;
  // A tool may attach MCP content (e.g. a screenshot) next to its JSON result.
  let extra: ReadonlyArray<McpSchema.CallToolResult["content"][number]> = [];
  if (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as Record<string, unknown>)[PAC_MCP_CONTENT])
  ) {
    const { [PAC_MCP_CONTENT]: content, ...rest } = value as Record<string, unknown>;
    // Tools hand image/audio data over as base64 text; MCP's schema wants the bytes.
    extra = (content as Array<Record<string, unknown>>).map((item) =>
      (item.type === "image" || item.type === "audio") && typeof item.data === "string"
        ? { ...item, data: new Uint8Array(Buffer.from(item.data, "base64")) }
        : item,
    ) as unknown as McpSchema.CallToolResult["content"];
    value = rest;
  }
  const structured =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { result: value ?? null };
  const customText = pacMcpText(result.value) ?? pacMcpText(value);
  let text = customText ?? JSON.stringify(value ?? null);
  if (text.length > MAX_TOOL_TEXT) {
    text = customText
      ? `${text.slice(0, MAX_TOOL_TEXT)}\n… (truncated at ${MAX_TOOL_TEXT} chars; pass offset/limit or fewer files per call)`
      : `${text.slice(0, MAX_TOOL_TEXT)}…`;
  }
  return new McpSchema.CallToolResult({
    isError: false,
    structuredContent: structured,
    content: [{ type: "text", text }, ...extra],
  });
};

const currentScope = (): McpInvocationScope | undefined => {
  const fiber = Fiber.getCurrent();
  return fiber ? Context.getOrUndefined(fiber.context, McpInvocationContext) : undefined;
};

/**
 * Ready-made `McpServer.addTool` registrations for McpHttpServer (which alone may import
 * McpServer): raw JSON-schema tools, hidden unless the credential allows PAC.
 */
const mcpRegistration = (spec: PacMcpToolSpec) => ({
  tool: new McpSchema.Tool({
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema as unknown as McpSchema.Tool["inputSchema"],
    annotations: {
      readOnlyHint: spec.readOnly,
      destructiveHint: !spec.readOnly,
      openWorldHint: false,
    },
  }),
  annotations: Context.make(McpSchema.EnabledWhen, () => spec.visible(currentScope())),
  handle: (payload: unknown) =>
    Effect.withFiber((fiber) => {
      const scope = Context.getUnsafe(fiber.context, McpInvocationContext);
      const args =
        typeof payload === "object" && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      return Effect.gen(function* () {
        const pending = yield* Effect.promise(
          async () => (await spec.approvalFor?.(scope, args)) ?? undefined,
        );
        let approved: string | undefined;
        if (pending) {
          const answer = yield* McpClientInput.askApproval({
            key: "pac-tool",
            state: approvalState(pending.tool, args),
            message: approvalQuestion(pending, spec.name === "pac_call" ? args.arguments : args),
          });
          // The question is this call's answer; the client calls again with the reply.
          if (answer === "asked")
            return toCallToolResult({
              ok: false,
              code: "approval_pending",
              message: "Waiting for approval.",
            });
          if (answer === "declined" || answer === "unconfirmed")
            return toCallToolResult({
              ok: false,
              code: "approval_declined",
              message:
                answer === "declined"
                  ? `The user declined ${pending.tool}. Do not retry it unless they ask.`
                  : `The user has not approved ${pending.tool} in the app.`,
            });
          // "unavailable": the registry refuses with what the person can do instead.
          if (answer === "accepted") approved = pending.tool;
        }
        return toCallToolResult(yield* Effect.promise(() => spec.call(scope, args, approved)));
      });
    }),
});

/** An approval covers one tool with one set of arguments; other arguments ask again. */
const approvalState = (tool: string, args: Record<string, unknown>) =>
  `pac-tool ${tool} ${NodeCrypto.createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 16)}`;

const approvalQuestion = (pending: { tool: string; provider?: string }, args: unknown) => {
  const shown = JSON.stringify(args ?? {});
  return (
    `Allow ${pending.tool}${pending.provider ? ` (${pending.provider})` : ""} to run?` +
    (pending.tool === "pac_media_generate"
      ? "\n\nUses this computer's media preferences and may spend CLI or PAC Router credits. Only images can use CLI tools. Video and music go directly to the selected PaxAI model."
      : "") +
    (shown === "{}"
      ? ""
      : `\n\nArguments: ${shown.length > 600 ? `${shown.slice(0, 600)}…` : shown}`)
  );
};

/** Keep named schemas current when Settings, discovery or a dispatcher call refreshes the catalog. */
export const registerPacMcpTools = Effect.fn("PacRuntime.registerPacMcpTools")(function* (
  add: (registration: ReturnType<typeof mcpRegistration>) => Effect.Effect<void>,
) {
  const service = yield* Effect.serviceOption(PacRuntimeService);
  if (Option.isNone(service)) return;
  const runtime = service.value.runtime;
  if (!runtime) return;
  const runRegistration = Effect.runPromiseWith(yield* Effect.context<never>());
  for (const tool of runtime.listStaticTools())
    yield* add(mcpRegistration(toolSpec(runtime, directDesktopDefinition(tool))));

  let current = new Map<string, string>();
  const refresh = async (dynamic: PacTool[]) => {
    const prior = current;
    const next = new Map<string, string>();
    const updates = [];
    for (const tool of dynamic) {
      if (!tool.name.startsWith("pac_")) continue;
      const signature = JSON.stringify([
        tool.source,
        tool.provider,
        tool.description,
        tool.inputSchema,
        tool.readOnly,
      ]);
      next.set(tool.name, signature);
      if (prior.get(tool.name) === signature) continue;
      const spec = toolSpec(runtime, tool);
      updates.push(
        add(
          mcpRegistration({
            ...spec,
            visible: (scope) => current.get(tool.name) === signature && spec.visible(scope),
          }),
        ),
      );
    }
    current = next;
    if (updates.length) await runRegistration(Effect.all(updates, { discard: true }));
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => runtime.observeDynamicTools(refresh)),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
  yield* Effect.promise(() => runtime.allTools());
});
