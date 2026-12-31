import type { RememberedTimelinePosition } from "~/components/chat/timelineScrollAnchoring";
import type { ConversationLayout } from "./conversationLayout";

type ReadingPosition = Omit<RememberedTimelinePosition, "disclosures">;
export type PhoneConversationResume = ConversationLayout & { position?: ReadingPosition };

// Persist only the row anchor. Expanded tools and live follow state belong to the running view.
export function phoneConversationResume(
  layout: ConversationLayout,
  position: RememberedTimelinePosition | undefined,
): PhoneConversationResume | null {
  if (!layout.transcript.boxes.length) return null;
  if (!position) return layout;
  const { rowId, offsetWithinRow, scrollOffset, atEnd } = position;
  return { ...layout, position: { rowId, offsetWithinRow, scrollOffset, atEnd } };
}

export function savedReadingPosition(
  saved: PhoneConversationResume | undefined,
): RememberedTimelinePosition | undefined {
  const position = saved?.position;
  if (
    !position ||
    typeof position.rowId !== "string" ||
    !position.rowId ||
    typeof position.atEnd !== "boolean" ||
    !Number.isFinite(position.offsetWithinRow) ||
    !Number.isFinite(position.scrollOffset) ||
    position.scrollOffset < 0
  )
    return undefined;
  const { rowId, offsetWithinRow, scrollOffset, atEnd } = position;
  return { rowId, offsetWithinRow, scrollOffset, atEnd };
}
