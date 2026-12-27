import { EGRESS, type PacEgressStatus } from "@t3tools/pac-contracts";
import type { BotsService } from "../bots/module.ts";
import { contributeSessionEnv } from "../harness/sessionContext.ts";
import { json, type PacModule } from "../module.ts";
import { PacHttpError } from "../util.ts";
import { BotEgress, type BotEgressOptions } from "./botEgress.ts";

const NOT_INSTALLED: PacEgressStatus = {
  installed: false,
  configured: false,
  active: "inactive",
  enabled: "disabled",
  trial: false,
  reason: "missing",
};

export interface EgressModuleService {
  readonly botEgress: BotEgress;
}

// Bots may bind to addresses already on this machine. No privileged tunnel manager is installed.
export function createEgressModule(options: { botEgress?: BotEgressOptions } = {}): PacModule {
  let botEgress: BotEgress | undefined;
  let releaseEnv: (() => void) | undefined;
  const tunnelActive = async () => false;

  return {
    name: "egress",
    async start(ctx) {
      const egress = new BotEgress({ tunnelActive, log: ctx.log, ...options.botEgress });
      botEgress = egress;
      const bots = () => {
        try {
          return ctx.getService<BotsService>("bots");
        } catch {
          return undefined; // the bots module is not running
        }
      };
      releaseEnv = contributeSessionEnv("egress", (threadId) => {
        const service = bots();
        const botId = service?.lookupBotIdForThread(threadId);
        return egress.environmentFor(botId ? service?.store.getBot(botId)?.egressIp : undefined);
      });
    },
    async activate(ctx) {
      const egress = botEgress;
      if (!egress) throw new Error("Egress not started");
      // The store is now visible. Bind before bots can resume or launch any runs.
      for (const bot of ctx.getService<BotsService>("bots")?.store.listBots() ?? []) {
        if (!bot.egressIp) continue;
        await egress.proxyFor(bot.egressIp).catch((error: unknown) =>
          ctx.log.warn("pac.egress: bot address proxy failed", {
            ip: bot.egressIp,
            error: String(error),
          }),
        );
      }
    },
    async stop() {
      releaseEnv?.();
      releaseEnv = undefined;
      await botEgress?.close();
      botEgress = undefined;
    },
    service: (): EgressModuleService | undefined => (botEgress ? { botEgress } : undefined),
    routes: () => [
      { method: "GET", path: EGRESS.status, handle: async () => json(NOT_INSTALLED) },
      {
        method: "GET",
        path: EGRESS.addresses,
        handle: async () => {
          if (!botEgress)
            throw new PacHttpError(503, "unavailable", "The egress module is not running.");
          return json(await botEgress.list());
        },
      },
    ],
  };
}

export const egressModule: PacModule = createEgressModule();
