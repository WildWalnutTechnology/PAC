import * as NodeOS from "node:os";

import { botCapabilitiesForThread, capabilityDiscoveryTools } from "../bots/capabilities.ts";
import { screenToolExposure } from "../computer-link/computerUse.ts";
import type { PacCaller, PacRuntimeContext } from "../module.ts";
import { memoryCeilingBytes } from "../system/container.ts";
import type { PacToolkitService } from "../runtime.ts";
import { hostArch, hostPlatform } from "../util.ts";

/** Fixed phrases only. Directory contents, tool descriptions and command output are untrusted. */
const actions = new Map([
  ["pac_system_doctor", "check ACO services and storage"],
  ["pac_system_events", "review sanitized local events with permission"],
  ["pac_environment_capabilities", "inspect installed toolchains"],
  ["pac_app_list", "list apps"],
  ["pac_app_open", "open an allowed app"],
  ["pac_desktop_open", "open a window in the current space"],
  ["pac_file_search", "locate files"],
  ["pac_file_register_artifact", "deliver a file"],
  ["pac_computer_launch", "launch a desktop app"],
  ["pac_computer_snapshot", "observe the Agent desktop"],
  ["pac_computer_use", "operate the Agent desktop"],
  ["pac_link_screen_snapshot", "observe the selected device"],
]);

/**
 * Re-evaluate on each turn and steer. Only registered built-ins are candidates. A custom MCP
 * server cannot supply instructions. Looking up the catalog must never start a probe or a desktop.
 */
export function machineGuide(ctx: PacRuntimeContext, threadId: string, homeBotId?: string) {
  const toolkit = ctx.getService<PacToolkitService>("toolkit");
  if (!threadId || !toolkit?.canList || !ctx.staticTools) return undefined;
  const botId = ctx
    .getService<{ lookupBotIdForThread?(id: string): string | undefined }>("bots")
    ?.lookupBotIdForThread?.(threadId);
  if (!botId && threadId.startsWith("ombhome:")) return undefined;
  const selection = botCapabilitiesForThread(threadId);
  if ((homeBotId && botId !== homeBotId) || Boolean(selection) !== Boolean(botId)) return undefined;
  const caller: PacCaller = botId ? { kind: "bot", botId, threadId } : { kind: "thread", threadId };
  const tools = new Set<string>();
  const desktop = botId
    ? undefined
    : ctx
        .getService<{ eagerToolsForThread?(id: string): readonly string[] }>("desktop-shell")
        ?.eagerToolsForThread?.(threadId);
  const request = {};
  for (const tool of ctx.staticTools()) {
    const name = tool.name;
    if ((!actions.has(name) && name !== "pac_call") || tool.source !== "builtin" || tool.hidden)
      continue;
    if (selection && !capabilityDiscoveryTools.has(name) && !selection.tools.includes(name))
      continue;
    const screen = screenToolExposure(ctx, threadId, name, request);
    if (screen === "hidden") continue;
    if (name === "pac_link_screen_snapshot" && screen !== "direct") continue;
    if (name.startsWith("pac_computer_") && !botId && !desktop?.includes(name)) continue;
    if (toolkit.canList(tool, caller)) tools.add(name);
  }
  const deferred = !botId && tools.has("pac_call");
  const available = [...actions].filter(([name]) => tools.has(name));
  if (!available.length || (!botId && !deferred)) return undefined;
  const host = tools.has("pac_environment_capabilities")
    ? ` (${hostPlatform()} ${hostArch()}, ${NodeOS.availableParallelism()} logical CPUs, ${Math.floor(memoryCeilingBytes() / 1024 ** 2)} MiB memory ceiling)`
    : "";
  return [
    `ACO is the cloud computer connected to PAC App${host}. These actions remain subject to approval and target restrictions.`,
    available.map(([name, purpose]) => `${name} (${purpose})`).join("\n"),
    ...(deferred ? ["Use pac_call for tools that are not listed directly."] : []),
    ...(tools.has("pac_system_doctor")
      ? ["An installed tool may have an offline service. Verify before claiming readiness."]
      : []),
    "Respect the selected computer and app. Stop if access is denied.",
  ].join("\n");
}
