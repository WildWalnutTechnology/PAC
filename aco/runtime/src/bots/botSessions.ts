// oxlint-disable effecttsgo/node-builtin-import -- plain TypeScript PAC runtime module outside Effect.
import * as NodeCrypto from "node:crypto";
import * as NodeTimers from "node:timers";

import type {
  PacCaller,
  PacPermissionMode,
  PacProject,
  PacRuntimeContext,
  PacSessionSnapshot,
  PacTool,
} from "../module.ts";
import type { SpaceBotSessions } from "../space/module.ts";
import { PacHttpError } from "../util.ts";
import { currentHomeBot } from "./homeIdentity.ts";
import type { BotSessionDelivery, BotSessionRecord, BotStore } from "./store.ts";

const MODE_RANK: Record<PacPermissionMode, number> = {
  supervised: 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

const VALID_MODES = new Set<string>(Object.keys(MODE_RANK));

export function botApprovalCeiling(approvalModes: readonly string[]): PacPermissionMode {
  if (!approvalModes.length) return "supervised";
  let ceiling: PacPermissionMode = "full-access";
  for (const mode of approvalModes) {
    const mapped: PacPermissionMode =
      mode === "full"
        ? "full-access"
        : mode === "auto"
          ? "auto"
          : mode === "edits"
            ? "auto-accept-edits"
            : "supervised";
    if (MODE_RANK[mapped] < MODE_RANK[ceiling]) ceiling = mapped;
  }
  return ceiling;
}

export function clampPermissionMode(
  requested: PacPermissionMode,
  ceiling: PacPermissionMode,
): { mode: PacPermissionMode; capped: boolean } {
  return MODE_RANK[requested] > MODE_RANK[ceiling]
    ? { mode: ceiling, capped: true }
    : { mode: requested, capped: false };
}

function normalizePath(value: string) {
  return value.replace(/\/+$/u, "");
}

function requireBotCaller(caller: PacCaller): PacCaller & { botId: string } {
  if (caller.kind !== "bot" || !caller.botId) {
    throw new PacHttpError(403, "forbidden", "只有 Bot 可以调用 PAC Session 工具。");
  }
  return caller as PacCaller & { botId: string };
}

function optionalString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new PacHttpError(400, "invalid_argument", `${field} 必须是字符串。`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) {
    throw new PacHttpError(400, "invalid_argument", `${field} 长度不能超过 ${max} 字符。`);
  }
  return trimmed;
}

function requiredString(value: unknown, field: string, max: number): string {
  const text = optionalString(value, field, max);
  if (!text) {
    throw new PacHttpError(400, "invalid_argument", `必须提供非空的 ${field}。`);
  }
  return text;
}

function summarizeMessage(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function formatSnapshot(snapshot: PacSessionSnapshot, record?: BotSessionRecord) {
  return {
    sessionId: snapshot.sessionId,
    projectId: snapshot.projectId,
    title: snapshot.title,
    engine: snapshot.engine,
    ...(snapshot.driver ? { driver: snapshot.driver } : {}),
    model: snapshot.model,
    ...(snapshot.effort ? { effort: snapshot.effort } : {}),
    runtimeMode: snapshot.runtimeMode,
    branch: snapshot.branch,
    worktreePath: snapshot.worktreePath,
    status: snapshot.status,
    ...(snapshot.activeRunId ? { activeRunId: snapshot.activeRunId } : {}),
    ...(snapshot.latestRunId ? { latestRunId: snapshot.latestRunId } : {}),
    ...(snapshot.latestRunError ? { latestRunError: snapshot.latestRunError } : {}),
    ...(record ? { launchedByBotId: record.botId, notifyOnComplete: record.notifyOnComplete } : {}),
    pendingRequests: snapshot.pendingRequests,
    messages: snapshot.messages.map((message) => ({
      messageId: message.messageId,
      role: message.role,
      text: summarizeMessage(message.text, 4000),
      ...(message.createdAt ? { createdAt: message.createdAt } : {}),
    })),
    ...(snapshot.updatedAt ? { updatedAt: snapshot.updatedAt } : {}),
  };
}

export interface BotSessionNotifier {
  send(
    homeBotId: string,
    text: string,
    options?: {
      threadId?: string;
      answer?: "never";
      sendId?: string;
      validateTarget?: () => boolean;
    },
  ): Promise<void>;
}

async function resolveProject(
  ctx: PacRuntimeContext,
  store: BotStore,
  caller: PacCaller & { botId: string },
  requested?: string,
): Promise<PacProject> {
  const projects = (await ctx.projects?.()) ?? [];
  if (!projects.length) {
    throw new PacHttpError(
      404,
      "not_found",
      "当前电脑还没有已注册的 PAC 项目，请先在工作区添加项目。",
    );
  }
  if (caller.spaceProjectId) {
    const spaceProject = projects.find((p) => p.id === caller.spaceProjectId);
    if (!spaceProject) {
      throw new PacHttpError(404, "not_found", "当前 Space 关联的项目不可用。");
    }
    if (requested) {
      const normalized = normalizePath(requested);
      const matches =
        requested === spaceProject.id ||
        normalized === normalizePath(spaceProject.path) ||
        requested === spaceProject.title;
      if (!matches) {
        throw new PacHttpError(
          403,
          "forbidden",
          "在 Space 任务中只能在当前 Space 项目开启 Session。",
        );
      }
    }
    return spaceProject;
  }

  if (requested) {
    const byId = projects.find((p) => p.id === requested);
    if (byId) return byId;
    const normalized = normalizePath(requested);
    const byPath = projects.find((p) => normalizePath(p.path) === normalized);
    if (byPath) return byPath;
    const byTitle = projects.filter((p) => p.title.toLowerCase() === requested.toLowerCase());
    if (byTitle.length === 1) return byTitle[0]!;
    throw new PacHttpError(
      404,
      "not_found",
      `未找到项目「${requested}」，请先调用 pac_session_targets 查看可用项目。`,
    );
  }

  const bot = store.getBot(caller.botId);
  if (bot?.defaultProjectPath) {
    const normalized = normalizePath(bot.defaultProjectPath);
    const byDefault = projects.find((p) => normalizePath(p.path) === normalized);
    if (byDefault) return byDefault;
  }
  if (projects.length === 1) return projects[0]!;
  throw new PacHttpError(
    400,
    "invalid_argument",
    "请指定 projectId（可先调用 pac_session_targets 查看可用项目列表）。",
  );
}

export function createBotSessionTools(ctx: PacRuntimeContext, getStore: () => BotStore): PacTool[] {
  const requireOwnedSession = (caller: PacCaller & { botId: string }, sessionId: string) => {
    const record = getStore().getBotSession(sessionId);
    if (!record || record.botId !== caller.botId) {
      throw new PacHttpError(403, "forbidden", "只能操作由当前 Bot 发起的 PAC Session。");
    }
    if (caller.spaceProjectId && record.projectId !== caller.spaceProjectId) {
      throw new PacHttpError(403, "forbidden", "该 Session 不属于当前 Space 项目。");
    }
    return record;
  };

  return [
    {
      name: "pac_session_targets",
      readOnly: true,
      description:
        "列出当前 Bot 可用于开启 PAC Session 的项目（projectId、标题、路径）以及可用引擎、模型（如 Claude Code、Codex、Pacli 等）和各模型的思考程度（efforts）。在工作区和 Space 中开启 Session 前可先调用。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          projectId: { type: "string" },
        },
      },
      async handler(args, caller) {
        const botCaller = requireBotCaller(caller);
        const allProjects = (await ctx.projects?.()) ?? [];
        const projects = botCaller.spaceProjectId
          ? allProjects.filter((p) => p.id === botCaller.spaceProjectId)
          : allProjects;
        const requested = optionalString(args.projectId, "projectId", 512);
        let defaultProjectId = botCaller.spaceProjectId;
        if (!defaultProjectId && requested) {
          defaultProjectId = projects.find(
            (p) => p.id === requested || normalizePath(p.path) === normalizePath(requested),
          )?.id;
        }
        if (!defaultProjectId) {
          const defaultPath = getStore().getBot(botCaller.botId)?.defaultProjectPath;
          if (defaultPath) {
            defaultProjectId = projects.find(
              (p) => normalizePath(p.path) === normalizePath(defaultPath),
            )?.id;
          } else if (projects.length === 1) {
            defaultProjectId = projects[0]!.id;
          }
        }
        const engines = (await ctx.t3?.listSessionEngines?.(defaultProjectId)) ?? [];
        return {
          projects,
          defaultProjectId: defaultProjectId ?? null,
          approvalCeiling: botCaller.botApprovalCeiling ?? "supervised",
          engines,
        };
      },
    },
    {
      name: "pac_session_start",
      readOnly: false,
      approval: "by-policy",
      description:
        "在指定 PAC 项目中开启一个新的 PAC Session 并立即派发任务。该 Session 会直接显示在用户的工作区侧栏和项目 Space 中，用户可实时查看过程、代码变更与审批卡片。默认完成后会自动通知当前对话。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["prompt"],
        properties: {
          projectId: {
            type: "string",
            description: "目标项目 ID、路径或名称；Space 任务或已绑定默认项目时可省略。",
          },
          prompt: {
            type: "string",
            maxLength: 16000,
            description: "发给新 Session 的清晰任务描述与完成标准。",
          },
          title: {
            type: "string",
            maxLength: 120,
            description: "Session 标题，省略时自动根据任务内容生成。",
          },
          engine: {
            type: "string",
            maxLength: 120,
            description:
              "可选引擎实例 ID 或驱动名（如 claude、codex、pacli、antigravity）；省略使用项目默认引擎。",
          },
          model: {
            type: "string",
            maxLength: 200,
            description: "可选模型 ID；省略使用该引擎的默认模型。",
          },
          effort: {
            type: "string",
            maxLength: 60,
            description:
              "可选思考程度，取 pac_session_targets 中该模型 efforts 的值；省略使用默认值。",
          },
          worktree: {
            type: "boolean",
            description: "是否新建独立 Git worktree 运行（并行改代码避免冲突时设为 true）。",
          },
          runtimeMode: {
            type: "string",
            enum: ["supervised", "auto-accept-edits", "auto", "full-access"],
            description: "期望的审批模式，不可超过当前 Bot 自身的权限上限。",
          },
          notifyOnComplete: {
            type: "boolean",
            description: "Session 本轮结束时是否自动回传通知当前 Bot 对话，默认 true。",
          },
          requestId: {
            type: "string",
            pattern: "^[A-Za-z0-9_-]{1,128}$",
            description: "可选幂等键，重试同一派发时复用原值避免重复开 Session。",
          },
        },
      },
      async handler(args, caller) {
        const botCaller = requireBotCaller(caller);
        if (!ctx.t3?.launchSession) {
          throw new PacHttpError(503, "unavailable", "当前 ACO 服务端不支持开启 PAC Session。");
        }
        const store = getStore();
        const project = await resolveProject(
          ctx,
          store,
          botCaller,
          optionalString(args.projectId, "projectId", 512),
        );
        const prompt = requiredString(args.prompt, "prompt", 16000);
        if (/<!--\s*pac:\s*task=/iu.test(prompt)) {
          throw new PacHttpError(400, "invalid_argument", "prompt 不能包含内部任务保留标记。");
        }
        const title = optionalString(args.title, "title", 120);
        const engine = optionalString(args.engine, "engine", 120);
        const model = optionalString(args.model, "model", 200);
        const effort = optionalString(args.effort, "effort", 60);
        const requestId = optionalString(args.requestId, "requestId", 128);
        if (requestId && !/^[A-Za-z0-9_-]{1,128}$/u.test(requestId)) {
          throw new PacHttpError(400, "invalid_argument", "requestId 格式无效。");
        }
        if (args.worktree !== undefined && typeof args.worktree !== "boolean") {
          throw new PacHttpError(400, "invalid_argument", "worktree 必须是布尔值。");
        }
        if (args.notifyOnComplete !== undefined && typeof args.notifyOnComplete !== "boolean") {
          throw new PacHttpError(400, "invalid_argument", "notifyOnComplete 必须是布尔值。");
        }

        const ceiling = botCaller.botApprovalCeiling ?? "supervised";
        let requestedMode: PacPermissionMode | undefined;
        let cappedByBotApproval = false;
        if (args.runtimeMode !== undefined) {
          if (typeof args.runtimeMode !== "string" || !VALID_MODES.has(args.runtimeMode)) {
            throw new PacHttpError(400, "invalid_argument", "无效的 runtimeMode。");
          }
          const clamped = clampPermissionMode(args.runtimeMode as PacPermissionMode, ceiling);
          requestedMode = clamped.mode;
          cappedByBotApproval = clamped.capped;
        }

        // Tool arguments cannot opt a normal Bot into the supervisor's create-only path.
        const createOnly = botCaller.createEmptySession === true;
        if (
          createOnly &&
          (!title ||
            !botCaller.spaceProjectId ||
            !botCaller.homeThreadId ||
            botCaller.approved !== "pac_session_start")
        )
          throw new PacHttpError(403, "forbidden", "需要已确认的主管计划。");
        const launched = await ctx.t3.launchSession({
          projectId: project.id,
          prompt: createOnly ? "" : prompt,
          ...(createOnly && { createOnly: true }),
          ...(title ? { title } : {}),
          ...(engine ? { engine } : {}),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(requestedMode ? { runtimeMode: requestedMode } : {}),
          maxRuntimeMode: ceiling,
          ...(args.worktree !== undefined ? { worktree: args.worktree } : {}),
          ...(requestId
            ? {
                requestId: NodeCrypto.createHash("sha256")
                  .update(JSON.stringify([botCaller.botId, project.id, requestId]))
                  .digest("base64url"),
              }
            : {}),
        });

        const notifyOnComplete = !createOnly && args.notifyOnComplete !== false;
        store.recordBotSession({
          sessionId: launched.sessionId,
          botId: botCaller.botId,
          projectId: project.id,
          ...(botCaller.spaceProjectId ? { spaceProjectId: botCaller.spaceProjectId } : {}),
          ...(botCaller.homeBotId ? { homeBotId: botCaller.homeBotId } : {}),
          ...(botCaller.homeThreadId ? { homeThreadId: botCaller.homeThreadId } : {}),
          title: launched.title,
          engine: launched.engine,
          model: launched.model,
          notifyOnComplete,
        });

        const spaceAssigned =
          ctx
            .getService<SpaceBotSessions>("space")
            ?.assignSession(project, launched.sessionId, botCaller.botId) === true;

        return {
          ...launched,
          projectTitle: project.title,
          projectPath: project.path,
          notifyOnComplete,
          cappedByBotApproval,
          spaceAssigned,
          visibleIn: ["workspace", "space"],
        };
      },
    },
    {
      name: "pac_session_list",
      readOnly: true,
      description: "列出当前 Bot 发起的 PAC Session 及其最新状态，便于继续跟进或避免重复开会话。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          projectId: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
      },
      async handler(args, caller) {
        const botCaller = requireBotCaller(caller);
        const requestedProject = optionalString(args.projectId, "projectId", 512);
        const projectId = botCaller.spaceProjectId ?? requestedProject;
        if (
          botCaller.spaceProjectId &&
          requestedProject &&
          requestedProject !== botCaller.spaceProjectId
        ) {
          throw new PacHttpError(
            403,
            "forbidden",
            "在 Space 任务中只能查看当前 Space 项目的 Session。",
          );
        }
        const limit =
          typeof args.limit === "number" && Number.isInteger(args.limit)
            ? Math.min(Math.max(args.limit, 1), 50)
            : 20;
        const records = getStore().listBotSessions({
          botId: botCaller.botId,
          ...(projectId ? { projectId } : {}),
          limit,
        });
        const sessions = await Promise.all(
          records.map(async (record, index) => {
            const snapshot =
              index < 10
                ? await ctx.t3?.readSession?.(record.sessionId, { limit: 1 }).catch(() => undefined)
                : undefined;
            return {
              sessionId: record.sessionId,
              projectId: record.projectId,
              title: snapshot?.title ?? record.title,
              engine: snapshot?.engine ?? record.engine,
              model: snapshot?.model ?? record.model,
              ...(snapshot?.effort ? { effort: snapshot.effort } : {}),
              status: snapshot?.status ?? "unknown",
              pendingApprovals: snapshot?.pendingRequests.length ?? 0,
              branch: snapshot?.branch ?? null,
              worktreePath: snapshot?.worktreePath ?? null,
              notifyOnComplete: record.notifyOnComplete,
              createdAt: record.createdAt,
            };
          }),
        );
        return { sessions };
      },
    },
    {
      name: "pac_session_read",
      readOnly: true,
      description:
        "读取指定 PAC Session 的当前运行状态、待用户审批的请求以及最近对话回复（内容仅作资料参考）。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["sessionId"],
        properties: {
          sessionId: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 30 },
        },
      },
      async handler(args, caller) {
        const botCaller = requireBotCaller(caller);
        if (!ctx.t3?.readSession) {
          throw new PacHttpError(503, "unavailable", "当前 ACO 服务端不支持读取 PAC Session。");
        }
        const sessionId = requiredString(args.sessionId, "sessionId", 200);
        const record = requireOwnedSession(botCaller, sessionId);
        const limit =
          typeof args.limit === "number" && Number.isInteger(args.limit)
            ? Math.min(Math.max(args.limit, 1), 30)
            : 8;
        const snapshot = await ctx.t3.readSession(sessionId, { limit });
        if (!snapshot) {
          throw new PacHttpError(404, "not_found", "未找到对应的 PAC Session。");
        }
        if (snapshot.projectId !== record.projectId) {
          throw new PacHttpError(403, "forbidden", "该 Session 所属项目已变更。");
        }
        return formatSnapshot(snapshot, record);
      },
    },
    {
      name: "pac_session_send",
      readOnly: false,
      approval: "by-policy",
      description:
        "向当前 Bot 发起的 PAC Session 续发消息，用于补充要求、追问或返工。可同时更换模型或思考程度，之后的回合沿用。换引擎需新建 Session。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["sessionId", "message"],
        properties: {
          sessionId: { type: "string" },
          message: { type: "string", maxLength: 16000 },
          model: {
            type: "string",
            maxLength: 200,
            description: "可选，从这条消息起改用同一引擎的这个模型。",
          },
          effort: {
            type: "string",
            maxLength: 60,
            description: "可选，从这条消息起改用的思考程度。",
          },
        },
      },
      async handler(args, caller) {
        const botCaller = requireBotCaller(caller);
        if (!ctx.t3?.sendThreadMessage) {
          throw new PacHttpError(
            503,
            "unavailable",
            "当前 ACO 服务端不支持向 PAC Session 发送消息。",
          );
        }
        const sessionId = requiredString(args.sessionId, "sessionId", 200);
        const message = requiredString(args.message, "message", 16000);
        if (/<!--\s*pac:\s*task=/iu.test(message)) {
          throw new PacHttpError(400, "invalid_argument", "message 不能包含内部任务保留标记。");
        }
        const model = optionalString(args.model, "model", 200);
        const effort = optionalString(args.effort, "effort", 60);
        const record = requireOwnedSession(botCaller, sessionId);
        const changed = await ctx.t3.sendThreadMessage(
          sessionId,
          message,
          {
            projectId: record.projectId,
            maxRuntimeMode: botCaller.botApprovalCeiling ?? "supervised",
          },
          { ...(model && { model }), ...(effort && { effort }) },
        );
        const snapshot = await ctx.t3.readSession?.(sessionId, { limit: 2 }).catch(() => undefined);
        return {
          ok: true,
          sessionId,
          // A busy Session queues the message, so its snapshot still shows the previous choice.
          ...(changed && {
            model: changed.model,
            ...(changed.effort && { effort: changed.effort }),
          }),
          status: snapshot?.status ?? "running",
        };
      },
    },
    {
      name: "pac_session_stop",
      readOnly: false,
      approval: "by-policy",
      description: "中断当前 Bot 发起的正在运行的 PAC Session 回合。",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["sessionId"],
        properties: {
          sessionId: { type: "string" },
        },
      },
      async handler(args, caller) {
        const botCaller = requireBotCaller(caller);
        if (!ctx.t3?.interruptThread) {
          throw new PacHttpError(503, "unavailable", "当前 ACO 服务端不支持中断 PAC Session。");
        }
        const sessionId = requiredString(args.sessionId, "sessionId", 200);
        const record = requireOwnedSession(botCaller, sessionId);
        await ctx.t3.interruptThread(sessionId, {
          projectId: record.projectId,
          maxRuntimeMode: botCaller.botApprovalCeiling ?? "supervised",
        });
        return { ok: true, sessionId };
      },
    },
  ];
}

export function attachBotSessionWatcher(
  ctx: PacRuntimeContext,
  getStore: () => BotStore,
  getNotifier: () => BotSessionNotifier | undefined,
): () => void {
  const store = getStore();
  let closed = false;
  const active = new Set<string>();
  const retries = new Map<string, ReturnType<typeof NodeTimers.setTimeout>>();
  const attempt = (job: BotSessionDelivery, failures = 0) => {
    const { sessionId, runId, status } = job;
    const key = JSON.stringify([sessionId, runId]);
    if (closed || active.has(key)) return;
    NodeTimers.clearTimeout(retries.get(key));
    retries.delete(key);
    const record = store.getBotSession(sessionId);
    if (
      !record?.notifyOnComplete ||
      !record.homeBotId ||
      !record.homeThreadId ||
      record.lastNotifiedRunId === runId ||
      currentHomeBot(store, record.botId) !== record.homeBotId
    ) {
      store.finishBotSessionDelivery(job, false);
      return;
    }
    const { homeBotId, homeThreadId } = record;
    const validateTarget = () => currentHomeBot(store, record.botId) === homeBotId;
    active.add(key);
    void (async () => {
      const notifier = getNotifier();
      if (!notifier) throw new Error("Bot service unavailable");
      const snapshot = await ctx.t3?.readSession?.(sessionId, { limit: 4, runId });
      if (closed) return;
      if (!validateTarget() || (snapshot && snapshot.projectId !== record.projectId)) {
        store.finishBotSessionDelivery(job, false);
        return;
      }
      const lastAssistant = [...(snapshot?.messages ?? [])]
        .reverse()
        .find((m) => m.role === "assistant");
      const pendingCount = snapshot?.pendingRequests.length ?? 0;
      const lines = [
        `[PAC Session 更新] Session「${snapshot?.title ?? record.title}」(sessionId: ${record.sessionId}) 本轮已结束，状态：${status}。`,
        ...(pendingCount > 0
          ? [`当前有 ${pendingCount} 项待用户审批，请提醒用户到工作区或 Space 确认。`]
          : []),
        ...(snapshot?.latestRunError
          ? [`错误：${summarizeMessage(snapshot.latestRunError, 500)}`]
          : []),
        ...(lastAssistant ? [`最新回复摘要：\n${summarizeMessage(lastAssistant.text, 1500)}`] : []),
        "请基于结果验收并回复用户；如需完整输出可调用 pac_session_read，如需继续推进请调用 pac_session_send，不要重复新建相同 Session。",
      ];
      const sendId = NodeCrypto.createHash("sha256")
        .update(JSON.stringify(["pac-session-done", record.sessionId, runId]))
        .digest("base64url");
      await notifier.send(homeBotId, lines.join("\n\n"), {
        threadId: homeThreadId,
        validateTarget,
        answer: "never",
        sendId,
      });
      if (!closed) store.finishBotSessionDelivery(job, true);
    })()
      .catch((error: unknown) => {
        if (closed) return;
        if (!validateTarget()) {
          store.finishBotSessionDelivery(job, false);
          return;
        }
        // oxlint-disable-next-line effecttsgo/global-timers -- This plain runtime module owns and cancels the retry on shutdown.
        const timer = NodeTimers.setTimeout(
          () => attempt(job, failures + 1),
          Math.min(1000 * 2 ** failures, 60000),
        );
        retries.set(key, timer.unref());
        ctx.log.warn("pac.botSessions: completion notification failed, retrying", {
          sessionId,
          error: String(error),
        });
      })
      .finally(() => active.delete(key));
  };

  for (const pending of store.pendingBotSessionDeliveries()) attempt(pending);
  const unsubscribe = ctx.threadEvents?.subscribe((event) => {
    if (event.type === "thread" && !event.deleted && event.title) {
      const record = store.getBotSession(event.threadId);
      if (record && record.title !== event.title) {
        store.updateBotSessionTitle(event.threadId, event.title);
      }
      return;
    }
    if (event.type !== "run-finished") return;
    const record = store.getBotSession(event.threadId);
    if (!record?.notifyOnComplete || !record.homeBotId || record.lastNotifiedRunId === event.runId)
      return;
    const job = { sessionId: event.threadId, runId: event.runId, status: event.status };
    store.queueBotSessionDelivery(job);
    attempt(job);
  });
  return () => {
    closed = true;
    unsubscribe?.();
    for (const timer of retries.values()) NodeTimers.clearTimeout(timer);
    retries.clear();
  };
}
