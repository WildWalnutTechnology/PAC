import type { MessagesTimelineRow } from "~/components/chat/MessagesTimeline.logic";

/** Work and tool rows can follow the most recent visible words of the current response. */
export function pacReplyTailId(rows: readonly MessagesTimelineRow[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.kind === "working") break;
    if (row.kind === "sent-message" && row.text.trim()) return row.id;
    if (row.kind !== "message") continue;
    if (row.message.role === "user") break;
    if (row.message.role === "assistant" && (row.message.text.trim() || row.message.streaming)) {
      return row.id;
    }
  }
}
