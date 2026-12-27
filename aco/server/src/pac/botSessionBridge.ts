// oxlint-disable effecttsgo/node-builtin-import -- Adapter bridging plain PAC runtime session calls into Effect T3 services.
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  GitRefName,
  MessageId,
  ProjectId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import type {
  PacBotDispatch,
  PacPendingRequest,
  PacPermissionMode,
  PacSessionEngine,
  PacSessionLaunchInput,
  PacSessionLaunchResult,
  PacSessionSnapshot,
  PacT3Access,
} from "@t3tools/pac-aco-runtime/module.ts";
import { PacHttpError } from "@t3tools/pac-aco-runtime/util.ts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
} from "../orchestration-v2/DispatchModeLimit.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const MODE_ORDER: readonly PacPermissionMode[] = [
  "supervised",
  "auto-accept-edits",
  "auto",
  "full-access",
];

const ENGINE_ALIASES: Record<string, string> = {
  claude: "claudeAgent",
  "claude-code": "claudeAgent",
  claudecode: "claudeAgent",
  claude_code: "claudeAgent",
  codex: "codex",
  pacli: "pacli",
  pi: "pi",
  antigravity: "antigravity",
  gemini: "gemini",
  cursor: "cursor",
  opencode: "opencode",
};

const ACTIVE_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export function toPacPermissionMode(mode: RuntimeMode): PacPermissionMode {
  return mode === "approval-required" ? "supervised" : mode;
}

export function toT3RuntimeMode(mode: PacPermissionMode): RuntimeMode {
  return mode === "supervised" ? "approval-required" : mode;
}

function clampPacMode(
  desired: PacPermissionMode,
  ceiling: PacPermissionMode | undefined,
): PacPermissionMode {
  if (!ceiling) return desired;
  return MODE_ORDER.indexOf(desired) > MODE_ORDER.indexOf(ceiling) ? ceiling : desired;
}

export function resolveSessionRuntimeMode(input: {
  requested?: PacPermissionMode;
  projectDefault?: RuntimeMode;
  ceiling?: PacPermissionMode;
  supported?: ReadonlyArray<RuntimeMode>;
}): RuntimeMode {
  const base =
    input.requested ??
    (input.projectDefault ? toPacPermissionMode(input.projectDefault) : undefined) ??
    input.ceiling ??
    "supervised";
  const capped = clampPacMode(base, input.ceiling);
  const supported = input.supported;
  if (!supported || supported.length === 0) return toT3RuntimeMode(capped);
  const direct = toT3RuntimeMode(capped);
  if (supported.includes(direct)) return direct;
  const maxRank = MODE_ORDER.indexOf(capped);
  for (let i = maxRank; i >= 0; i--) {
    const candidate = toT3RuntimeMode(MODE_ORDER[i]!);
    if (supported.includes(candidate)) return candidate;
  }
  throw new PacHttpError(403, "forbidden", "该引擎不支持当前审批上限内的运行模式。");
}

function isUsableProvider(provider: ServerProvider) {
  return (
    provider.enabled &&
    provider.installed &&
    provider.status === "ready" &&
    provider.auth.status !== "unauthenticated" &&
    isProviderAvailable(provider) &&
    provider.models.length > 0
  );
}

function matchProvider(
  providers: ReadonlyArray<ServerProvider>,
  query: string,
): ServerProvider | undefined {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const alias = ENGINE_ALIASES[lower];
  return (
    providers.find((p) => p.instanceId === trimmed) ??
    providers.find((p) => p.instanceId.toLowerCase() === lower) ??
    (alias ? providers.find((p) => p.instanceId === alias || p.driver === alias) : undefined) ??
    providers.find((p) => p.driver.toLowerCase() === lower) ??
    providers.find((p) => (p.displayName ?? "").toLowerCase() === lower)
  );
}

function defaultModelOf(provider: ServerProvider): string | undefined {
  return (
    provider.models.find((m) => m.isDefault)?.slug ??
    provider.models.find((m) => !m.isLegacy)?.slug ??
    provider.models[0]?.slug
  );
}

function resolveModelSlug(provider: ServerProvider, requested: string | undefined): string {
  if (!requested) {
    const fallback = defaultModelOf(provider);
    if (!fallback) {
      throw new PacHttpError(400, "invalid_argument", `引擎 ${provider.instanceId} 没有可用模型。`);
    }
    return fallback;
  }
  const exact = provider.models.find((m) => m.slug === requested || m.aliases?.includes(requested));
  if (exact) return exact.slug;
  const ci = provider.models.find(
    (m) =>
      m.slug.toLowerCase() === requested.toLowerCase() ||
      m.aliases?.some((alias) => alias.toLowerCase() === requested.toLowerCase()),
  );
  if (ci) return ci.slug;
  const sample = provider.models
    .slice(0, 8)
    .map((m) => m.slug)
    .join(", ");
  throw new PacHttpError(
    400,
    "invalid_argument",
    `引擎 ${provider.instanceId} 不支持模型「${requested}」。可用模型示例：${sample || "(无)"}`,
  );
}

function fallbackTitleFromPrompt(prompt: string): string {
  const firstLine = prompt
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find(Boolean);
  const text = (firstLine ?? "New Session").replace(/\s+/gu, " ");
  return text.length <= 64 ? text : `${text.slice(0, 63)}…`;
}

function deriveSessionStatus(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
  pendingRequests: readonly PacPendingRequest[],
): PacSessionSnapshot["status"] {
  if (pendingRequests.length > 0) return "waiting";
  const latest = projection.runs[projection.runs.length - 1];
  if (!latest) return "idle";
  if (ACTIVE_RUN_STATUSES.has(latest.status)) return "running";
  if (latest.status === "completed") return "completed";
  if (latest.status === "failed") return "failed";
  if (latest.status === "interrupted" || latest.status === "cancelled") return "interrupted";
  return "idle";
}

function toSessionEngine(
  provider: ServerProvider,
  defaultInstanceId: string | undefined,
): PacSessionEngine {
  const defaultModel = defaultModelOf(provider);
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    name: provider.displayName ?? provider.instanceId,
    ...(defaultModel ? { defaultModel } : {}),
    models: provider.models.slice(0, 24).map((m) => m.slug),
    supportedRuntimeModes: (
      provider.supportedRuntimeModes ?? [
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ]
    ).map(toPacPermissionMode),
    ...(defaultInstanceId === provider.instanceId ? { projectDefault: true } : {}),
  };
}

export interface BotSessionBridgeDeps {
  run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  threadManagement: Option.Option<ThreadManagement.ThreadManagementService["Service"]>;
  threadLaunch: Option.Option<ThreadLaunch.ThreadLaunchService["Service"]>;
  projectService: Option.Option<ProjectService.ProjectService["Service"]>;
  providerRegistry: Option.Option<ProviderRegistry.ProviderRegistry["Service"]>;
  serverSettings: Option.Option<ServerSettings.ServerSettingsService["Service"]>;
  gitVcs: Option.Option<GitVcsDriver.GitVcsDriver["Service"]>;
  pendingRequestsOf: (
    projection: Pick<OrchestrationV2ThreadProjection, "runtimeRequests" | "turnItems">,
  ) => PacPendingRequest[];
}

export function createBotSessionBridge(
  deps: BotSessionBridgeDeps,
): Required<
  Pick<
    PacT3Access,
    "listSessionEngines" | "launchSession" | "readSession" | "sendThreadMessage" | "interruptThread"
  >
> {
  const loadProviders = async (): Promise<ReadonlyArray<ServerProvider>> => {
    if (Option.isNone(deps.providerRegistry)) return [];
    return deps.run(deps.providerRegistry.value.getProviders);
  };

  const loadTargets = async (projectId?: string) => {
    const id = projectId ? ProjectId.make(projectId) : null;
    const project =
      id && Option.isSome(deps.projectService)
        ? Option.getOrUndefined(await deps.run(deps.projectService.value.getById(id)))
        : undefined;
    if (id && (!project || project.archivedAt)) {
      throw new PacHttpError(404, "not_found", "未找到指定的 PAC 项目。");
    }
    if (Option.isNone(deps.serverSettings)) {
      throw new PacHttpError(503, "unavailable", "无法确认项目的引擎设置。");
    }
    const settings = resolveProjectSettings(
      await deps.run(deps.serverSettings.value.getSettings),
      id,
      project,
    ).settings;
    const providers = (await loadProviders()).filter(
      (provider) =>
        isUsableProvider(provider) &&
        resolveProjectProviderInstanceEnabled(settings, id, provider.instanceId),
    );
    const selection = resolveNewThreadModelSelection({
      defaultSelection: settings.defaultModelSelection,
      fallbackSelection: settings.fallbackModelSelection,
      providers,
      settings,
      projectId: id,
      now: DateTime.toEpochMillis(await deps.run(DateTime.now)),
    }).selection;
    return { project, settings, providers, selection };
  };

  const resolveBaseRef = async (workspaceRoot: string) => {
    if (Option.isNone(deps.gitVcs)) return GitRefName.make("HEAD");
    const git = deps.gitVcs.value;
    const remoteDefault = await deps.run(
      git.resolvePrimaryRemoteName(workspaceRoot).pipe(
        Effect.flatMap((remoteName) =>
          git
            .resolveDefaultBranchName(workspaceRoot, remoteName)
            .pipe(
              Effect.map((branch) =>
                branch === null ? null : GitRefName.make(`${remoteName}/${branch}`),
              ),
            ),
        ),
        Effect.orElseSucceed(() => null),
      ),
    );
    return remoteDefault ?? GitRefName.make("HEAD");
  };

  const listSessionEngines: NonNullable<PacT3Access["listSessionEngines"]> = async (projectId) => {
    const { providers, selection } = await loadTargets(projectId);
    return providers.map((provider) => toSessionEngine(provider, selection?.instanceId));
  };

  const launchSession: NonNullable<PacT3Access["launchSession"]> = async (
    input: PacSessionLaunchInput,
  ): Promise<PacSessionLaunchResult> => {
    if (Option.isNone(deps.threadLaunch) || Option.isNone(deps.projectService)) {
      throw new PacHttpError(503, "unavailable", "Session 启动服务当前不可用。");
    }
    const { project, settings, providers, selection } = await loadTargets(input.projectId);
    if (!project) throw new PacHttpError(404, "not_found", "未找到指定的 PAC 项目。");
    const projectId = project.id;
    const provider = input.engine
      ? matchProvider(providers, input.engine)
      : selection
        ? providers.find((p) => p.instanceId === selection.instanceId)
        : providers[0];
    if (!provider) {
      throw new PacHttpError(
        503,
        "unavailable",
        `引擎「${input.engine ?? selection?.instanceId ?? "默认"}」在当前项目未启用或未就绪，请检查安装与登录状态。可用引擎：${providers.map((p) => p.instanceId).join(", ") || "(无)"}`,
      );
    }
    const modelSelection: ModelSelection =
      !input.engine && !input.model && selection
        ? selection
        : { instanceId: provider.instanceId, model: resolveModelSlug(provider, input.model) };

    const runtimeMode = resolveSessionRuntimeMode({
      ...(input.runtimeMode ? { requested: input.runtimeMode } : {}),
      ...(settings.defaultRuntimeMode ? { projectDefault: settings.defaultRuntimeMode } : {}),
      ...(input.maxRuntimeMode ? { ceiling: input.maxRuntimeMode } : {}),
      ...(provider.supportedRuntimeModes ? { supported: provider.supportedRuntimeModes } : {}),
    });

    const workspaceStrategy: ThreadLaunch.ThreadLaunchWorkspaceStrategy =
      input.worktree === true
        ? {
            type: "worktree",
            baseRef: await resolveBaseRef(project.workspaceRoot),
            ...(settings.newWorktreesStartFromOrigin !== undefined
              ? { startFromOrigin: settings.newWorktreesStartFromOrigin }
              : {}),
          }
        : { type: "root" };

    const key = input.requestId ?? NodeCrypto.randomUUID();
    const commandId = CommandId.make(`pac:bot-session:${key}`);
    const messageId = MessageId.make(`pac-bot-session-msg-${key}`);
    const threadId = input.requestId ? ThreadId.make(`pac-session-${key}`) : undefined;
    const title = input.title?.trim() || fallbackTitleFromPrompt(input.prompt);

    let launched: Awaited<ReturnType<typeof deps.run<ThreadLaunch.ThreadLaunchResult, unknown>>>;
    try {
      launched = await deps.run(
        deps.threadLaunch.value.launch({
          commandId,
          ...(threadId ? { threadId } : {}),
          projectId,
          title,
          generateTitle: !input.createOnly && !input.title?.trim(),
          ...(input.title?.trim() ? { titleRenamed: true } : {}),
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          workspaceStrategy,
          ...(!input.createOnly && {
            initialMessage: {
              messageId,
              text: input.prompt,
              attachments: [],
            },
          }),
          createdBy: "agent",
          creationSource: "mcp",
        }),
      );
    } catch (error) {
      if (error instanceof PacHttpError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new PacHttpError(500, "launch_failed", `无法启动 PAC Session：${reason}`);
    }

    const projection = launched.projection;
    const pendingRequests = deps.pendingRequestsOf(projection);
    const resolvedProvider = providers.find(
      (p) => p.instanceId === projection.thread.modelSelection.instanceId,
    );

    return {
      sessionId: projection.thread.id,
      projectId: projection.thread.projectId,
      title: projection.thread.title,
      engine: projection.thread.modelSelection.instanceId,
      driver: resolvedProvider?.driver ?? projection.thread.modelSelection.instanceId,
      model: projection.thread.modelSelection.model,
      runtimeMode: toPacPermissionMode(projection.thread.runtimeMode),
      branch: projection.thread.branch,
      worktreePath: projection.thread.worktreePath,
      status: deriveSessionStatus(projection, pendingRequests),
    };
  };

  const readSession: NonNullable<PacT3Access["readSession"]> = async (sessionId, options) => {
    if (Option.isNone(deps.threadManagement)) return undefined;
    const projection = await deps
      .run(
        deps.threadManagement.value.getThreadRecords(ThreadId.make(sessionId), [
          "runs",
          "messages",
          "runtimeRequests",
          "turnItems",
        ]),
      )
      .catch(() => undefined);
    if (!projection || projection.thread.deletedAt !== null) return undefined;
    const runId = options?.runId;
    const runs = runId ? projection.runs.filter((run) => run.id === runId) : projection.runs;
    if (runId && !runs.length) return undefined;
    // A finished run has no pending requests. A later turn may already be waiting.
    const pendingRequests = runId ? [] : deps.pendingRequestsOf(projection);
    const providers = await loadProviders();
    const provider = providers.find(
      (p) => p.instanceId === projection.thread.modelSelection.instanceId,
    );
    const limit = Math.min(Math.max(options?.limit ?? 8, 1), 30);
    const messages = projection.messages
      .filter(
        (m): m is typeof m & { role: "user" | "assistant" } =>
          (!runId || m.runId === runId) &&
          !m.streaming &&
          (m.role === "user" || m.role === "assistant") &&
          m.text.trim().length > 0,
      )
      .slice(-limit)
      .map((m) => ({
        messageId: m.id,
        role: m.role,
        text: m.text,
        createdAt: DateTime.formatIso(m.createdAt),
      }));
    const latestRun = runs.at(-1);
    const activeRun = [...runs].reverse().find((run) => ACTIVE_RUN_STATUSES.has(run.status));
    const failedErrorItem =
      latestRun?.status === "failed"
        ? [...projection.turnItems]
            .reverse()
            .find((item) => item.runId === latestRun.id && item.type === "error")
        : undefined;
    const latestRunError =
      failedErrorItem?.type === "error" ? failedErrorItem.failure.message : undefined;

    return {
      sessionId: projection.thread.id,
      projectId: projection.thread.projectId,
      title: projection.thread.title,
      engine: projection.thread.modelSelection.instanceId,
      ...(provider ? { driver: provider.driver } : {}),
      model: projection.thread.modelSelection.model,
      runtimeMode: toPacPermissionMode(projection.thread.runtimeMode),
      branch: projection.thread.branch,
      worktreePath: projection.thread.worktreePath,
      status: deriveSessionStatus({ runs }, pendingRequests),
      ...(activeRun ? { activeRunId: activeRun.id } : {}),
      ...(latestRun ? { latestRunId: latestRun.id } : {}),
      ...(latestRunError ? { latestRunError } : {}),
      pendingRequests,
      messages,
      updatedAt: DateTime.formatIso(projection.thread.updatedAt),
    };
  };

  const dispatchTarget = async (threadId: string, bot?: PacBotDispatch) => {
    if (Option.isNone(deps.threadManagement)) {
      throw new PacHttpError(503, "unavailable", "Thread management is unavailable.");
    }
    const threads = deps.threadManagement.value;
    const { thread } = await deps.run(threads.getThreadRecords(ThreadId.make(threadId), []));
    const limit = bot && {
      runtimeMode: toT3RuntimeMode(bot.maxRuntimeMode),
      interactionMode: "default" as const,
    };
    if (
      bot &&
      limit &&
      (thread.projectId !== bot.projectId ||
        thread.linkOrigin ||
        exceededDispatchModeLimit(limit, thread))
    ) {
      throw new PacHttpError(403, "forbidden", "目标 Session 超出当前 Bot 的项目或审批范围。");
    }
    const dispatch = <A, E>(effect: Effect.Effect<A, E>) =>
      deps.run(limit ? Effect.provideService(effect, DispatchModeLimit, limit) : effect);
    return { threads, thread, dispatch };
  };

  const sendThreadMessage: NonNullable<PacT3Access["sendThreadMessage"]> = async (
    threadId,
    message,
    bot,
  ) => {
    const { threads, thread, dispatch } = await dispatchTarget(threadId, bot);
    await dispatch(
      threads.sendToThread({
        projectId: thread.projectId,
        threadId: thread.id,
        commandId: CommandId.make(`pac:session:send:${NodeCrypto.randomUUID()}`),
        messageId: MessageId.make(`pac-session-msg-${NodeCrypto.randomUUID()}`),
        text: message,
        attachments: [],
        mode: "auto",
        createdBy: bot ? "agent" : "user",
        creationSource: bot ? "mcp" : "web",
      }),
    );
  };

  const interruptThread: NonNullable<PacT3Access["interruptThread"]> = async (threadId, bot) => {
    const { threads, thread, dispatch } = await dispatchTarget(threadId, bot);
    await dispatch(
      threads.interruptThread({
        projectId: thread.projectId,
        threadId: thread.id,
        commandId: CommandId.make(`pac:session:stop:${NodeCrypto.randomUUID()}`),
        reason: bot ? "Stopped by PAC Session tool" : "Stopped from PAC Space control capsule",
      }),
    );
  };

  return {
    listSessionEngines,
    launchSession,
    readSession,
    sendThreadMessage,
    interruptThread,
  };
}

export const makeBotSessionBridge = Effect.fn("pac.makeBotSessionBridge")(function* (
  pendingRequestsOf: BotSessionBridgeDeps["pendingRequestsOf"],
) {
  const context = yield* Effect.context<never>();
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromiseWith(context)(effect);
  const threadManagement = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const threadLaunch = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
  const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const gitVcs = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  return createBotSessionBridge({
    run,
    threadManagement,
    threadLaunch,
    projectService,
    providerRegistry,
    serverSettings,
    gitVcs,
    pendingRequestsOf,
  });
});
