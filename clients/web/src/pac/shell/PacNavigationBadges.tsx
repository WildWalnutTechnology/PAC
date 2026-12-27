import { createContext, type ReactNode } from "react";
import { useHomeBotUnread } from "../bots/useHomeBotUnread";
import { usePacAttentionThreads } from "./usePacAttentionThreads";

export interface NavigationCounts {
  readonly chats: number;
  readonly bots: number;
  readonly work: number;
}

export const PacBadgeCounts = createContext<NavigationCounts>({ chats: 0, bots: 0, work: 0 });

export function usePacBadgeCounts(bots: number): NavigationCounts {
  const items = usePacAttentionThreads();
  const chats = items.filter((item) => item.chat).length;
  return { chats, bots, work: items.length - chats };
}

export function PacNavigationBadges({ children }: { readonly children: ReactNode }) {
  const counts = usePacBadgeCounts(useHomeBotUnread());
  return <PacBadgeCounts value={counts}>{children}</PacBadgeCounts>;
}
