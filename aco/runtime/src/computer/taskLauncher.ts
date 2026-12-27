// oxlint-disable effecttsgo/node-builtin-import -- Local command-line bridge outside Effect.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { devBrowserUrl, hasDevBrowserCredentials } from "@t3tools/pac-contracts";

import { locatePacAssetDir } from "../assets.ts";
import { botCapabilitiesForThread } from "../bots/capabilities.ts";
import type { BotsService } from "../bots/module.ts";
import { localCliAuthorized } from "../cliToken.ts";
import { buildEnvironment } from "../harness/buildEnvironment.ts";
import { contributeSessionEnv } from "../harness/sessionContext.ts";
import { json, type PacCaller, type PacRuntimeContext } from "../module.ts";
import type { PacToolkitService } from "../runtime.ts";
import { hostPlatform, isRecord, PacHttpError, readBoundedJson } from "../util.ts";
import { browserProgram } from "./browserProgram.ts";
import { validGuiLaunch } from "./mcpTools.ts";

// Bind the authenticated shell's provider session to the internal caller, never public tool args.
export const taskDevPreview = Symbol("taskDevPreview");
export const isTaskDevPreview = (
  caller: PacCaller,
): caller is PacCaller & { threadId: string; [taskDevPreview]: string } =>
  caller.kind === "thread" &&
  !!caller.threadId &&
  taskDevPreview in caller &&
  typeof caller[taskDevPreview] === "string";

function launchArgs(input: Record<string, unknown>, bot: boolean) {
  const { program, args, cwd } = input;
  if (
    typeof program !== "string" ||
    !program.trim() ||
    program.includes("\0") ||
    !Array.isArray(args) ||
    args.length > 256 ||
    !args.every((arg) => typeof arg === "string" && !arg.includes("\0")) ||
    typeof cwd !== "string" ||
    !NodePath.isAbsolute(cwd) ||
    cwd.includes("\0") ||
    Object.keys(input).some((key) => !["threadId", "program", "args", "cwd"].includes(key))
  )
    throw new PacHttpError(400, "invalid_argument", "Invalid application arguments.");
  const browser = browserProgram(program);
  if (browser && args.length === 1 && hasDevBrowserCredentials(args[0]))
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Addresses with a user name or password are refused.",
    );
  const local = !bot && browser && args.length === 1 ? devBrowserUrl(args[0]) : undefined;
  if (browser && (args.length > 1 || (args.length && !local && !/^https?:\/\//i.test(args[0]))))
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Pass one web URL. The task desktop manages the browser profile.",
    );
  const preview = !!local && browser === "browser";
  const launch = {
    program: browser ? (local ? browser : "browser") : program,
    args: local ? [local] : args,
  };
  if (bot && !validGuiLaunch(launch))
    throw new PacHttpError(
      403,
      "out_of_scope",
      "Bots can only open the selected desktop applications.",
    );
  return { launch: bot || browser ? launch : { ...launch, cwd }, preview };
}

/** A local CLI credential alone does not identify a thread. Never trust a caller-supplied
 * desktop, Bot, approval or display. Recheck ownership and policy on every invocation. */
export function createTaskLauncher() {
  const sessions = new Map<
    string,
    {
      token: string;
      botId: string | undefined;
      providerSessionId: string | undefined;
    }
  >();
  const owner = (ctx: PacRuntimeContext, id: string) =>
    ctx.getService<BotsService>("bots")?.lookupBotIdForThread(id);
  return {
    start(
      ctx: PacRuntimeContext,
      cli = hostPlatform() === "linux" ? locatePacAssetDir("pac-cli") : undefined,
    ) {
      if (!cli || cli.includes(":") || !NodeFS.existsSync(NodePath.join(cli, "gui/google-chrome")))
        return;
      const gui = NodePath.join(cli, "gui");
      const builds = buildEnvironment(cli);
      const path = [
        gui,
        cli,
        ...(builds.PATH ?? process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin")
          .split(":")
          .filter((p) => p && p !== gui && p !== cli),
      ].join(":");
      const unsubscribe = ctx.threadEvents?.subscribe((event) => {
        if (event.type === "thread" && event.deleted) sessions.delete(event.threadId);
      });
      const release = contributeSessionEnv("desktop", (threadId, providerSessionId, options) => {
        const botId = owner(ctx, threadId);
        const env = {
          ...builds,
          PATH: path,
          ...(!process.env.BASH_ENV && NodeFS.existsSync(NodePath.join(cli, "task.bash"))
            ? { BASH_ENV: NodePath.join(cli, "task.bash") }
            : {}),
          BROWSER: NodePath.join(gui, botId ? "google-chrome" : "pac-open-url"),
          PAC_DESKTOP_TOKEN: "",
          DISPLAY: "",
          WAYLAND_DISPLAY: "",
          XAUTHORITY: "",
          CHROME_USER_DATA_DIR: "",
        };
        if (options?.issueDesktopToken === false) return env;
        const previous = sessions.get(threadId);
        const session =
          previous && previous.botId === botId && previous.providerSessionId === providerSessionId
            ? previous
            : { token: NodeCrypto.randomBytes(32).toString("hex"), botId, providerSessionId };
        sessions.delete(threadId);
        if (sessions.size >= 4096) sessions.delete(sessions.keys().next().value!);
        sessions.set(threadId, session);
        return { ...env, PAC_DESKTOP_TOKEN: session.token };
      });
      return () => {
        release();
        unsubscribe?.();
        sessions.clear();
      };
    },
    async launch(ctx: PacRuntimeContext, request: Request) {
      if (!localCliAuthorized(request))
        throw new PacHttpError(401, "unauthorized", "Invalid local CLI credential.");
      const body = await readBoundedJson(request, 32 * 1024);
      if (!isRecord(body) || typeof body.threadId !== "string")
        throw new PacHttpError(400, "invalid_argument", "A task is required.");
      const { threadId } = body;
      const session = sessions.get(threadId);
      const token = request.headers.get("x-pac-desktop-session") ?? "";
      if (
        !session ||
        !/^[a-f0-9]{64}$/.test(token) ||
        !NodeCrypto.timingSafeEqual(Buffer.from(session.token), Buffer.from(token))
      )
        throw new PacHttpError(403, "invalid_task", "Reopen the task to launch an application.");
      const botId = owner(ctx, threadId);
      if (
        botId !== session.botId ||
        (threadId.startsWith("ombhome:") && !botId) ||
        !!botId !== !!botCapabilitiesForThread(threadId) ||
        (!botId && !(await ctx.t3?.threadPermissionMode?.(threadId).catch(() => undefined))) ||
        sessions.get(threadId) !== session
      )
        throw new PacHttpError(403, "invalid_task", "Task access changed. Reopen this task.");
      const toolkit = ctx.getService<PacToolkitService>("toolkit");
      if (!toolkit) throw new PacHttpError(503, "unavailable", "Tool service unavailable.");
      const { launch, preview } = launchArgs(body, !!botId);
      if (preview && !session.providerSessionId)
        throw new PacHttpError(403, "invalid_task", "Reopen this task to preview a local page.");
      const caller: PacCaller = botId
        ? { kind: "bot", botId, threadId }
        : {
            kind: "thread",
            threadId,
            ...(preview ? { [taskDevPreview]: session.providerSessionId } : {}),
          };
      const result = await toolkit
        .call("pac_computer_launch", launch, caller)
        .catch((error: unknown) => {
          if (
            isTaskDevPreview(caller) &&
            error instanceof PacHttpError &&
            error.code === "approval_required"
          )
            throw new PacHttpError(error.status, error.code, error.text, {
              ...(isRecord(error.details) ? error.details : {}),
              recoveryTool: "preview_open",
            });
          throw error;
        });
      return json({
        ok: true,
        ...(isRecord(result) && typeof result.desktopId === "string"
          ? { desktopId: result.desktopId }
          : {}),
      });
    },
  };
}
