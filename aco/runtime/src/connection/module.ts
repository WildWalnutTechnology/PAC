// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- Spawns one fixed command outside Effect.
/**
 * 01 连接 on the cloud computer: a ping for the App's latency display and a
 * trigger for pac-agent's heartbeat when the App changes the connection mode.
 * The trigger only starts the root-owned agent unit through a sudo rule that
 * allows exactly that (platform/image/bootstrap.sh, /etc/sudoers.d/80-pac-agent).
 */
import * as NodeChildProcess from "node:child_process";

import {
  CONNECTION,
  CONNECTION_LOGINS,
  PAC_UI_DEFAULT_LOCALE,
  pacUiLocaleFromAcceptLanguage,
  type PacConnectionHeartbeatResult,
} from "@t3tools/pac-contracts";

import { json, type PacModule } from "../module.ts";
import { uiMessage } from "../locale/messages.ts";
import {
  createRegionLookup,
  lookupLang,
  parseSince,
  readGatewayIp,
  readSshJournal,
  todayLogins,
  type JournalReader,
  type RegionLookup,
} from "./logins.ts";

export type CommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<{ code: number | null; stderr: string }>;

export const AGENT_TRIGGER = [
  "-n",
  "systemctl",
  "start",
  "--no-block",
  "pac-agent.service",
] as const;

export const runCommand: CommandRunner = (command, args) =>
  new Promise((resolve) => {
    let stderr = "";
    const child = NodeChildProcess.spawn(command, [...args], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 10_000,
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-400);
    });
    child.once("error", (error) => resolve({ code: null, stderr: error.message }));
    child.once("close", (code) => resolve({ code, stderr }));
  });

export function createConnectionModule(
  options: {
    run?: CommandRunner;
    readJournal?: JournalReader;
    lookupRegion?: RegionLookup;
    gatewayIp?: () => string | null;
  } = {},
): PacModule {
  const run = options.run ?? runCommand;
  const readJournal = options.readJournal ?? readSshJournal;
  const lookupRegion = options.lookupRegion ?? createRegionLookup();
  const gatewayIp = options.gatewayIp ?? readGatewayIp;
  let last = 0;
  return {
    name: "connection",
    routes: (ctx) => ([
      {
        method: "GET",
        path: CONNECTION.ping,
        handle: async () => json({ ok: true, at: Date.now() }),
      },
      {
        method: "GET",
        path: CONNECTION_LOGINS.today,
        handle: async (_request, { url }) =>
          json(
            await todayLogins({
              since: parseSince(url.searchParams.get("since")),
              lang: lookupLang(url.searchParams.get("lang")),
              read: readJournal,
              lookup: lookupRegion,
              gatewayIp: gatewayIp(),
            }),
          ),
      },
      {
        method: "POST",
        path: CONNECTION.heartbeat,
        handle: async (request) => {
          // pac-agent is a oneshot unit; more than one start every few seconds is pointless.
          if (Date.now() - last < 5_000) {
            return json({ triggered: true } satisfies PacConnectionHeartbeatResult);
          }
          const result = await run("sudo", AGENT_TRIGGER);
          if (result.code === 0) {
            last = Date.now();
            return json({ triggered: true } satisfies PacConnectionHeartbeatResult);
          }
          ctx.log.warn("ACO Update Service heartbeat trigger failed", {
            code: result.code,
            stderr: result.stderr,
          });
          return json({
            triggered: false,
            message: uiMessage(
              pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")) ??
                PAC_UI_DEFAULT_LOCALE,
              "The cloud computer will apply the change at the next heartbeat, within 5 minutes.",
            ),
          } satisfies PacConnectionHeartbeatResult);
        },
      },
    ] satisfies import("../module.ts").PacHttpRoute[]).filter((route) => process.env.PAC_COMMUNITY !== "1" ||
      !([CONNECTION.heartbeat] as readonly string[]).includes(route.path)),
  };
}

export const connectionModule = createConnectionModule();
