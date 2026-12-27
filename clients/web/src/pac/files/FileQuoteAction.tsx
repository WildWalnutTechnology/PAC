import { useGT } from "gt-react";
import { use, useEffect, useState } from "react";
import { FileQuoteSlot } from "./FileQuoteSlot";
import { fileQuoteEditor } from "./FileQuoteChip";
import {
  type ChatFileAttachment,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { CitationCommentPopover } from "~/components/chat/AssistantCitationChip";
import { TextSelectionToolbar } from "~/components/chat/AssistantSelectionToolbar";
import { nextFileCommentId } from "~/components/files/fileCommentAnnotations";
import { useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import { useComposerHandleContext } from "~/composerHandleContext";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import type { ReviewCommentContext } from "~/reviewCommentContext";

// Stable section identifier in a stored review context.
const FILE_SELECTION_SECTION = "File selection";

function capture(surface: HTMLElement) {
  const selection = surface.ownerDocument.getSelection();
  if (!selection || !selection.rangeCount) return null;
  const shadowRoots = Array.from(
    surface.querySelectorAll("diffs-container"),
    (host) => host.shadowRoot,
  ).filter((root): root is ShadowRoot => !!root);
  const span = selection.getComposedRanges?.({ shadowRoots })[0] ?? selection.getRangeAt(0);
  // Chromium can report a collapsed document selection for a nonempty editable shadow range.
  if (span.startContainer === span.endContainer && span.startOffset === span.endOffset) return null;
  const root = span.startContainer.getRootNode();
  const shadowRoot = shadowRoots.find((candidate) => candidate === root);
  const owns = (node: Node) =>
    surface.contains(node) ||
    (shadowRoot && node.getRootNode() === root && surface.contains(shadowRoot.host));
  if (!owns(span.startContainer) || !owns(span.endContainer)) return null;
  if (
    [span.startContainer, span.endContainer].some((node) =>
      node.parentElement?.closest("button,input,select,[role=toolbar]"),
    )
  )
    return null;
  const range = surface.ownerDocument.createRange();
  range.setStart(span.startContainer, span.startOffset);
  range.setEnd(span.endContainer, span.endOffset);
  let text = selection.toString() || range.toString();
  // The code viewer renders each line in its own shadow-DOM row, without newline text nodes.
  if (shadowRoot) {
    const lines = Array.from(shadowRoot.querySelectorAll("[data-line]")).filter((line) =>
      range.intersectsNode(line),
    );
    if (lines.length)
      text = lines
        .map((line) => {
          const part = surface.ownerDocument.createRange();
          part.selectNodeContents(line);
          if (line.contains(range.startContainer))
            part.setStart(range.startContainer, range.startOffset);
          if (line.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
          return part.toString();
        })
        .join("\n");
  }
  return text.trim() ? { source: surface, range, text, value: text } : null;
}

export function FileQuoteAction({
  surface,
  path,
  target,
  environmentId,
  attachment,
  draftFileId,
  onCited,
}: {
  surface: HTMLElement | null;
  path: string;
  attachment?: ChatFileAttachment | undefined;
  draftFileId?: string;
  onCited?: () => void;
  target: ScopedThreadRef | DraftId;
  environmentId?: EnvironmentId;
}) {
  const gt = useGT();
  const quoteSlot = use(FileQuoteSlot);
  const composer = useComposerHandleContext();
  const [editor, setEditor] = useState<{
    record: ReviewCommentContext;
    anchor: AssistantCitationSourceAnchor;
  } | null>(null);
  const environment =
    environmentId ?? (typeof target === "string" ? undefined : target.environmentId);
  const save = (comment: string) => {
    if (!editor) return false;
    useComposerDraftStore
      .getState()
      .addReviewComment(target, { ...editor.record, text: comment }, { appendReference: false });
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the live DOM range held by an open citation when its preview unmounts
  useEffect(
    () => () => {
      if (fileQuoteEditor.getState().anchor?.viewport === surface)
        fileQuoteEditor.setState({ anchor: undefined });
    },
    [surface],
  );
  return (
    <>
      <TextSelectionToolbar
        viewport={surface}
        inlineContainer={quoteSlot?.container ?? null}
        capture={capture}
        onCite={(text, anchor) => {
          const id = nextFileCommentId();
          const rects = anchor.range.getClientRects();
          const fallbackRect = rects.item(rects.length - 1) ?? anchor.range.getBoundingClientRect();
          const record: ReviewCommentContext = {
            id,
            ...(attachment ? { fileAttachment: attachment } : {}),
            sectionId: draftFileId ? `draft-file:${draftFileId}` : `file:${path}`,
            sectionTitle: FILE_SELECTION_SECTION,
            filePath: path,
            startIndex: 0,
            endIndex: 0,
            rangeLabel: gt({ context: "verb, button that quotes the selected text" })`Cite`,
            text: "",
            diff: text,
            fenceLanguage: "text",
          };
          useComposerDraftStore.getState().addReviewComment(target, record);
          if (onCited) {
            fileQuoteEditor.setState({ id, anchor });
            onCited();
          } else {
            setEditor({ record, anchor: { ...anchor, fallbackRect } });
          }
          return true;
        }}
      />
      {environment ? (
        <CitationCommentPopover
          citation={{
            fileQuoteId: editor?.record.id ?? "",
            comment: "",
            environmentId: environment,
          }}
          commentEditor={{
            open: editor !== null,
            sourceAnchor: editor?.anchor,
            onOpenChange: (open) => {
              if (!open) setEditor(null);
            },
            onCancel: () => {
              if (editor)
                useComposerDraftStore.getState().removeReviewComment(target, editor.record.id);
              setEditor(null);
            },
            onSave: save,
            onSaveAndSend: (comment) => {
              if (!save(comment)) return false;
              composer?.current?.sendFileQuote?.();
              return true;
            },
          }}
        />
      ) : null}
    </>
  );
}
