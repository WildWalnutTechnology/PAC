import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { peerName } from "../i18n.js";
import type { MindPresence, TopicPeer } from "@t3tools/pac-mindmap";

export const MindAwareness = createContext<HocuspocusProvider["awareness"] | undefined>(undefined);

// Reuse the document's existing awareness channel. No extra socket or Yjs
// transaction. Only editors of this exact block and root can light up a topic.
export function useMindPresence(blockId: string, rootId: string): MindPresence | undefined {
  const awareness = useContext(MindAwareness);
  const [peers, setPeers] = useState<TopicPeer[]>([]);
  useEffect(() => {
    if (!awareness || !blockId) return;
    let snapshot = "";
    const update = () => {
      const next: TopicPeer[] = [];
      for (const [client, state] of awareness.getStates()) {
        const spot = state?.mindTopic;
        if (client === awareness.clientID || spot?.blockId !== blockId || spot.rootId !== rootId ||
            typeof spot.topicId !== "string" || spot.topicId.length > 256 || typeof state?.user?.name !== "string") continue;
        next.push({ topicId: spot.topicId, client: String(client), name: peerName(state.user).slice(0, 40) });
      }
      const key = JSON.stringify(next);
      if (key === snapshot) return;
      snapshot = key;
      setPeers(next);
    };
    update();
    awareness.on("change", update);
    return () => awareness.off("change", update);
  }, [awareness, blockId, rootId]);
  const report = useCallback((topicId: string | null) => {
    const local = awareness?.getLocalState();
    if (!awareness || !local || !blockId) return;
    if (!topicId && (local.mindTopic?.blockId !== blockId || local.mindTopic.rootId !== rootId)) return;
    awareness.setLocalStateField("mindTopic", topicId ? { blockId, rootId, topicId } : null);
  }, [awareness, blockId, rootId]);
  return awareness && blockId ? { peers, report } : undefined;
}
