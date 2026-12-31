// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- plain TypeScript PAC module outside the Effect runtime.
/**
 * ingress: 公网入口在云电脑的这一头 (01 · 1.11). Off unless PAC_CONTROL_PLANE_URL,
 * PAC_SERVER_ID and PAC_RUNTIME_TOKEN(_FILE) are set or /etc/pac/runtime.env | agent.env is readable;
 * PAC_INGRESS=0 turns it off. See README.md.
 */
import * as NodeFS from "node:fs";

import { MCP_OAUTH_CALLBACK_PATH, type IngressStatus } from "@t3tools/pac-contracts";

import { json, type PacModule, type PacRuntimeContext } from "../module.ts";
import { IngressClient, type IngressClientOptions, type IngressConfig } from "./client.ts";

export { IngressClient, mapIngressPath } from "./client.ts";

/** ctx.getService<IngressService>("ingress") */
export interface IngressService {
  status(): IngressStatus;
  /** Public URL for a path after /hook/<serverId>, e.g. "/<hookId>" or "/im/<id>". Undefined when off. */
  publicUrl(rest: string): string | undefined;
  /** Where OAuth sign-ins come back to (…/hook/<serverId>/oauth/callback). Undefined when off. */
  oauthCallback(): { url: string; serverId: string } | undefined;
}

function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text: string;
  try {
    text = NodeFS.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match)
      out[match[1]!] = match[2]!
        .trim()
        .replace(/^'(.*)'$/, "$1")
        .replace(/^"(.*)"$/, "$1");
  }
  return out;
}

export function readIngressConfig(
  env: Record<string, string | undefined> = process.env,
): IngressConfig | undefined {
  return env.PAC_INGRESS === "0" ? undefined : readRuntimeConfig(env);
}

/** Outbound runtime authentication is independent of public ingress. */
export function readRuntimeConfig(
  env: Record<string, string | undefined> = process.env,
): IngressConfig | undefined {
  // Do not adopt host enrollment when a checkout runs next to an installed ACO.
  if (env.PAC_COMMUNITY === "1") return undefined;
  // /etc/pac/runtime.env (readable by the runtime's user) first, then the agent's root-only file.
  const files =
    env.PAC_AGENT_ENV_FILE === ""
      ? []
      : env.PAC_AGENT_ENV_FILE
        ? [env.PAC_AGENT_ENV_FILE]
        : ["/etc/pac/runtime.env", "/etc/pac/agent.env"];
  const agent: Record<string, string> = Object.assign({}, ...files.map(parseEnvFile).reverse());
  const controlPlaneUrl = env.PAC_CONTROL_PLANE_URL?.trim() || agent.PAC_CONTROL_PLANE_URL;
  const serverId = env.PAC_SERVER_ID?.trim() || agent.PAC_SERVER_ID;
  let token = env.PAC_RUNTIME_TOKEN?.trim();
  if (!token && env.PAC_RUNTIME_TOKEN_FILE) {
    try {
      token = NodeFS.readFileSync(env.PAC_RUNTIME_TOKEN_FILE, "utf8").trim();
    } catch {
      token = undefined;
    }
  }
  token ||= agent.PAC_RUNTIME_TOKEN || agent.PAC_REGISTRATION_TOKEN;
  if (!controlPlaneUrl || !serverId || !token) return undefined;
  return { controlPlaneUrl, serverId, token };
}

export function createIngressModule(
  options: { config?: IngressConfig | null } & Partial<
    Pick<IngressClientOptions, "connect" | "dispatch" | "minBackoffMs" | "maxBackoffMs" | "pingMs">
  > = {},
): PacModule {
  let client: IngressClient | undefined;
  let ctxRef: PacRuntimeContext | undefined;
  let active: IngressConfig | undefined;

  const service: IngressService = {
    status: () =>
      client?.status() ?? { configured: false, connected: false, received: 0, duplicates: 0 },
    publicUrl: (rest) =>
      client ? `${client.publicBase}${rest.startsWith("/") ? rest : `/${rest}`}` : undefined,
    oauthCallback: () =>
      client && active
        ? {
            url: `${client.publicBase}${MCP_OAUTH_CALLBACK_PATH}`,
            serverId: active.serverId,
          }
        : undefined,
  };

  return {
    name: "ingress",

    async start(ctx) {
      ctxRef = ctx;
      const config = options.config === null ? undefined : (options.config ?? readIngressConfig());
      if (!config) {
        ctx.log.info("pac.ingress: not configured (no control plane URL / server id / token)");
        return;
      }
      active = config;
      const localOrigin = `http://127.0.0.1:${ctx.serverPort}`;
      client = new IngressClient({
        config,
        dataDir: ctx.dataDir,
        log: ctx.log,
        localOrigin,
        // The forwarded request goes through the runtime's own HTTP server, so it meets the
        // same route table and checks as any local caller; only /pac/hooks and /pac/im are mapped.
        dispatch: options.dispatch ?? ((request) => fetch(request)),
        ...(options.connect ? { connect: options.connect } : {}),
        ...(options.minBackoffMs !== undefined ? { minBackoffMs: options.minBackoffMs } : {}),
        ...(options.maxBackoffMs !== undefined ? { maxBackoffMs: options.maxBackoffMs } : {}),
        ...(options.pingMs !== undefined ? { pingMs: options.pingMs } : {}),
      });
      client.start();
    },

    async stop() {
      client?.stop();
      client = undefined;
      active = undefined;
      void ctxRef;
    },

    service: () => service,

    routes: () => [
      {
        method: "GET",
        path: "/pac/ingress/status",
        handle: async () => json(service.status()),
      },
    ],
  };
}

export const ingressModule: PacModule = createIngressModule();
