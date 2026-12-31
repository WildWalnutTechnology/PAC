// oxlint-disable effecttsgo/node-builtin-import -- Reads local hostname and project Git status/history.
import { BotInvitations } from "./botInvitations.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodeUtil from "node:util";
import {
  isProjectLayoutSnapshot,
  MAX_WORK_FOLLOWUPS,
  WORK_SUMMARY_VERSION,
  SPACE,
  type SpaceActivity,
  type SpaceRelay,
} from "@t3tools/pac-contracts";

import type { BotsService } from "../bots/module.ts";
import { prepareLinkedDeviceGit } from "../computer-link/linkedDeviceGit.ts";
import type { IngressService } from "../ingress/module.ts";
import {
  json as responseJson,
  type PacModule,
  type PacProject,
  type PacRuntimeContext,
} from "../module.ts";
import { isRecord, PacHttpError, readJson } from "../util.ts";
import { spaceIdentityRoutes, type SpaceIdentityOptions } from "./identity.ts";
import { FactoryService, factoryRoutes } from "../factory/service.ts";
import { federateSpaces } from "./federation.ts";
import { parseCommitLine, SpaceGitService } from "./gitRepo.ts";
import { spaceTurnContext } from "./supervisor/turnContext.ts";
import { WorkMap } from "./workMap.ts";
import { workGuide, workMapTools } from "./workMapTools.ts";
import { contributeSessionWorkGuide } from "../harness/sessionContext.ts";
import { WorkSummaries } from "./workSummary.ts";
import { SpaceService } from "./service.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const json = (data: unknown, status = 200) =>
  responseJson(data, status, { "Cache-Control": "private, no-store" });

function input(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new PacHttpError(400, "invalid_argument", "Expected an object.");
  return value;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      PacHttpError.text`${field} must contain 1–${max} characters.`,
    );
  }
  return value.trim();
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new PacHttpError(400, "invalid_argument", "Expected a string.");
  }
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function principal(sessionId: string | undefined): string {
  if (!sessionId) {
    throw new PacHttpError(401, "unauthorized", "An authenticated client is required.");
  }
  return sessionId;
}

export function resolveSpaceRelay(publicBase: string | null | undefined): SpaceRelay | undefined {
  if (!publicBase) return undefined;
  try {
    const url = new URL(publicBase);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
      return undefined;
    }
    const serverId = /^\/hook\/([\w-]{1,128})\/?$/.exec(url.pathname)?.[1];
    if (!serverId) return undefined;
    return { origin: url.origin, serverId };
  } catch {
    return undefined;
  }
}

export interface SpaceBotSessions {
  turnContext?(
    project: PacProject,
    botId: string,
    thread: string,
    tools: readonly string[],
  ): { text: string; supervisor: boolean };
  isSupervisor?(project: PacProject, botId: string): boolean;
  forgetSupervisorThread?(projectId: string, botId: string, thread: string): void;
  runSupervisorTool?(
    project: PacProject,
    botId: string,
    thread: string,
    name: string,
    run: () => Promise<unknown>,
  ): Promise<unknown>;
  isMember(project: PacProject, botId: string): boolean;
  assignSession(project: PacProject, threadId: string, botId: string): boolean;
}

export function createSpaceModule(options: SpaceIdentityOptions = {}): PacModule {
  let invitations: BotInvitations | undefined;
  let factory: FactoryService | undefined;
  let map: WorkMap | undefined;
  let removeGuide: (() => void) | undefined;
  const workMap = () => {
    if (!runtime) throw new PacHttpError(503, "unavailable", "Space is unavailable.");
    return (map ??= new WorkMap(runtime));
  };
  let summaries: WorkSummaries | undefined;
  let service: (SpaceService & SpaceBotSessions) | undefined;
  let gitService: SpaceGitService | undefined;
  let runtime: PacRuntimeContext | undefined;

  const relay = () =>
    resolveSpaceRelay(runtime?.getService<IngressService>("ingress")?.status().publicBase);
  const space = () => {
    if (!service) throw new PacHttpError(503, "unavailable", "Space is unavailable.");
    return service;
  };
  const git = () => {
    if (!gitService) throw new PacHttpError(503, "unavailable", "Space Git is unavailable.");
    return gitService;
  };

  async function activity(
    id: string,
    workspace?: string,
    overview = false,
  ): Promise<SpaceActivity> {
    const issues = git().listIssues(id, overview);
    const changedFiles: string[] = [];
    const empty = { issues, changedFiles, commits: [], historyUnavailable: false };
    if (!workspace) return empty;
    const run = async (args: string[]) => {
      const remote = await prepareLinkedDeviceGit({
        operation: "space-history",
        cwd: workspace,
        args,
        env: { LC_ALL: "C" },
      });
      if (remote?._tag === "Failed") throw new Error(remote.stderr);
      return (
        await execFile(remote?.command ?? "git", remote?.args ?? args, {
          cwd: remote?.spawnCwd ?? workspace,
          timeout: 15000,
          env: { ...process.env, LC_ALL: "C" },
        })
      ).stdout;
    };
    try {
      const status = await run([
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        "--",
        ".",
      ]);
      const paths = status.split("\0").filter(Boolean);
      changedFiles.push(
        ...paths.slice(0, overview ? paths.length : 100).map((line) => line.slice(3)),
      );
      const format = "%H%x1f%h%x1f%an%x1f%aI%x1f%s";
      if (overview) {
        // Only the project detail requests file lists. A double NUL separates commits,
        // so filenames with tabs, newlines and non-ASCII characters survive intact.
        try {
          const data = await run([
            "log",
            "-31",
            "--relative",
            "--name-only",
            "-z",
            "--format=%x00" + format,
            "--",
            ".",
          ]);
          const commits = data
            .slice(1)
            .split("\0\0")
            .flatMap((record) => {
              const [line, ...paths] = record.split("\0");
              const commit = parseCommitLine(line ?? "");
              if (!commit) return [];
              const files = paths
                .map((path, index) => (index === 0 ? path.replace(/^\n/, "") : path))
                .filter(Boolean);
              return [{ ...commit, files }];
            });
          return { ...empty, commits: commits.slice(0, 30), truncated: commits.length > 30 };
        } catch {
          // Large repositories and older linked devices can still return the short log.
        }
      }
      const log = await run(["log", "-30", "--format=" + format, "--", "."]);
      return {
        ...empty,
        commits: log.split("\n").flatMap((line) => parseCommitLine(line) ?? []),
        ...(overview && { truncated: true }),
      };
    } catch (error) {
      const noHistory =
        error instanceof Error &&
        /not a git repository|does not have any commits yet/i.test(error.message);
      return { ...empty, historyUnavailable: !noHistory };
    }
  }

  return {
    name: "space",
    async start(ctx) {
      runtime = ctx;
      if (ctx.t3?.projectThreadFacts) removeGuide = contributeSessionWorkGuide(workGuide);
      gitService = new SpaceGitService(ctx.dataDir);
      service = Object.assign(new SpaceService(ctx.dataDir), {
        turnContext(project, botId, thread, tools) {
          return spaceTurnContext(ctx, workMap(), project, botId, thread, tools);
        },
        runSupervisorTool(project, botId, thread, name, run) {
          return workMap().supervisor.runTool(project, botId, thread, name, run);
        },
        forgetSupervisorThread(projectId, botId, thread) {
          workMap().collaboration.forgetSupervisorThread(projectId, botId, thread);
        },
        isSupervisor(project, botId) {
          return workMap().lead(project) === botId;
        },
        isMember(project, botId) {
          return workMap().collaboration.team(project).members.includes(botId);
        },
        assignSession(project, threadId, botId) {
          return workMap().collaboration.assignSession(project, threadId, botId);
        },
      } satisfies SpaceBotSessions);
    },
    async activate(ctx) {
      workMap();
      factory = new FactoryService(ctx, space());
      factory.activate();
      invitations = new BotInvitations(ctx, workMap(), space());
      invitations.start();
    },
    async drain() {
      await invitations?.stop();
      await factory?.drain();
    },
    async stop() {
      await invitations?.stop();
      invitations = undefined;
      await factory?.close();
      factory = undefined;
      removeGuide?.();
      map?.close();
      map = undefined;
      summaries?.close();
      summaries = undefined;
      gitService?.close();
      gitService = undefined;
      service?.close();
      service = undefined;
      runtime = undefined;
    },
    service: () => service,
    tools: (ctx) => [
      ...workMapTools(ctx, workMap),
      {
        name: "pac_space_create_issue",
        description: "在当前会话或 Bot 所属项目的 Space 中新建 Issue。来源和作者由系统记录。",
        inputSchema: {
          type: "object",
          properties: { title: { type: "string" }, body: { type: "string" } },
          required: ["title"],
          additionalProperties: false,
        },
        readOnly: false,
        handler: async (args, caller) => {
          const bots = ctx.getService<BotsService>("bots");
          const botId =
            caller.botId ?? (caller.threadId && bots?.lookupBotIdForThread(caller.threadId));
          const bot = botId ? bots?.store.getBot(botId) : undefined;
          let projectId: string | undefined;
          if (botId) {
            const projects = await ctx.projects?.();
            if (caller.spaceProjectId) {
              const project = projects?.find((p) => p.id === caller.spaceProjectId);
              if (project && workMap().collaboration.team(project).members.includes(botId))
                projectId = project.id;
            } else if (!caller.threadId?.startsWith("ombhome:")) {
              projectId = projects?.find((project) => project.path === bot?.defaultProjectPath)?.id;
            }
          } else if (caller.threadId) {
            projectId = await ctx.t3?.threadProjectId?.(caller.threadId);
          }
          if (!projectId)
            throw new PacHttpError(400, "invalid_argument", "A project conversation is required.");
          return git().createIssue(
            space().projectSpaceId(projectId),
            text(args.title, "title", 200),
            optionalText(args.body, 8000) ?? "",
            botId ? "bot" : "agent",
            bot?.name || caller.agent?.name || caller.label || (botId ? "Bot" : "Agent"),
            botId || caller.threadId,
          );
        },
      },
    ],
    routes: () => {
      const routes = federateSpaces(
        [
          ...factoryRoutes(() => factory),
          ...(["GET", "POST"] as const).map((method): import("../module.ts").PacHttpRoute => ({
            method,
            auth: "session",
            path: "/pac/project-spaces/:projectId/collaboration",
            handle: async (req, { sessionId, params, caller, url }) => {
              const actor = principal(sessionId);
              if (caller.kind !== "user" || caller.botId || caller.threadId)
                throw new PacHttpError(403, "forbidden", "User session required.");
              const project = await runtime?.getProject?.(params.projectId!);
              if (!project) throw new PacHttpError(404, "not_found", "Project not found.");
              const id = space().findProjectSpaceId(project.id);
              const collaboration = workMap().collaboration;
              const tasks = runtime?.getService<BotsService>("bots")?.spaceTasks;
              if (method === "GET") {
                if (id) space().assertMemberAccess(actor, id);
                if (url.searchParams.get("supervisor") === "1") {
                  if (id) space().assertEditorAccess(actor, id);
                  const sandboxError = await tasks?.sandboxCheck?.();
                  return json({
                    ...workMap().supervisor.status(project),
                    turnContext: tasks?.turnContext === true,
                    sandboxError,
                  });
                }
                const message = url.searchParams.get("invitation");
                if (message && invitations)
                  return json(
                    invitations.read(project, message, url.searchParams.get("botId") ?? ""),
                  );
                const botId = url.searchParams.get("botId");
                return json(
                  botId === null
                    ? collaboration.team(project)
                    : await collaboration.read(project, botId),
                );
              }
              if (id) space().assertEditorAccess(actor, id);
              const data = input(await readJson(req));
              if (
                data.kind === "open-supervisor" ||
                (data.kind === "supervisor-decision" && data.accept === true)
              ) {
                const issue = await tasks?.sandboxCheck?.();
                if (issue)
                  throw new PacHttpError(
                    503,
                    "unavailable",
                    issue === "userns"
                      ? "Bot 隔离环境无法建立用户映射，请管理员检查 bubblewrap 和 AppArmor。"
                      : "Bot 隔离环境启动失败，请管理员检查 bubblewrap。",
                  );
              }
              if (data.kind === "open-supervisor") {
                const botId = text(data.botId, "botId", 200);
                if (workMap().lead(project) !== botId)
                  throw new PacHttpError(409, "conflict", "Supervisor changed.");
                return json(await collaboration.openSupervisor(project, botId));
              }
              if (data.kind === "supervisor-decision")
                return json({
                  ...workMap().supervisor.decide(project, data),
                  turnContext: tasks?.turnContext === true,
                });
              if (data.kind === "team" || data.kind === "unassign")
                return json(collaboration.edit(project, data));
              if (data.kind === "invite" && invitations)
                return json(
                  await invitations.register(
                    project,
                    data,
                    id ? space().assertEditorAccess(actor, id).id : null,
                  ),
                );
              if (data.kind === "send") return json(await collaboration.send(project, data));
              throw new PacHttpError(400, "invalid_argument", "Unknown Space operation.");
            },
          })),
          ...(["GET", "POST", "PATCH"] as const).map(
            (method): import("../module.ts").PacHttpRoute => ({
              method,
              auth: "session",
              path: "/pac/project-spaces/:projectId/work-map",
              handle: async (req, { sessionId, params, caller }) => {
                const actor = principal(sessionId);
                if (caller.kind !== "user" || caller.botId || caller.threadId)
                  throw new PacHttpError(403, "forbidden", "User session required.");
                const project = await runtime?.getProject?.(params.projectId!);
                if (!project) throw new PacHttpError(404, "not_found", "Project not found.");
                const id = space().findProjectSpaceId(project.id);
                if (method === "GET") {
                  if (id) space().assertMemberAccess(actor, id);
                  return json(workMap().list(project));
                }
                if (id) space().assertEditorAccess(actor, id);
                const data = input(await readJson(req));
                if (method === "PATCH")
                  return json(
                    workMap().write(project, text(data.threadId, "threadId", 256), data, "user"),
                  );
                // Old clients include their local lead on background refresh. Only a versioned team edit may change it.
                return json(await workMap().review(project));
              },
            }),
          ),
          {
            method: "POST",
            auth: "session",
            path: "/pac/project-spaces/:projectId/work-summary",
            handle: async (req, { sessionId, params, caller }) => {
              const actor = principal(sessionId);
              if (caller.kind !== "user")
                throw new PacHttpError(403, "forbidden", "User session required.");
              const project = await runtime?.getProject?.(params.projectId!);
              if (!project || !runtime)
                throw new PacHttpError(404, "not_found", "Project not found.");
              const id = space().findProjectSpaceId(project.id);
              if (id) space().assertEditorAccess(actor, id);
              const data = input(await readJson(req));
              const threadId = text(data.threadId, "threadId", 256);
              const runId = text(data.runId, "runId", 256);
              const at = data.at ?? null;
              if (at !== null && (typeof at !== "number" || !Number.isSafeInteger(at)))
                throw new PacHttpError(400, "invalid_argument", "Invalid timestamp.");
              const contextRunId =
                data.contextRunId === undefined
                  ? undefined
                  : text(data.contextRunId, "contextRunId", 256);
              const ids = data.followupRunIds ?? [];
              if (!Array.isArray(ids) || ids.length > MAX_WORK_FOLLOWUPS)
                throw new PacHttpError(400, "invalid_argument", "Invalid follow-up runs.");
              const followupRunIds = ids.map((id) => text(id, "followupRunId", 256));
              const runs = [runId, ...followupRunIds, ...(contextRunId ? [contextRunId] : [])];
              if (new Set(runs).size !== runs.length)
                throw new PacHttpError(400, "invalid_argument", "Duplicate runs.");
              summaries ??= new WorkSummaries(runtime);
              const summary = await summaries.get(project, {
                threadId,
                runId,
                at,
                ...(data.goalMessageId !== undefined && {
                  goalMessageId: text(data.goalMessageId, "goalMessageId", 256),
                }),
                ...(contextRunId && { contextRunId }),
                ...(followupRunIds.length && { followupRunIds }),
              });
              return json(summary && { ...summary, version: WORK_SUMMARY_VERSION });
            },
          },
          {
            method: "GET",
            path: "/pac/project-spaces/:projectId/activity",
            handle: async (_req, { sessionId, params, url }) => {
              const actor = principal(sessionId);
              const project = await runtime?.getProject?.(params.projectId!);
              if (!project) throw new PacHttpError(404, "not_found", "Project not found.");
              const existing = space().findProjectSpaceId(project.id);
              if (existing) space().assertMemberAccess(actor, existing);
              return json(
                await activity(
                  existing ?? space().projectSpaceId(project.id),
                  project.path,
                  url.searchParams.get("overview") === "1",
                ),
              );
            },
          },
          {
            method: "GET",
            path: `${SPACE.list}/:id/activity`,
            handle: async (_req, { sessionId, params }) => {
              const detail = space().detail(principal(sessionId), params.id!);
              const project = detail.projectId
                ? await runtime?.getProject?.(detail.projectId)
                : undefined;
              return json(await activity(detail.id, project?.path));
            },
          },
          {
            method: "POST",
            path: `${SPACE.list}/:id/issues`,
            handle: async (req, { sessionId, params }) => {
              const member = space().assertEditorAccess(principal(sessionId), params.id!);
              const body = input(await readJson(req));
              return json(
                git().createIssue(
                  params.id!,
                  text(body.title, "title", 200),
                  optionalText(body.body, 8000) ?? "",
                  "human",
                  member.name,
                  member.id,
                ),
                201,
              );
            },
          },
          {
            method: "PATCH",
            path: `${SPACE.list}/:id/issues`,
            handle: async (req, { sessionId, params }) => {
              const member = space().assertEditorAccess(principal(sessionId), params.id!);
              const body = input(await readJson(req));
              if (
                typeof body.number !== "number" ||
                !Number.isSafeInteger(body.number) ||
                (body.state !== "open" && body.state !== "closed")
              ) {
                throw new PacHttpError(400, "invalid_argument", "Invalid issue number or state.");
              }
              return json(git().setIssueState(params.id!, body.number, body.state, member.id));
            },
          },
          {
            method: "GET",
            path: SPACE.list,
            handle: async (_request, { sessionId }) =>
              json({ spaces: space().list(principal(sessionId)) }),
          },
          {
            method: "POST",
            path: SPACE.list,
            handle: async (request, { sessionId }) => {
              const actor = principal(sessionId);
              const body = input(await readJson<unknown>(request));
              const name = text(body.name, "name", 120);
              const ownerName = optionalText(body.ownerName, 80) ?? "Owner";
              const projectId = optionalText(body.projectId, 160) ?? null;
              return json(
                space().create({ principal: actor, name: ownerName }, name, projectId),
                201,
              );
            },
          },
          {
            method: "POST",
            path: "/pac/project-spaces/:projectId",
            handle: async (request, { sessionId, params }) => {
              const actor = principal(sessionId);
              const projectId = text(params.projectId, "projectId", 160);
              const project = await runtime?.getProject?.(projectId);
              if (!project) throw new PacHttpError(404, "not_found", "Project not found.");
              const body = input(await readJson<unknown>(request).catch(() => ({})));
              const ownerName = optionalText(body.ownerName, 80) ?? "Owner";
              return json(
                space().create({ principal: actor, name: ownerName }, project.title, project.id),
                200,
              );
            },
          },
          {
            method: "GET",
            path: `${SPACE.list}/:id`,
            handle: async (_request, { sessionId, params }) =>
              json(space().detail(principal(sessionId), params.id!)),
          },
          {
            method: "POST",
            path: `${SPACE.list}/:id/invites`,
            handle: async (request, { sessionId, params }) => {
              const actor = principal(sessionId);
              const body = input(await readJson<unknown>(request));
              const role = body.role === "viewer" ? "viewer" : "editor";
              return json(space().invite(actor, params.id!, role), 201);
            },
          },
          {
            method: "POST",
            path: SPACE.join,
            handle: async (request, { sessionId }) => {
              const actor = principal(sessionId);
              const body = input(await readJson<unknown>(request));
              const code = text(body.code, "code", 120);
              const memberName = optionalText(body.memberName, 80) ?? "Member";
              return json(space().join({ principal: actor, name: memberName }, code));
            },
          },
          {
            method: "DELETE",
            path: `${SPACE.list}/:id/members/:memberId`,
            handle: async (_request, { sessionId, params }) => {
              space().removeMember(principal(sessionId), params.id!, params.memberId!);
              return json({ ok: true });
            },
          },
          {
            method: "POST",
            path: `${SPACE.list}/:id/knowledge`,
            handle: async (request, { sessionId, params }) => {
              const actor = principal(sessionId);
              const body = input(await readJson<unknown>(request));
              const title = text(body.title, "title", 200);
              const summary = text(body.body, "body", 20000);
              const commit = space().createSyncCommit(actor, params.id!, {
                title,
                summary,
                sourceKind: "memory",
                sourceComputer: NodeOS.hostname(),
              });
              return json(commit, 201);
            },
          },
        ],
        space,
        relay,
      );
      // Personal layout is never routed through a shared project's relay.
      for (const method of ["GET", "POST"] as const) {
        routes.push({
          method,
          path: SPACE.layout,
          auth: "session",
          async handle(request, { sessionId, caller }) {
            const actor = principal(sessionId);
            if (
              caller.kind !== "user" ||
              caller.threadId ||
              caller.botId ||
              !actor.startsWith("space-account-v1:")
            )
              throw new PacHttpError(403, "forbidden", "Verified account required.");
            if (method === "GET") return json(space().projectLayout(actor));
            const body = await readJson<unknown>(request);
            if (!isProjectLayoutSnapshot(body))
              throw new PacHttpError(400, "invalid_argument", "Invalid project groups.");
            return json(space().saveProjectLayout(actor, body));
          },
        });
      }
      return spaceIdentityRoutes(routes, options);
    },
  };
}
