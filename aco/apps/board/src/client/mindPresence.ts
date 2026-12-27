import type { TopicPeer } from "@t3tools/pac-mindmap";
import { api } from "./api";

// Share the existing SSE stream with board changes. A reconnect gets a new
// session and republishes just the latest topic, never a stale request.
export function mindChannel(boardId: string) {
  let peers: TopicPeer[] = [];
  const listeners = new Set<() => void>();
  let session: string | undefined;
  let topicId: string | null = null;
  let seq = 0;
  let shared = false;
  let leaving = false;
  let pending: AbortController | undefined;
  function announce() {
    if (!session || !shared || leaving) return;
    const controller = new AbortController();
    pending?.abort();
    pending = controller;
    void api("api/boards/" + encodeURIComponent(boardId) + "/mind-presence", {
      method: "POST", signal: controller.signal, body: JSON.stringify({ session, topicId, seq: ++seq }),
    }).catch(() => { /* Transient. The next heartbeat or reconnect repairs it. */ });
  }
  function update(next: TopicPeer[]) {
    if (!next.length && !peers.length) return;
    peers = next;
    listeners.forEach((listener) => listener());
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read: () => peers,
    report(id: string | null) {
      if (topicId === id) return;
      topicId = id;
      announce();
    },
    connect(source: EventSource) {
      const open = (event: MessageEvent) => {
        session = JSON.parse(event.data).session;
      };
      const receive = (event: MessageEvent) => {
        const data = JSON.parse(event.data);
        const joined = data.shared && !shared;
        shared = data.shared;
        update(data.peers);
        if (joined && topicId) announce();
      };
      const reset = () => {
        session = undefined;
        shared = false;
        pending?.abort();
        update([]);
      };
      const leave = () => { leaving = true; pending?.abort(); };
      const resume = () => { leaving = false; if (topicId) announce(); };
      window.addEventListener("pagehide", leave, true);
      window.addEventListener("pageshow", resume);
      const heartbeat = window.setInterval(() => { if (topicId) announce(); }, 20_000);
      source.addEventListener("mind-session", open);
      source.addEventListener("mind-peers", receive);
      source.addEventListener("error", reset);
      return () => {
        window.clearInterval(heartbeat);
        window.removeEventListener("pagehide", leave, true);
        window.removeEventListener("pageshow", resume);
        source.removeEventListener("mind-session", open);
        source.removeEventListener("mind-peers", receive);
        source.removeEventListener("error", reset);
        reset();
      };
    },
  };
}

export type MindChannel = ReturnType<typeof mindChannel>;
