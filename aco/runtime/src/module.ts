/**
 * PAC runtime modules use plain TypeScript, web Request and Response objects, and JSON Schema
 * tools. The server adapter in `aco/server/src/pac/index.ts` mounts them.
 */

import type {
  AppAction,
  ArtAgent,
  ProjectWorkSummary,
  WorkSummaryRequest,
  AppWorkspaceResponse,
  ApprovalOption,
  ApprovalQuestion,
  PacModuleFailure,
  PacScreenTarget,
} from "@t3tools/pac-contracts";
import type { FactoryCliBridge } from "./factory/cli.ts";
import { rememberFailure, type ErrorTemplate } from "./locale/routeErrors.ts";
import type { ActivityOwners } from "./system/activity.ts";

export interface PacLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

/** Who is calling, resolved by the runtime (never self-reported by an agent). */
export interface PacCaller {
  /** Resolved by the host from the active Bot task, never from tool arguments. */
  spaceProjectId?: string;
  /** Set only by the supervisor dispatcher for an approved blank Session. */
  createEmptySession?: true;
  /** Resolved by the Bot host: highest runtime permission mode this Bot may grant a child Session. */
  botApprovalCeiling?: PacPermissionMode;
  /** OpenMausBot Bot id and conversation thread id that initiated the call (for async completion callbacks). */
  homeBotId?: string;
  homeThreadId?: string;
  kind: "user" | "thread" | "bot";
  /** Workspace thread id when a Harness session calls a tool. */
  threadId?: string;
  /** Bot id from the thread metadata, when the thread belongs to a bot. */
  botId?: string;
  label?: string;
  /** The Harness behind the calling thread (from its provider instance), so apps can credit it. */
  agent?: PacCallerAgent;
  /** Owner of a job started inside a trusted app window, set only by ACO. */
  sourceApp?: "pac.art";
  /**
   * The one tool the person just approved for this call (审批 "always"), set by the adapter after
   * it asked them. Never taken from the agent.
   */
  approved?: string;
}

/** Which agent harness a thread runs on: driver kind ("claudeAgent", "codex", …) and its display name. */
export interface PacCallerAgent {
  driver: string;
  instanceId: string;
  /** The instance's display name when the user renamed it, else the driver's own name. */
  name?: string;
}

export interface PacRuntimeContext {
  /** Home directory of the pac user; every file path in /pac/files is relative to it. */
  homeDir: string;
  /** ~/.t3/pac : PAC databases, versions, trash, app data. */
  dataDir: string;
  /** Server base directory (~/.t3 by default). */
  t3BaseDir: string;
  /** Server state directory (~/.t3/userdata by default) holding shared provider credentials. */
  t3StateDir?: string;
  /** Port the host server listens on (3773 in production). */
  serverPort: number;
  /** Version of the host server package, when provided by the adapter. */
  serverVersion?: string;
  /** Stable identity of the computer running this module, when provided by the server. */
  environmentId?: string;
  log: PacLogger;
  /** Look up another module's public service (see PacModule.service). */
  getService<T = unknown>(moduleName: string): T | undefined;
  /**
   * The adapter provides the server's loopback origin, MCP client credentials for this
   * server, and pending approvals. Undefined in unit tests.
   */
  t3?: PacT3Access;
  /** Projects known to the server (title + absolute path), when the adapter can read them. */
  projects?(): Promise<PacProject[]>;
  getProject?(id: string): Promise<PacProject | undefined>;
  /**
   * Every tool of every module (static `tools()` plus `dynamicTools()`), with
   * `provider`/`source` filled in. Provided by the adapter; used by toolkit.
   */
  allTools?(): Promise<PacTool[]>;
  /** Built-ins already registered at startup. Does not enumerate apps or external providers. */
  staticTools?(): readonly PacTool[];
  /** Names of the modules that started, in start order. Provided by the runtime. */
  startedModules?(): string[];
  moduleFailures?(): PacModuleFailure[];
  /**
   * Live thread activity (thread titles, file changes in a turn, finished
   * runs, final messages), fed by the adapter from the server's orchestration event
   * stream. Undefined in tests and when the server does not expose the stream.
   */
  threadEvents?: PacThreadEvents;
}

/** PAC maps the server's "approval-required" runtime mode to "supervised". */
export type PacPermissionMode = "supervised" | "auto-accept-edits" | "auto" | "full-access";

/** A pending approval or question on a thread (03 · 3.11). */
export interface PacPendingRequest {
  requestId: string;
  kind: string;
  createdAt: string;
  title?: string;
  prompt?: string;
  questions?: ApprovalQuestion[];
  options?: ApprovalOption[];
  responseMode?: "message";
  responseCapability?: "live" | "message" | "not_resumable";
}

export type PacThreadEvent =
  | {
      type: "thread";
      threadId: string;
      title: string;
      projectId?: string;
      worktreePath?: string | null;
      deleted?: boolean;
    }
  | {
      type: "file-change";
      threadId: string;
      runId?: string;
      /** Paths as the Harness reported them: absolute, or relative to the thread's working directory. */
      changes: { path: string; operation: string; oldPath?: string }[];
    }
  | { type: "run-finished"; threadId: string; runId: string; status: string; model?: string }
  /** A run that has not finished yet changed (started, streaming, waiting for approval). */
  | { type: "run-active"; threadId: string; runId: string }
  | {
      type: "message";
      threadId: string;
      messageId: string;
      role: "user" | "assistant";
      text: string;
    }
  | {
      /** Each attachment has an absolute `path` in the server's attachment store. */
      type: "uploads";
      threadId: string;
      messageId: string;
      files: { id: string; name: string; path: string }[];
    };

export interface PacThreadEvents {
  subscribe(listener: (event: PacThreadEvent) => void): () => void;
}

export interface PacProject {
  id: string;
  title: string;
  /** Absolute path of the project's workspace root. */
  path: string;
}

/** One-click optimization needn't wait hours for a background sweep. Allow recent opens
 * time to attach a window, viewer or tool before considering a resource idle. */
export const PAC_IDLE_GRACE_MS = 30_000;

export interface PacReleaseCounts {
  released: number;
  skipped: number;
  failed: number;
}

/** Server internals a module may use, provided by the adapter (index.ts). */
export interface ProjectThreadFacts {
  threadId: string;
  title: string;
  revision: string;
  request: string;
  outcome: string;
  requestId?: string;
  delegated?: boolean;
  senders?: string[];
}

export interface PacSessionEngine {
  instanceId: string;
  driver: string;
  name: string;
  defaultModel?: string;
  models: string[];
  /** Reasoning levels by model. Models without a reasoning control are absent. */
  efforts?: Record<string, string[]>;
  supportedRuntimeModes: PacPermissionMode[];
  projectDefault?: boolean;
}

export interface PacSessionModelRequest {
  engine?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
}

export interface PacSessionModel {
  engine: string;
  model: string;
  /** Absent when the model decides. */
  effort?: string;
}

export interface PacSessionLaunchInput extends PacSessionModelRequest {
  createOnly?: true;
  projectId: string;
  title?: string;
  prompt: string;
  runtimeMode?: PacPermissionMode;
  maxRuntimeMode?: PacPermissionMode;
  worktree?: boolean;
  requestId?: string;
}

export interface PacSessionLaunchResult extends PacSessionModel {
  sessionId: string;
  projectId: string;
  title: string;
  driver: string;
  runtimeMode: PacPermissionMode;
  branch: string | null;
  worktreePath: string | null;
  status: "running" | "waiting" | "completed" | "failed" | "interrupted" | "idle";
}

export interface PacBotDispatch {
  projectId: string;
  maxRuntimeMode: PacPermissionMode;
}

export interface PacSessionMessage {
  messageId: string;
  role: "user" | "assistant";
  text: string;
  createdAt?: string;
}

export interface PacSessionSnapshot extends PacSessionModel {
  sessionId: string;
  projectId: string;
  title: string;
  driver?: string;
  runtimeMode: PacPermissionMode;
  branch: string | null;
  worktreePath: string | null;
  status: "running" | "waiting" | "completed" | "failed" | "interrupted" | "idle";
  activeRunId?: string;
  latestRunId?: string;
  latestRunError?: string;
  pendingRequests: PacPendingRequest[];
  messages: PacSessionMessage[];
  updatedAt?: string;
}

export interface PacLoginEnvironment {
  readonly driver: string;
  readonly env: Readonly<Record<string, string>>;
  readonly unset: readonly string[];
}

export interface PacArtAgent {
  list(): Promise<ArtAgent[]>;
  reply(instanceId: string, model: string, prompt: string, signal: AbortSignal): Promise<string>;
}

export interface PacT3Access {
  /** The same signed-in instances as the agent picker, with tools disabled. */
  artAgent?: PacArtAgent;
  /** Visible user sessions launched by the server-side Factory scheduler. */
  factoryCli?: FactoryCliBridge;
  /** The session owner must recheck active turns, shared sessions and background work. */
  releaseIdleAgents?(): Promise<PacReleaseCounts>;
  setAgentPerformanceMode?(enabled: boolean): Promise<void>;
  agentsIdle?(): Promise<boolean>;
  agentThreadIdle?(threadId: string): Promise<boolean>;
  /** The running AI sessions and terminals, for the activity report. */
  activityOwners?(): Promise<ActivityOwners>;
  /** Open a local $BROWSER URL under the thread's current preview permission. */
  openTaskPreview?(threadId: string, url: string, providerSessionId: string): Promise<boolean>;
  releaseIdlePreviews?(
    canRelease: (threadId: string) => Promise<boolean>,
  ): Promise<PacReleaseCounts>;
  /** Whether the dev browser has a Chrome, also while no window shows it. */
  devBrowserRuns?(): boolean;
  /** Closes the dev browser with its Chrome. True when a conversation still has a page there. */
  stopDevBrowser?(): Promise<boolean>;
  releaseIdleSpeech?(): Promise<PacReleaseCounts>;
  workRequests?(
    projectId: string,
    threadId: string,
    throughMessageId: string,
    beforeMessageId?: string,
  ): string[];
  projectThreadFacts?(projectId: string): ProjectThreadFacts[];
  /** Same answer as finding the thread in projectThreadFacts, at the cost of one row. */
  projectHasThread?(projectId: string, threadId: string): boolean;
  reviewProjectWork?(project: PacProject, prompt: string): Promise<string | null>;
  summarizeWork?(
    project: PacProject,
    request: WorkSummaryRequest,
    files: readonly string[],
  ): Promise<
    ProjectWorkSummary | { skipped: true; completedAt: number } | { rejected: true } | null
  >;
  createAppProject?(name: string, projectId: string): Promise<AppWorkspaceResponse>;
  /**
   * 网页访问地址 (web-access) grants a one-time server pairing token to a browser the PAC account vouched
   * for. The web client exchanges it at /pair#token=… for its session cookie.
   */
  issueBrowserPairingCredential?(label: string): Promise<string>;
  /** The server owns conversation cursors only. All memory content lives in EverOS. */
  memoryQueue?: {
    counts(): Promise<{ pendingDigests: number; failedDigests: number }>;
    activity(threadId: string): Promise<{ offered: number; peer: string | null }>;
    retry(): Promise<number>;
    discard(target: { peer?: string; threadId?: string }): Promise<void>;
  };
  /** Driver kind and display name of a provider instance; undefined when unknown. */
  providerInstance?(
    instanceId: string,
  ): Promise<{ driver: string; name?: string; version?: string } | undefined>;
  /**
   * What a CLI login for this provider instance runs with: variables to set, and names whose host
   * value must not stand in for the instance's own. Undefined when the instance is unknown.
   */
  providerLoginEnvironment?(instanceId: string): Promise<PacLoginEnvironment | undefined>;
  /** Project owning the conversation that invoked a project-scoped tool. */
  threadProjectId?(threadId: string): Promise<string | undefined>;
  /** The permission mode a thread runs in right now; undefined when unknown. */
  threadPermissionMode?(threadId: string): Promise<PacPermissionMode | undefined>;
  /** Whether the person started this thread or one it descends from; false for a Bot's session. */
  threadStartedByUser?(threadId: string): Promise<boolean>;
  /** Explicit computer references in the active run. A listing may share its request-local read. */
  threadScreenTargets?(threadId: string, request?: object): readonly PacScreenTarget[];
  /** Loopback origin of this server (`http://127.0.0.1:<port>`). */
  origin: string;
  /**
   * An `Authorization` header value for a new full-access MCP client session on this server's
   * /mcp.
   */
  mcpAuthorization(
    label: string,
    onIssued?: (sessionId: string, expiresAt: number) => void,
  ): Promise<string>;
  /** Pending approvals and questions of a thread (the server's MCP endpoint does not list them). */
  pendingRequests(threadId: string): Promise<PacPendingRequest[]>;
  /** Interrupt the active run of a thread (used by Space "终止任务"). */
  interruptThread?(threadId: string, bot?: PacBotDispatch): Promise<void>;
  /** Send a follow-up user/system message into an existing thread (used by Space "交还 Agent"). */
  sendThreadMessage?(
    threadId: string,
    message: string,
    bot?: PacBotDispatch,
    /** Change the thread's model or reasoning level from this message on. */
    change?: Omit<PacSessionModelRequest, "engine">,
  ): Promise<PacSessionModel | undefined>;
  /** Check a model choice for a new Session, or for an existing one, without starting anything. */
  resolveSessionModel?(
    input: PacSessionModelRequest & { projectId: string; sessionId?: string },
  ): Promise<PacSessionModel>;
  /** Available Harness engines and models for launching a project Session. */
  listSessionEngines?(projectId?: string): Promise<PacSessionEngine[]>;
  /** Create a visible project Session and immediately start its first turn. */
  launchSession?(input: PacSessionLaunchInput): Promise<PacSessionLaunchResult>;
  botInvitationSource?(
    thread: string,
    message: string,
  ): Promise<
    | {
        projectId: string;
        status: string;
        botIds: string[];
        text: string;
      }
    | undefined
  >;
  /** Read a Session's current state, pending approvals, and recent messages. */
  readSession?(
    sessionId: string,
    options?: { limit?: number; runId?: string },
  ): Promise<PacSessionSnapshot | undefined>;
  /** Issue a scoped external MCP bearer token (e.g. capabilities: ["pac-desktop"]). */
  issueExternalMcpToken?(
    label: string,
    capabilities: readonly string[],
  ): Promise<{ token: string; sessionId: string; expiresAt: number }>;
  /** Answers a pending request, the same one the workspace shows. */
  respond(
    threadId: string,
    requestId: string,
    response: {
      decision?: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
      answers?: Record<string, string | string[]>;
    },
  ): Promise<void>;
}

/**
 * Optional service the bots module can expose (ctx.getService("bots")) so the
 * adapter can resolve the botId of the calling thread for PAC tools.
 */
export interface PacBotLookup {
  botIdForThread(threadId: string): Promise<string | undefined> | string | undefined;
}

export interface PacRequestContext {
  /** Available after the adapter has authenticated the HTTP request. */
  sessionId?: string;
  /** Browser routes only. Revokes this request's session and returns the cookie names to expire. */
  endBrowserSession?: () => Promise<readonly string[]>;
  caller: PacCaller;
  /** Path params from the route pattern, e.g. { id: "..." } for "/pac/apps/:id/open". */
  params: Record<string, string>;
  url: URL;
}

export interface PacHttpRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "*";
  /** Path pattern; ":name" segments become params, a trailing "*" matches the rest (params["*"]). */
  path: string;
  /** Defaults to true. The app gateway uses its own ticket and sets this to false. */
  /** "session" excludes media tickets. "terminal" also requires terminal operation access. */
  auth?: boolean | "terminal" | "session" | "browser";
  handle(request: Request, ctx: PacRequestContext): Promise<Response>;
}

/** JSON Schema (draft 2020-12 subset) for tool input. */
export type JsonSchema = Record<string, unknown>;

export interface PacTool {
  /** pac_<domain>_<action> */
  name: string;
  description: string;
  inputSchema: JsonSchema;
  readOnly: boolean;
  action?: AppAction;
  /** Set only by the ACO application manager, never from an MCP result or manifest. */
  firstPartyApp?: true;
  /** Default approval policy; the policy store can override it. */
  approval?: "never" | "by-policy" | "always";
  /** Always listed (08 · 8.5 常驻) vs. reachable through pac_tools_search / pac_call only. */
  core?: boolean;
  /** Replaced by another tool: still callable by name, left out of pac_tools_search. */
  hidden?: boolean;
  /** Filled by the runtime when missing: "builtin" for module tools. */
  source?: "builtin" | "app" | "mcp" | "device";
  /** Filled by the runtime when missing: the module name (or app id / server / device). */
  provider?: string;
  /** Extra search aliases/keywords (e.g. Chinese app names) indexed by pac_tools_search. */
  keywords?: readonly string[];
  handler(args: Record<string, unknown>, caller: PacCaller): Promise<unknown>;
}

/** Middleware around ToolkitRegistry.call() for cross-cutting guards and live telemetry. */
export type PacToolCallInterceptor = (
  tool: PacTool,
  args: Record<string, unknown>,
  caller: PacCaller,
  next: () => Promise<unknown>,
) => Promise<unknown>;

export interface PacModule {
  name: string;
  /** Failure prevents the updater from accepting this release. */
  critical?: boolean;
  /** Services that must have registered before start. Optional integrations use getService. */
  requires?: readonly string[];
  start?(ctx: PacRuntimeContext): Promise<void>;
  /** Start dispatch only after all registrations, in module order. Failure aborts boot. */
  activate?(ctx: PacRuntimeContext): Promise<void>;
  /** Finish cross-module operations before any of their services are torn down. */
  drain?(): Promise<void>;
  stop?(): Promise<void>;
  routes?(ctx: PacRuntimeContext): PacHttpRoute[];
  tools?(ctx: PacRuntimeContext): PacTool[];
  /** Optional public service other modules can use via ctx.getService(name). */
  service?(): unknown;
  /**
   * Routes chosen by the request Host header instead of the path (checked
   * before the server's own routes), e.g. the app gateway's `<slug>.localhost`. The
   * adapter never applies server session auth to these.
   */
  hostRoutes?(ctx: PacRuntimeContext): PacHostRoute[];
  /** Tools that change at runtime (e.g. installed apps' MCP tools). Non-core. */
  dynamicTools?(): Promise<PacTool[]>;
}

export interface PacHostRoute {
  /** Returns params when this route serves the host (lower-cased, port stripped), else null. */
  match(hostname: string): Record<string, string> | null;
  handle(request: Request, ctx: PacRequestContext): Promise<Response>;
}

/**
 * WebSocket passthrough. A route (or host route) that receives an upgrade request
 * (`upgrade: websocket` header) may return `pacWebSocketProxy(url)`; the adapter then accepts the
 * upgrade and pipes frames to `url` (ws:// or wss://). This is the only way to serve a WebSocket
 * from a module.
 */
/**
 * A tool result may carry MCP content next to its JSON under this key, e.g. a screenshot:
 * `{ width, height, [PAC_MCP_CONTENT]: [{ type: "image", data: <base64>, mimeType: "image/png" }] }`.
 * The adapter moves it into the MCP result's `content`; other callers see plain JSON.
 */
export const PAC_MCP_CONTENT = "__pacMcpContent";

/**
 * Out-of-band human/LLM-readable multi-line text representation for MCP `CallToolResult.content`.
 * Stored in a WeakMap (like `wsProxyHooks`) so `structuredContent`, HTTP routes, `pac_call`, and
 * `toEqual` tests continue seeing the exact unmodified JSON object.
 */
const mcpTextViews = new WeakMap<object, string>();

export const withPacMcpText = <T extends object>(value: T, text: string): T => {
  mcpTextViews.set(value, text);
  return value;
};

export const pacMcpText = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null ? mcpTextViews.get(value) : undefined;

export const PAC_WS_PROXY_HEADER = "x-pac-ws-proxy";
export interface PacWebSocketProxyHooks {
  /**
   * Called when the adapter accepts the client's upgrade and starts piping to the upstream (which may
   * still fail to open); the returned cleanup runs exactly once when the tunnel ends, either way.
   * The adapter supplies a disconnect callback for routes bound to another connection's lifetime.
   */
  readonly onConnect?: (disconnect?: () => void) => (() => void) | void;
}
const wsProxyHooks = new WeakMap<Response, PacWebSocketProxyHooks>();
export const pacWebSocketProxyHooks = (response: Response): PacWebSocketProxyHooks | undefined =>
  wsProxyHooks.get(response);

/**
 * `compress: false` turns permessage-deflate off toward the viewer, for streams that are already
 * compressed (VNC, images): deflating them again only costs CPU and queues writes in zlib.
 */
export const pacWebSocketProxy = (
  url: string,
  headers: Record<string, string> = {},
  options: { readonly compress?: boolean } & PacWebSocketProxyHooks = {},
): Response => {
  const response = new Response(null, {
    status: 200,
    headers: {
      [PAC_WS_PROXY_HEADER]: JSON.stringify({
        url,
        headers,
        ...(options.compress === false ? { compress: false } : {}),
      }),
    },
  });
  if (options.onConnect) wsProxyHooks.set(response, { onConnect: options.onConnect });
  return response;
};

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

export const pacError = (
  status: number,
  error: string,
  text: string | ErrorTemplate,
  details?: unknown,
): Response => {
  const message = typeof text === "string" ? text : text.original;
  const body = { error, message, ...(details === undefined ? {} : { details }) };
  return rememberFailure(json(body, status), body, text);
};
