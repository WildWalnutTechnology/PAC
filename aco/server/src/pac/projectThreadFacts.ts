import type * as NodeSqlite from "node:sqlite";
import { appendWorkRequest } from "@t3tools/pac-contracts";
import type { ProjectThreadFacts } from "@t3tools/pac-aco-runtime/module.ts";
import { summaryText } from "@t3tools/pac-aco-runtime/space/workSummary.ts";

const VISIBLE_THREAD = `t.project_id=? AND t.deleted_at IS NULL AND t.archived_at IS NULL
    AND p.deleted_at IS NULL AND p.owner_bot_id IS NULL
    AND json_extract(t.payload_json,'$.linkOrigin') IS NULL`;

/** Whether projectThreadFacts would list this thread, without reading any message. */
export function makeProjectHasThread(db: NodeSqlite.DatabaseSync) {
  const visible = db.prepare(`
    SELECT 1 FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE ${VISIBLE_THREAD} AND t.thread_id=?`);
  return (projectId: string, threadId: string) => visible.get(projectId, threadId) !== undefined;
}

/** Never read another workspace, private bot rooms, reasoning, tools, or file contents.
 * Pair the latest request with its own final response, not the previous turn. */
const threadFactsSql = (filter = "", columns = "") => `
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
      substr(json_extract(a.payload_json,'$.text'),1,1600) AS outcome${columns}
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
    WHERE ${VISIBLE_THREAD}${filter}
    ORDER BY t.updated_at DESC, t.thread_id`;

type Row = Record<string, unknown>;

/** What a thread's own messages say. Its title and which senders are visible change without them. */
function readDigest(row: Row) {
  const request = String(row.request ?? "");
  const hidden = /^\s*(?:# AGENTS\.md|<|\/)|<!-- pac: task=/iu.test(request);
  return {
    requestId: row.requestId,
    replyId: row.replyId,
    sender: row.sender,
    request: hidden ? "" : summaryText(request, 240),
    outcome: hidden ? "" : summaryText(String(row.outcome ?? ""), 320),
    delegated: row.author === "agent" || row.sender !== null,
    senders: (JSON.parse(String(row.senders)) as unknown[]).filter(
      (sender): sender is string => typeof sender === "string" && sender !== row.threadId,
    ),
  };
}
type Digest = ReturnType<typeof readDigest>;

function threadFacts(row: Row, digest: Digest, visible: ReadonlySet<unknown>): ProjectThreadFacts {
  const title = summaryText(String(row.title ?? ""), 90);
  const skip = digest.sender !== null && !visible.has(digest.sender);
  return {
    threadId: String(row.threadId),
    title,
    revision: JSON.stringify([title, digest.requestId, digest.replyId]),
    request: skip ? "" : digest.request,
    outcome: skip ? "" : digest.outcome,
    ...(typeof digest.requestId === "string" && { requestId: digest.requestId }),
    delegated: digest.delegated,
    senders: digest.senders.filter((sender) => visible.has(sender)).slice(0, 32),
  };
}

/** Reads messages of every thread in the project. The server uses makeProjectThreadFacts. */
export function projectThreadFacts(
  db: NodeSqlite.DatabaseSync,
  projectId: string,
): ProjectThreadFacts[] {
  const rows = db.prepare(threadFactsSql()).all(projectId);
  const visible = new Set(rows.map((row) => row.threadId));
  return rows.map((row) => threadFacts(row, readDigest(row), visible));
}

const MESSAGE_COUNT = `,
      (SELECT count(*) FROM orchestration_v2_projection_messages c
        WHERE c.thread_id=t.thread_id) AS messages`;

/** projectThreadFacts, reading messages again only for threads with a new event. The message count
 * catches changes that leave no event on the thread: a purge, and a message id reused elsewhere.
 * Events that cannot prove what changed (too many, or one missing) mean reading everything, and
 * so does maxAgeMs, which bounds any mistake not foreseen here. */
export function makeProjectThreadFacts(
  db: NodeSqlite.DatabaseSync,
  {
    maxThreads = 10_000,
    maxEvents = 20_000,
    maxAgeMs = 600_000,
    now = () => performance.now(),
  } = {},
) {
  const readHead = db.prepare("SELECT coalesce(max(sequence),0) AS head FROM orchestration_events");
  const readChanged = db.prepare(
    `SELECT stream_id AS threadId, CASE event_type WHEN 'message.updated'
      THEN json_extract(payload_json,'$.threadId') END AS messageThreadId
    FROM orchestration_events WHERE sequence>? AND sequence<=?`,
  );
  const readThreads = db.prepare(`
    SELECT t.thread_id AS threadId, t.title${MESSAGE_COUNT}
    FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE ${VISIBLE_THREAD}
    ORDER BY t.updated_at DESC, t.thread_id`);
  const readAll = db.prepare(threadFactsSql("", MESSAGE_COUNT));
  const readOne = db.prepare(threadFactsSql(" AND t.thread_id=?"));
  const digests = new Map<unknown, { messages: unknown; digest: Digest }>();
  let through = 0;
  let readAllAt = 0;

  const read = (projectId: string) => {
    const head = Number(readHead.get()!.head);
    if (head < through || head - through > maxEvents || now() - readAllAt > maxAgeMs)
      digests.clear();
    else if (digests.size > 0) {
      let events = 0;
      for (const row of readChanged.iterate(through, head)) {
        events++;
        digests.delete(row.threadId);
        digests.delete(row.messageThreadId);
      }
      if (events !== head - through) digests.clear();
    }
    through = head;
    const first = digests.size === 0;
    if (first) readAllAt = now();
    const rows = (first ? readAll : readThreads).all(projectId);
    const visible = new Set<unknown>(rows.map((row) => row.threadId));
    const known = new Map<unknown, Digest>();
    const stale = new Map<unknown, unknown>();
    for (const row of rows) {
      const entry = digests.get(row.threadId);
      if (entry?.messages === row.messages) known.set(row.threadId, entry!.digest);
      else stale.set(row.threadId, row.messages);
    }
    if (digests.size + stale.size > maxThreads)
      for (const threadId of digests.keys()) if (!visible.has(threadId)) digests.delete(threadId);
    const remember = (row: Row) => {
      const digest = readDigest(row);
      known.set(row.threadId, digest);
      if (digests.has(row.threadId) || digests.size < maxThreads)
        digests.set(row.threadId, { messages: stale.get(row.threadId), digest });
    };
    // One scan beats a query per thread once most of them are stale.
    if (first || stale.size * 2 > rows.length) {
      for (const row of first ? rows : readAll.iterate(projectId))
        if (stale.has(row.threadId)) remember(row);
    } else for (const threadId of stale.keys()) remember(readOne.get(projectId, String(threadId))!);
    return rows.map((row) => threadFacts(row, known.get(row.threadId)!, visible));
  };
  return (projectId: string): ProjectThreadFacts[] => {
    // One snapshot, so the events, counts and messages agree with each other.
    db.exec("BEGIN");
    try {
      return read(projectId);
    } finally {
      if (db.isTransaction) db.exec("COMMIT");
    }
  };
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
