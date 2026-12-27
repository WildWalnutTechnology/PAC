import { appendWorkRequest } from "@t3tools/pac-contracts";
import { turnItemOutputImages } from "@t3tools/client-runtime/work-log/item-detail";
import type {
  OrchestrationV2ThreadTranscript,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";
import { quoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import { extractMarkdownLinkHrefs, parseMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import { DateTime } from "effect";
import { markdownPlainText } from "~/components/chat/timelineMinimapItems";
import { itemFromAction, itemsFromMessage, type ProjectItem } from "./companyContent.logic";
import type { SpaceEvent, WorkTurn } from "./spaceOverview.types";
import { withDeliveredFiles } from "./spaceWorkOutputs.logic";

type EvidenceProjection = Pick<OrchestrationV2ThreadProjection, "turnItems" | "messages" | "runs"> &
  Partial<Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">>;

type PromptReader = () => Promise<OrchestrationV2ThreadTranscript | undefined>;

// The bounded projection can omit old runs and mid-turn user instructions.
// Read only local human prompts from the active session. Never merge tools,
// inherited messages or old assistant answers into the period's results.
async function missingPrompts(threadId: ThreadId, data: EvidenceProjection, reader: PromptReader) {
  const last = data.runs.at(-1);
  if (!last) return [];
  const present = new Set(data.messages.map((m) => m.id));
  if (last.ordinal <= data.runs.length && data.runs.every((r) => present.has(r.userMessageId)))
    return [];
  const transcript = await reader();
  if (transcript?.threadId !== threadId) return [];
  const prompts = [];
  for (const { sourceThreadId, visibility, item } of transcript.items) {
    if (
      visibility !== "local" ||
      sourceThreadId !== threadId ||
      item.threadId !== threadId ||
      item.type !== "user_message" ||
      item.status !== "completed" ||
      item.textOmitted ||
      present.has(item.messageId) ||
      DateTime.isGreaterThan(item.startedAt ?? item.updatedAt, last.requestedAt)
    )
      continue;
    prompts.push({
      ...item,
      id: item.messageId,
      role: "user" as const,
      createdAt: item.startedAt ?? item.updatedAt,
      streaming: false,
      notification: undefined,
      delegatedCompletion: undefined,
    });
  }
  return prompts;
}

export interface SessionEvidence {
  projectItems?: ProjectItem[];
  workTurns?: WorkTurn[];
  reply?: Pick<SpaceEvent, "date" | "body" | "model" | "runId">;
  quotes: SpaceEvent[];
  captures: Array<Pick<SpaceEvent, "id" | "date" | "screenshot" | "model" | "runId">>;
  models: ReadonlyMap<string, string>;
  deliveries: Array<{ runId: string; start: number; end: number; paths: Set<string> }>;
}

// Only tool results identified as captures are eligible. Images that the agent
// merely opened, composer attachments and mutable workspace paths are excluded.
export async function sessionEvidence(
  threadId: ThreadId,
  data: EvidenceProjection,
  load: (item: OrchestrationV2TurnItem) => Promise<OrchestrationV2TurnItem | null>,
  projectRoot?: string,
  reader?: PromptReader,
): Promise<SessionEvidence> {
  const models = new Map<string, string>();
  const runByMessage = new Map<string, string>();
  for (const run of data.runs) {
    if (run.threadId === threadId) runByMessage.set(run.userMessageId, run.id);
    if (run.threadId === threadId && run.modelSelection.model)
      models.set(run.id, run.modelSelection.model);
  }
  const earlier = reader ? await missingPrompts(threadId, data, reader) : [];
  const userMessages = [...earlier, ...data.messages]
    .filter(
      (m) =>
        m.threadId === threadId &&
        m.role === "user" &&
        m.createdBy === "user" &&
        !m.workflowScript &&
        !m.scheduledTaskId &&
        !m.notification &&
        !m.linkedSender &&
        !m.senderThreadId &&
        !m.delegatedCompletion &&
        !m.idleCompaction &&
        !m.streaming &&
        m.text.trim() &&
        !/^\s*(?:# AGENTS\.md instructions|<(?:environment_context|system|instructions|turn_aborted|response-annotations)\b)/iu.test(
          m.text,
        ),
    )
    .sort((a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt));
  // Preserve purpose before trimming the visible quotes, without creating
  // extra clock stops or leaking a later task into a historical stop.
  const requests: string[] = [];
  const quotes: SpaceEvent[] = [];
  for (const [i, m] of userMessages.entries()) {
    appendWorkRequest(requests, m.text.slice(0, 1600));
    if (i < userMessages.length - 32) continue;
    const runId = m.runId ?? runByMessage.get(m.id);
    quotes.push({
      requests: [...requests],
      id: "quote:" + m.id,
      messageId: m.id,
      ...(m.text.includes("](") && { body: markdownPlainText(m.text.slice(0, 1600)) }),
      ...(runId && { runId }),
      title: m.text.length > 1600 ? m.text.slice(0, 1600) + "…" : m.text,
      date: DateTime.formatIso(m.createdAt),
      nodeIds: ["session:" + threadId],
    });
  }
  const projectItems: ProjectItem[] = [];
  const result: SessionEvidence = { captures: [], models, quotes, deliveries: [], projectItems };
  for (const item of data.turnItems) {
    if (
      item.threadId !== threadId ||
      item.type !== "dynamic_tool" ||
      item.status !== "completed" ||
      item.toolNonExecutionKind
    )
      continue;
    const at = item.completedAt ?? item.updatedAt;
    if (!at) continue;
    const native = itemFromAction(
      item.toolName,
      item.input,
      item.output,
      threadId,
      DateTime.formatIso(at),
    );
    if (native) projectItems.push(native);
  }
  // Use the projection already fetched for history. Keep the original reply for
  // the inspector; the tree can now describe earlier work from the same session.
  const { work, finalReplies } = completedWork(threadId, data, quotes);
  result.workTurns = await withDeliveredFiles(
    work,
    finalReplies,
    data.turnItems.filter(
      (item) =>
        item.threadId === threadId &&
        (item.type === "dynamic_tool" || item.type === "command_execution"),
    ),
    load,
    projectRoot,
  );
  const runs = new Map(data.runs.map((run) => [run.id, run]));
  for (const m of data.messages.slice(-64)) {
    if (
      m.threadId !== threadId ||
      m.role !== "assistant" ||
      m.streaming ||
      !m.runId ||
      m.workflowScript ||
      !m.text.includes("](")
    )
      continue;
    const run = runs.get(m.runId);
    if (!run?.completedAt || run.threadId !== threadId) continue;
    projectItems.push(...itemsFromMessage(m.text, threadId, DateTime.formatIso(run.completedAt)));
    const paths = new Set<string>();
    for (const href of extractMarkdownLinkHrefs(m.text.slice(0, 32000))) {
      const file = parseMarkdownFileLink(href);
      if (file) paths.add(file.path);
    }
    if (paths.size)
      result.deliveries.push({
        runId: run.id,
        start: DateTime.toEpochMillis(run.startedAt ?? run.requestedAt),
        end: DateTime.toEpochMillis(run.completedAt),
        paths,
      });
  }
  const message = data.messages.findLast(
    (m) =>
      m.threadId === threadId &&
      m.role === "assistant" &&
      !m.streaming &&
      !m.workflowScript &&
      m.text.trim(),
  );
  if (message) {
    const text = markdownPlainText(message.text.slice(0, 800));
    const model = message.runId && models.get(message.runId);
    if (text)
      result.reply = {
        date: DateTime.formatIso(message.updatedAt),
        ...(message.runId && { runId: message.runId }),
        body: text.length > 150 ? text.slice(0, 150) + "…" : text,
        ...(model && { model }),
      };
  }
  const shots = data.turnItems.filter(
    (item) =>
      item.threadId === threadId &&
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      !item.viewedImagePath &&
      /screenshot|screen[_ .-]?capture|capture[_ .-]?screen|screen[_ .-]?shot|截图/iu.test(
        item.toolName ?? "",
      ),
  );
  // At most two detailed tool reads per recent session. Retain only the address of the image.
  for (const row of shots.slice(-2)) {
    if (row.type !== "dynamic_tool") continue;
    const item = row.outputOmitted ? await load(row) : row;
    if (
      !item ||
      item.type !== "dynamic_tool" ||
      item.status !== "completed" ||
      item.id !== row.id ||
      item.threadId !== threadId
    )
      continue;
    const screenshot = turnItemOutputImages(item).at(-1);
    if (!screenshot) continue;
    const model = item.runId && models.get(item.runId);
    result.captures.push({
      id: "capture:" + JSON.stringify([threadId, item.id, screenshot.index]),
      date: DateTime.formatIso(item.completedAt ?? item.updatedAt),
      screenshot,
      ...(item.runId && { runId: item.runId }),
      ...(model && { model }),
    });
  }
  return result;
}

// Older artifacts have no source run. Require an explicit link to the full file
// in the same session AND registration during that run. Never infer from a filename.
function linkedRun(event: SpaceEvent, data: SessionEvidence, home: string | undefined) {
  if (!event.output) return;
  const { path } = event.output;
  const time = Date.parse(event.date);
  const matches = new Set<string>();
  for (const entry of data.deliveries ?? []) {
    if (time < entry.start || time > entry.end) continue;
    if (entry.paths.has("~/" + path) || (home && entry.paths.has(home + "/" + path)))
      matches.add(entry.runId);
  }
  if (matches.size === 1) return [...matches][0];
}

export function withSessionEvidence(
  events: readonly SpaceEvent[],
  entries: ReadonlyMap<string, SessionEvidence> | undefined,
  home?: string,
) {
  if (!entries?.size) return events;
  const rows: SpaceEvent[] = [];
  for (const event of events) {
    const data = entries.get(event.id);
    const session = event.output?.threadId ?? event.output?.source?.threadId;
    const evidence = session ? entries.get("session:" + session) : undefined;
    const run = event.output?.source?.runId ?? (evidence && linkedRun(event, evidence, home));
    const model = run && evidence?.models.get(run);
    rows.push(
      data?.reply
        ? { ...event, ...data.reply }
        : run
          ? { ...event, runId: run, ...(model && !event.model && { model }) }
          : event,
    );
    for (const shot of data?.captures ?? []) {
      rows.push({
        ...shot,
        title: event.title,
        // Fork parents can be inspected, but are not the creator of a child's screenshot.
        nodeIds: event.nodeIds.filter((id) => id === event.id || id.startsWith("bot:")),
      });
    }
  }
  return rows.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

function fileOperations(item: Extract<OrchestrationV2TurnItem, { type: "file_change" }>) {
  if (item.changes?.length) return item.changes;
  // Claude can send only the single-file patch. Check the exact header the
  // adapter emits, not the assistant's description or text in a diff hunk.
  if (!item.diffStr) return [];
  const path = item.fileName;
  const header = quoteGitPatchPath(path);
  if (item.diffStr.startsWith(`--- /dev/null\n+++ ${header}\n@@ -0,0 +`))
    return [{ path, operation: "create" }];
  if (item.diffStr.startsWith(`--- ${header}\n+++ ${header}\n@@ -`))
    return [{ path, operation: "update" }];
  return [];
}

function completedWork(
  threadId: ThreadId,
  data: EvidenceProjection,
  quotes: readonly SpaceEvent[],
) {
  const turns = new Map<
    string,
    {
      turn: WorkTurn;
      steps: string[];
      replies: string[];
      files: Set<string>;
      created: Map<string, number>;
      modifiedOnly: boolean;
      searches: number;
    }
  >();
  const requests = new Map(quotes.map((q) => [q.runId, q.body ?? q.title]));
  const attempts = new Map(data.attempts?.map((attempt) => [attempt.id, attempt]));
  // Only the provider turn belonging to the same root attempt can supply historical usage.
  // Thread-level usage may already describe a later request or a different model.
  const reports = new Map<string, OrchestrationV2ThreadProjection["providerTurns"][number]>();
  for (const turn of data.providerTurns ?? []) {
    const attempt = turn.runAttemptId && attempts.get(turn.runAttemptId);
    if (
      !attempt ||
      attempt.status !== "completed" ||
      turn.status !== "completed" ||
      turn.promptDropped ||
      attempt.providerThreadId !== turn.providerThreadId ||
      (attempt.providerTurnId
        ? attempt.providerTurnId !== turn.id
        : attempt.rootNodeId !== turn.nodeId)
    )
      continue;
    const prev = reports.get(attempt.runId);
    if (!prev || turn.ordinal > prev.ordinal) reports.set(attempt.runId, turn);
  }
  for (const run of data.runs.slice(-32)) {
    if (run.threadId !== threadId || run.status !== "completed" || !run.completedAt) continue;
    const report = reports.get(run.id);
    const usage = report?.tokenUsage;
    const turnTokenUsage = report?.turnTokenUsage;
    const completed = DateTime.toEpochMillis(run.completedAt);
    const started = run.workStartedAt ?? run.startedAt;
    const start = started && DateTime.toEpochMillis(started);
    const reported = usage && Date.parse(usage.updatedAt);
    const replies: string[] = [];
    const steps: string[] = [];
    turns.set(run.id, {
      turn: {
        runId: run.id,
        sessionId: "session:" + threadId,
        model: run.modelSelection.model,
        ...(run.modelSelection.instanceId === "devReplay" && { replay: true }),
        ...(start != null && start < completed && { startedAt: start }),
        ...(report?.model && { reportedModel: report.model }),
        ...(turnTokenUsage && { turnTokenUsage }),
        ...(usage &&
          reported != null &&
          reported <= completed &&
          (start == null || reported >= start) && {
            context: { usedTokens: usage.usedTokens, maxTokens: usage.maxTokens },
          }),
        date: DateTime.formatIso(run.completedAt),
        request: requests.get(run.id),
        replies,
        steps,
      },
      steps,
      replies,
      files: new Set(),
      created: new Map(),
      modifiedOnly: true,
      searches: 0,
    });
  }
  for (const item of data.turnItems) {
    if (item.threadId !== threadId || !item.runId || item.status !== "completed") continue;
    const entry = turns.get(item.runId);
    if (!entry) continue;
    if (item.type === "todo_list") {
      entry.steps.splice(
        0,
        entry.steps.length,
        ...item.steps.filter((step) => step.status === "completed").map((step) => step.text),
      );
    }
    if (item.type === "file_change") {
      entry.files.add(item.fileName);
      const changes = fileOperations(item);
      if (!changes.length) entry.modifiedOnly = false;
      for (const change of changes) {
        if (!/^(?:modify|modified|edit|update)$/iu.test(change.operation))
          entry.modifiedOnly = false;
        if (/^(?:add|create)$/iu.test(change.operation))
          entry.created.set(
            change.path,
            DateTime.toEpochMillis(item.completedAt ?? item.updatedAt),
          );
      }
    }
    if (
      item.type === "web_search" ||
      (item.type === "dynamic_tool" &&
        /^(?:web[._-]?search|search_web)$/iu.test(item.toolName ?? ""))
    )
      entry.searches++;
  }
  const finalReplies = new Map<string, string>();
  for (const message of data.messages) {
    if (
      message.threadId !== threadId ||
      message.role !== "assistant" ||
      !message.runId ||
      message.workflowScript ||
      message.streaming
    )
      continue;
    const entry = turns.get(message.runId);
    if (!entry || !message.text.trim()) continue;
    if (!entry.turn.replay) finalReplies.set(message.runId, message.text);
    entry.replies.push(message.text.slice(0, 4096));
    if (entry.replies.length > 2) entry.replies.shift();
  }
  const work: WorkTurn[] = [...turns.values()].map(
    ({ turn, files, created, modifiedOnly, searches }) => ({
      ...turn,
      changedPaths: [...files],
      ...(files.size && modifiedOnly && { modifiedOnly: true }),
      ...(created.size && { createdFiles: [...created].map(([path, at]) => ({ path, at })) }),
      edits: files.size,
      searches,
    }),
  );
  return { work, finalReplies };
}
