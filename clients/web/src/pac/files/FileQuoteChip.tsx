import { assistantCitationLabel } from "@t3tools/shared/assistantCitations";
import { QuoteIcon } from "lucide-react";
import { use } from "react";
import { create } from "zustand";
import { CitationChipBody } from "~/components/chat/AssistantCitationChip";
import { ContextChipLabel } from "~/components/ContextChip";
import { ComposerContextActionsContext } from "~/components/composerContextActions";
import { useComposerDraftStore } from "~/composerDraftStore";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import type { ReviewCommentContext } from "~/reviewCommentContext";

export const fileQuoteEditor = create<{
  id: string | null;
  anchor: AssistantCitationSourceAnchor | undefined;
}>(() => ({ id: null, anchor: undefined }));

export function FileQuoteChip({ record }: { record: ReviewCommentContext }) {
  const actions = use(ComposerContextActionsContext);
  const state = fileQuoteEditor();
  const open = state.id === record.id;
  const close = () => fileQuoteEditor.setState({ id: null, anchor: undefined });
  const label = assistantCitationLabel({ text: record.diff, comment: record.text });
  if (!actions.environmentId) return <ContextChipLabel>{label}</ContextChipLabel>;
  const save = (comment: string) => {
    if (!actions.draftTarget) return false;
    useComposerDraftStore
      .getState()
      .addReviewComment(
        actions.draftTarget,
        { ...record, text: comment },
        { appendReference: false },
      );
    return true;
  };
  const openSource = () => {
    if (record.sectionId.startsWith("draft-file:"))
      actions.openFile(record.sectionId.slice("draft-file:".length));
    else if (record.fileAttachment) actions.openQuotedAttachment?.(record.fileAttachment);
    else actions.openMention(record.filePath);
  };
  return (
    <CitationChipBody
      citation={{
        fileQuoteId: record.id,
        comment: record.text,
        environmentId: actions.environmentId,
      }}
      sourceLink={
        <button
          type="button"
          aria-label={record.filePath + " · " + label}
          className="inline-flex min-w-0 items-center gap-[0.2em]"
          onClick={openSource}
        >
          <QuoteIcon />
          <ContextChipLabel className="max-w-[16em]">{label}</ContextChipLabel>
        </button>
      }
      commentEditor={{
        open,
        sourceAnchor: open && state.anchor?.source.isConnected ? state.anchor : undefined,
        onOpenChange: (next) =>
          next ? fileQuoteEditor.setState({ id: record.id, anchor: undefined }) : close(),
        onCancel: () => {
          if (state.anchor && actions.draftTarget)
            useComposerDraftStore.getState().removeReviewComment(actions.draftTarget, record.id);
          close();
        },
        onSave: save,
        onSaveAndSend: (comment) => {
          if (!save(comment)) return false;
          actions.sendFileQuote?.();
          return true;
        },
      }}
    />
  );
}
