import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import { request } from "../../runtime/src/bots/openMausHost.ts";

// The tool is internal to the service. Exercise the packaged handler against the fixture's
// actual workspace files without adding a public API or starting a provider turn.
export async function checkPrivateNotes(root, home, ep, first, second) {
  const data = NodePath.join(home, "data");
  process.env.HOME = home;
  process.env.OMB_DATA_DIR = data;
  const dist = NodePath.resolve(root, "dist-server");
  const source = NodeFS.readFileSync(NodePath.join(dist, "index.js"), "utf8");
  const chunk = (symbol) => {
    const path = source.match(
      new RegExp("import\\{[^}]*\\b" + symbol + '\\b[^}]*\\}from"(\\./chunk-[A-Z0-9]+\\.js)"'),
    )?.[1];
    NodeAssert.ok(path);
    return import(NodeURL.pathToFileURL(NodePath.join(dist, path)).href);
  };
  const notes = await chunk("notebookIdentities");
  const { writeFileAtomic } = await chunk("writeFileAtomic");
  const { botMemoryUpdate, isForgotten } = NodeVM.runInNewContext(
    [
      source.match(
        /var MAX_KEPT=200,MAX_REMOVED=500,MAX_FORGOTTEN=200,.*?(?=function removeLearned\()/s,
      )?.[0],
      source.match(/var BULLET2=.*?function withoutMentions\(.*?(?=var FAR_ROSTER_MAX=)/s)?.[0],
      "({botMemoryUpdate,isForgotten})",
    ].join("\n"),
    {
      ...notes,
      DATA_DIR: data,
      createHash: NodeCrypto.createHash,
      readFileSync43: NodeFS.readFileSync,
      join48: NodePath.join,
      join50: NodePath.join,
      writeFileAtomic,
    },
  );
  const a = first.slice("bots/".length);
  const b = second.slice("bots/".length);
  const file = (id) =>
    NodePath.join(
      data,
      "pac-forgotten-" + NodeCrypto.createHash("sha256").update(id).digest("hex") + ".json",
    );
  const opts = { source: "fixture", prefer: {}, aboutMe: { forget: () => [] } };
  const prefer = (id, text) => botMemoryUpdate(id, { action: "prefer", text }, opts);
  const text = "Use concise replies";
  const legacy = NodePath.join(data, "profile-learned.json");
  const original = JSON.stringify({ forgotten: ["use concise replies"] });
  NodeFS.writeFileSync(legacy, original);
  NodeAssert.equal(isForgotten(a, text), true);
  NodeAssert.ok(prefer(a, text).ok);
  NodeAssert.equal(isForgotten(a, text), false);
  NodeAssert.equal(isForgotten(b, text), true);
  const once = notes.readMemoryFile(a).text;
  NodeAssert.ok(once.includes(text));
  NodeAssert.ok(prefer(a, "Use   concise replies.").ok);
  NodeAssert.equal(notes.readMemoryFile(a).text, once);
  NodeAssert.equal(botMemoryUpdate(a, { action: "prefer", text }, {}).ok, false);
  notes.writeMemoryFile(
    b,
    "- 2000-01-01 · Use concise replies · until 2000-01-02\n- 2000-01-01 · ~~Use concise replies~~\n",
  );
  NodeAssert.ok(prefer(b, text).ok);
  NodeAssert.ok(notes.readMemoryFile(b).text.includes("from fixture · " + text));
  NodeAssert.ok(botMemoryUpdate(a, { action: "forget", oldText: text }, opts).ok);
  NodeAssert.equal(isForgotten(a, text), true);
  NodeAssert.equal(isForgotten(b, text), false);
  NodeAssert.equal(
    botMemoryUpdate(a, { action: "supersede", text, oldText: "absent" }, opts).ok,
    false,
  );
  NodeAssert.equal(isForgotten(a, text), true);
  NodeAssert.ok(prefer(a, text).ok);
  NodeAssert.equal(isForgotten(a, text), false);
  NodeAssert.ok(botMemoryUpdate(a, { action: "forget", oldText: "private-note-alpha" }, opts).ok);
  NodeAssert.ok(botMemoryUpdate(b, { action: "forget", oldText: text }, opts).ok);
  const kept = NodeFS.readFileSync(file(b));
  const { bot } = await request(ep, first + "?messages=0");
  await request(ep, first + "/tasks/" + bot.threadId, { archivedAt: 1 }, { method: "PATCH" });
  NodeAssert.ok(NodeFS.existsSync(file(a)));
  await request(ep, first, undefined, { method: "DELETE" });
  NodeAssert.ok(!NodeFS.existsSync(file(a)));
  NodeAssert.deepEqual(NodeFS.readFileSync(file(b)), kept);
  NodeAssert.equal(NodeFS.readFileSync(legacy, "utf8"), original);
}
