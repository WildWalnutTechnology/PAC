// oxlint-disable effecttsgo/node-builtin-import -- plain TypeScript PAC module outside the Effect runtime.
/**
 * bots: the Bot app. One OpenMausBot instance owns the Bots and their conversations; this module
 * runs it and gives it PAC's sign-in, tools, skills and memory. See README.md in this folder.
 */
import * as NodePath from "node:path";

import { botPackTools } from "@t3tools/pac-contracts";

import type { AppsModuleService } from "../apps/module.ts";
import type { PacBotLookup, PacModule, PacRuntimeContext } from "../module.ts";
import type { ToolkitService } from "../toolkit/module.ts";
import { installBotCapabilityLookup } from "./capabilities.ts";
import { attachBotSessionWatcher, createBotSessionTools } from "./botSessions.ts";
import { createHomeBots, type HomeBots } from "./homeSupply.ts";
import { BotStore } from "./store.ts";

/** Public service: ctx.getService<BotsService>("bots"). Satisfies PacBotLookup. */
export interface BotsService extends PacBotLookup {
  /** The PAC record behind a Bot's tool calls. */
  lookupBotIdForThread(threadId: string): string | undefined;
  /** Running turns or conversation activity since the given epoch millisecond. */
  hasActivitySince(cutoff: number): boolean;
  readonly store: BotStore;
  readonly spaceTasks?: HomeBots["spaceTasks"];
  readonly factoryTasks?: HomeBots["factoryTasks"];
}

/** The tools the Bot's capability packs grant right now, as the toolkit lists them for a Bot. */
function packCatalog(ctx: PacRuntimeContext, ids: readonly string[] = [], botId?: string) {
  if (!ids.length) return [];
  const toolkit = ctx.getService<ToolkitService>("toolkit");
  const caller = { kind: "bot" as const, ...(botId ? { botId } : {}) };
  const tools = [
    ...(ids.some((id) => !id.startsWith("app:")) ? (toolkit?.servers?.tools() ?? []) : []),
    ...(ids.some((id) => id.startsWith("app:"))
      ? (ctx.getService<AppsModuleService>("apps")?.apps.appTools() ?? [])
      : []),
  ];
  return botPackTools(
    ids,
    tools.filter((tool) => !tool.action?.userOnly && toolkit?.canList?.(tool, caller) !== false),
  );
}

export function createBotsModule(): PacModule {
  let store: BotStore | undefined;
  let home: HomeBots | undefined;
  let removeCapabilityLookup: (() => void) | undefined;
  let removeSessionWatcher: (() => void) | undefined;

  const started = () => {
    if (!store) throw new Error("bots module not started");
    return store;
  };

  return {
    name: "bots",

    async start(ctx) {
      store ??= new BotStore(NodePath.join(ctx.dataDir, "bots.sqlite"));
      const bots = (home ??= createHomeBots(ctx, started, (ids, botId) =>
        packCatalog(ctx, ids ?? [], botId),
      ));
      removeCapabilityLookup = installBotCapabilityLookup((threadId) =>
        bots.capabilities(threadId),
      );
      removeSessionWatcher = attachBotSessionWatcher(ctx, started, () => home?.home);
    },

    async activate() {
      // Routines and follow-ups run inside the instance, so it starts with the server.
      home?.start();
    },

    async stop() {
      removeSessionWatcher?.();
      removeSessionWatcher = undefined;
      removeCapabilityLookup?.();
      removeCapabilityLookup = undefined;
      await home?.stop();
      home = undefined;
      store?.close();
      store = undefined;
    },

    service(): BotsService {
      const lookupBotIdForThread = (threadId: string) => home?.botIdForThread(threadId);
      return {
        get factoryTasks() {
          return home?.factoryTasks;
        },
        get spaceTasks() {
          return home?.spaceTasks;
        },
        lookupBotIdForThread,
        hasActivitySince: (cutoff) => home?.home?.hasActivitySince(cutoff) ?? false,
        botIdForThread: lookupBotIdForThread,
        get store() {
          return started();
        },
      };
    },

    tools: (ctx) => createBotSessionTools(ctx, started),

    routes: () => home?.routes() ?? [],
  };
}

export const botsModule: PacModule = createBotsModule();
