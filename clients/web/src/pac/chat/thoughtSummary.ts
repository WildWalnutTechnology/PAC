import type { MessagesTimelineRow } from "~/components/chat/MessagesTimeline.logic";
import { liveThoughtLine } from "@t3tools/client-runtime/work-log/presentation";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import type { MessageResolver } from "~/i18n/messages";
import type { TimelineWorkEntry } from "~/components/chat/timelineRowContext";

export function pacLiveThoughtLabel(entry: TimelineWorkEntry) {
  const title = entry.projectedItem?.item.title?.trim();
  if (title) return title;
  const text = entry.detail?.trimEnd();
  if (!text) return entry.label;
  return text.slice(text.lastIndexOf("\n") + 1).trimStart();
}

export function pacThoughtSummary(
  entries: readonly TimelineWorkEntry[],
  label: string,
  resolve: MessageResolver,
) {
  const opening = liveThoughtLine(
    (entries.find((entry) => entry.detail?.trim())?.detail ?? "").slice(0, 2048),
  );
  let elapsed = 0;
  for (const entry of entries) {
    const item = entry.projectedItem?.item;
    if (!item?.startedAt || !item.completedAt) return [label, opening].filter(Boolean).join(" · ");
    elapsed += Math.max(
      0,
      DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt),
    );
  }
  return [label, formatDuration(elapsed, resolve), opening].filter(Boolean).join(" · ");
}

/** Keep one activity header directly below the working divider throughout a live turn. */
export const pacThinkingSlotId = "pac-turn-thinking";

export function withPacThinkingSlot(rows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  const divider = rows.findIndex((row) => row.kind === "working");
  if (divider < 0) return rows;
  const slot: MessagesTimelineRow[] = [];
  const rest: MessagesTimelineRow[] = [];
  for (let i = divider + 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "thinking" && !row.groupId && !row.label) continue;
    if (
      !slot.length &&
      row.kind === "work-live" &&
      row.active &&
      row.entry.itemType === "reasoning" &&
      row.entry.detail?.trim()
    ) {
      slot.push({ ...row, id: pacThinkingSlotId });
      const details = rows[i + 1];
      if (row.expanded && details?.id === row.groupId + ":details") {
        slot.push(details);
        i++;
      }
    } else rest.push(row);
  }
  if (!slot.length)
    slot.push({
      kind: "thinking",
      id: pacThinkingSlotId,
      createdAt: rows[divider]!.createdAt,
      continuesWorkLog: true,
    });
  return [...rows.slice(0, divider + 1), ...slot, ...rest];
}

/**
 * The compact timeline already groups contiguous tool steps. Let the current step,
 * the reply or the question own its line. Keep the generic timer only in the gap
 * before anything arrives. Never discard an expandable group or setup controls.
 */
export function phoneActivityRows(
  rows: MessagesTimelineRow[],
  options: { paused: boolean; setup: boolean },
): MessagesTimelineRow[] {
  const index = rows.findLastIndex((row) => row.kind === "working");
  const divider = rows[index];
  if (divider?.kind !== "working" || divider.agents || divider.compacting || options.setup)
    return rows;
  for (let i = index + 1; i < rows.length; i++) {
    const next = rows[i]!;
    if (
      (next.kind === "work-live" && next.active) ||
      next.kind === "thinking" ||
      (next.kind === "message" && next.message.role === "assistant" && next.message.streaming)
    )
      return rows.toSpliced(index, 1);
  }
  return options.paused ? rows.toSpliced(index, 1) : rows;
}
