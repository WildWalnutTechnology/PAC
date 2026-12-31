import { appendWorkRequest, type WorkSummaryRequest } from "@t3tools/pac-contracts";
import {
  ProjectId,
  RunId,
  ThreadId,
  resolveProjectProviderInstanceEnabled,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import type { PacT3Access } from "@t3tools/pac-aco-runtime/module.ts";
import {
  summaryText,
  workPrompt,
  parseWorkSummary,
  type WorkFacts,
  type PeriodFacts,
} from "@t3tools/pac-aco-runtime/space/workSummary.ts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Operations from "@t3tools/provider-core/server/textGenerationOperations";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGenerators } from "../textGeneration/TextGenerators.ts";

type Projection = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "runs" | "messages" | "turnItems"
>;

export function workFacts(data: Projection, runId: string, files: readonly string[]) {
  const run = data.runs.find((row) => row.id === runId && row.threadId === data.thread.id);
  if (!run?.completedAt || !["completed", "failed", "interrupted"].includes(run.status)) return;
  const completedAt = DateTime.toEpochMillis(run.completedAt);
  const facts: WorkFacts = {
    request: "",
    replies: [],
    files: [],
    steps: [],
    searches: 0,
    failures: 0,
    status: run.status,
  };
  for (const m of data.messages) {
    if (
      m.threadId !== run.threadId ||
      m.runId !== run.id ||
      m.streaming ||
      m.workflowScript ||
      m.notification ||
      m.idleCompaction ||
      m.delegatedCompletion ||
      m.senderThreadId ||
      m.linkedSender ||
      m.scheduledTaskId
    )
      continue;
    if (
      m.id === run.userMessageId &&
      m.role === "user" &&
      (m.createdBy === "user" || m.createdBy === "agent") &&
      !/^\s*(?:# AGENTS\.md|<environment_context)/iu.test(m.text)
    ) {
      facts.request = summaryText(m.text, 600);
      facts.requestedBy = m.createdBy;
    }
    if (m.role === "assistant") {
      const statement = summaryText(m.text, 1300);
      if (statement) facts.replies.push(statement);
    }
  }
  facts.replies = facts.replies.slice(-3);
  const names = new Set(files);
  for (const item of data.turnItems) {
    if (item.threadId !== run.threadId || item.runId !== run.id) continue;
    if (item.status === "failed") facts.failures++;
    if (item.status !== "completed") continue;
    if (item.type === "todo_list")
      facts.steps = item.steps
        .filter((s) => s.status === "completed")
        .slice(0, 8)
        .map((s) => summaryText(s.text, 100))
        .filter(Boolean);
    if (item.type === "file_change") names.add(item.fileName);
    if (
      item.type === "web_search" ||
      (item.type === "dynamic_tool" &&
        /^(?:web[._-]?search|search_web)$/iu.test(item.toolName ?? ""))
    )
      facts.searches++;
  }
  facts.files = [
    ...new Set(
      [...names].map((name) => summaryText(name.split(/[\\/]/u).at(-1) ?? "", 90)).filter(Boolean),
    ),
  ].slice(0, 16);
  if (
    !facts.request ||
    !(facts.steps.length || facts.replies.length || facts.files.length || facts.searches)
  )
    return;
  return { facts, completedAt };
}

export function periodFacts(
  data: Projection,
  request: WorkSummaryRequest,
  files: readonly string[],
  readRequests?: PacT3Access["workRequests"],
) {
  const { runId, contextRunId, followupRunIds = [], at } = request;
  const primary = workFacts(data, runId, files);
  if (!primary || (at !== null && primary.completedAt > at)) return;
  const facts: PeriodFacts = { ...primary.facts, requests: [] };
  const start = data.runs.find((run) => run.id === runId)!;
  const through = request.goalMessageId ?? start.userMessageId;
  // A steer may be newer than the run's first message. Do not allow a
  // different thread or a later decision to supply the goal of a replay.
  let before: string | undefined;
  if (through !== start.userMessageId) {
    const anchor = data.messages.find(
      (m) =>
        m.id === through &&
        m.threadId === data.thread.id &&
        m.role === "user" &&
        m.createdBy === "user" &&
        !m.streaming &&
        !m.senderThreadId &&
        !m.linkedSender &&
        !m.scheduledTaskId &&
        !m.workflowScript &&
        !m.notification &&
        !m.idleCompaction &&
        !m.delegatedCompletion,
    );
    if (!anchor && data.messages.some((m) => m.id === through)) return;
    if (!anchor) before = start.userMessageId;
    else if (DateTime.toEpochMillis(anchor.createdAt) > primary.completedAt) return;
  }
  const requests =
    readRequests && facts.requestedBy === "user"
      ? readRequests(data.thread.projectId, data.thread.id, through, before)
      : [];
  if (before && !requests.length) return;
  if (contextRunId) {
    const prior = workFacts(data, contextRunId, []);
    if (
      prior?.facts.requestedBy === "user" &&
      prior.completedAt <= DateTime.toEpochMillis(start.requestedAt)
    ) {
      const proposal = prior.facts.replies.at(-1)?.slice(-500);
      facts.context = { request: prior.facts.request, ...(proposal && { proposal }) };
    }
  }
  if (!requests.length) {
    if (facts.context) appendWorkRequest(requests, facts.context.request);
    if (facts.requestedBy === "user") appendWorkRequest(requests, facts.request);
  }
  facts.requests = requests;
  let completedAt = primary.completedAt;
  for (const id of followupRunIds) {
    const run = data.runs.find((row) => row.id === id);
    if (!run || run.ordinal <= start.ordinal || !run.completedAt) return;
    const end = DateTime.toEpochMillis(run.completedAt);
    if (at !== null && end > at) return;
    completedAt = Math.max(completedAt, end);
    const next = workFacts(data, id, []);
    if (!next || next.facts.requestedBy !== "user") continue;
    (facts.followups ??= []).push({ ...next.facts, replies: next.facts.replies.slice(-1) });
  }
  return { facts, completedAt };
}

export const makeWorkSummarizer = Effect.fnUntraced(function* (
  readRequests: NonNullable<PacT3Access["workRequests"]>,
) {
  const fs = yield* FileSystem.FileSystem;
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  const registry = yield* Effect.serviceOption(ProviderInstanceRegistry);
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const generators = yield* Effect.serviceOption(TextGenerators);
  if (Option.isNone(settings)) return;
  const context = yield* Effect.context<never>();
  const generate = Effect.fnUntraced(function* (projectId: ProjectId, prompt: string) {
    const config = yield* settings.value.getSettings;
    const modelSelection = resolveProjectSettings(config, projectId).settings
      .textGenerationModelSelection;
    const id = modelSelection.instanceId;
    const runner = Option.isSome(generators) ? yield* generators.value.runner(id) : undefined;
    const provider =
      !runner &&
      Option.isSome(registry) &&
      resolveProjectProviderInstanceEnabled(config, projectId, id)
        ? yield* registry.value.getInstance(id)
        : undefined;
    // Reuse the provider's single-string, no-investigation text operation. Its
    // wire field is named transcription; it takes a plain prompt, never audio.
    const generation = runner
      ? Operations.fromRunner("PAC.WorkSummary", runner)
      : provider?.textGeneration;
    if (!generation) {
      yield* Effect.logWarning("[pac] No text generator for the selected summary model");
      return null;
    }
    // A CLI provider must not automatically load the project's instructions.
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "pac-work-summary-" });
    const result = yield* generation.generateTranscriptionPostProcessing({
      cwd,
      modelSelection,
      prompt,
    });
    return result;
  });
  const reviewProjectWork: NonNullable<PacT3Access["reviewProjectWork"]> = (project, prompt) =>
    Effect.runPromiseWith(context)(
      generate(ProjectId.make(project.id), prompt).pipe(
        Effect.map((result) => result?.transcription ?? null),
        Effect.scoped,
        Effect.timeout("45 seconds"),
        Effect.orElseSucceed(() => null),
      ),
    );
  // Project backfill uses the persisted session directory, even when live
  // thread records for individual run summaries are unavailable.
  if (Option.isNone(threads)) return { reviewProjectWork };
  const summarize: NonNullable<PacT3Access["summarizeWork"]> = (project, request, files) =>
    Effect.runPromiseWith(context)(
      Effect.gen(function* () {
        const threadId = ThreadId.make(request.threadId);
        const runIds = [
          request.runId,
          ...(request.followupRunIds ?? []),
          ...(request.contextRunId ? [request.contextRunId] : []),
        ].map((id) => RunId.make(id));
        const data = yield* threads.value.getThreadRecords(
          threadId,
          ["runs", "turnItems", "messages"],
          { runIds, messageRunIds: runIds, turnItemRunIds: runIds },
        );
        if (
          data.thread.id !== threadId ||
          data.thread.projectId !== project.id ||
          data.thread.deletedAt
        )
          return null;
        const evidence = periodFacts(data, request, files, readRequests);
        if (!evidence) return null;
        if (!evidence.facts.requests.length)
          return { skipped: true as const, completedAt: evidence.completedAt };
        const result = yield* generate(data.thread.projectId, workPrompt(evidence.facts));
        if (!result) return null;
        const summary = parseWorkSummary(
          result.transcription,
          evidence.completedAt,
          evidence.facts,
        );
        if (summary) return summary;
        if (result.transcription.trim() === "SKIP") {
          yield* Effect.logInfo("[pac] Work summary skipped for insufficient evidence");
          return { skipped: true as const, completedAt: evidence.completedAt };
        }
        // Invalid output is retryable. Only explicit lack of evidence is a negative cache hit.
        // The caller spaces out the retries, so tell it apart from a provider failure.
        yield* Effect.logWarning("[pac] Work summary rejected by the output checks");
        return result.transcription.trim() ? { rejected: true as const } : null;
      }).pipe(
        Effect.scoped,
        Effect.timeout("45 seconds"),
        Effect.catch((error) => {
          // CLI errors may include input excerpts. Log only a category.
          const detail = error instanceof Error ? error.message : "";
          const reason = /unsupported|not supported|not available|not found|does not exist/iu.test(
            detail,
          )
            ? "unavailable"
            : /log in|login|authentication|unauthorized|401/iu.test(detail)
              ? "authentication"
              : /rate limit|quota|429/iu.test(detail)
                ? "quota"
                : /timeout|timed out/iu.test(detail)
                  ? "timeout"
                  : /invalid structured|schema/iu.test(detail)
                    ? "format"
                    : "provider";
          return Effect.logWarning("[pac] Work summary failed", { reason }).pipe(Effect.as(null));
        }),
      ),
    );
  return { summarizeWork: summarize, reviewProjectWork };
});
