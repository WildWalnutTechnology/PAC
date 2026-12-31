import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";

// Exercise the packaged tool catalog, internal route guard and daily journal without a model.
export async function checkPrivateRoom(root, home) {
  process.env.HOME = home;
  process.env.OMB_DATA_DIR = NodePath.join(home, "data");
  const dist = NodePath.resolve(root, "dist-server");
  const source = NodeFS.readFileSync(NodePath.join(dist, "index.js"), "utf8");
  const chunk = source.match(
    /import\{[^}]*\bCREDENTIAL_TARGETS\b[^}]*\}from"(\.\/chunk-[A-Z0-9]+\.js)"/,
  )?.[1];
  NodeAssert.ok(chunk);
  const { agentsToolList } = await import(NodeURL.pathToFileURL(NodePath.join(dist, chunk)).href);
  for (const room of [false, true]) {
    const { available } = agentsToolList({ OMB_ROOM: room ? "1" : "0", OMB_MEMORY_ENABLED: "1" });
    const names = new Set(available.map((tool) => tool.name));
    NodeAssert.ok(names.has("post_to_room") && !names.has("propose_team_memory"));
    for (const tool of ["memory_update", "memory_log", "session_search"])
      NodeAssert.equal(names.has(tool), !room);
  }

  const journal = source.indexOf("journalTurnWrite(layer,memoryLogPath(now)");
  NodeAssert.ok(journal > 0);
  const bot = { id: "one", threadId: "private", memoryEnabled: true };
  const replies = [];
  const { completed, status } = NodeVM.runInNewContext(
    [
      source.match(/function connectorThread\(.{1,800}?(?=function turnSeesThread\()/s)?.[0],
      source.slice(
        source.lastIndexOf("bus.subscribe(", journal),
        source.indexOf("catch{}});", journal) + 10,
      ),
      "({completed:bus.handler,status:(path4,threadId)=>{const internalCapability={threadId};",
      source.match(
        /if\(\["\/api\/internal\/memory".{1,500}?(?=let memoryThread=internalCapability.threadId)/s,
      )?.[0],
      "return 200;}})",
    ].join("\n"),
    {
      bus: {
        subscribe(handler) {
          this.handler = handler;
        },
      },
      store: {
        bot: () => bot,
        botByThread: (id) => (id === bot.threadId ? bot : undefined),
        taskByThread: () => undefined,
        groupByThread: (id) => (id === "room" ? { memberIds: [bot.id] } : undefined),
        messagesFor: (id) => [
          { kind: "text", role: "bot", turnId: "t", from: { botId: bot.id }, text: id },
        ],
      },
      internalSender: bot,
      json: (_, status) => status,
      res: {},
      shouldIgnoreProviderEvent: () => false,
      roomFeedsBot: () => true,
      CLOUD_PERSONAL: false,
      outsideLineage: { confinedWork: () => false },
      turnStops: { failureCause: () => null },
      turnOutcomeLine: ({ reply }) => reply,
      teamHost: { layer: (id) => id },
      lendingMemory: null,
      memoryLogPath: () => "log",
      memorySourceLabel: () => "test",
      journalTurnWrite: (_, __, ___, write) => write(),
      appendMemoryLog: (_, line) => replies.push(line),
    },
  );
  for (const threadId of ["private", "room", "deleted"]) {
    completed({ type: "turn.completed", threadId, turnId: "t", ok: true });
    for (const route of ["memory", "memory/log", "session-search", "session-read"])
      NodeAssert.equal(
        status("/api/internal/" + route, threadId),
        threadId === "private" ? 200 : 403,
      );
  }
  NodeAssert.deepEqual(replies, ["private"]);
}
