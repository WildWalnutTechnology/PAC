import { ui } from "./i18n.js";
import React, { useEffect, useMemo } from "react";
import { label, type Topic } from "./model.js";
import { topicIndex } from "./relations.js";
import type { MenuEntry } from "./ui.js";

export type TopicPeer = { topicId: string; name: string; client: string };
export type MindPresence = {
  peers: TopicPeer[];
  report: (topicId: string | null) => void;
};

const colors = ["#13776c", "#7552bc", "#b05224", "#ae4482", "#3563b9", "#547b29"];
function color(client: string) {
  let index = 0;
  for (const c of client) index = (index * 31 + c.charCodeAt(0)) % colors.length;
  return colors[index];
}

export type PeerMark = { color: string; names: string; topic: string; count: number };
export function PeerDot({ mark, inline = false }: { mark: PeerMark; inline?: boolean }) {
  const text = ui("{0} 正在编辑", mark.names);
  return <b aria-label={text} role="img" title={text} className={inline ? "mm-peer-dot" : "mm-peer-mark"}
    style={{ backgroundColor: mark.color }}>{Array.from(mark.names)[0]}</b>;
}

// Only announce an editor and the existing topic ID. Uncommitted text and
// cursor contents must never enter awareness messages, history or exports.
export function useTopicPresence(presence: MindPresence | undefined, root: Topic, editing?: string) {
  const report = presence?.report;
  useEffect(() => {
    if (!report || !editing) return;
    const update = () => report(document.hidden ? null : editing);
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      report(null);
    };
  }, [report, editing]);
  const peers = presence?.peers;
  const marks = useMemo(() => {
    const result = new Map<string, PeerMark>();
    if (!peers?.length) return result;
    const nodes = topicIndex(root);
    for (const peer of peers) {
      const item = nodes.get(peer.topicId);
      if (!item) continue;
      const name = peer.name.trim().slice(0, 40) || ui("协作者");
      const previous = result.get(peer.topicId);
      if (previous) {
        previous.names += "、" + name;
        previous.count++;
      } else {
        const topic = label(item).replace(/\s+/g, " ").trim().slice(0, 60) || ui("未命名主题");
        result.set(peer.topicId, { topic, color: color(peer.client), names: name, count: 1 });
      }
    }
    return result;
  }, [peers, root]);
  const first = marks.values().next().value;
  const count = Array.from(marks.values()).reduce((sum, mark) => sum + mark.count, 0);
  function menu(jump: (id: string) => void): MenuEntry[] {
    return Array.from(marks, ([id, mark]) => ({
      label: mark.names + " · " + mark.topic,
      icon: <PeerDot mark={mark} inline />, key: id, onClick: () => jump(id),
    }));
  }
  return { marks, first, count, menu };
}
