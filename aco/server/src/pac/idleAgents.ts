import { isLiveSubagentShell, type ProviderSessionId, type ThreadId } from "@t3tools/contracts";
import type { ProviderAdapterSessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as SqlClient from "effect/sql/SqlClient";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import type { ProviderSessionReleaseError } from "../orchestration-v2/ProviderSessionManager.ts";
import type { PortDiscovery } from "../preview/PortScanner.ts";

/** Match the ProjectionStore's partial indexes. Include silent runs and bot work invisible in the UI. */
const projectedAgentsIdle = (sql: SqlClient.SqlClient, threads?: ReadonlySet<ThreadId>) => {
  const scope = threads
    ? sql`AND thread_id IN (SELECT value FROM json_each(${JSON.stringify([...threads])}))`
    : sql``;
  return sql<{ readonly idle: number }>`
    SELECT NOT (
      EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
        WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting') ${scope})
      OR EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox
        WHERE status IN ('pending', 'running') ${scope})
      OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests
        WHERE status = 'pending' ${scope})
      OR EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items
        INDEXED BY orchestration_v2_projection_turn_items_active_run_idx
        WHERE status IN ('pending', 'running', 'waiting')
        AND type IN ('command_execution', 'dynamic_tool', 'subagent', 'link_request') ${scope})
      OR EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes
        INDEXED BY orchestration_v2_projection_nodes_live_idx
        WHERE status IN ('pending', 'starting', 'running', 'waiting')
        AND kind = 'root_turn' AND run_id IS NULL ${scope})
      OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads
        INDEXED BY orchestration_v2_projection_provider_threads_pending_tasks_idx
        WHERE CASE WHEN json_valid(payload_json)
          THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
          ELSE 0 END ${scope})
      OR EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents
        INDEXED BY orchestration_v2_projection_subagents_settled_idx
        WHERE (status IN ('pending', 'starting', 'running', 'waiting')
          OR completion_delivery_state IN ('pending', 'claimed')) ${scope})
    ) AS idle
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows[0]?.idle === 1),
  );
};

interface AgentEntry {
  readonly runtime: ProviderAdapterSessionRuntime;
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
  readonly busyTurns: ReadonlySet<string>;
  readonly idleFiber: Fiber.Fiber<unknown, unknown> | null;
}

interface SessionOwner {
  readonly sessions: Effect.Effect<ReadonlyMap<string, AgentEntry>>;
  readonly opening: Effect.Effect<ReadonlyArray<ProviderSessionId>>;
  readonly projectionStore: ProjectionStoreV2Shape;
  readonly portDiscovery: PortDiscovery["Service"] | undefined;
  readonly release: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: "idle_timeout";
    readonly onlyIfIdleFiber: Fiber.Fiber<unknown, unknown>;
    readonly keepIf: Effect.Effect<boolean>;
    readonly onIdleClosed: (closed: boolean) => void;
  }) => Effect.Effect<void, ProviderSessionReleaseError>;
}

const LISTENER_TTL_MS = 1_000;
const ownsListener = (threads: ReadonlySet<ThreadId>, listeners: ReadonlySet<ThreadId> | null) => {
  if (listeners === null) return true;
  for (const id of threads) if (listeners.has(id)) return true;
  return false;
};

/** An idle turn alone says nothing about shells, tools and other threads on the same provider. */
export function makeIdleAgents(owner: SessionOwner) {
  const scan = Effect.gen(function* () {
    const threads = yield* owner.portDiscovery?.agentServerThreads ?? Effect.succeed(null);
    return { threads, expiresAt: (yield* Clock.currentTimeMillis) + LISTENER_TTL_MS };
  });
  const freshScan = Effect.cachedWithTTL(scan, LISTENER_TTL_MS);
  // Disk paths and isolated tabs recheck in parallel. A turn, attachment or restart replaces
  // the immutable session map, invalidating the shared socket snapshot even before its expiry.
  const scans = new WeakMap<ReadonlyMap<string, AgentEntry>, typeof scan>();
  const sharedScan = Effect.fnUntraced(function* (current: ReadonlyMap<string, AgentEntry>) {
    let read = scans.get(current);
    if (!read) {
      read = yield* freshScan;
      scans.set(current, read);
    }
    return yield* read;
  });

  const idle = Effect.fn("pac.agentsIdle")(function* () {
    const current = yield* owner.sessions;
    if ((yield* owner.opening).length) return false;
    for (const entry of current.values()) {
      if (!(yield* runtimeIdle(entry))) return false;
    }
    if (current.size) {
      const { threads } = yield* sharedScan(current);
      for (const entry of current.values()) {
        if (ownsListener(entry.attachedThreadIds, threads)) return false;
      }
    }
    if (!(yield* projectedAgentsIdle(yield* SqlClient.SqlClient))) return false;
    return (yield* owner.sessions) === current && !(yield* owner.opening).length;
  });

  const shellsIdle = Effect.fnUntraced(function* (threads: ReadonlySet<ThreadId>) {
    for (const threadId of threads) {
      const shell = yield* owner.projectionStore.getThreadShell(threadId, {
        includeBotInternal: true,
      });
      if (
        !shell ||
        shell.activeRunId !== null ||
        isLiveSubagentShell(shell) ||
        shell.blockedOnThreadWait ||
        shell.runningSubagentCount ||
        // The session's own timer archives delegated children after their result reaches the parent.
        shell.lineage.relationshipToParent === "subagent"
      )
        return false;
    }
    return true;
  });

  // Only for an isolated preview owned by one known thread. A closed provider can leave a
  // listener behind, and a shared provider can still be running work for a sibling thread.
  const idleForThread = Effect.fn("pac.agentThreadIdle")(
    function* (threadId: ThreadId) {
      const sql = yield* SqlClient.SqlClient;
      const current = yield* owner.sessions;
      if ((yield* owner.opening).length) return false;
      const threads = new Set([threadId]);
      const attached: AgentEntry[] = [];
      for (const entry of current.values()) {
        if (!entry.attachedThreadIds.size) return false;
        if (!entry.attachedThreadIds.has(threadId)) continue;
        if (!(yield* runtimeIdle(entry))) return false;
        attached.push(entry);
        for (const sibling of entry.attachedThreadIds) threads.add(sibling);
      }
      if (!(yield* projectedAgentsIdle(sql, threads)) || !(yield* shellsIdle(threads)))
        return false;
      const listeners = yield* sharedScan(current);
      if (ownsListener(threads, listeners.threads)) return false;
      for (const entry of attached) {
        if (!(yield* runtimeIdle(entry))) return false;
      }
      return (
        (yield* projectedAgentsIdle(sql, threads)) &&
        (yield* owner.sessions) === current &&
        !(yield* owner.opening).length &&
        (yield* Clock.currentTimeMillis) < listeners.expiresAt
      );
    },
    Effect.catchCause(() => Effect.succeed(false)),
  );

  const mayClose = Effect.fn("pac.mayReleaseAgent")(function* (entry: AgentEntry) {
    const { runtime, attachedThreadIds } = entry;
    if (
      !(
        runtime.canResumeAfterRestart ??
        runtime.providerSession.capabilities.turns.supportsNativeResume
      ) ||
      !(yield* runtimeIdle(entry)) ||
      (yield* owner.opening).includes(runtime.providerSessionId)
    )
      return false;
    return yield* shellsIdle(attachedThreadIds);
  });

  // The event pump serializes this short final check with new approval requests. The immutable
  // entry identity guards restarts with the same session id, even before the timer check.
  const keepIf = Effect.fn("pac.keepAgent")(
    function* (sql: SqlClient.SqlClient, entry: AgentEntry, expiresAt: number) {
      const id = entry.runtime.providerSessionId;
      if ((yield* owner.sessions).get(id) !== entry) return true;
      if (!(yield* projectedAgentsIdle(sql, entry.attachedThreadIds))) return true;
      return (
        (yield* owner.opening).includes(id) ||
        !(yield* runtimeIdle(entry)) ||
        (yield* Clock.currentTimeMillis) >= expiresAt
      );
    },
    Effect.catchCause(() => Effect.succeed(true)),
  );

  const release = Effect.fn("pac.releaseIdleAgents")(function* () {
    const sql = yield* SqlClient.SqlClient;
    const entries = yield* owner.sessions;
    // A candidate that was busy when the probe began must not join later on a stale result.
    const candidates = yield* Effect.forEach(
      entries.values(),
      (entry) =>
        mayClose(entry).pipe(
          Effect.map((eligible) => (eligible ? entry : ("skipped" as const))),
          Effect.catchCause(() => Effect.succeed("failed" as const)),
        ),
      { concurrency: 3 },
    );
    // Slow teardowns cause a fresh scan for the next batch. The locked check above skips
    // entries delayed past expiry.
    scans.delete(entries);
    const listeners = yield* freshScan;
    const outcomes = yield* Effect.forEach(
      candidates,
      (entry) =>
        Effect.gen(function* () {
          if (typeof entry === "string") return entry;
          if (entry.idleFiber === null) return "skipped" as const;
          const { threads, expiresAt } = yield* listeners;
          if (ownsListener(entry.attachedThreadIds, threads)) return "skipped" as const;
          let closed: boolean | undefined;
          yield* owner.release({
            reason: "idle_timeout",
            providerSessionId: entry.runtime.providerSessionId,
            onlyIfIdleFiber: entry.idleFiber,
            keepIf: keepIf(sql, entry, expiresAt),
            onIdleClosed: (value) => {
              closed = value;
            },
          });
          return closed === undefined
            ? ("skipped" as const)
            : closed
              ? ("released" as const)
              : ("failed" as const);
        }).pipe(Effect.catchCause(() => Effect.succeed("failed" as const))),
      { concurrency: 3 },
    );
    const counts = { released: 0, skipped: 0, failed: 0 };
    for (const outcome of outcomes) counts[outcome]++;
    return counts;
  });
  return {
    idle: idle().pipe(Effect.catchCause(() => Effect.succeed(false))),
    idleForThread,
    release: release(),
  };
}

const runtimeIdle = Effect.fnUntraced(function* (entry: AgentEntry) {
  const { runtime } = entry;
  if (
    entry.idleFiber === null ||
    !entry.attachedThreadIds.size ||
    entry.busyTurns.size ||
    runtime.providerSession.status !== "ready" ||
    runtime.providerSession.startupPhase ||
    !runtime.hasPendingBackgroundWork
  )
    return false;
  return !(yield* runtime.hasPendingBackgroundWork);
});
