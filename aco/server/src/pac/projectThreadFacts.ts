import type * as NodeSqlite from "node:sqlite";
import { appendWorkRequest } from "@t3tools/pac-contracts";
import type { ProjectThreadFacts } from "@t3tools/pac-aco-runtime/module.ts";
import { summaryText } from "@t3tools/pac-aco-runtime/space/workSummary.ts";

/** Never read another workspace, private bot rooms, reasoning, tools, or file contents.
 * Pair the latest request with its own final response, not the previous turn. */
export function projectThreadFacts(
  db: NodeSqlite.DatabaseSync,
  projectId: string,
): ProjectThreadFacts[] {
  const rows = db
    .prepare(`
    SELECT t.thread_id AS threadId, t.title, m.message_id AS requestId,
      substr(json_extract(m.payload_json,'$.text'),1,1500) AS request,
      json_extract(m.payload_json,'$.createdBy') AS author,
      json_extract(m.payload_json,'$.senderThreadId') AS sender,
      (SELECT json_group_array(DISTINCT sender) FROM (
        SELECT json_extract(h.payload_json,'$.senderThreadId') AS sender
        FROM orchestration_v2_projection_messages h
        WHERE h.thread_id=t.thread_id AND h.role='user' AND h.streaming=0
          AND json_extract(h.payload_json,'$.linkedSender') IS NULL
          AND json_extract(h.payload_json,'$.notification') IS NULL
          AND coalesce(json_extract(h.payload_json,'$.delegatedCompletion'),0)=0
        ORDER BY h.created_at DESC,h.message_id DESC LIMIT 128
      ) WHERE sender IS NOT NULL) AS senders,
      a.message_id AS replyId,
      substr(json_extract(a.payload_json,'$.text'),1,1600) AS outcome
    FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id
    LEFT JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id AND m.message_id=(
      SELECT u.message_id FROM orchestration_v2_projection_messages u
      WHERE u.thread_id=t.thread_id AND u.role='user' AND u.streaming=0
      AND coalesce(json_extract(u.payload_json,'$.createdBy'),'user') IN ('user','agent')
      AND json_extract(u.payload_json,'$.notification') IS NULL
      AND json_extract(u.payload_json,'$.scheduledTaskId') IS NULL
      AND json_extract(u.payload_json,'$.linkedSender') IS NULL
      AND json_extract(u.payload_json,'$.workflowScript') IS NULL
      AND coalesce(json_extract(u.payload_json,'$.idleCompaction'),0)=0
      AND coalesce(json_extract(u.payload_json,'$.delegatedCompletion'),0)=0
      ORDER BY u.created_at DESC,u.message_id DESC LIMIT 1)
    LEFT JOIN orchestration_v2_projection_messages a ON a.thread_id=t.thread_id AND a.message_id=(
      SELECT r.message_id FROM orchestration_v2_projection_messages r
      WHERE r.thread_id=t.thread_id AND r.role='assistant' AND r.streaming=0
      AND r.run_id=m.run_id AND json_extract(r.payload_json,'$.workflowScript') IS NULL
      AND json_extract(r.payload_json,'$.notification') IS NULL
      AND json_extract(r.payload_json,'$.linkedSender') IS NULL
      AND json_extract(r.payload_json,'$.senderThreadId') IS NULL
      AND json_extract(r.payload_json,'$.scheduledTaskId') IS NULL
      AND coalesce(json_extract(r.payload_json,'$.delegatedCompletion'),0)=0
      AND coalesce(json_extract(r.payload_json,'$.idleCompaction'),0)=0
      ORDER BY r.created_at DESC,r.message_id DESC LIMIT 1)
    WHERE t.project_id=? AND t.deleted_at IS NULL AND t.archived_at IS NULL
    AND p.deleted_at IS NULL AND p.owner_bot_id IS NULL
    AND json_extract(t.payload_json,'$.linkOrigin') IS NULL
    ORDER BY t.updated_at DESC, t.thread_id`)
    .all(projectId);
  const visible = new Set(rows.map((r) => r.threadId));
  return rows.map((row) => {
    const title = summaryText(String(row.title ?? ""), 90);
    const request = String(row.request ?? "");
    const senders = JSON.parse(String(row.senders)) as unknown[];
    const skip =
      (row.sender !== null && !visible.has(row.sender)) ||
      /^\s*(?:# AGENTS\.md|<|\/)|<!-- pac: task=/iu.test(request);
    return {
      threadId: String(row.threadId),
      title,
      revision: JSON.stringify([title, row.requestId, row.replyId]),
      request: skip ? "" : summaryText(request, 240),
      outcome: skip ? "" : summaryText(String(row.outcome ?? ""), 320),
      ...(typeof row.requestId === "string" && { requestId: row.requestId }),
      delegated: row.author === "agent" || row.sender !== null,
      senders: senders
        .filter(
          (sender): sender is string =>
            typeof sender === "string" && sender !== row.threadId && visible.has(sender),
        )
        .slice(0, 32),
    };
  });
}

// The timeline projection can be paged. Read only human requests, through the
// focal message, from this project's persisted transcript on a cache miss.
export function workRequests(
  db: NodeSqlite.DatabaseSync,
  project: string,
  thread: string,
  through: string,
  before?: string,
) {
  const rows = db
    .prepare(`
    SELECT substr(json_extract(m.payload_json,'$.text'),1,1600) AS text
    FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id
    JOIN orchestration_v2_projection_messages anchor ON anchor.thread_id=t.thread_id AND anchor.message_id=?
    JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id
    WHERE t.project_id=? AND t.thread_id=? AND t.deleted_at IS NULL
      AND p.deleted_at IS NULL AND p.owner_bot_id IS NULL
      AND json_extract(t.payload_json,'$.linkOrigin') IS NULL
      AND anchor.role='user' AND anchor.streaming=0
      AND json_extract(anchor.payload_json,'$.createdBy')='user'
      AND (? IS NULL OR anchor.created_at < (SELECT created_at FROM orchestration_v2_projection_messages
        WHERE thread_id=t.thread_id AND message_id=?))
      AND (m.created_at < anchor.created_at OR m.message_id=anchor.message_id)
      AND m.role='user' AND m.streaming=0
      AND json_extract(m.payload_json,'$.createdBy')='user'
      AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
      AND json_extract(m.payload_json,'$.linkedSender') IS NULL
      AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL
      AND json_extract(m.payload_json,'$.workflowScript') IS NULL
      AND json_extract(m.payload_json,'$.notification') IS NULL
      AND coalesce(json_extract(m.payload_json,'$.idleCompaction'),0)=0
      AND coalesce(json_extract(m.payload_json,'$.delegatedCompletion'),0)=0
    ORDER BY m.created_at,m.message_id`)
    .iterate(through, project, thread, before ?? null, before ?? null);
  const history: string[] = [];
  for (const row of rows) {
    if (
      typeof row.text !== "string" ||
      /^\s*(?:# AGENTS\.md|<|\/)|<!-- pac: task=/iu.test(row.text)
    )
      continue;
    appendWorkRequest(history, summaryText(row.text, history.length ? 200 : 500));
  }
  return history;
}
