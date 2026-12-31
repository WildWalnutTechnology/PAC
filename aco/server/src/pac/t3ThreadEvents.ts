/**
 * Adapter piece (with index.ts, the only PAC code that reads the host server's internals):
 * follows the server's orchestration event stream and republishes the bits PAC
 * modules care about as plain `PacThreadEvent`s (module.ts). The files module
 * uses them for 来源 and 会话产出 (05 · 5.6, 5.7) and for session search (5.10).
 */
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import type { PacThreadEvent, PacThreadEvents } from "@t3tools/pac-aco-runtime/module.ts";

export interface PacThreadEventHub extends PacThreadEvents {
  emit(event: PacThreadEvent): void;
}

export function createThreadEventHub(onError?: (error: unknown) => void): PacThreadEventHub {
  const listeners = new Set<(event: PacThreadEvent) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          onError?.(error);
        }
      }
    },
  };
}

const TERMINAL_RUN = new Set(["completed", "interrupted", "failed", "cancelled"]);

/** Maps one server domain event to zero or more PAC thread events. Exported for tests. */
function toPacThreadEvents(
  event: OrchestrationV2DomainEvent,
  attachmentsDir: string | undefined,
): PacThreadEvent[] {
  switch (event.type) {
    case "thread.created":
    case "thread.metadata-updated": {
      const thread = event.payload as {
        id: string;
        title: string;
        projectId: string;
        worktreePath: string | null;
      };
      return [
        {
          type: "thread",
          threadId: thread.id,
          title: thread.title,
          projectId: thread.projectId,
          worktreePath: thread.worktreePath,
        },
      ];
    }
    case "thread.deleted": {
      const thread = event.payload as { id: string; title: string };
      return [{ type: "thread", threadId: thread.id, title: thread.title, deleted: true }];
    }
    case "turn-item.updated": {
      const item = event.payload;
      if (item.type !== "file_change" || item.status !== "completed") return [];
      const changes =
        item.changes && item.changes.length > 0
          ? item.changes.map((change) => ({
              path: change.path,
              operation: change.operation,
              ...(change.oldPath ? { oldPath: change.oldPath } : {}),
            }))
          : [{ path: item.fileName, operation: "update" }];
      return [
        {
          type: "file-change",
          threadId: item.threadId,
          ...(item.runId ? { runId: item.runId } : {}),
          changes,
        },
      ];
    }
    case "run.updated": {
      const run = event.payload;
      // The update service waits for running turns before it restarts ACO (maintenance module).
      if (!TERMINAL_RUN.has(run.status)) {
        return [{ type: "run-active", threadId: event.threadId, runId: run.id }];
      }
      return [
        {
          type: "run-finished",
          threadId: event.threadId,
          runId: run.id,
          status: run.status,
          ...(run.modelSelection?.model && { model: run.modelSelection.model }),
        },
      ];
    }
    case "message.updated": {
      const message = event.payload;
      if (message.streaming || (message.role !== "assistant" && message.role !== "user")) return [];
      const out: PacThreadEvent[] = [];
      if (message.role === "user" && attachmentsDir !== undefined) {
        // Long pasted text travels as a file too; it is not something the user uploaded.
        const files = message.attachments.flatMap((attachment) => {
          const source = "source" in attachment ? attachment.source : undefined;
          if (source !== undefined && "_tag" in source && source._tag === "pasted-text") return [];
          const path = resolveAttachmentPath({ attachmentsDir, attachment });
          return path === null ? [] : [{ id: attachment.id, name: attachment.name, path }];
        });
        if (files.length > 0) {
          out.push({ type: "uploads", threadId: message.threadId, messageId: message.id, files });
        }
      }
      if (message.text.trim().length > 0) {
        out.push({
          type: "message",
          threadId: message.threadId,
          messageId: message.id,
          role: message.role,
          text: message.text,
        });
      }
      return out;
    }
    default:
      return [];
  }
}

/**
 * Forks a fiber (scoped to the PAC layer) that tails the server's live domain events
 * (OrchestratorV2.streamDomainEvents, which starts at the latest sequence)
 * and feeds `hub`; resubscribes after errors. Returns false when the
 * orchestrator is not part of this server.
 */
export const followT3ThreadEvents = Effect.fn("pac.followT3ThreadEvents")(function* (
  hub: PacThreadEventHub,
) {
  const orchestrator = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  if (Option.isNone(orchestrator)) return false;
  const attachmentsDir = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerConfig.ServerConfig),
  )?.attachmentsDir;
  const follow = orchestrator.value.streamDomainEvents.pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => {
        for (const pacEvent of toPacThreadEvents(event, attachmentsDir)) hub.emit(pacEvent);
      }),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("[pac] thread event stream failed; resubscribing", { cause }),
    ),
    Effect.repeat(Schedule.spaced("2 seconds")),
  );
  yield* forkParked(follow);
  return true;
});
