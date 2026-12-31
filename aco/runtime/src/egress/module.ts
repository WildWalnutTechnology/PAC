// oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import -- Spawns one fixed root helper and checks the exit address outside Effect.
/**
 * 出口网卡: the system egress tunnel (mihomo TUN, aco-egress.service). Everything goes through
 * the root helper /opt/pac/bin/aco-egress-ctl, which the sudo rule /etc/sudoers.d/82-pac-egress
 * lets this user run (platform/image/bootstrap.sh). The helper checks every config with mihomo.
 */
import * as NodeChildProcess from "node:child_process";

import {
  EGRESS,
  type PacEgressApplyResult,
  type PacEgressConfig,
  type PacEgressExit,
  type PacEgressStatus,
} from "@t3tools/pac-contracts";

import type { BotsService } from "../bots/module.ts";
import { contributeSessionEnv } from "../harness/sessionContext.ts";
import { json, type PacCaller, type PacModule } from "../module.ts";
import { isRecord, PacHttpError, readJson } from "../util.ts";
import { BotEgress, type BotEgressOptions } from "./botEgress.ts";
import { changeProxy, type ProxyRunner, proxyStatus, runProxyCtl } from "./proxy.ts";

export const EGRESS_CTL = "/opt/pac/bin/aco-egress-ctl";
const MAX_CONFIG_BYTES = 262_144;

export interface CtlResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
export type CtlRunner = (args: readonly string[], input?: string) => Promise<CtlResult>;

export const runCtl: CtlRunner = (args, input) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const child = NodeChildProcess.spawn("sudo", ["-n", EGRESS_CTL, ...args], {
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      timeout: 60_000,
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-MAX_CONFIG_BYTES);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.once("error", (error) => resolve({ code: null, stdout, stderr: error.message }));
    child.once("close", (code) => resolve({ code, stdout, stderr }));
    if (input !== undefined) child.stdin?.end(input);
  });

/** `key=value` lines of `aco-egress-ctl status`. */
export function parseStatus(stdout: string): PacEgressStatus {
  const values = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) values.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const installed = values.get("installed") === "1";
  return {
    installed,
    ...(installed ? {} : { reason: "missing" as const }),
    configured: values.get("configured") === "1",
    active: values.get("active") || "inactive",
    enabled: values.get("enabled") || "disabled",
    trial: values.get("trial") === "1",
  };
}

const NOT_INSTALLED: PacEgressStatus = {
  installed: false,
  configured: false,
  active: "inactive",
  enabled: "disabled",
  trial: false,
};

/** The public address seen by Cloudflare, through whatever route the computer uses now. */
export type ExitLookup = () => Promise<PacEgressExit>;
export const lookupExit: ExitLookup = async () => {
  try {
    const response = await fetch("https://www.cloudflare.com/cdn-cgi/trace", {
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    const fields = new Map(
      (await response.text())
        .split("\n")
        .map((line) => line.split("=") as [string, string?])
        .filter((pair): pair is [string, string] => pair[1] !== undefined),
    );
    const ip = fields.get("ip");
    const country = fields.get("loc");
    return { ok: true, ...(ip ? { ip } : {}), ...(country ? { country } : {}) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

function ctlError(result: CtlResult): string {
  const text = result.stderr.trim();
  return text.length > 0 ? text : `aco-egress-ctl exited with ${result.code}`;
}

/** The proxy login belongs to the user; an Agent or Bot must not see it or reroute itself. */
function requireUser(caller: PacCaller) {
  if (caller.kind !== "user" || caller.botId || caller.threadId)
    throw new PacHttpError(403, "forbidden", "User session required.");
}

/** What other modules use: the Bots' own addresses (出口 IP). */
export interface EgressModuleService {
  readonly botEgress: BotEgress;
}

export function createEgressModule(
  options: {
    run?: CtlRunner;
    exit?: ExitLookup;
    botEgress?: BotEgressOptions;
    proxy?: ProxyRunner;
  } = {},
): PacModule {
  const run = options.run ?? runCtl;
  const exit = options.exit ?? lookupExit;
  const proxy = options.proxy ?? runProxyCtl;
  let botEgress: BotEgress | undefined;
  let releaseEnv: (() => void) | undefined;

  const tunnelActive = async () => {
    const result = await run(["status"]);
    return (
      result.code === 0 &&
      ["active", "activating", "reloading"].includes(parseStatus(result.stdout).active)
    );
  };

  const status = async (check: boolean): Promise<PacEgressStatus> => {
    const result = await run(["status"]);
    if (result.code !== 0) {
      // sudo refuses without the rule; the helper is missing on computers whose system files are
      // older than this runtime.
      const noRule = /password|not allowed|sudoers/i.test(result.stderr);
      return { ...NOT_INSTALLED, reason: noRule ? "no-permission" : "missing" };
    }
    const parsed = parseStatus(result.stdout);
    return check ? { ...parsed, exit: await exit() } : parsed;
  };

  const act = async (command: "on" | "confirm" | "off") => {
    const result = await run([command]);
    if (result.code !== 0) throw new PacHttpError(409, "egress_failed", ctlError(result));
    return json(await status(false));
  };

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
    routes: (ctx) => [
      {
        method: "GET",
        path: EGRESS.status,
        handle: async (_request, { url }) =>
          json(await status(url.searchParams.get("check") === "1")),
      },
      {
        method: "GET",
        path: EGRESS.config,
        handle: async () => {
          const result = await run(["show"]);
          if (result.code !== 0) throw new PacHttpError(409, "egress_failed", ctlError(result));
          return json({ config: result.stdout } satisfies PacEgressConfig);
        },
      },
      {
        method: "PUT",
        path: EGRESS.config,
        handle: async (request) => {
          const body = await readJson(request);
          const config = isRecord(body) ? body.config : undefined;
          if (typeof config !== "string" || config.trim().length === 0) {
            throw new PacHttpError(400, "invalid_argument", "config must be a non-empty string.");
          }
          if (Buffer.byteLength(config) > MAX_CONFIG_BYTES) {
            throw new PacHttpError(413, "too_large", "The config is larger than 256 KB.");
          }
          const result = await run(["apply"], config.endsWith("\n") ? config : `${config}\n`);
          ctx.log.info("pac.egress: apply", { ok: result.code === 0 });
          return json(
            (result.code === 0
              ? { ok: true, restarted: /restarted=1/.test(result.stdout) }
              : { ok: false, error: ctlError(result) }) satisfies PacEgressApplyResult,
          );
        },
      },
      { method: "POST", path: EGRESS.on, handle: () => act("on") },
      { method: "POST", path: EGRESS.confirm, handle: () => act("confirm") },
      { method: "POST", path: EGRESS.off, handle: () => act("off") },
      {
        method: "GET",
        path: EGRESS.proxy,
        handle: async (_request, { caller, url }) => {
          requireUser(caller);
          return json(await proxyStatus(proxy, url.searchParams.get("check") === "1"));
        },
      },
      {
        method: "POST",
        path: EGRESS.proxy,
        handle: async (request, { caller }) => {
          requireUser(caller);
          return json(await changeProxy(proxy, await readJson(request)));
        },
      },
      {
        method: "GET",
        path: EGRESS.addresses,
        handle: async () => {
          if (!botEgress)
            throw new PacHttpError(503, "unavailable", "The egress module is not running.");
          return json(await botEgress.list());
        },
      },
      {
        method: "GET",
        path: EGRESS.logs,
        handle: async () => {
          const result = await run(["logs"]);
          return json({ lines: result.code === 0 ? result.stdout : ctlError(result) });
        },
      },
    ],
  };
}

export const egressModule: PacModule = createEgressModule();
