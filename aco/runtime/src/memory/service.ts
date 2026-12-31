// oxlint-disable effecttsgo/global-date -- Runtime settings are stored outside the Effect runtime.
import {
  MEMORY_PAGE_SIZE,
  PAC_UI_LOCALES,
  validTimeZone,
  type MemoryItemsPage,
  type MemoryKind,
  type MemoryProfileEdit,
  type MemoryScope,
  type MemorySearchMethod,
  type MemorySettings,
  type PacUiLocale,
  type ThreadMemorySetting,
} from "@t3tools/pac-contracts";
import type { PacProject, PacT3Access } from "../module.ts";
import { openMemoryDb } from "../store/memoryDb.ts";
import type { PacDb } from "../store/sqlite.ts";
import { PacHttpError } from "../util.ts";
import { BotMemoryQueue } from "./botQueue.ts";
import { MemoryDream } from "./dream.ts";
import type { EverOSLike } from "./everos.ts";
import { memoryPeer, spaceIdOfPeer, spaceMemoryPeer } from "./memoryPeer.ts";
import { botPeerId, groupPeerId } from "./wings.ts";
import {
  checkedText,
  episodeId,
  forgetReference,
  memoryItem,
  memoryRoot,
  recallReferences,
} from "./nativeMemory.ts";
import { looksSecret } from "./privacy.ts";

const invalid = (message: string) => new PacHttpError(400, "invalid_argument", message);
export const memoryUnavailable = () =>
  new PacHttpError(503, "memory_unavailable", "记忆服务暂不可用，请稍后重试。");

export async function memoryRequest<A>(request: () => Promise<A>): Promise<A> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof PacHttpError) throw error;
    throw memoryUnavailable();
  }
}

export interface KnownSpaceSummary {
  readonly id: string;
  readonly name: string;
  readonly projectId?: string | undefined;
  readonly role?: "owner" | "editor" | "viewer" | undefined;
  readonly memberCount?: number | undefined;
}

export interface MemoryServiceOptions {
  dataDir: string;
  engine: EverOSLike;
  queue?: PacT3Access["memoryQueue"];
  readOnly?: () => boolean;
  bots?: () => ReadonlyArray<{ botId: string; name: string }>;
  groups?: () => ReadonlyArray<{ channelId: string; title: string }>;
  botIdForThread?: (threadId: string) => string | undefined;
  projects?: () => Promise<PacProject[]>;
  spaces?: () => KnownSpaceSummary[];
  now?: () => number;
}

export class MemoryService {
  readonly db: PacDb;
  readonly botQueue: BotMemoryQueue;
  readonly dream: MemoryDream;
  private readonly options: MemoryServiceOptions;

  constructor(options: MemoryServiceOptions) {
    this.options = options;
    this.db = openMemoryDb(options.dataDir);
    this.dream = new MemoryDream(this.db, options.now ?? Date.now);
    this.botQueue = new BotMemoryQueue(this.db, options.engine, {
      now: () => this.options.now?.() ?? Date.now(),
      accepts: (bot, owner) => {
        const settings = this.settings();
        return (
          settings.enabled &&
          settings.autoDigest &&
          this.options.botIdForThread?.(owner) === bot &&
          this.threadSetting(owner).enabled
        );
      },
      paused: () => !!options.readOnly?.(),
      userName: () => this.userName(),
      rememberPeer: (peer) => this.rememberPeer(peer),
    });
  }

  close() {
    this.botQueue.close();
    this.db.close();
  }

  private iso() {
    return new Date(this.options.now?.() ?? Date.now()).toISOString();
  }

  threadSetting(threadId: string): ThreadMemorySetting {
    const row = this.db.get<{ enabled: number; peer_id: string | null }>(
      "SELECT enabled, peer_id FROM thread_memory WHERE thread_id = ?",
      threadId,
    );
    const botId = this.options.botIdForThread?.(threadId);
    const peer = row?.peer_id ?? (botId ? botPeerId(botId) : undefined);
    return { threadId, enabled: row ? row.enabled === 1 : true, ...(peer ? { peerId: peer } : {}) };
  }

  setThread(threadId: string, enabled: boolean): ThreadMemorySetting {
    if (!threadId || typeof enabled !== "boolean")
      throw invalid("Expected a thread and a memory switch.");
    this.db.run(
      "INSERT INTO thread_memory (thread_id, enabled, updated_at) VALUES (?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at",
      threadId,
      enabled ? 1 : 0,
      this.iso(),
    );
    if (!enabled) {
      this.options.engine.cancelWrites?.(threadId);
      this.options.engine.cancelPersonal?.();
      this.botQueue.discard(null, null, threadId);
    }
    return this.threadSetting(threadId);
  }

  memoryEnabled(): boolean {
    return (
      this.db.get<{ value: string }>("SELECT value FROM memory_setting WHERE key = 'enabled'")
        ?.value !== "0"
    );
  }

  settings(): MemorySettings {
    return {
      enabled: this.memoryEnabled(),
      dream:
        this.db.get<{ value: string }>("SELECT value FROM memory_setting WHERE key='dream'")
          ?.value !== "0",
      profileSummary:
        this.db.get<{ value: string }>(
          "SELECT value FROM memory_setting WHERE key = 'profileSummary'",
        )?.value !== "0",
      autoDigest:
        this.db.get<{ value: string }>("SELECT value FROM memory_setting WHERE key = 'autoDigest'")
          ?.value !== "0",
    };
  }

  setSettings(input: Partial<MemorySettings>): MemorySettings {
    const previous = this.settings();
    const keys = ["enabled", "autoDigest", "profileSummary", "dream"] as const;
    for (const key of keys) {
      if (input[key] !== undefined && typeof input[key] !== "boolean")
        throw new PacHttpError(
          400,
          "invalid_argument",
          PacHttpError.text`${key} must be a boolean.`,
        );
    }
    for (const key of keys) {
      if (input[key] === undefined) continue;
      this.db.run(
        `INSERT INTO memory_setting (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        key,
        input[key] ? "1" : "0",
      );
    }
    if (input.enabled === false || input.autoDigest === false) {
      this.options.engine.cancelWrites?.();
      this.botQueue.discard();
    }
    // Learning resumes only from conversations held under the new consent. Turning memory or
    // 夜间整理 back on starts a new window; other switches neither widen nor narrow what may be
    // learned, so they must not discard the cross-conversation history.
    if (keys.some((key) => input[key] === false && previous[key]))
      this.options.engine.cancelPersonal?.();
    if ((["enabled", "dream"] as const).some((key) => input[key] === true && !previous[key]))
      this.resetPersonalWindow();
    return this.settings();
  }

  resetPersonalWindow() {
    this.options.engine.cancelPersonal?.();
    this.db.run(
      "INSERT OR REPLACE INTO memory_setting(key,value) VALUES ('personalSince',?)",
      String(this.options.now?.() ?? Date.now()),
    );
  }

  userName(): string {
    return (
      this.db.get<{ value: string }>("SELECT value FROM memory_setting WHERE key='userName'")
        ?.value || "User"
    );
  }

  portraitLocale() {
    const saved = this.db.get<{ value: string }>(
      "SELECT value FROM memory_setting WHERE key='portraitLocale'",
    )?.value;
    return PAC_UI_LOCALES.find((locale) => locale === saved);
  }

  setUserName(value: unknown, timeZone?: unknown, locale?: PacUiLocale) {
    const zone = validTimeZone(timeZone);
    if (timeZone !== undefined && !zone) throw invalid("Invalid time zone.");
    if (typeof value !== "string") throw invalid("Expected a display name.");
    const name = value.replace(/\s+/gu, " ").trim();
    if (name.length > 80 || name.includes("@") || looksSecret(name) || /[<>]/u.test(name))
      throw invalid("Invalid display name.");
    if (this.userName() !== (name || "User") || (locale && this.portraitLocale() !== locale))
      this.options.engine.cancelPersonal?.();
    this.db.run(
      "INSERT INTO memory_setting (key,value) VALUES ('userName',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      name,
    );
    if (zone)
      this.db.run("INSERT OR REPLACE INTO memory_setting(key,value) VALUES ('dreamZone',?)", zone);
    if (locale)
      this.db.run(
        "INSERT OR REPLACE INTO memory_setting(key,value) VALUES ('portraitLocale',?)",
        locale,
      );
  }

  rememberPeer(peer: string) {
    this.db.run("INSERT OR IGNORE INTO memory_peer (peer) VALUES (?)", peer);
  }

  hasPeer(peer: string) {
    return !!this.db.get("SELECT 1 FROM memory_peer WHERE peer=?", peer);
  }

  knownPeers() {
    return this.db.all<{ peer: string }>("SELECT peer FROM memory_peer").map((row) => row.peer);
  }

  async scopes(requireProjects = false): Promise<MemoryScope[]> {
    const entries = new Map<string, MemoryScope>();
    const add = (peer: string, entry: Omit<MemoryScope, "id" | "root" | "peerId">) => {
      entries.set(peer, {
        ...entry,
        root: memoryRoot(peer),
        peerId: peer,
        id:
          peer === "personal" ? "user" : entry.spaceId ? "space:" + entry.spaceId : "peer:" + peer,
      });
    };
    add("personal", { kind: "user", label: "你" });
    // A transient catalog failure must not finish a night as if every project were empty.
    const projects = this.options.projects?.();
    for (const project of (await (requireProjects ? projects : projects?.catch(() => []))) ?? [])
      add(memoryPeer(project.id), { kind: "project", label: project.title, projectId: project.id });
    for (const bot of this.options.bots?.() ?? [])
      add(botPeerId(bot.botId), { kind: "bot", label: bot.name, botId: bot.botId });
    for (const group of this.options.groups?.() ?? [])
      add(groupPeerId(group.channelId), { kind: "group", label: group.title });
    for (const space of this.options.spaces?.() ?? [])
      add(spaceMemoryPeer(space.id), {
        kind: "space",
        label: space.name,
        spaceId: space.id,
        ...(space.projectId ? { projectId: space.projectId } : {}),
        ...(space.role ? { role: space.role } : {}),
      });
    for (const peer of this.knownPeers()) {
      if (entries.has(peer)) continue;
      const kind = peer.startsWith("bot-")
        ? "bot"
        : peer.startsWith("space-")
          ? "space"
          : peer.startsWith("group-")
            ? "group"
            : "project";
      add(peer, {
        kind,
        label: peer,
        deleted: true,
        ...(kind === "space" ? { spaceId: spaceIdOfPeer(peer) } : {}),
      });
    }
    return Array.from(entries.values());
  }

  private writable() {
    if (this.options.readOnly?.())
      throw new PacHttpError(403, "read_only", "升级期间记忆暂时只读。");
  }

  private async resolveScope(scope: string, action: "read" | "write" | "remove" = "read") {
    const target = (await this.scopes()).find((entry) => entry.id === scope);
    if (!target?.peerId) throw invalid("Unknown memory scope.");
    if (action !== "read") {
      this.writable();
      if (target.role === "viewer" || (action === "write" && target.deleted))
        throw new PacHttpError(403, "forbidden", "不能修改此范围内的记忆。");
    }
    return { target, peer: target.peerId };
  }

  private async resolve(scope: string, action: "read" | "write" | "remove" = "read") {
    return (await this.resolveScope(scope, action)).peer;
  }

  async list(
    scope: string,
    kind: MemoryKind,
    page: number,
    includeBotLearning = false,
  ): Promise<MemoryItemsPage> {
    const { target, peer } = await this.resolveScope(scope);
    if (!Number.isSafeInteger(page) || page < 1) throw invalid("Invalid page.");
    const data = await this.options.engine.list({ peer, kind, page, pageSize: MEMORY_PAGE_SIZE });
    const result: MemoryItemsPage = {
      total: data.total,
      items: data.items.map((row) => memoryItem(peer, row, scope)),
    };
    if (includeBotLearning && kind === "episode" && target.kind === "bot" && !target.deleted) {
      const settings = this.settings();
      result.botLearning = {
        enabled: settings.enabled && settings.autoDigest,
        ...this.botQueue.counts(peer),
      };
    }
    return result;
  }

  async search(
    scope: string,
    query: string,
    method: MemorySearchMethod,
    kind: MemoryKind,
    limit = 30,
  ): Promise<MemoryItemsPage> {
    const peer = await this.resolve(scope);
    const text = checkedText(query, 2000);
    if (kind !== "episode" && method === "llm_multiround") throw invalid("仅支持多轮检索经历。");
    if (method !== "keyword" && !this.memoryEnabled()) throw memoryUnavailable();
    const rows = await this.options.engine.recall({
      peer,
      query: text,
      method,
      agent: kind !== "episode",
      limit,
    });
    const items = rows
      .filter((row) => row.kind === kind)
      .slice(0, limit)
      .map((row) => memoryItem(peer, row, scope));
    return { total: items.length, items };
  }

  async profile(scope: string) {
    return this.options.engine.profile(await this.resolve(scope));
  }

  async editProfile(scope: string, edit: MemoryProfileEdit) {
    const peer = await this.resolve(
      scope,
      edit.field === "reset" || edit.text === "" ? "remove" : "write",
    );
    if (edit.etag !== null && (typeof edit.etag !== "string" || !/^[0-9a-f]{64}$/u.test(edit.etag)))
      throw invalid("Invalid profile version.");
    if (
      ![
        "summary",
        "explicit_info",
        "implicit_traits",
        "do_not_record",
        "pending",
        "reset",
      ].includes(edit.field) ||
      typeof edit.text !== "string" ||
      (edit.field === "pending" && edit.index === undefined) ||
      (edit.index !== undefined && (!Number.isSafeInteger(edit.index) || edit.index < 0))
    )
      throw invalid("Invalid profile change.");
    const text = edit.text.trim();
    if (text && (text.length > (edit.field === "summary" ? 2000 : 600) || looksSecret(text)))
      throw invalid("请检查长度，并移除凭据。");
    if (!text && edit.field !== "summary" && edit.field !== "reset" && edit.index === undefined)
      throw invalid("请选择要删除的内容。");
    const profile = await this.options.engine.setProfile(peer, {
      field: edit.field,
      text,
      etag: edit.etag,
      ...(edit.index === undefined ? {} : { index: edit.index }),
    });
    this.rememberPeer(peer);
    if (peer === "personal" && (edit.field === "reset" || edit.field === "do_not_record" || !text))
      this.resetPersonalWindow();
    return profile;
  }

  async create(scope: string, content: string) {
    const peer = await this.resolve(scope, "write");
    if (!this.memoryEnabled()) throw memoryUnavailable();
    const row = await this.options.engine.note(peer, checkedText(content), this.userName());
    this.rememberPeer(peer);
    return memoryItem(peer, row, scope);
  }

  async forget(scope: string, id: string) {
    const peer = await this.resolve(scope, "remove");
    if (!episodeId.test(id)) throw invalid("Invalid episode.");
    return { removed: await this.options.engine.forgetEpisodes(peer, [id]) };
  }

  async forgetSession(scope: string, session: string) {
    const peer = await this.resolve(scope, "remove");
    if (!session || !/^[a-zA-Z0-9_.@+-]{1,128}$/u.test(session)) throw invalid("Invalid session.");
    this.botQueue.discard(peer, session);
    await this.options.queue?.discard({ peer, threadId: session });
    return { removed: await this.options.engine.forgetSession(peer, session) };
  }

  async clear(scope?: string) {
    this.writable();
    const peer = scope === undefined ? null : await this.resolve(scope, "remove");
    this.botQueue.discard(peer);
    await this.options.queue?.discard(peer === null ? {} : { peer });
    await this.options.engine.clear(peer);
    // EverOS numbers episodes per day from 1 again, so a cleared partition reuses ids. Progress
    // kept for the old ones would make Dream skip the new episodes as already reviewed.
    this.db.run("DELETE FROM memory_native_profile_seen WHERE ? IS NULL OR peer=?", peer, peer);
    if (peer === null || peer === "personal") {
      this.resetPersonalWindow();
      this.db.run("DELETE FROM memory_dream");
    }
    this.db.run("DELETE FROM memory_peer WHERE ? IS NULL OR peer=?", peer, peer);
    return { ok: true as const };
  }

  async activity(threadId: string) {
    const activity = await this.options.queue?.activity(threadId);
    if (!activity) return {};
    const page = activity.peer
      ? await this.options.engine
          .list({
            peer: activity.peer,
            kind: "episode",
            session: threadId,
            pageSize: 1,
          })
          .catch(() => undefined)
      : undefined;
    return { offered: activity.offered, ...(page ? { saved: page.total } : {}) };
  }

  /** Only called after the host verifies the Space task and membership. */
  async projectRecall(projectId: string, threadId: string, query: string) {
    const enabled = () => this.memoryEnabled() && this.threadSetting(threadId).enabled;
    if (!enabled()) return [];
    const peers = [
      memoryPeer(projectId),
      ...(this.options.spaces?.() ?? [])
        .filter((space) => space.projectId === projectId)
        .map((space) => spaceMemoryPeer(space.id)),
    ];
    const results = await Promise.allSettled(
      peers.map((peer) => recallReferences(this.options.engine, peer, query)),
    );
    if (!enabled()) return [];
    const hits = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    if (results.every((r) => r.status === "rejected")) throw memoryUnavailable();
    return hits;
  }

  async botMemory(
    botId: string,
    threadId: string,
    action: "recall" | "save" | "forget",
    input: string,
  ) {
    if (
      !this.memoryEnabled() ||
      !this.threadSetting(threadId).enabled ||
      this.options.botIdForThread?.(threadId) !== botId
    )
      throw new PacHttpError(403, "forbidden", "当前对话不能访问记忆。");
    const peer = botPeerId(botId);
    const engine = this.options.engine;
    if (action === "recall") {
      const hits = await recallReferences(engine, peer, input);
      if (
        !this.memoryEnabled() ||
        !this.threadSetting(threadId).enabled ||
        this.options.botIdForThread?.(threadId) !== botId
      )
        return [];
      return hits;
    }
    this.writable();
    if (action === "forget") return { removed: await forgetReference(engine, peer, input) };
    const item = await engine.note(peer, checkedText(input), this.userName(), threadId);
    this.rememberPeer(peer);
    return { uri: memoryItem(peer, item).uri };
  }
}
