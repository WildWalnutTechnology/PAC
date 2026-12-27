import { randomUUID } from "node:crypto";

const identifier = (id) => typeof id === "string" && /^[\w.-]{1,256}$/.test(id);
const owner = (visitor) => JSON.stringify([visitor?.kind, visitor?.id]);

// Presence belongs to a live SSE connection. Do not put it into the board,
// export, comments, revision counter or the general application event stream.
export function mindPresence() {
  const sessions = new Map();
  function publish(room) {
    const clients = Array.from(sessions.values()).filter((c) => c.room === room);
    for (const client of clients) {
      client.shared = clients.length > 1;
      if (!client.shared) {
        clearTimeout(client.timer);
        client.topicId = null;
      }
    }
    const editing = clients.filter((c) => c.topicId).map(({ client, topicId, name }) => ({ client, topicId, name }));
    for (const c of clients) c.send("mind-peers", {
      shared: c.shared, peers: editing.filter((p) => p.client !== c.client),
    });
  }
  function clear(client) {
    clearTimeout(client.timer);
    if (!client.topicId) return;
    client.topicId = null;
    publish(client.room);
  }
  return {
    join(boardId, rootId, visitor, send) {
      if (!identifier(boardId) || !identifier(rootId)) return;
      const session = randomUUID();
      const client = {
        boardId, room: JSON.stringify([boardId, rootId]), owner: owner(visitor), seq: 0,
        client: randomUUID(), name: visitor?.label?.slice(0, 40) || "协作者", send, topicId: null,
      };
      sessions.set(session, client);
      send("mind-session", { session });
      publish(client.room);
      return () => {
        sessions.delete(session);
        clearTimeout(client.timer);
        publish(client.room);
      };
    },
    update(boardId, visitor, { session, topicId, seq }) {
      const client = sessions.get(session);
      if (!client?.shared || client.owner !== owner(visitor) || client.boardId !== boardId ||
          !Number.isSafeInteger(seq) || seq <= client.seq || (topicId !== null && !identifier(topicId))) return false;
      client.seq = seq;
      if (topicId === null) clear(client);
      else {
        clearTimeout(client.timer);
        client.timer = setTimeout(() => clear(client), 55_000);
        client.timer.unref();
        if (topicId !== client.topicId) {
          client.topicId = topicId;
          publish(client.room);
        }
      }
      return true;
    },
  };
}
