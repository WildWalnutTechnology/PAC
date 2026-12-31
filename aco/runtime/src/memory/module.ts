import type { Bot } from "@t3tools/pac-contracts";
import {
  MEMORY,
  MEMORY_API,
  pacUiLocaleFromAcceptLanguage,
  type MemoryKind,
  type MemoryProfileEdit,
  type MemorySearchMethod,
  type MemoryStatusDetail,
} from "@t3tools/pac-contracts";

import {
  json,
  type PacHttpRoute,
  type PacModule,
  type PacRuntimeContext,
  type PacT3Access,
} from "../module.ts";
import { isRecord, PacHttpError, readJson, requireString } from "../util.ts";
import { readGlobalInstructions, writeGlobalInstructions } from "./instructions.ts";
import { spaceMemoryPeer } from "./memoryPeer.ts";
import { dispatchStatus, hasActiveDispatch } from "../maintenance/dispatch.ts";
import { EverOSClient, everosSession, type EverOSLike } from "./everos.ts";
import { cliMemoryRoutes } from "./cliRoutes.ts";
import { pacMemoryPolicy, setPacEverOS, setPacMemoryPolicy } from "./policy.ts";
import {
  MemoryService,
  memoryRequest,
  memoryUnavailable,
  type KnownSpaceSummary,
} from "./service.ts";

export type MemoryStatus = MemoryStatusDetail;

export interface MemoryModuleService {
  status(): Promise<MemoryStatus>;
  readonly memory: MemoryService;
  readonly client: EverOSLike;
  /** Semantic search over memories (files 问 PAC). */
  search(input: unknown, options?: { limit?: number }): Promise<{ items: unknown[] }>;
}

export interface MemoryModuleOptions {
  everos?: EverOSLike;
  now?: () => number;
}

interface BotsLookup {
  hasActivitySince?(cutoff: number): boolean;
  lookupBotIdForThread?(threadId: string): string | undefined;
  botIdForThread?(threadId: string): Promise<string | undefined> | string | undefined;
  store?: {
    legacyChannels?(): Array<{ channelId: string; title: string; kind: string }>;
    listBots?(): Bot[];
  };
}

interface SpaceServiceLookup {
  listHostedSpaces?(): ReadonlyArray<KnownSpaceSummary>;
  listRecentCommitsForProject?(
    projectId: string,
    limit?: number,
  ): ReadonlyArray<{
    readonly title: string;
    readonly summary: string;
    readonly authorName: string;
    readonly sourceComputer: string | null;
    readonly files: readonly string[];
    readonly createdAt: string;
  }>;
}

export function createMemoryModule(options: MemoryModuleOptions = {}): PacModule {
  let memory: MemoryService | undefined;
  let runNow: (() => Promise<void>) | undefined;
  let client: EverOSLike | undefined;
  let queue: PacT3Access["memoryQueue"];
  let homeDir = "";
  let projects: PacRuntimeContext["projects"];

  const service = () => {
    if (!memory) throw new PacHttpError(503, "unavailable", "The memory module is not running.");
    return memory;
  };

  const engine = () => {
    if (!client) throw memoryUnavailable();
    return client;
  };

  const status = async (): Promise<MemoryStatus> => {
    const [current, counts] = await Promise.all([
      client?.health(),
      queue?.counts().catch(() => undefined),
    ]);
    const peers = memory?.knownPeers() ?? [];
    const bots = memory?.botQueue.counts();
    return {
      available: current?.healthy ?? false,
      ...(current?.version ? { version: current.version } : {}),
      ...(current?.healthy ? {} : { error: "EverOS is unavailable." }),
      enabled: memory?.memoryEnabled() ?? false,
      memoryScopes: peers.length,
      ...(memory ? { dream: memory.dream.status() } : {}),
      pendingDigests: (counts?.pendingDigests ?? 0) + (bots?.pendingDigests ?? 0),
      failedDigests: (counts?.failedDigests ?? 0) + (bots?.failedDigests ?? 0),
    };
  };

  const semanticSearch = async (input: unknown, options?: { limit?: number }) => {
    if (!memory?.memoryEnabled() || typeof input !== "string" || !input.trim())
      return { items: [] };
    const result = await memory.search(
      "user",
      input,
      "hybrid",
      "episode",
      Math.min(20, Math.max(1, options?.limit ?? 10)),
    );
    return memory.memoryEnabled() ? result : { items: [] };
  };

  const kind = (value: unknown): MemoryKind => {
    if (value === null || value === undefined) return "episode";
    if (value === "episode" || value === "agent_case" || value === "agent_skill") return value;
    throw new PacHttpError(400, "invalid_argument", "Unknown memory type.");
  };
  const method = (value: unknown): MemorySearchMethod => {
    if (value === undefined) return "hybrid";
    if (
      value === "vector" ||
      value === "keyword" ||
      value === "hybrid" ||
      value === "agentic" ||
      value === "llm_multiround"
    )
      return value;
    throw new PacHttpError(400, "invalid_argument", "Unknown search method.");
  };
  const body = async (request: Request) => {
    const data = await readJson<unknown>(request);
    if (!isRecord(data) || Array.isArray(data))
      throw new PacHttpError(400, "invalid_argument", "Expected an object.");
    return data;
  };
  // The agent's separately scoped tools must never gain access to the user's administrative routes.
  const route = (
    method: PacHttpRoute["method"],
    path: string,
    run: (...args: Parameters<PacHttpRoute["handle"]>) => Promise<unknown>,
  ): PacHttpRoute => ({
    method,
    path,
    auth: "session",
    async handle(request, ctx) {
      if (ctx.caller.kind !== "user")
        throw new PacHttpError(403, "forbidden", "User session required.");
      const response = json(await memoryRequest(() => run(request, ctx)));
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
  });

  return {
    name: "memory",
    async start(ctx: PacRuntimeContext) {
      homeDir = ctx.homeDir;
      projects = ctx.projects;
      client =
        options.everos ??
        new EverOSClient({
          homeDir: ctx.homeDir,
          dataDir: ctx.dataDir,
          enabled: () => memory?.memoryEnabled() === true,
          // After a top-up, retry what failed while credit was out instead of waiting a week.
          onActive: () => {
            void queue?.retry().catch(() => undefined);
            try {
              memory?.botQueue.retry();
            } catch {
              /* The Bot queue may be closing. */
            }
          },
        });
      const bots = () => ctx.getService<BotsLookup>("bots");
      const listHostedSpaces = (): KnownSpaceSummary[] => [
        ...(ctx.getService<SpaceServiceLookup>("space")?.listHostedSpaces?.() ?? []),
      ];
      queue = ctx.t3?.memoryQueue;
      const readOnly = () => /^(?:1|true|yes|on)$/i.test(process.env.PAC_BOT_READ_ONLY ?? "");
      memory = new MemoryService({
        engine: client,
        queue,
        dataDir: ctx.dataDir,
        bots: () => bots()?.store?.listBots?.() ?? [],
        spaces: listHostedSpaces,
        groups: () =>
          (bots()?.store?.legacyChannels?.() ?? []).filter((channel) => channel.kind === "group"),
        botIdForThread: (threadId) => {
          const lookup = bots();
          const direct = lookup?.lookupBotIdForThread?.(threadId);
          if (direct) return direct;
          const other = lookup?.botIdForThread?.(threadId);
          return typeof other === "string" ? other : undefined;
        },
        readOnly,
        ...(options.now ? { now: options.now } : {}),
        ...(ctx.projects ? { projects: ctx.projects } : {}),
      });
      const installed = memory;
      const engine = client;
      // Warm existing stores off the startup path. OME can then resume
      // interrupted extraction and run its weekly reflection without a chat.
      if (installed.memoryEnabled() && installed.knownPeers().length && engine.searchReady())
        void engine.health().catch(() => undefined);
      setPacEverOS(engine);
      setPacMemoryPolicy({
        enabled: (threadId) =>
          installed.memoryEnabled() && installed.threadSetting(threadId).enabled,
        autoDigest: () => installed.settings().autoDigest,
        profileSummary: () => installed.settings().profileSummary !== false,
        resetPersonalWindow: () => installed.resetPersonalWindow(),
        dream: async (activity, signal, manual = false) => {
          // The server supplies live SQL queries, never a snapshot of allowed threads.
          if (!manual)
            runNow = async () => {
              await pacMemoryPolicy()?.dream?.(activity, new AbortController().signal, true);
            };
          const prepare = engine.preparePersonal?.bind(engine);
          const commit = engine.commitPersonal?.bind(engine);
          if (!prepare || !commit || !ctx.projects) return;
          const name = installed.userName();
          const locale = installed.portraitLocale();
          const enabled = () => {
            if (
              signal.aborted ||
              memory !== installed ||
              dispatchStatus(ctx.dataDir).paused ||
              readOnly() ||
              !engine.searchReady() ||
              !ctx.getService<SpaceServiceLookup>("space")?.listHostedSpaces
            )
              return false;
            const settings = installed.settings();
            return (
              settings.enabled &&
              settings.autoDigest &&
              settings.profileSummary !== false &&
              settings.dream === true &&
              installed.userName() === name &&
              installed.portraitLocale() === locale
            );
          };
          await installed.dream.run(
            {
              enabled,
              idleSince: async (cutoff) => {
                if (!enabled() || !(await activity.idleSince(cutoff))) return false;
                const dispatch = dispatchStatus(ctx.dataDir);
                return (
                  !dispatch.paused &&
                  !hasActiveDispatch(dispatch) &&
                  !bots()?.hasActivitySince?.(cutoff)
                );
              },
              scopes: async () =>
                (await installed.scopes(true)).filter(
                  (s) => s.kind !== "project" || (!!s.peerId && installed.hasPeer(s.peerId)),
                ),
              sessions: async (scope) => {
                const threads = await activity.threads(scope.projectId!, scope.peerId!);
                if (!enabled()) return new Set();
                return new Set(
                  threads
                    .filter((thread) => {
                      const setting = installed.threadSetting(thread);
                      return setting.enabled && !setting.peerId;
                    })
                    .map(everosSession),
                );
              },
              list: async (scope, recent) => {
                const first = await installed.list(scope, "episode", 1);
                const records = first.items;
                // Retain the previous 30-entry lookback. On busy days include the
                // rest of the current interval, without importing older history.
                for (let page = 2; page <= 4 && records.length < first.total; page++) {
                  if (!enabled() || !(Date.parse(records.at(-1)?.timestamp ?? "") >= recent)) break;
                  const more = await installed.list(scope, "episode", page);
                  if (!more.items.length) break;
                  records.push(
                    ...more.items.filter((row) => Date.parse(row.timestamp ?? "") >= recent),
                  );
                }
                return records;
              },
              profile: (scope) => installed.profile(scope),
              name,
              locale,
              preparePersonal: prepare,
              ...(engine.preparePatterns
                ? { preparePatterns: engine.preparePatterns.bind(engine) }
                : {}),
              ...(engine.preparePortrait
                ? { preparePortrait: engine.preparePortrait.bind(engine) }
                : {}),
              commitPersonal: async (ticket) => {
                await commit(ticket);
                if (memory === installed) installed.rememberPeer("personal");
              },
            },
            manual,
          );
        },
        spaceForProject: (projectId) => {
          const found = listHostedSpaces().find((candidate) => candidate.projectId === projectId);
          if (!found) return undefined;
          return {
            spaceId: found.id,
            spaceName: found.name,
            peer: spaceMemoryPeer(found.id),
            memberCount: found.memberCount ?? 1,
            ...(found.role ? { role: found.role } : {}),
          };
        },
        recentSpaceCommits: (projectId, limit = 4) =>
          ctx
            .getService<SpaceServiceLookup>("space")
            ?.listRecentCommitsForProject?.(projectId, limit) ?? [],
        userName: () => installed.userName(),
        hasPeer: (peer) => installed.hasPeer(peer),
        rememberPeer: (peer) => installed.rememberPeer(peer),
        inferencePaused: () => !engine.searchReady(),
        searchReady: () => engine.searchReady(),
      });
    },
    async stop() {
      runNow = undefined;
      setPacMemoryPolicy(undefined);
      setPacEverOS(undefined);
      const clientToClose = client;
      client = undefined;
      queue = undefined;
      memory?.close();
      memory = undefined;
      await clientToClose?.close().catch(() => undefined);
    },
    service: (): MemoryModuleService | undefined =>
      memory && client ? { status, memory, client, search: semanticSearch } : undefined,
    routes: () => [
      // `pacli` in a terminal: the same memory, found by its working folder (cliRoutes.ts).
      ...cliMemoryRoutes({
        memoryEnabled: () => memory?.memoryEnabled() === true,
        autoDigest: () => memory?.settings().autoDigest === true,
        engine: () => client,
        projects: async () => (await projects?.()) ?? [],
        readOnly: () => /^(?:1|true|yes|on)$/i.test(process.env.PAC_BOT_READ_ONLY ?? ""),
        userName: () => pacMemoryPolicy()?.userName?.(),
        profileSummary: () => memory?.settings().profileSummary !== false,
      }),
      route("GET", MEMORY.status, status),
      route("GET", MEMORY_API.quota, async () => engine().quota()),
      route("POST", MEMORY_API.checkout, async (request) => {
        const url = await engine()
          .checkout?.(pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")))
          .catch(() => undefined);
        if (!url) throw new PacHttpError(503, "unavailable", "API 额度充值暂不可用，请稍后再试。");
        return { url };
      }),
      route("GET", MEMORY_API.scopes, async () => ({ scopes: await service().scopes() })),
      route("GET", MEMORY_API.items, async (_, { url, caller }) =>
        service().list(
          url.searchParams.get("scope") ?? "user",
          kind(url.searchParams.get("kind")),
          Number(url.searchParams.get("page") ?? "1"),
          !caller.botId && !caller.threadId,
        ),
      ),
      route("POST", MEMORY.search, async (request) => {
        const data = await body(request);
        return service().search(
          requireString(data, "scope"),
          requireString(data, "query"),
          method(data.method),
          kind(data.kind),
        );
      }),
      route("GET", MEMORY_API.profile, async (_, { url }) => ({
        profile: await service().profile(url.searchParams.get("scope") ?? "user"),
      })),
      route("PUT", MEMORY_API.profile, async (request) => {
        const data = await body(request);
        const { field, etag, text, index } = data;
        if (
          (field !== "summary" &&
            field !== "explicit_info" &&
            field !== "implicit_traits" &&
            field !== "do_not_record" &&
            field !== "pending" &&
            field !== "reset") ||
          (etag !== null && typeof etag !== "string") ||
          typeof text !== "string" ||
          (index !== undefined && typeof index !== "number")
        )
          throw new PacHttpError(400, "invalid_argument", "Invalid profile edit.");
        const edit: MemoryProfileEdit = {
          field,
          etag,
          text,
          ...(index === undefined ? {} : { index }),
        };
        return { profile: await service().editProfile(requireString(data, "scope"), edit) };
      }),
      route("PUT", MEMORY_API.identity, async (request) => {
        const data = await body(request);
        service().setUserName(
          data.name,
          data.timeZone,
          pacUiLocaleFromAcceptLanguage(request.headers.get("accept-language")),
        );
        return { ok: true };
      }),
      route("POST", MEMORY_API.create, async (request) => {
        const data = await body(request);
        return service().create(requireString(data, "scope"), requireString(data, "content"));
      }),
      route("DELETE", MEMORY_API.item, async (_, { url }) =>
        service().forget(url.searchParams.get("scope") ?? "", url.searchParams.get("id") ?? ""),
      ),
      route("POST", MEMORY_API.forgetSession, async (request) => {
        const data = await body(request);
        return service().forgetSession(
          requireString(data, "scope"),
          requireString(data, "session"),
        );
      }),
      route("POST", MEMORY_API.clear, async (request) => {
        const data = await body(request);
        if (data.scope === undefined && data.all !== true)
          throw new PacHttpError(
            400,
            "invalid_argument",
            "Select a scope or explicitly request all memories.",
          );
        return service().clear(data.scope === undefined ? undefined : requireString(data, "scope"));
      }),
      route("POST", MEMORY_API.replay, async () => {
        if (!service().memoryEnabled() || (await engine().quota()).state !== "active")
          throw memoryUnavailable();
        const [digests, queued] = await Promise.all([queue?.retry(), engine().repair()]);
        return { digests: (digests ?? 0) + service().botQueue.retry(), queued };
      }),
      route("POST", MEMORY_API.dream, async (_, { caller }) => {
        if (caller.botId || caller.threadId)
          throw new PacHttpError(403, "forbidden", "User session required.");
        const current = service();
        if (!runNow || current.dream.status().running)
          throw new PacHttpError(409, "unavailable", "Dream worker is not ready.");
        // A manual claim is synchronous. The model may take much longer than an HTTP request.
        void runNow().catch(() => {
          // MemoryDream exposes interrupted runs through the status endpoint.
        });
        if (!current.dream.status().running) throw memoryUnavailable();
        return { running: true };
      }),
      route("POST", MEMORY_API.reflect, async () => ({ status: await engine().reflect() })),
      route("GET", MEMORY_API.instructions, async () => readGlobalInstructions(homeDir)),
      route("PUT", MEMORY_API.instructions, async (request) =>
        writeGlobalInstructions(homeDir, (await body(request)).content),
      ),
      route("GET", MEMORY_API.settings, async () => service().settings()),
      route("PUT", MEMORY_API.settings, async (request) => {
        const data = await body(request);
        const settings = service().setSettings(data);
        if (!settings.enabled || !settings.autoDigest)
          await Promise.all([queue?.discard({}), !settings.enabled && engine().suspend?.()]);
        if (settings.enabled && data.enabled === true && service().knownPeers().length)
          void engine()
            .health()
            .catch(() => undefined);
        return settings;
      }),
      route("GET", "/pac/memory/threads/:threadId", async (_, { params }) => {
        const setting = service().threadSetting(params.threadId!);
        const activity =
          setting.enabled && service().memoryEnabled()
            ? await service().activity(setting.threadId)
            : {};
        return { ...setting, ...activity };
      }),
      route("PUT", "/pac/memory/threads/:threadId", async (request, { params }) => {
        const data = await body(request);
        if (typeof data.enabled !== "boolean")
          throw new PacHttpError(400, "invalid_argument", "Expected a boolean.");
        const setting = service().setThread(params.threadId!, data.enabled);
        if (!setting.enabled) await queue?.discard({ threadId: setting.threadId });
        return setting;
      }),
    ],
  };
}

export const memoryModule = createMemoryModule();
