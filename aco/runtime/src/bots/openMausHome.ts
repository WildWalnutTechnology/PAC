// oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- local subprocess front end outside the Effect runtime.
/**
 * The home OpenMausBot instance. Bots, conversations, rooms, queues and approvals live in it and
 * people use them through its own web app, which ACO serves below `/pac/omb/`. PAC supplies three
 * things from outside: tools (one MCP entry per Bot, so a call names its Bot), skills (linked
 * folders) and EverOS long-term memory alongside each Bot's own native memory.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeTimersPromises from "node:timers/promises";

import type { NativeMemorySaveResult, NativeMemorySnapshot } from "@t3tools/pac-contracts";

import {
  MausHttpError,
  OpenMausHost,
  botPolicy,
  matchesPolicy,
  object,
  request,
  type MausConfig,
  type MausEndpoint,
} from "./openMausHost.ts";
import type { VaultAccess } from "../secrets/homeVaultAccess.ts";
import { isPersonSendId, privateTask } from "./homeMemory.ts";
import { OPEN_MAUS_SHIM, OPEN_MAUS_STYLE } from "./openMausShim.ts";
import { answerMausTools, type MausTools } from "./openMausTools.ts";
import {
  refreshSharedInstances,
  syncSharedProviderAuth,
  watchSharedProviderAuth,
} from "./sharedAuth.ts";

type Row = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" ? value : "");
const rows = (value: unknown) => (Array.isArray(value) ? value.map(object) : []);

const TOPICS_PER_PAGE = 20;

// Starting the host can reload the Bot roster and reassign an old PAC address.
function checkTarget(validate?: () => boolean) {
  if (validate && !validate()) throw new MausHttpError(404, "bot not found");
}

// SHA-256 of OpenMausBot's MEMORY_SEEDS in server/workspace.ts (en, pt-br, es, ko, zh-tw).
// Even one appended note makes this a real document. Keep the original text and revision.
const MEMORY_TEMPLATE_HASHES = new Set([
  "0fe2c93ec8a02a38458bf1ccc86aa01a726a213107eb422308d1aeba2e278bee",
  "a8c7a265ae685b83f8a8a9790748481996e3ea42020200ef749d5600d07060b4",
  "944a2b9fcebb716e5425ba82883a92be98b7bdc968946515050ecbce7fd1c410",
  "7e71097a7f5107c0ea8557cb9914ea76f8a6f9291f0f705d33638d9ceab7c3eb",
  "7098b7e5b7c44092eaacd385a2fcf286ee2851a23a167ad7e75da51c9dbc71e2",
]);
const memoryHash = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

function nativeDoc(doc: Row, path: string) {
  if (doc.path !== path || typeof doc.text !== "string" || !str(doc.hash))
    throw new MausHttpError(502, "invalid memory document");
  return { path, text: doc.text, hash: str(doc.hash), exists: doc.exists === true };
}

/** Where the browser reaches the home instance. Static files need no session. */
export const HOME_PREFIX = "/pac/omb";
export const HOME_STATIC = HOME_PREFIX + "/ui";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
// Upstream's launch notices for its own cloud plans, desktop updates, release news and offers.
// They are recorded as seen (the app's own "dismissed" record) so none opens inside PAC.
const SEEN_NOTICES = [
  "teams-2026-11b",
  "grok-move-2026-11",
  "phone-app-update",
  "cloud-offer-2026-12",
  "whats-new-2026-12",
  "whats-new-2026-11c",
  "whats-new-2026-11b",
  "whats-new-2026-11",
  "team-news-2026-12",
  "updates-consent",
  "two-places",
  "product-hunt-launch-2026-10",
  "cloud-trial-intro-v1",
  "cloud-trial-notice",
  "cloud-notice",
  "together-default",
  "modelgo-offer-2026-11",
  "modelgo-offer-2026-12",
  "adplug-offer-2026-12",
  "hindsight-offer-2026-12",
  "github-star-dismissed",
  "announcement",
];
const RULES_OPEN = "<!-- pac:rules -->";
const RULES_CLOSE = "<!-- /pac:rules -->";

/** What a Bot in the home instance looks like to PAC. */
export interface HomeBot {
  id: string;
  name: string;
  /** The Bot's own approval mode and every conversation override, upstream names. */
  approvalModes: string[];
  cwd: string;
  raw: Row;
}

export interface HomeSupply {
  /** PAC tools for one Bot. PAC fixes the caller; nothing in an MCP request can change it. */
  tools(bot: HomeBot): MausTools;
  vaultAccess?(bot: HomeBot): Promise<VaultAccess>;
  /** Folders whose skills every Bot may use. Missing folders are skipped. */
  skillFolders(): string[];
  /** Standing instructions PAC adds for every Bot, e.g. how to use PAC memory. */
  rules(): string;
  /** A Bot exists or changed. Called often, so it must be cheap when nothing changed. */
  botSeen?(bot: HomeBot): void;
  botGone?(id: string): void;
  /** Only live messages can start a memory request. Patches and history never do. */
  userMessage?(bot: HomeBot, conversation: string, message: Row, senderId: string): void;
  /** Runs once per start before Bots are provisioned, e.g. to bring over older PAC Bots. */
  prepare?(endpoint: MausEndpoint): Promise<void>;
  /** Saved PAC looks keyed by the instance's Bot ids, after migration. */
  avatars?(): Record<string, string>;
  log?(message: string, detail?: Record<string, unknown>): void;
}

export const homeServerName = (botId: string) =>
  "pac_" + NodeCrypto.createHash("sha256").update(botId).digest("hex").slice(0, 12);

/** Upstream tools PAC replaces stay off. Native memory and conversation tools stay on. */
export function homePolicy(server: string) {
  return botPolicy(server, ["mcp:agents:*"]);
}

export const matchesHomePolicy = matchesPolicy;

export function homeBot(raw: Row): HomeBot {
  return {
    id: str(raw.id),
    name: str(raw.name),
    approvalModes: [
      str(raw.approvalMode),
      // Only a task without either override inherits the Bot's mode. Keep unknown overrides.
      ...rows(raw.tasks)
        .filter((task) => task.approvalMode !== undefined || task.autoApprove !== undefined)
        .map((task) => str(task.approvalMode)),
    ],
    cwd: str(raw.cwd),
    raw,
  };
}

/** PAC's block inside the instance-wide instructions. The person's own text around it is kept. */
export function withPacRules(current: string, rules: string) {
  const start = current.indexOf(RULES_OPEN);
  const end = current.indexOf(RULES_CLOSE);
  const own =
    start >= 0 && end > start
      ? (current.slice(0, start) + current.slice(end + RULES_CLOSE.length)).trim()
      : current.trim();
  if (!rules.trim()) return own;
  return [own, RULES_OPEN + "\n" + rules.trim() + "\n" + RULES_CLOSE].filter(Boolean).join("\n\n");
}

const DROP_REQUEST = new Set([
  "authorization",
  "cookie",
  "origin",
  "referer",
  "host",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "transfer-encoding",
  "proxy-authorization",
  "content-length",
  "x-real-ip",
  "forwarded",
]);
const DROP_RESPONSE = [
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "set-cookie",
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
  "cross-origin-resource-policy",
];
// PAC owns sign-in and devices. A sign-out here would revoke the session every viewer shares.
const MANAGED = /^\/api\/(?:auth\/(?:logout|pairing|pair|sessions)|pair)(?:[/?]|$)/;

const page = (status: number, text: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;display:grid;place-items:center;height:100vh;margin:0;color:#666">${text}</body>`,
    {
      status,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    },
  );

export class OpenMausHome {
  private readonly host: OpenMausHost;
  private readonly supply: HomeSupply;
  private readonly authSyncConfig: { t3StateDir?: string | undefined; ombDataDir: string };
  private readonly sessions = new Map<string, number>();
  private readonly secret = NodeCrypto.randomBytes(32);
  private readonly bots = new Map<string, Row>();
  private readonly workingGroups = new Set<string>();
  private lastMessageAt = -Infinity;
  private readonly mounted = new Set<string>();
  private readonly retry = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly shutdown = new AbortController();
  private authWatcher?: { close(): void } | undefined;
  private mcp?: { port: number; close(): void } | undefined;
  private booted?: MausEndpoint | undefined;
  private booting?: Promise<void> | undefined;
  private watching = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(config: Omit<MausConfig, "personal" | "team" | "vaultAccess">, supply: HomeSupply) {
    this.host = new OpenMausHost({
      ...config,
      personal: true,
      vaultAccess: async (id, instance) => {
        const row = this.bots.get(id);
        if (
          !supply.vaultAccess ||
          instance !== this.booted ||
          !row ||
          row.archived ||
          row.hidden ||
          row.paused ||
          row.movedTo
        )
          return "deny";
        const decision = await supply.vaultAccess(homeBot(row));
        return this.bots.get(id) === row && instance === this.booted ? decision : "deny";
      },
    });
    this.supply = supply;
    this.authSyncConfig = { t3StateDir: config.t3StateDir, ombDataDir: config.data };
  }

  /** The running instance, provisioned for PAC. Restarts it when the process has gone. */
  async endpoint(): Promise<MausEndpoint> {
    this.shutdown.signal.throwIfAborted();
    const ep = await this.host.connect();
    if (this.booted !== ep) {
      this.booting ??= this.boot(ep).finally(() => {
        this.booting = undefined;
      });
      await this.booting;
    }
    if (!this.watching) void this.watch();
    return ep;
  }

  async close() {
    this.shutdown.abort();
    this.authWatcher?.close();
    this.authWatcher = undefined;
    for (const timer of this.retry.values()) clearTimeout(timer);
    this.mcp?.close();
    await this.host.close();
  }

  /** A browser session for the embedded app, carried in the path so it needs no cookie. */
  openSession(now = Date.now()) {
    for (const [token, expires] of this.sessions) if (expires <= now) this.sessions.delete(token);
    const token = NodeCrypto.randomBytes(24).toString("base64url");
    this.sessions.set(token, now + SESSION_TTL_MS);
    return { path: `${HOME_PREFIX}/~s/${token}/`, expiresAt: now + SESSION_TTL_MS };
  }

  /** Address parameters that open one Bot's main conversation in the app. */
  deepLink(botId: string) {
    const thread = str(this.bots.get(botId)?.threadId);
    return thread
      ? `?thread=${encodeURIComponent(thread)}&bot=${encodeURIComponent(botId)}`
      : undefined;
  }

  /** Puts a message into a Bot's main (or specified) conversation, queued behind a running turn.
   * Internal notifications must pass `source: "system"` (implied by `answer: "never"`) so their
   * sendId is never a bare UUID and cannot be mistaken for a person's private memory turn. */
  async send(
    botId: string,
    text: string,
    options: {
      threadId?: string;
      answer?: "never";
      sendId?: string;
      source?: "person" | "system";
      validateTarget?: () => boolean;
    } = {},
  ) {
    const ep = await this.endpoint();
    const threadId = options.threadId || str(this.bots.get(botId)?.threadId);
    checkTarget(options.validateTarget);
    if (!threadId) throw new MausHttpError(404, "bot not found");
    const isSystem = options.source === "system" || options.answer === "never";
    const rawSendId = options.sendId ?? NodeCrypto.randomUUID();
    const sendId = isSystem && isPersonSendId(rawSendId) ? "pac-system:" + rawSendId : rawSendId;
    await request(
      ep,
      "bots/" + encodeURIComponent(botId) + "/messages",
      {
        threadId,
        sendId,
        text,
        followUp: "queue",
        ...(options.answer ? { answer: options.answer } : {}),
      },
      { signal: this.shutdown.signal },
    );
  }

  /** Only consult the local snapshot and live stream. An idle check must never start the host. */
  hasActivitySince(cutoff: number): boolean {
    if (this.workingGroups.size || this.lastMessageAt >= cutoff) return true;
    for (const bot of this.bots.values()) {
      if (bot.busy === true) return true;
      for (const task of rows(bot.tasks)) {
        if (task.busy === true || (typeof task.updatedAt === "number" && task.updatedAt >= cutoff))
          return true;
      }
    }
    return false;
  }

  private noteMessageAt(at: unknown) {
    if (typeof at === "number" && Number.isFinite(at))
      this.lastMessageAt = Math.max(this.lastMessageAt, Math.min(Date.now(), at));
  }

  // Group frames can contain chat history. Keep only the running ids and latest activity time.
  private noteGroup(group: Row) {
    const id = str(group.id);
    if (!id) return;
    let working = group.working === true;
    for (const task of rows(group.tasks)) {
      if (task.working === true) working = true;
      this.noteMessageAt(task.updatedAt);
    }
    if (working) this.workingGroups.add(id);
    else this.workingGroups.delete(id);
  }

  private refreshGroups(snapshot: Row) {
    this.workingGroups.clear();
    for (const group of rows(snapshot.groups)) this.noteGroup(group);
  }

  /** Conversations waiting on the person, for the App's own badge. */
  summary() {
    let unread = 0;
    for (const bot of this.bots.values()) {
      if (bot.hidden === true || bot.archived === true) continue;
      const hasUnreadTask = rows(bot.tasks).some(
        (task) => task.unread === true && task.archivedAt == null && !str(task.routineRunId),
      );
      if (bot.unread === true || hasUnreadTask) unread += 1;
    }
    return { bots: this.bots.size, unread };
  }

  /** The Bots a person can pick, in the app's order. */
  list() {
    return Array.from(this.bots.values())
      .filter((bot) => bot.hidden !== true && bot.archived !== true && str(bot.id))
      .map((bot) => ({ id: str(bot.id), name: str(bot.name) }));
  }

  /** Reads a Bot's native OpenMausBot memory files (MEMORY.md, topic files, thread notes, upkeep). */
  async readNativeMemory(
    botId: string,
    options: {
      threadId?: string | undefined;
      excludeThread?: (threadId: string) => boolean;
      topicPage?: number;
      dailyDate?: string | undefined;
      validateTarget?: () => boolean;
    } = {},
  ): Promise<NativeMemorySnapshot> {
    const ep = await this.endpoint();
    checkTarget(options.validateTarget);
    const signal = this.shutdown.signal;
    const encoded = encodeURIComponent(botId);
    const [overview, mainDoc, upkeep, snapshot] = await Promise.all([
      request(ep, `bots/${encoded}/memory`, undefined, { signal }),
      request(ep, `bots/${encoded}/memory/file?path=MEMORY.md`, undefined, { signal }).then((doc) =>
        nativeDoc(doc, "MEMORY.md"),
      ),
      request(ep, `bots/${encoded}/memory/upkeep`, undefined, { signal }).catch(() => null),
      request(ep, "bots?messages=0", undefined, { signal }),
    ]);
    checkTarget(options.validateTarget);
    const bot = rows(snapshot.bots).find((row) => row.id === botId);
    if (!bot) throw new MausHttpError(404, "bot not found");
    const threadId = options.threadId ?? str(bot.threadId);
    const canReadThread = privateTask(bot, threadId) && !options.excludeThread?.(threadId);
    const topicInfos = rows(overview.topics);
    // Accept only dates listed for this bot. Never pass a client-provided file path upstream.
    const dailyDates = [
      ...new Set(
        rows(overview.logs).flatMap((info) => {
          const match = /^memory\/log\/(\d{4}-\d{2}-\d{2})\.md$/u.exec(str(info.path));
          return match?.[1] ? [match[1]] : [];
        }),
      ),
    ]
      .sort()
      .reverse();
    const dailyPath =
      options.dailyDate && dailyDates.includes(options.dailyDate)
        ? `memory/log/${options.dailyDate}.md`
        : undefined;
    // A delete can remove the last page between requests. Always return the current page number.
    const lastPage = Math.max(1, Math.ceil(topicInfos.length / TOPICS_PER_PAGE));
    const topicPage = Math.min(options.topicPage ?? 1, lastPage);
    const start = (topicPage - 1) * TOPICS_PER_PAGE;
    const page = topicInfos.slice(start, start + TOPICS_PER_PAGE);
    const [files, threadDoc, dailyDoc] = await Promise.all([
      Promise.all(
        page.map(async (info) => {
          const path = str(info.path);
          if (!/^memory\/[^/]+\.md$/u.test(path)) return null;
          const doc = await request(
            ep,
            `bots/${encoded}/memory/file?path=${encodeURIComponent(path)}`,
            undefined,
            { signal },
          )
            .then((value) => nativeDoc(value, path))
            .catch(() => null);
          if (!doc?.exists) return null;
          return {
            ...doc,
            name: str(info.name) || path.replace(/^memory\//u, "").replace(/\.md$/u, ""),
            bytes: typeof info.bytes === "number" ? info.bytes : 0,
            modifiedAt: typeof info.modifiedAt === "number" ? info.modifiedAt : 0,
          };
        }),
      ),
      canReadThread
        ? request(ep, `bots/${encoded}/memory/thread/${encodeURIComponent(threadId)}`, undefined, {
            signal,
          })
            .then((doc) => ({
              ...nativeDoc(doc, `memory/threads/${threadId}.md`),
              threadId,
              scoped: doc.scoped === true,
            }))
            .catch(() => null)
        : null,
      dailyPath
        ? request(
            ep,
            `bots/${encoded}/memory/file?path=${encodeURIComponent(dailyPath)}`,
            undefined,
            { signal },
          )
            .then((doc) => nativeDoc(doc, dailyPath))
            .catch(() => null)
        : null,
    ]);
    checkTarget(options.validateTarget);
    const topics = files.filter((item) => item !== null);
    const partial =
      !upkeep ||
      !Array.isArray(overview.topics) ||
      topics.length !== page.length ||
      (!!dailyPath && !dailyDoc?.exists) ||
      (canReadThread ? !threadDoc : options.threadId !== undefined);
    const index = object(overview.index);
    const isTemplate = MEMORY_TEMPLATE_HASHES.has(memoryHash(mainDoc.text));
    return {
      enabled: bot.memoryEnabled !== false,
      upkeepEnabled: upkeep ? upkeep.enabled === true : bot.memoryUpkeep !== false,
      learnAboutMe: bot.memoryLearnAboutMe !== false,
      ...(partial ? { partial } : {}),
      truncated: index.truncated === true,
      mainDoc: { ...mainDoc, ...(isTemplate ? { isTemplate } : {}) },
      topics,
      topicPage,
      ...(dailyDates.length ? { dailyDates } : {}),
      ...(dailyDoc?.exists ? { dailyDoc } : {}),
      topicPageSize: TOPICS_PER_PAGE,
      topicTotal: topicInfos.length,
      ...(threadDoc && (threadDoc.scoped || threadDoc.text.trim()) ? { threadDoc } : {}),
    };
  }

  /** Saves a Bot's native memory file (MEMORY.md or a topic file). */
  async saveNativeMemoryFile(
    botId: string,
    path: string,
    text: string,
    expectedHash?: string,
    validateTarget?: () => boolean,
  ): Promise<NativeMemorySaveResult> {
    const ep = await this.endpoint();
    checkTarget(validateTarget);
    const signal = this.shutdown.signal;
    const response = await fetch(`${ep.origin}/api/bots/${encodeURIComponent(botId)}/memory/file`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...(ep.token ? { authorization: "Bearer " + ep.token } : {}),
      },
      body: JSON.stringify({
        path,
        text,
        ...(expectedHash !== undefined ? { expectedHash } : {}),
      }),
      redirect: "error",
      signal,
    });
    const data = object(await response.json().catch(() => ({})));
    checkTarget(validateTarget);
    if (
      response.status === 409 &&
      typeof data.current === "string" &&
      typeof data.currentHash === "string"
    ) {
      // On first write OpenMausBot creates the seed before checking the missing file's hash.
      // Retry only against that exact seed. Its nonempty revision also bounds this to one retry.
      if (
        path === "MEMORY.md" &&
        expectedHash === memoryHash("") &&
        MEMORY_TEMPLATE_HASHES.has(data.currentHash) &&
        data.currentHash === memoryHash(data.current)
      ) {
        return this.saveNativeMemoryFile(botId, path, text, data.currentHash, validateTarget);
      }
      return {
        ok: false,
        conflict: true,
        current: data.current,
        currentHash: data.currentHash,
      };
    }
    if (!response.ok) {
      throw new MausHttpError(
        response.status,
        typeof data.error === "string" ? data.error : response.statusText,
      );
    }
    return {
      ok: true,
      doc: {
        path: str(data.path) || path,
        text: str(data.text),
        hash: str(data.hash),
        exists: data.exists === true,
      },
    };
  }

  /** Deletes a native topic memory file (never MEMORY.md). */
  async deleteNativeMemoryFile(botId: string, path: string, validateTarget?: () => boolean) {
    const ep = await this.endpoint();
    checkTarget(validateTarget);
    await request(
      ep,
      `bots/${encodeURIComponent(botId)}/memory/file?path=${encodeURIComponent(path)}`,
      undefined,
      { method: "DELETE", signal: this.shutdown.signal },
    );
    checkTarget(validateTarget);
    return { ok: true as const };
  }

  /** Triggers an immediate native memory tidy for a Bot. */
  async tidyNativeMemory(botId: string, validateTarget?: () => boolean) {
    const ep = await this.endpoint();
    checkTarget(validateTarget);
    const result = await request(
      ep,
      `bots/${encodeURIComponent(botId)}/memory/tidy`,
      {},
      {
        method: "POST",
        signal: this.shutdown.signal,
      },
    );
    checkTarget(validateTarget);
    return result;
  }

  /** The app's script, styles and images. The same open-source files for everyone. */
  async serveStatic(request: Request, rest: string) {
    if (request.method !== "GET" && request.method !== "HEAD") return page(405, "");
    if (!/^assets\/[\w.@~-]+$/.test(rest)) return page(404, "");
    const response = await this.forward(request, "/" + rest, "", false);
    // The instance answers an unknown path with its page. A missing file is a missing file.
    if (response.ok && (response.headers.get("content-type") ?? "").startsWith("text/html")) {
      await response.body?.cancel();
      return page(404, "");
    }
    return response;
  }

  async serve(request: Request, token: string, rest: string, search: string) {
    const expires = this.sessions.get(token);
    if (!expires || expires <= Date.now()) {
      this.sessions.delete(token);
      // A page request shows this text; the shell hears the message and opens a new session.
      return page(
        401,
        `会话已过期，请回到 PAC 重新打开 Bot。<script>if(parent!==window)parent.postMessage({source:"pac-omb",type:"expired"},"*")</script>`,
      );
    }
    this.sessions.set(token, Date.now() + SESSION_TTL_MS);
    const path = "/" + rest;
    if (MANAGED.test(path))
      return Response.json({ error: "由 PAC 管理登录和设备。" }, { status: 403 });
    // An older embedded client can still offer Bot template publishing.
    if (
      request.method === "POST" &&
      /^\/api\/share\/[^/]+\/(?:publish|publish-repo|library)\/?$/u.test(path)
    )
      return Response.json({ error: "unsupported" }, { status: 403 });
    // The app falls back to its event stream when the socket is refused.
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket")
      return Response.json({ error: "unsupported" }, { status: 403 });
    return this.forward(request, path, search, true);
  }

  private async forward(request: Request, path: string, search: string, authed: boolean) {
    let ep: MausEndpoint;
    try {
      ep = await this.endpoint();
    } catch (error) {
      this.supply.log?.("pac.omb: home instance unavailable", { error: String(error) });
      return page(503, "Bot 服务暂时不可用，请稍后重试。");
    }
    const headers = new Headers();
    request.headers.forEach((value, key) => {
      const name = key.toLowerCase();
      if (DROP_REQUEST.has(name) || name.startsWith("sec-") || name.startsWith("x-forwarded-"))
        return;
      if (name.startsWith("x-pac-") || name.startsWith("x-openmausbot-")) return;
      headers.set(key, value);
    });
    // A bearer session is not a browser session upstream: no cookie, origin or CSRF state.
    if (authed) headers.set("authorization", "Bearer " + ep.token);
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    let upstream: Response;
    try {
      upstream = await fetch(ep.origin + path + search, {
        method: request.method,
        headers,
        redirect: "manual",
        signal: request.signal,
        ...(hasBody ? { body: await request.arrayBuffer() } : {}),
      });
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 499 });
      this.supply.log?.("pac.omb: request failed", { path, error: String(error) });
      return Response.json({ error: "Bot 服务没有响应。" }, { status: 502 });
    }
    const out = new Headers(upstream.headers);
    for (const name of DROP_RESPONSE) out.delete(name);
    out.set("referrer-policy", "no-referrer");
    if (authed && (out.get("content-type") ?? "").startsWith("text/html")) {
      // Only the private document carries the mapping. Never put it in public assets or URLs.
      const avatars = JSON.stringify(this.supply.avatars?.() ?? {}).replaceAll("<", "\\u003c");
      const html = (await upstream.text())
        .replace(/(src|href)="\.\/assets\//g, `$1="${HOME_STATIC}/assets/`)
        .replace(
          "<head>",
          () =>
            `<head><script>${OPEN_MAUS_SHIM}</script><script type="application/json" id="pac-avatars">${avatars}</script><style>${OPEN_MAUS_STYLE}</style>`,
        );
      out.set("cache-control", "no-store");
      out.delete("etag");
      return new Response(html, { status: upstream.status, headers: out });
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }

  private tokenFor(botId: string) {
    return NodeCrypto.createHmac("sha256", this.secret).update(botId).digest("base64url");
  }

  private async listen() {
    if (this.mcp) return this.mcp;
    const server = NodeHttp.createServer((req, res) => {
      const id = /^\/mcp\/([\w-]{1,128})$/.exec(req.url ?? "")?.[1];
      const bot = id ? this.bots.get(id) : undefined;
      const sent = req.headers.authorization ?? "";
      const expected = id ? "Bearer " + this.tokenFor(id) : "";
      if (
        !id ||
        !bot ||
        req.headers.origin ||
        sent.length !== expected.length ||
        !NodeCrypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected))
      ) {
        res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end();
        return;
      }
      answerMausTools(req, res, this.supply.tools(homeBot(bot)));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("PAC 工具服务不可用");
    }
    this.mcp = {
      port: address.port,
      close: () => {
        server.close();
        server.closeAllConnections();
      },
    };
    return this.mcp;
  }

  private async boot(ep: MausEndpoint) {
    const signal = this.shutdown.signal;
    await this.listen();
    this.mounted.clear();
    const config = await request(ep, "config", undefined, { signal });
    const onboarding = object(config.onboarding);
    const rules = withPacRules(str(config.everyBotRules), this.supply.rules());
    const seen = Array.isArray(onboarding.hintsSeen) ? onboarding.hintsSeen.map(str) : [];
    const unseen = SEEN_NOTICES.filter((id) => !seen.includes(id));
    const patch: Row = {
      ...(onboarding.completedAt && !unseen.length
        ? {}
        : {
            onboarding: {
              ...(onboarding.completedAt
                ? {}
                : { completedAt: new Date().toISOString(), version: 1 }),
              ...(unseen.length ? { hintsSeen: [...seen, ...unseen] } : {}),
            },
          }),
      ...(object(config.features).promotions === false ? {} : { features: { promotions: false } }),
      ...(rules === str(config.everyBotRules) ? {} : { everyBotRules: rules }),
    };
    if (Object.keys(patch).length) await request(ep, "config", patch, { method: "PATCH", signal });
    const linked = new Set(
      rows((await request(ep, "workspace-skills", undefined, { signal })).linkedFolders).map(
        (folder) => str(folder.path),
      ),
    );
    for (const path of this.supply.skillFolders()) {
      if (linked.has(path)) continue;
      await request(
        ep,
        "workspace-skills/linked-folders",
        { path, scope: { allBots: true } },
        { signal },
      ).catch((error: unknown) =>
        this.supply.log?.("pac.omb: skill folder not linked", { path, error: String(error) }),
      );
    }
    await this.supply.prepare?.(ep);
    const snapshot = await request(ep, "bots?messages=0", undefined, { signal });
    this.refreshGroups(snapshot);
    this.bots.clear();
    for (const bot of rows(snapshot.bots)) if (str(bot.id)) this.bots.set(str(bot.id), bot);
    for (const bot of Array.from(this.bots.values())) await this.provision(ep, bot);
    this.booted = ep;
    const synced = new Set([
      ...this.host.consumeSyncedAuthInstances(),
      ...syncSharedProviderAuth({ ...this.authSyncConfig, log: this.supply.log }).changed,
    ]);
    if (synced.size > 0) {
      void refreshSharedInstances(ep, Array.from(synced), { signal, log: this.supply.log });
    }
    this.authWatcher ??= watchSharedProviderAuth({
      ...this.authSyncConfig,
      log: this.supply.log,
      onChanged: (ids) => {
        if (this.booted && !this.shutdown.signal.aborted) {
          void refreshSharedInstances(this.booted, ids, {
            signal: this.shutdown.signal,
            log: this.supply.log,
          });
        }
      },
    });
  }

  /** Space can send immediately after creation, before the event stream installs the tools. */
  async ensureSpaceTools(ep: MausEndpoint, bot: Row) {
    const id = str(bot.id);
    const ready = (row: Row) =>
      this.mounted.has(id) && matchesHomePolicy(row, homePolicy(homeServerName(id)));
    if (ready(bot)) return;
    const prepare = this.chain.then(async () => {
      const latest = object((await request(ep, "bots/" + id + "?messages=0")).bot);
      if (latest.id !== id || latest.archived || latest.hidden || latest.paused || latest.movedTo)
        throw new MausHttpError(409, "Bot unavailable");
      this.bots.set(id, latest);
      if (ready(latest)) return;
      await this.provision(ep, latest);
      const updated = object((await request(ep, "bots/" + id + "?messages=0")).bot);
      if (updated.id !== id || !ready(updated))
        throw new MausHttpError(503, "Space tools not ready");
    });
    this.chain = prepare.catch(() => undefined);
    await prepare;
  }

  /** Mount PAC's tools for one Bot and keep native memory enabled alongside PAC's tools. */
  private async provision(ep: MausEndpoint, bot: Row) {
    const id = str(bot.id);
    if (!id || !this.mcp) return;
    const signal = this.shutdown.signal;
    const name = homeServerName(id);
    if (!this.mounted.has(id)) {
      const fields = {
        type: "http",
        url: `http://127.0.0.1:${this.mcp.port}/mcp/${id}`,
        headers: { Authorization: "Bearer " + this.tokenFor(id) },
      };
      const route = "mcp/servers/" + name;
      try {
        await request(ep, route, fields, { method: "PUT", signal });
      } catch (error) {
        if (!(error instanceof MausHttpError && error.status === 404)) throw error;
        await request(ep, "mcp/servers", { name, ...fields }, { signal });
      }
      await request(ep, route, { enabled: true }, { method: "PATCH", signal });
      this.mounted.add(id);
    }
    const policy = homePolicy(name);
    if (!matchesHomePolicy(bot, policy)) {
      try {
        await request(ep, "bots/" + id, policy, { method: "PATCH", signal });
      } catch (error) {
        // Upstream refuses some changes while a turn runs. The next event for this Bot retries.
        this.supply.log?.("pac.omb: bot policy pending", { id, error: String(error) });
        if (!this.retry.has(id))
          this.retry.set(
            id,
            setTimeout(() => {
              this.retry.delete(id);
              const latest = this.bots.get(id);
              if (latest && this.booted === ep) this.enqueue(() => this.provision(ep, latest));
            }, 15_000),
          );
        return;
      }
    }
    this.supply.botSeen?.(homeBot(bot));
  }

  private enqueue(job: () => Promise<void>) {
    this.chain = this.chain.then(job).catch((error: unknown) => {
      this.supply.log?.("pac.omb: provisioning failed", { error: String(error) });
    });
  }

  private async forget(ep: MausEndpoint, id: string) {
    this.bots.delete(id);
    this.mounted.delete(id);
    this.supply.botGone?.(id);
    await request(ep, "mcp/servers/" + homeServerName(id), undefined, {
      method: "DELETE",
      signal: this.shutdown.signal,
    }).catch(() => undefined);
  }

  private async refreshBots(ep: MausEndpoint) {
    const snapshot = await request(ep, "bots?messages=0", undefined, {
      signal: this.shutdown.signal,
    });
    this.refreshGroups(snapshot);
    const next = new Map<string, Row>();
    for (const bot of rows(snapshot.bots)) {
      const id = str(bot.id);
      if (id) next.set(id, bot);
    }
    this.bots.clear();
    for (const [id, bot] of next) {
      this.bots.set(id, bot);
      if (!this.mounted.has(id) || !matchesHomePolicy(bot, homePolicy(homeServerName(id)))) {
        this.enqueue(async () => {
          const current = this.bots.get(id);
          if (current) await this.provision(ep, current);
        });
      }
    }
  }

  /** Follows the instance's event stream so new and changed Bots are provisioned at once. */
  private async watch() {
    if (this.watching) return;
    this.watching = true;
    const signal = this.shutdown.signal;

    try {
      while (!signal.aborted) {
        try {
          const ep = await this.endpoint();
          await this.follow(ep);
        } catch (error) {
          if (signal.aborted) return;
          this.supply.log?.("pac.omb: event stream ended", { error: String(error) });
        }
        await NodeTimersPromises.setTimeout(3000, undefined, { signal }).catch(() => undefined);
      }
    } finally {
      this.watching = false;
    }
  }

  private async follow(ep: MausEndpoint) {
    const signal = this.shutdown.signal;
    const res = await fetch(ep.origin + "/api/events?screens=off", {
      headers: { authorization: "Bearer " + ep.token },
      signal,
      redirect: "error",
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new Error("OpenMausBot 事件流不可用 (" + res.status + ")");
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      // A Bot can be created between the boot snapshot and the first subscription.
      await this.refreshBots(ep);
      while (!signal.aborted) {
        const part = await reader.read();
        if (part.done) return;
        buffer += decoder.decode(part.value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        if (buffer.length > 8_000_000) return;
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          let frame: Row;
          try {
            frame = object(JSON.parse(line.slice(5)));
          } catch {
            continue;
          }
          if (frame.kind === "bot") {
            const bot = object(frame.bot);
            const id = str(bot.id);
            if (!id) continue;
            // Frames can carry a partial Bot. Keep what earlier frames established.
            const merged = { ...this.bots.get(id), ...bot };
            this.bots.set(id, merged);
            this.enqueue(() => this.provision(ep, this.bots.get(id) ?? merged));
          } else if (frame.kind === "group") {
            this.noteGroup(object(frame.group));
          } else if (frame.kind === "group.deleted") {
            this.workingGroups.delete(str(frame.groupId));
          } else if (frame.kind === "message") {
            const message = object(frame.message);
            this.noteMessageAt(message.at);
            const thread = str(frame.threadId);
            if (!this.supply.userMessage || !ep.senderId || !thread || message.role !== "user")
              continue;
            for (const bot of this.bots.values()) {
              if (!rows(bot.tasks).some((task) => task.threadId === thread)) continue;
              this.supply.userMessage(homeBot(bot), thread, message, ep.senderId);
              break;
            }
          } else if (frame.kind === "bot.deleted") {
            const id = str(frame.botId) || str(frame.id);
            if (id) this.enqueue(() => this.forget(ep, id));
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
}
