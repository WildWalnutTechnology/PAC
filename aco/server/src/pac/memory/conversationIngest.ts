import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  TOOLS_PER_RUN,
  unsafeToolPayload,
  type IngestRun,
} from "@t3tools/pac-aco-runtime/memory/messages.ts";

/** Finished runs of a thread after `after` and up to `through`, with the work each one did. */
export const ingestRuns = Effect.fn("ConversationIngest.runs")(function* (
  threadId: string,
  after: number,
  through: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const runs = yield* sql<{
    runId: string;
    provider: string | null;
    requestedAt: string | null;
    prompt: string | null;
    reply: string | null;
    steering: string | null;
  }>`SELECT r.run_id AS runId,r.provider,r.requested_at AS requestedAt,
      (SELECT json_extract(m.payload_json,'$.text') FROM orchestration_v2_projection_messages m
        WHERE m.message_id=json_extract(r.payload_json,'$.userMessageId') AND m.thread_id=r.thread_id AND m.role='user'
        AND json_extract(m.payload_json,'$.createdBy')='user' AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL
        AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
        AND json_extract(m.payload_json,'$.linkedSender') IS NULL
        AND json_extract(m.payload_json,'$.notification') IS NULL
        AND instr(json_extract(m.payload_json,'$.text'),'<!-- pac: task=')=0) AS prompt,
      (SELECT group_concat(p.text, char(10)) FROM (
        SELECT json_extract(m.payload_json,'$.text') AS text
        FROM orchestration_v2_projection_messages m
        WHERE m.run_id=r.run_id AND m.thread_id=r.thread_id AND m.role='user'
          AND m.message_id<>json_extract(r.payload_json,'$.userMessageId')
        ORDER BY m.created_at, m.message_id
      ) p) AS steering,
      (SELECT coalesce(nullif(json_extract(a.payload_json,'$.text'),''),json_extract(reply.payload_json,'$.text'))
        FROM orchestration_v2_projection_turn_items a
        JOIN orchestration_v2_projection_nodes n ON n.node_id=a.node_id
        JOIN orchestration_v2_projection_nodes root ON root.node_id=n.parent_node_id AND root.parent_node_id IS NULL
        LEFT JOIN orchestration_v2_projection_messages reply ON reply.message_id=json_extract(a.payload_json,'$.messageId')
          AND reply.thread_id=a.thread_id AND reply.role='assistant'
        WHERE a.run_id=r.run_id AND a.type='assistant_message' AND a.status='completed'
          AND coalesce(json_extract(a.payload_json,'$.phase'),'final_answer')<>'commentary'
          AND json_extract(a.payload_json,'$.delivery') IS NULL
        ORDER BY a.ordinal DESC LIMIT 1) AS reply
    FROM orchestration_v2_projection_runs r
    WHERE r.thread_id=${threadId} AND r.ordinal>${after} AND r.ordinal<=${through}
      AND r.status='completed'
      AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_messages m
        WHERE m.run_id=r.run_id AND m.role='user' AND (
          json_extract(m.payload_json,'$.createdBy') IS NOT 'user'
          OR json_extract(m.payload_json,'$.scheduledTaskId') IS NOT NULL
          OR json_extract(m.payload_json,'$.linkedSender') IS NOT NULL
          OR json_extract(m.payload_json,'$.senderThreadId') IS NOT NULL
          OR json_extract(m.payload_json,'$.notification') IS NOT NULL
          OR instr(json_extract(m.payload_json,'$.text'),'<!-- pac: task=')))
      AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_turn_items tool
        WHERE tool.run_id=r.run_id AND tool.type='secret_request')
      AND NOT EXISTS(SELECT 1 FROM pac_memory_digest_skips s WHERE s.thread_id=r.thread_id AND s.ordinal=r.ordinal)
      ORDER BY r.ordinal`;

  const kept: IngestRun[] = [];
  for (const run of runs) {
    if (!run.prompt) continue;
    const tools = yield* readTools(run.runId);
    if (!tools) continue;
    kept.push({
      ...run,
      // Check the entire request before clipping, including mid-run opt-outs.
      prompt: run.steering ? run.prompt + "\n" + run.steering : run.prompt,
      tools,
    });
  }
  return kept;
});

// Only export the last steps, but check every tool for a step that excludes the run. Read in pages
// so a long coding run cannot load its whole tool history into memory.
const readTools = Effect.fn("ConversationIngest.tools")(function* (runId: string) {
  const sql = yield* SqlClient.SqlClient;
  type Tool = IngestRun["tools"][number] & { ordinal: number; id: string };
  let cursor: Tool | undefined;
  const tools: Tool[] = [];
  while (true) {
    const page: readonly Tool[] =
      yield* sql<Tool>`SELECT type,payload_json AS payload,ordinal,turn_item_id AS id
      FROM orchestration_v2_projection_turn_items
      WHERE run_id=${runId} AND status IN ('completed','failed')
        AND type IN ('command_execution','dynamic_tool','file_change','web_search','file_search')
        ${cursor ? sql`AND (ordinal,turn_item_id)<(${cursor.ordinal},${cursor.id})` : sql``}
      ORDER BY ordinal DESC,turn_item_id DESC LIMIT ${TOOLS_PER_RUN}`;
    if (!cursor) tools.push(...page);
    else if (page.some((tool) => unsafeToolPayload(tool.payload, tool.type))) return;
    if (page.length < TOOLS_PER_RUN) return tools.reverse();
    cursor = page.at(-1);
  }
});
