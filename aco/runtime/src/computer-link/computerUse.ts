/**
 * 远控电脑 switch (设置 · 硬件): whether Agents may see and operate the screens of linked devices.
 * One switch turns a set of PAC tools and the skill that teaches them on or off together; it
 * writes the same tool policies and skill state that 设置 · 工具 and 技能 show, so there is no
 * separate store to drift from them. The device's own screen switch still applies on top.
 */
import * as NodeAsyncHooks from "node:async_hooks";

import {
  PAC_AGENT_SCREEN_DEVICE,
  type PacComputerUseState,
  type PacScreenTarget,
} from "@t3tools/pac-contracts";

import type { PacRuntimeContext, PacToolCallInterceptor } from "../module.ts";
import { PacHttpError } from "../util.ts";

/** The tools that look at or act on a linked device's screen, windows and clipboard. */
export const COMPUTER_USE_TOOLS = [
  "pac_link_screen_info",
  "pac_link_screen_snapshot",
  "pac_link_screen_input",
  "pac_link_windows",
  "pac_link_clipboard_read",
  "pac_link_clipboard_write",
] as const;

/** The base skill that tells Agents how to use them (aco/skills/pac-remote-computer). */
export const COMPUTER_USE_SKILL = "pac-remote-computer";

const screenTools: ReadonlySet<string> = new Set(COMPUTER_USE_TOOLS);
const primaryTools = new Set([
  "pac_link_screen_snapshot",
  "pac_link_screen_input",
  "pac_link_screen_info",
]);

/** A selection narrows the visible devices. Normal policy and Bot filters still apply. */
export function screenToolExposure(
  ctx: PacRuntimeContext,
  threadId: string,
  name: string,
  request?: object,
): "direct" | "hidden" | undefined {
  const agent = name.startsWith("pac_computer_");
  // Shows a mentioned device to the user, so it is offered with the screen tools.
  const show = name === "pac_link_screen_show";
  if (!agent && !show && !screenTools.has(name)) return undefined;
  const targets = ctx.t3?.threadScreenTargets?.(threadId, request);
  if (!targets?.length) return undefined;
  if (!targets.some((target) => (target.device === PAC_AGENT_SCREEN_DEVICE) === agent))
    return "hidden";
  if (
    show ||
    primaryTools.has(name) ||
    name === "pac_computer_use" ||
    name === "pac_computer_launch"
  )
    return "direct";
  return undefined;
}

// The caller can issue concurrent tool calls. Keep the original registration separate from
// arguments (under the model's control) and from the device map (which can refresh at any time).
const selection = new NodeAsyncHooks.AsyncLocalStorage<(slug: string, id?: string) => void>();

export function checkScreenDispatch(slug: string, id?: string) {
  selection.getStore()?.(slug, id);
}

export function checkAgentScreenDispatch() {
  checkScreenDispatch(PAC_AGENT_SCREEN_DEVICE);
}

function requireSelectedDevice(selected: readonly PacScreenTarget[], device: unknown) {
  if (selected.length && !selected.some((target) => target.device === device)) {
    throw new PacHttpError(
      409,
      "computer_target_mismatch",
      `只可操作本轮 @ 指定的电脑（${selected.map((t) => t.device).join("、")}）。不要换机。`,
    );
  }
}

export function isAgentScreenApp(appId: unknown) {
  return appId === "pac.computer" || appId === "pac.browser";
}

// An app alias may only become a screen operation after the installed catalog resolves.
const pendingApp = Symbol("pendingApp");

async function withScreenSelection<T>(
  ctx: PacRuntimeContext,
  threadId: string,
  device: unknown,
  next: () => Promise<T>,
) {
  const readTargets = ctx.t3?.threadScreenTargets;
  if (!readTargets) return next();
  const selected = readTargets(threadId);
  if (device !== pendingApp) requireSelectedDevice(selected, device);
  let agent = device === PAC_AGENT_SCREEN_DEVICE;
  const check = (slug: string, id?: string) => {
    const current = readTargets(threadId);
    requireSelectedDevice(selected, slug);
    if (selected.length && !current.length)
      throw new PacHttpError(409, "computer_target_mismatch", "本轮电脑选择已失效，请重新选择。");
    requireSelectedDevice(current, slug);
    if (
      [...selected, ...current].some((t) => t.device === slug && t.deviceId && t.deviceId !== id)
    ) {
      throw new PacHttpError(
        409,
        "device_changed",
        "同名设备已更换或重新注册。请用户重新 @ 选择电脑。",
      );
    }
    if (slug === PAC_AGENT_SCREEN_DEVICE) agent = true;
  };
  return selection.run(check, async () => {
    const result = await next();
    if (agent) checkAgentScreenDispatch();
    return result;
  });
}

/** Browser automation shares the VNC desktop but does not go through the PAC tool registry. */
export function withAgentScreenSelection<T>(
  ctx: PacRuntimeContext,
  threadId: string,
  action: () => Promise<T>,
) {
  return withScreenSelection(ctx, threadId, PAC_AGENT_SCREEN_DEVICE, action);
}

/** Both a direct tool and pac_call's inner call pass this check, after approval. */
export function computerTargetGuard(ctx: PacRuntimeContext): PacToolCallInterceptor {
  return async (tool, args, caller, next) => {
    if (!caller.threadId || caller.kind === "user") return next();
    if (
      screenTools.has(tool.name) ||
      (tool.name === "pac_link_screen_show" && args.requestUnlock === true)
    )
      return withScreenSelection(ctx, caller.threadId, args.device, next);
    if (tool.name.startsWith("pac_computer_") && tool.name !== "pac_computer_status")
      return withAgentScreenSelection(ctx, caller.threadId, next);
    if (tool.name === "pac_desktop_open" || tool.name === "pac_app_open") {
      return withScreenSelection(
        ctx,
        caller.threadId,
        isAgentScreenApp(args.appId) ? PAC_AGENT_SCREEN_DEVICE : pendingApp,
        next,
      );
    }
    return next();
  };
}

/** The slices of the toolkit and skills services the switch uses. */
interface ToolkitLike {
  registry: {
    isEnabled(name: string): boolean;
    setPolicy(name: string, input: { enabled: boolean }): Promise<unknown>;
  };
}
interface SkillsLike {
  skills: {
    list(): Promise<Array<{ name: string; shared: boolean; enabled?: boolean }>>;
    setSkillEnabled(name: string, shared: boolean, enabled: boolean): Promise<unknown>;
  };
}

const toolkitOf = (ctx: PacRuntimeContext) => {
  const toolkit = ctx.getService<ToolkitLike>("toolkit");
  if (!toolkit) throw new PacHttpError(503, "not_started", "工具服务没有运行。");
  return toolkit;
};

/** null when the skill is not installed or the skills module is not running. */
const skillEnabled = async (ctx: PacRuntimeContext): Promise<boolean | null> => {
  try {
    const skills = await ctx.getService<SkillsLike>("skills")?.skills.list();
    const skill = skills?.find((entry) => entry.shared && entry.name === COMPUTER_USE_SKILL);
    return skill ? skill.enabled !== false : null;
  } catch {
    return null;
  }
};

export async function computerUseState(ctx: PacRuntimeContext): Promise<PacComputerUseState> {
  const { registry } = toolkitOf(ctx);
  const toolsOn = COMPUTER_USE_TOOLS.filter((name) => registry.isEnabled(name));
  const skill = await skillEnabled(ctx);
  return {
    // On only when every tool is on: a half-on set is shown as off, and turning it on fixes it.
    enabled: toolsOn.length === COMPUTER_USE_TOOLS.length && skill !== false,
    tools: [...COMPUTER_USE_TOOLS],
    toolsEnabled: toolsOn,
    skill: COMPUTER_USE_SKILL,
    skillEnabled: skill,
  };
}

export async function setComputerUse(
  ctx: PacRuntimeContext,
  enabled: boolean,
): Promise<PacComputerUseState> {
  if (typeof enabled !== "boolean")
    throw new PacHttpError(400, "invalid_argument", "enabled must be a boolean.");
  const { registry } = toolkitOf(ctx);
  for (const name of COMPUTER_USE_TOOLS) await registry.setPolicy(name, { enabled });
  // The skill follows the tools; a skill that is missing (not imported yet) is left alone.
  const skill = await skillEnabled(ctx);
  if (skill !== null && skill !== enabled) {
    try {
      await ctx
        .getService<SkillsLike>("skills")
        ?.skills.setSkillEnabled(COMPUTER_USE_SKILL, true, enabled);
    } catch (error) {
      ctx.log.warn("远控电脑 skill switch failed", { enabled, error: String(error) });
    }
  }
  return computerUseState(ctx);
}
