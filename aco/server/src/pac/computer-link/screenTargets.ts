import type * as NodeSqlite from "node:sqlite";

import { pacScreenTarget, type PacScreenTarget } from "@t3tools/pac-contracts";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";

/**
 * Read the active turn, including user steering, independently of provider and tool arguments.
 * The run index avoids hydrating a long conversation. A queued turn must never redirect a click
 * in progress. Tool dispatch always reads afresh. Only tools/list shares its one request's result.
 */
export function threadScreenTargets(database: NodeSqlite.DatabaseSync) {
  const current = database.prepare(`
    SELECT json_extract(m.payload_json, '$.text') AS text
    FROM orchestration_v2_projection_messages m INDEXED BY orchestration_v2_projection_messages_run_idx
    WHERE m.thread_id = ? AND m.role = 'user'
      AND m.run_id = (
        SELECT r.run_id FROM orchestration_v2_projection_runs r
        WHERE r.thread_id = ? AND r.status IN ('preparing', 'starting', 'running')
        ORDER BY r.ordinal DESC, r.run_id DESC LIMIT 1
      )
      AND instr(m.payload_json, '](t3-context:') > 0
    ORDER BY m.created_at DESC, m.message_id DESC
  `);
  const listings = new WeakMap<object, { threadId: string; targets: PacScreenTarget[] }>();
  return (threadId: string, request?: object): readonly PacScreenTarget[] => {
    const known = request && listings.get(request);
    if (known?.threadId === threadId) return known.targets;
    const targets: PacScreenTarget[] = [];
    for (const row of current.iterate(threadId, threadId)) {
      if (typeof row.text !== "string") continue;
      for (const ref of collectComposerContextReferences(row.text)) {
        if (ref.image) continue;
        const target = pacScreenTarget(ref.kind, ref.contextId);
        if (target) targets.push(target);
      }
      if (targets.length) break;
    }
    if (request) listings.set(request, { threadId, targets });
    return targets;
  };
}
