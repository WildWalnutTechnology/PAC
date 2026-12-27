import * as Y from "yjs";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import { schema } from "../shared/schema.js";

// 一次批量接受只遍历两版正文各一次。通知对象取自服务端保存过的修订作者和公开讨论，
// 不接受客户端指定收件人。未保存的建议、撤销后仍存在的建议和普通删除不生成结果通知。
function pending(pm, decisions) {
  const entries = new Map();
  function collect(attrs, node, pos) {
    if (!attrs?.id || !decisions.has(attrs.id) || entries.has(attrs.id)) return;
    const $pos = pm.resolve(pos);
    const top = $pos.depth ? $pos.node(1) : node;
    entries.set(attrs.id, { author: attrs.byId, blockId: top.attrs["block-id"] });
  }
  pm.descendants((node, pos) => {
    collect(node.attrs.suggest, node, pos);
    for (const mark of node.marks) if (mark.type.name.startsWith("suggest")) collect(mark.attrs, node, pos);
  });
  return entries;
}

// 还原到尚未审阅的版本后，不再向评论面板和 Agent 返回旧的结论。
export function resetPendingReviews(document, pm) {
  const results = document.getMap("reviewResults");
  if (results.size) for (const id of pending(pm, results).keys()) results.delete(id);
}

function body(document) {
  return yXmlFragmentToProseMirrorRootNode(document.getXmlFragment("default"), schema());
}

export function reviewChanges(previous, snapshot, decisions) {
  if (!previous || !decisions.size) return [];
  const before = new Y.Doc();
  const after = new Y.Doc();
  try {
    Y.applyUpdate(before, previous);
    Y.applyUpdate(after, snapshot);
    const current = pending(body(after), decisions);
    const threads = new Map();
    for (const t of after.getMap("comments").values()) {
      if (!t.private && t.suggestionId && (!threads.has(t.suggestionId) || !t.resolved)) threads.set(t.suggestionId, t);
    }
    const out = [];
    for (const [id, { author, blockId }] of pending(body(before), decisions)) {
      if (current.has(id)) continue;
      const { actor, accepted } = decisions.get(id);
      if (after.getMap("reviewResults").get(id) !== accepted) continue;
      const recipients = new Set();
      if (author && author !== "agent") recipients.add(author);
      const thread = threads.get(id);
      for (const message of thread?.messages ?? []) {
        if (message.author?.kind === "user") recipients.add(message.author.id);
      }
      if (recipients.size) out.push({ actor, accepted, recipients, blockId, threadId: thread?.id, quote: thread?.quote });
    }
    return out;
  } finally {
    before.destroy();
    after.destroy();
  }
}
