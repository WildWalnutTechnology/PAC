import { useGT } from "gt-react";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import { useCopyConversationFiles } from "./useCopyConversationFiles";
import {
  CommandId,
  type ChatAttachment,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadTranscript,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { SidebarThreadSummary } from "../../types";

type History = NonNullable<
  Extract<OrchestrationV2Command, { type: "thread.create" }>["pacHistory"]
>;

export function portableHistory(
  transcript: OrchestrationV2ThreadTranscript,
  gt: ReturnType<typeof useGT>,
): History {
  const messages: Array<History[number]> = [];
  for (const { item } of transcript.items) {
    if (
      item.type !== "user_message" &&
      item.type !== "assistant_message" &&
      item.type !== "reasoning"
    )
      continue;
    if (item.type !== "reasoning" && item.textOmitted)
      throw new Error(gt`The full conversation has not loaded on the source computer yet.`);
    messages.push({
      role:
        item.type === "user_message"
          ? "user"
          : item.type === "assistant_message"
            ? "assistant"
            : "reasoning",
      ...(item.type !== "reasoning" && item.attachments?.length
        ? { attachments: item.attachments }
        : {}),
      ...(item.type === "user_message" && item.context ? { context: item.context } : {}),
      text: item.text,
      createdAt: item.startedAt ?? item.updatedAt,
    });
  }
  return messages;
}

// File ids are local to a computer. Compare their metadata and context references by position.
function comparableHistory(history: History) {
  return history.map((message) => {
    const attachments = (message.attachments ?? []).map((a, index) => ({
      ...a,
      id: String(index),
    }));
    return {
      role: message.role,
      text: message.text,
      createdAt: message.createdAt,
      attachments,
      context: remapComposerContextAttachments(
        message.context,
        message.attachments ?? [],
        attachments,
      ),
    };
  });
}

// Imports require pending uploads even when both conversations live on the same computer.
export async function copyHistoryAttachments(
  history: History,
  copyFile: (file: ChatAttachment) => Promise<ChatAttachment>,
) {
  const files = new Map<string, ChatAttachment>();
  const importedHistory: Array<History[number]> = [];
  for (const message of history) {
    const attachments: ChatAttachment[] = [];
    for (const file of message.attachments ?? []) {
      const copied = files.get(file.id) ?? (await copyFile(file));
      files.set(file.id, copied);
      attachments.push(copied);
    }
    importedHistory.push({
      ...message,
      attachments,
      context: remapComposerContextAttachments(
        message.context,
        message.attachments ?? [],
        attachments,
      ),
    });
  }
  return importedHistory;
}

export function useMoveConversation() {
  const gt = useGT();
  const copyFile = useCopyConversationFiles();
  const load = useAtomCommand(orchestrationEnvironment.threadTranscript);
  const dispatch = useOrchestrationCommand(orchestrationEnvironment.v2.dispatchCommand);
  return async (thread: SidebarThreadSummary, project: EnvironmentProject) => {
    if (
      thread.runtime?.activeRunId ||
      thread.pendingBackgroundTasks.length ||
      thread.hasPendingUserInput ||
      thread.hasPendingApprovals ||
      ["preparing", "queued", "starting", "running", "waiting"].includes(
        thread.latestRun?.status ?? "",
      )
    ) {
      throw new Error(gt`Wait for the current task to finish before moving this conversation.`);
    }
    const source = { environmentId: thread.environmentId, input: { threadId: thread.id } };
    const exported = await load(source);
    if (exported._tag !== "Success") throw squashAtomCommandFailure(exported);
    const history = portableHistory(exported.value, gt);
    // Repeat a lost acknowledgement against the same destination and command receipt.
    const identity = JSON.stringify([
      thread.environmentId,
      thread.id,
      project.environmentId,
      project.id,
      exported.value.updatedAt,
      history,
    ]);
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
    const suffix = Array.from(new Uint8Array(bytes), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const threadId = ThreadId.make("pac-move-" + suffix);
    const importedHistory = await copyHistoryAttachments(history, (file) =>
      copyFile(file, thread.environmentId, project.environmentId),
    );
    const imported = await dispatch({
      environmentId: project.environmentId,
      input: {
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pac-import-" + suffix),
        threadId,
        projectId: project.id,
        title: exported.value.title,
        titleRenamed: true,
        modelSelection: project.defaultModelSelection ?? thread.modelSelection,
        interactionMode: thread.interactionMode,
        runtimeMode: thread.runtimeMode,
        branch: null,
        worktreePath: null,
        pacHistory: importedHistory,
      },
    });
    if (imported._tag !== "Success") throw squashAtomCommandFailure(imported);
    // Check that both endpoints still contain the exported conversation before archiving A.
    const restored = await load({ environmentId: project.environmentId, input: { threadId } });
    if (restored._tag !== "Success") throw squashAtomCommandFailure(restored);
    const restoredHistory = portableHistory(restored.value, gt);
    if (
      JSON.stringify(comparableHistory(restoredHistory)) !==
      JSON.stringify(comparableHistory(history))
    ) {
      throw new Error(
        gt`The history on the destination computer could not be verified. The original conversation was kept.`,
      );
    }
    const latest = await load(source);
    if (latest._tag !== "Success") throw squashAtomCommandFailure(latest);
    if (latest.value.updatedAt.epochMilliseconds !== exported.value.updatedAt.epochMilliseconds) {
      throw new Error(
        gt`The conversation changed during the transfer. Both computers kept their copies.`,
      );
    }
    const archived = await dispatch({
      environmentId: thread.environmentId,
      input: {
        type: "thread.archive",
        commandId: CommandId.make("pac-archive-" + suffix),
        threadId: thread.id,
        pacTransferRevision: exported.value.updatedAt,
      },
    });
    if (archived._tag !== "Success") throw squashAtomCommandFailure(archived);
    return { threadId };
  };
}
