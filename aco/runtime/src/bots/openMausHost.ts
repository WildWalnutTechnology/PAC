// oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/extends-native-error -- local subprocess supervisor outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

import type { PermissionMode } from "@t3tools/pac-contracts";

import { locatePacAssetDir } from "../assets.ts";
import { modelManifestSource } from "../modelManifestSource.ts";
import { buildEnvironment } from "../harness/buildEnvironment.ts";
import type { VaultAccess } from "../secrets/homeVaultAccess.ts";
import { cpuCeiling, memoryCeilingBytes } from "../system/container.ts";
import { hostPlatform } from "../util.ts";
import {
  SHARED_AUTH_ENV_KEYS,
  syncSharedProviderAuth,
  type SharedAuthInstanceId,
} from "./sharedAuth.ts";

/** Limit simultaneous cold starts and warm spares, never the number of active turns. */
export function engineEnvironment(
  cores: number,
  memoryBytes: number,
  env: NodeJS.ProcessEnv = process.env,
) {
  const gib = memoryBytes / 1024 ** 3;
  const launches = Math.max(1, Math.floor(Math.min(cores / 2, gib / 2)));
  const idle = Math.max(1, Math.floor(Math.min(8, cores, gib / 3)));
  // The transcript cache counts string lengths. V8 can hold about twice that.
  // OpenMausBot evicts only inactive copies, reloading history from its own DB.
  const cacheMiB = Math.max(16, Math.min(256, Math.floor(memoryBytes / 1024 ** 2 / 100)));
  return {
    OMB_THREAD_CACHE_MB: env.OMB_THREAD_CACHE_MB ?? String(cacheMiB),
    OMB_CODEX_LAUNCH_SLOTS: env.OMB_CODEX_LAUNCH_SLOTS ?? String(launches),
    OMB_IDLE_ENGINES_MAX: env.OMB_IDLE_ENGINES_MAX ?? String(idle),
    OMB_SESSION_IDLE_MS:
      env.OMB_SESSION_IDLE_MS ?? String(gib < 5 ? 150_000 : gib < 10 ? 300_000 : 600_000),
  };
}

/** Where the staged OpenMausBot runtime lives: its package, its Node and, when shipped, its UI. */
export function mausInstall() {
  const base =
    locatePacAssetDir("pac-openmausbot") ??
    NodePath.join(NodePath.dirname(process.execPath), "pac-openmausbot");
  const root =
    process.env.PAC_OPENMAUSBOT_ROOT || NodePath.join(base, "node_modules", "openmausbot");
  const node =
    process.env.PAC_OPENMAUSBOT_NODE ||
    (NodeFS.existsSync(NodePath.join(base, "node")) ? NodePath.join(base, "node") : "node");
  return { base, root: NodePath.resolve(root), node };
}

/** OpenMausBot's approval mode for a PAC permission mode. Only Claude Code has an edits-only mode. */
export function mausApprovalMode(mode: PermissionMode | undefined, driver: string) {
  if (mode === "full-access") return "full";
  if (mode === "auto") return "auto";
  if (mode === "auto-accept-edits" && driver === "claudeAgent") return "edits";
  return "ask";
}

export interface MausEndpoint {
  origin: string;
  token: string;
  /** OpenMausBot's public person key for this pairing. Never inferred from a display name. */
  senderId?: string;
}

export interface MausConfig {
  root: string;
  data: string;
  home: string;
  node: string;
  t3StateDir?: string;
  team?: boolean;
  codexHome?: string;
  claudeHome?: string;
  proxy?: Record<string, string>;
  /** Extra server environment. The home instance serves the upstream frontend this way. */
  env?: Record<string, string>;
  /** The home instance holds bots people create themselves. Their ids and settings are theirs. */
  personal?: boolean;
  spaceTurn?(
    botId: string,
    thread: string,
    instance: MausEndpoint,
  ): Promise<{ text: string; supervisor: boolean }>;
  vaultAccess?(botId: string, instance: MausEndpoint): Promise<VaultAccess>;
}

async function freePort() {
  const server = NodeNet.createServer();
  return new Promise<number>((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address !== "string") accept(address.port);
        else reject(new Error("OpenMausBot 无法分配本地端口"));
      });
    });
  });
}

export class MausHttpError extends Error {
  readonly status: number;
  constructor(status: number, reason: string) {
    super(`OpenMausBot (${status}) ${reason.slice(0, 350)}`);
    this.status = status;
  }
}

export function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function request(
  endpoint: MausEndpoint,
  route: string,
  body?: unknown,
  options: { method?: string; owner?: string; signal?: AbortSignal } = {},
) {
  const signal = AbortSignal.timeout(20_000);
  const response = await fetch(endpoint.origin + "/api/" + route, {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    redirect: "error",
    signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
    headers: {
      "content-type": "application/json",
      ...(endpoint.token ? { authorization: "Bearer " + endpoint.token } : {}),
      ...(options.owner
        ? { "x-openmausbot-cli": "1", "x-openmausbot-cli-owner": options.owner }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = object(await response.json());
  if (!response.ok)
    throw new MausHttpError(
      response.status,
      typeof data.error === "string" ? data.error : response.statusText,
    );
  return data;
}

// Codex/Claude keep their CLI primitives. All business MCP calls go through the
// delivery-bound PAC server. Only native handoff controls can bypass that bridge.
export function botPolicy(server: string | undefined, agents: string[]) {
  return {
    memoryEnabled: true,
    memoryUpkeep: true,
    memoryLearnAboutMe: false,
    computer: "off",
    toolsOff: ["meetings", "data", "pages", "images", "email"],
    browser: false,
    composio: false,
    xResearch: false,
    mcpServers: server ? [server] : [],
    toolScope: {
      allow: ["native:*", ...agents, ...(server ? ["mcp:" + server + ":*"] : [])],
    },
  };
}

export function pacPolicy(server?: string, team = false) {
  return botPolicy(
    server,
    team
      ? [
          "mcp:agents:list_bots",
          "mcp:agents:coordinate_bots",
          "mcp:agents:assignment_status",
          "mcp:agents:list_room_targets",
        ]
      : [],
  );
}

export function matchesPolicy(bot: Record<string, unknown>, policy: ReturnType<typeof botPolicy>) {
  const scope = object(bot.toolScope);
  const same = (actual: unknown, expected: string[]) =>
    Array.isArray(actual) &&
    actual.length === expected.length &&
    expected.every((v) => actual.includes(v));
  return (
    bot.memoryEnabled === policy.memoryEnabled &&
    bot.memoryUpkeep === policy.memoryUpkeep &&
    bot.memoryLearnAboutMe === policy.memoryLearnAboutMe &&
    bot.computer === policy.computer &&
    bot.browser === policy.browser &&
    bot.composio === policy.composio &&
    bot.xResearch === policy.xResearch &&
    same(bot.toolsOff, policy.toolsOff) &&
    same(bot.mcpServers, policy.mcpServers) &&
    same(scope.allow, policy.toolScope.allow) &&
    scope.deny === undefined
  );
}

// A profile can contain dormant conversations and queued turns. Upgrade them once
// per server start, including on receipt recovery, without replaying any message.
async function upgradePacBots(ep: MausEndpoint, team: boolean) {
  const { bots } = await request(ep, "bots?messages=0");
  if (!Array.isArray(bots)) throw new Error("OpenMausBot 无法核对记忆和工具配置");
  for (const bot of bots.map(object)) {
    if (typeof bot.id !== "string" || !/^pac_[0-9a-f]{32}$/.test(bot.id)) continue;
    const server = pacServerName(bot.id);
    const policy = pacPolicy(
      Array.isArray(bot.mcpServers) && bot.mcpServers.includes(server) ? server : undefined,
      team,
    );
    if (matchesPolicy(bot, policy)) continue;
    const path = "bots/" + bot.id;
    await request(ep, path, policy, { method: "PATCH" });
    const updated = object((await request(ep, path + "?messages=0")).bot);
    if (updated.id !== bot.id || !matchesPolicy(updated, policy))
      throw new Error("OpenMausBot 未确认 PAC 记忆和工具配置");
  }
}

export const pacServerName = (id: string) => "pac_" + id.slice(-24);

// The application pairs once per process. Model credentials never pass through this connection.
export class OpenMausHost {
  private readonly config: MausConfig;
  private child?: NodeChildProcess.ChildProcess | undefined;
  private pending?: Promise<MausEndpoint> | undefined;
  private syncedAuthOnLaunch: SharedAuthInstanceId[] = [];
  private closed = false;
  constructor(config: MausConfig) {
    this.config = config;
  }

  consumeSyncedAuthInstances(): SharedAuthInstanceId[] {
    const out = this.syncedAuthOnLaunch;
    this.syncedAuthOnLaunch = [];
    return out;
  }

  connect(): Promise<MausEndpoint> {
    if (this.closed) return Promise.reject(new Error("OpenMausBot 已停止"));
    this.pending ??= this.launch().catch((error: unknown) => {
      this.child?.kill();
      this.pending = undefined;
      throw error;
    });
    return this.pending;
  }

  async close() {
    this.closed = true;
    const child = this.child;
    if (!child) return;
    const endpoint = await this.pending?.catch(() => undefined);
    if (endpoint)
      await request(endpoint, "auth/logout", {}, { signal: AbortSignal.timeout(1200) }).catch(
        () => undefined,
      );
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    await new Promise<void>((done) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done();
      }, 5000);
      child.once("exit", () => {
        clearTimeout(timer);
        done();
      });
      child.kill();
    });
  }

  private async launch(): Promise<MausEndpoint> {
    const { root, data, home, node, codexHome, claudeHome, t3StateDir } = this.config;
    const bundle = NodePath.resolve(root, "dist-server");
    if (!NodeFS.existsSync(NodePath.join(bundle, "index.js")))
      throw new Error("未安装 OpenMausBot 后端，请安装 ACO 配套运行时");
    if ([root, bundle].some((dir) => NodeFS.existsSync(NodePath.join(dir, "enterprise"))))
      throw new Error("PAC 只加载不含 enterprise 的 OpenMausBot 开源构建");
    const runtime = object(
      JSON.parse(NodeFS.readFileSync(NodePath.join(root, "package.json"), "utf8")),
    );
    if (runtime.version !== "0.1.213" || runtime.pacPrivateMemory !== 2)
      throw new Error("Bot 运行包缺少独立记忆支持，请安装 ACO 配套运行时");
    NodeFS.mkdirSync(data, { recursive: true, mode: 0o700 });
    this.syncedAuthOnLaunch = syncSharedProviderAuth({
      t3StateDir,
      ombDataDir: data,
    }).changed;
    // Upstream reads shared team memory independently of each Bot's memoryEnabled flag.
    // Preserve old records outside the active filename before the server loads its store.
    const shared = NodePath.join(data, "team-memory.json");
    if (NodeFS.existsSync(shared)) {
      NodeFS.renameSync(shared, shared + ".disabled-" + NodeCrypto.randomUUID());
    }
    const port = await freePort();
    let webhook = await freePort();
    while (webhook === port) webhook = await freePort();
    if (this.closed) throw new Error("OpenMausBot 已停止");
    const owner = NodeCrypto.randomBytes(32).toString("base64url");
    const endpoint = { origin: "http://127.0.0.1:" + port, token: "" };
    const env: NodeJS.ProcessEnv = {};
    for (const key of [
      "PATH",
      "LANG",
      "LC_ALL",
      "TZ",
      "USER",
      "LOGNAME",
      "TMPDIR",
      "XDG_RUNTIME_DIR",
      "SSL_CERT_FILE",
      "NODE_EXTRA_CA_CERTS",
      "HTTPS_PROXY",
      "HTTP_PROXY",
      "NO_PROXY",
      ...SHARED_AUTH_ENV_KEYS,
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    for (const key of ["https_proxy", "http_proxy", "no_proxy"]) {
      if (process.env[key]) env[key.toUpperCase()] ??= process.env[key];
    }
    const child = NodeChildProcess.spawn(node, [NodePath.join(bundle, "index.js")], {
      cwd: data,
      windowsHide: true,
      stdio: this.config.personal
        ? ["pipe", "ignore", "ignore", "ipc"]
        : ["pipe", "ignore", "ignore"],
      env: {
        ...env,
        ...(hostPlatform() === "linux"
          ? engineEnvironment(cpuCeiling(), memoryCeilingBytes())
          : {}),
        ...buildEnvironment(),
        ...this.config.proxy,
        ...this.config.env,
        HOME: home,
        USERPROFILE: home,
        CODEX_HOME: codexHome ?? NodePath.join(data, "inactive-codex"),
        CLAUDE_CONFIG_DIR: claudeHome ?? NodePath.join(data, "inactive-claude"),
        PAC_OMB_SPACE_TURNS: this.config.personal && this.config.spaceTurn ? "1" : undefined,
        PAC_OMB_PACLI_STATE: this.config.personal ? t3StateDir : undefined,
        PAC_MODEL_MANIFEST_URL: this.config.personal
          ? modelManifestSource(
              this.config.env?.PAC_MODEL_MANIFEST_URL ?? process.env.PAC_MODEL_MANIFEST_URL,
            )
          : undefined,
        OMB_DATA_DIR: data,
        OMB_SKILLS_DIR: NodePath.join(root, "skills"),
        OMB_PORT: String(port),
        OMB_WEBHOOK_PORT: String(webhook),
        OMB_LOOPBACK_TRUST: "service",
        OMB_CLI_OWNER_STDIN: "1",
        // Older bundles treat daily check-ins separately from usage data and DO_NOT_TRACK.
        OMB_TELEMETRY: "0",
        OMB_DAILY_CHECKIN: "0",
        DO_NOT_TRACK: "1",
      },
    });
    this.child = child;
    let failed = false;
    const ended = () => {
      failed = true;
      if (this.child === child) {
        this.child = undefined;
        this.pending = undefined;
      }
    };
    child.once("exit", ended);
    child.once("error", ended);
    let paired: MausEndpoint | undefined;
    if (this.config.personal) {
      child.on("message", (message) => {
        const { type, id, botId, thread } = object(message);
        if (type === "pac-space-turn" && typeof id === "string" && id.length === 36) {
          const answer = (context: { text: string; supervisor: boolean } | null) => {
            if (!this.closed && this.child === child && child.connected)
              child.send({ type, id, context }, () => undefined);
          };
          if (!this.config.spaceTurn) return answer(null);
          if (!paired || typeof botId !== "string" || typeof thread !== "string")
            return answer(null);
          void this.config.spaceTurn(botId, thread, paired).then(answer, () => answer(null));
          return;
        }
        if (type !== "pac-vault-access" || typeof id !== "string" || id.length !== 36) return;
        const reply = (access: VaultAccess) => {
          // A late check belongs to this process alone. Disconnects also race the send.
          if (this.closed || this.child !== child || !child.connected) return;
          child.send({ type, id, access }, () => undefined);
        };
        if (!paired || typeof botId !== "string" || !this.config.vaultAccess) return reply("deny");
        void this.config.vaultAccess(botId, paired).then(reply, () => reply("deny"));
      });
    }
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(owner + "\n");
    const deadline = Date.now() + 60_000;
    while (!failed && !this.closed && Date.now() < deadline) {
      await NodeTimersPromises.setTimeout(200);
      const healthy = await fetch(endpoint.origin + "/api/health", {
        redirect: "error",
        signal: AbortSignal.timeout(1500),
      })
        .then(async (res) => {
          await res.body?.cancel();
          return res.ok;
        })
        .catch(() => false);
      if (!healthy) continue;
      const pairing = await request(
        endpoint,
        "auth/pairing",
        { label: "PAC", ttlMs: 60000 },
        { owner },
      );
      if (typeof pairing.code !== "string") throw new Error("OpenMausBot 无法生成服务配对码");
      const session = await request(endpoint, "auth/pair", { code: pairing.code, label: "PAC" });
      if (typeof session.token !== "string" || !session.token)
        throw new Error("OpenMausBot 服务配对失败");
      // OpenMausBot 0.1.213 personKey() hashes the session id for our local, email-less pairing.
      const { id } = object(session.session);
      if (typeof id !== "string" || !id) throw new Error("OpenMausBot 未返回配对会话标识");
      const senderId =
        "p_" +
        NodeCrypto.createHash("sha256")
          .update("session:" + id)
          .digest("base64url")
          .slice(0, 22);
      paired = { ...endpoint, token: session.token, senderId };
      if (!this.config.personal) await upgradePacBots(paired, this.config.team === true);
      return paired;
    }
    throw new Error("OpenMausBot 启动失败，请检查开源构建、数据目录和 Node 24+");
  }
}
