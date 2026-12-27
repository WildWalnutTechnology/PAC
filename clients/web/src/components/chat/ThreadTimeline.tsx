import { PacUsageProvider } from "~/pac/chat/usage"; // PAC: measured reply usage.
import type { OrchestrationV2ProviderTurn, ScopedThreadRef } from "@t3tools/contracts";
import { type ComponentProps, useLayoutEffect, useDeferredValue } from "react";
// PAC: let a freshly opened composer paint before measuring a long transcript.
import { isPacProduct } from "~/pac/product";
import { ChatLayoutPreload } from "~/pac/chat/ChatLayoutPreload";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { MessagesTimeline } from "./MessagesTimeline";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  pacProviderTurns,
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  pacProviderTurns?: readonly OrchestrationV2ProviderTurn[] | undefined;
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);

  const showTimeline = useDeferredValue(true, !isPacProduct() || displayedEntries.length < 12);
  if (!showTimeline) return <ChatLayoutPreload identity={activeThreadKey} transcriptOnly />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PacUsageProvider turns={pacProviderTurns}>
        <MessagesTimeline
          {...timelineProps}
          syncing={syncing}
          timelineEntries={displayedEntries}
          pacLoadingHistory={detailLoading && draftEntries === null}
        />
      </PacUsageProvider>
    </div>
  );
}
