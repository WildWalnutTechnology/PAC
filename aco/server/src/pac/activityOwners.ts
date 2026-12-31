import type * as NodeSqlite from "node:sqlite";

import type { ActivityOwners } from "@t3tools/pac-aco-runtime/system/activity.ts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as TerminalManager from "../terminal/Manager.ts";

/** Title of each conversation, and whether an AI works there now. */
function conversations(database: NodeSqlite.DatabaseSync, threadIds: Iterable<string>) {
  const rows = database
    .prepare(`
    SELECT t.thread_id AS id, t.title, EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id
        AND r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
    ) AS busy
    FROM orchestration_v2_projection_threads t
    WHERE t.thread_id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify([...threadIds]));
  return new Map(
    rows.map((row) => [String(row.id), { title: String(row.title ?? ""), busy: row.busy === 1 }]),
  );
}

/** The AI sessions and terminals that run now, for the activity report (aco/runtime/src/system). */
export const makeActivityOwners = Effect.fn("pac.makeActivityOwners")(function* (
  database: NodeSqlite.DatabaseSync,
) {
  const agentScope = yield* AgentScope;
  const terminalManager = Option.getOrUndefined(
    yield* Effect.serviceOption(TerminalManager.TerminalManager),
  );
  return Effect.gen(function* (): Effect.fn.Return<ActivityOwners> {
    const groups = yield* agentScope.controlGroups;
    const terminals = terminalManager ? yield* terminalManager.listMetadata : [];
    // Linux finds an agent by its scope, macOS by its process.
    const agents = [
      ...(groups?.scopes ?? []).map(({ path, threadId, agent }) => ({
        agent,
        threadId,
        scope: path.slice(path.lastIndexOf("/") + 1),
      })),
      ...[...(agentScope.processes?.roots ?? [])].map(([pid, { agent, threadId }]) => ({
        agent,
        threadId,
        pid,
      })),
    ];
    const known = conversations(
      database,
      agents.flatMap(({ threadId }) => threadId ?? []),
    );
    return {
      agents: agents.map(({ threadId, ...agent }) => ({
        ...agent,
        ...(threadId ? { threadId, ...known.get(threadId) } : {}),
      })),
      terminals: terminals.flatMap(({ pid, threadId, terminalId, label, hasRunningSubprocess }) =>
        pid === null
          ? []
          : [{ pid, threadId, terminalId, title: label, busy: hasRunningSubprocess }],
      ),
    };
  });
});
