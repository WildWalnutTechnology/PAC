import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { prosemirrorJSONToYDoc } from "y-prosemirror";

import { schema } from "../src/shared/schema.js";
import { resetPendingReviews, reviewChanges } from "../src/server/reviewChanges.js";
import { commentsRevision } from "../src/server/revisions.js";
import { discussionSnapshot } from "../src/shared/comments.js";

const suggestion = { id: "s1", byId: "author" };
const actor = { kind: "user", id: "editor", label: "审阅人" };
const content = (marks) => ({
  type: "doc",
  content: [{ type: "paragraph", attrs: { "block-id": "b1" }, content: [{ type: "text", text: "交付日", marks }] }],
});
const original = content([{ type: "suggestDelete", attrs: suggestion }]);
const final = content([]);
const ydoc = (json) => prosemirrorJSONToYDoc(schema(), json, "default");
const reply = (id) => ({ author: { kind: "user", id } });
const discussion = { id: "c1", suggestionId: "s1", quote: "交付日", messages: [reply("author"), reply("reader")] };

test("审阅结果取自已保存的修订与公开参与者，普通删除、旧决定和撤销不发通知", () => {
  const before = ydoc(original);
  const after = ydoc(final);
  try {
    const decisions = new Map([["s1", { actor, accepted: false }], ["unrelated", { actor, accepted: true }]]);
    const changes = () => reviewChanges(Y.encodeStateAsUpdate(before), Y.encodeStateAsUpdate(after), decisions);
    const threads = after.getMap("comments");
    threads.set("c1", discussion);
    threads.set("p2", { ...discussion, id: "p2", private: true, messages: [reply("private")] });
    const results = after.getMap("reviewResults");
    results.set("unrelated", true);
    assert.deepEqual(changes(), []);
    results.set("s1", true);
    assert.deepEqual(changes(), []);
    results.set("s1", false);
    assert.deepEqual(changes(), [{ actor, accepted: false, recipients: new Set(["author", "reader"]),
      blockId: "b1", threadId: "c1", quote: "交付日" }]);
    before.getMap("reviewResults").set("s1", false);
    const snapshot = Y.encodeStateAsUpdate(before);
    assert.deepEqual(reviewChanges(snapshot, snapshot, decisions), []);
    assert.deepEqual(reviewChanges(null, snapshot, decisions), []);
  } finally {
    before.destroy();
    after.destroy();
  }
});

test("还原待审正文只清除相应结论，讨论内容不变，Agent 须重新核对评论版本", () => {
  const doc = ydoc(original);
  try {
    const results = doc.getMap("reviewResults");
    const threads = doc.getMap("comments");
    threads.set("c1", discussion);
    const initial = commentsRevision(threads);
    results.set("s1", true);
    results.set("s2", false);
    assert.notEqual(commentsRevision(threads), initial);
    assert.equal(discussionSnapshot(threads)[0][1].review, "accepted");
    doc.transact(() => resetPendingReviews(doc, schema().nodeFromJSON(original)));
    assert.deepEqual([...results.entries()], [["s2", false]]);
    assert.equal(commentsRevision(threads), initial);
    assert.deepEqual(threads.get("c1"), discussion);
  } finally {
    doc.destroy();
  }
});
