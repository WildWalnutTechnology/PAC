import { McpToolError } from "@t3tools/pac-app-sdk";
import { Transform } from "@tiptap/pm/transform";
import { findBlock, findText } from "../shared/blocks.js";
import { discussionTarget, REACTIONS } from "../shared/comments.js";
import { randomUUID } from "../shared/random.js";
import { who } from "../shared/who.js";
import { readSelection } from "./textSuggestions.js";

function invalid(message) {
  throw Object.assign(new McpToolError(message), { code: "invalid_args", status: 400 });
}

export function commentMessage(text, visitor, mentions, images = []) {
  if (typeof text !== "string" || (!text.trim() && !images.length)) invalid("请填写评论内容。");
  const author = who(visitor) ?? { kind: "user", id: "local", label: "访客" };
  const ids = Array.isArray(mentions) ? [...new Set(mentions.filter((id) => typeof id === "string" && id && id.length <= 256))].slice(0, 100) : [];
  return { id: randomUUID().slice(0, 8), author, text: text.trim(), createdAt: new Date().toISOString(),
    ...(images.length ? { images } : {}), ...(ids.length ? { mentions: ids } : {}) };
}

export function anchoredComment(doc, threadId, { blockId, range, quote, elementId, suggestionId }) {
  if ([elementId, suggestionId, range].filter((x) => x != null).length > 1) invalid("请指定一种评论位置。");
  if (blockId === "__doc__") {
    if (range || elementId || suggestionId) invalid("全文评论不能带局部位置。");
    return { doc, target: { blockId, quote: null } };
  }
  const b = findBlock(doc, blockId);
  if (!b) throw Object.assign(new McpToolError("没有这个内容块，请重新读取。"), { code: "block_not_found", status: 404 });
  if (elementId != null) {
    if (typeof elementId !== "string" || !elementId || elementId.length > 64 || b.node.type.name !== "boardBlock") {
      invalid("请核对画板块和图形标识。");
    }
    return { doc, target: { blockId, elementId, quote: String(quote || "图形").slice(0, 120) } };
  }
  if (suggestionId != null) {
    const hit = typeof suggestionId === "string" && suggestionId && discussionTarget(doc, suggestionId);
    if (!hit || hit.blockId !== blockId) invalid("该修订已变化，请重新查看。");
    return { doc, target: { blockId, suggestionId, quote: hit.quote } };
  }
  let from = b.pos + 1;
  let to = b.pos + b.node.nodeSize - 1;
  let excerpt = b.node.textContent.slice(0, 120);
  if (range !== undefined) {
    // 划词使用原版位置，重名或跨格式时不猜测原文，也不退回整段。
    const selected = readSelection(doc, range);
    if (selected.from < b.pos || selected.from >= b.pos + b.node.nodeSize || !selected.spans.length) {
      invalid("选区与指定内容块不匹配。");
    }
    ({ from, to } = selected);
    excerpt = selected.text.slice(0, 200);
  } else if (quote) {
    if (typeof quote !== "string") invalid("请核对引用的文字。");
    const hits = findText(doc, quote, true, { from: b.pos, to: b.pos + b.node.nodeSize });
    if (hits.length !== 1) invalid("引用的文字未找到或出现多次，请按原文版本和精确选区添加评论。");
    ({ from, to } = hits[0]);
    excerpt = quote.slice(0, 200);
  }
  const tr = new Transform(doc);
  if (from < to) tr.addMark(from, to, doc.type.schema.marks.comment.create({ threadId, resolved: false }));
  if (!tr.docChanged && (range || quote)) invalid("这段内容不支持划词评论。");
  return { doc: tr.doc, target: { blockId, quote: excerpt, ...(!tr.docChanged ? { blockOnly: true } : {}) } };
}

function rewriteAnchors(doc, resolve) {
  const tr = new Transform(doc);
  doc.descendants((node, pos) => {
    if (!node.isInline) return;
    for (const mark of node.marks) {
      if (mark.type.name !== "comment") continue;
      const resolved = resolve(mark.attrs);
      if (resolved === mark.attrs.resolved) continue;
      tr.removeMark(pos, pos + node.nodeSize, mark);
      if (resolved != null) tr.addMark(pos, pos + node.nodeSize, mark.type.create({ ...mark.attrs, resolved }));
    }
  });
  return tr.doc;
}

// 只移除本条讨论的标记，相同文字上的其他讨论继续保留。
export function updateAnchor(doc, threadId, resolved) {
  return rewriteAnchors(doc, (attrs) => attrs.threadId === threadId ? resolved : attrs.resolved);
}

// 历史还原只替换正文。评论锚点采用当前的讨论状态，不能复活已删的讨论。
export function currentAnchors(doc, threads) {
  return rewriteAnchors(doc, ({ threadId }) => {
    const thread = threads.get(threadId);
    return thread ? !!thread.resolved : null;
  });
}

export function react(message, emoji, active, visitor) {
  if (!REACTIONS.includes(emoji) || typeof active !== "boolean" || visitor?.kind !== "user" || !visitor.id) {
    invalid("请核对表情和用户身份。");
  }
  const reactions = { ...message.reactions };
  const people = reactions[emoji] ?? [];
  if (people.some((u) => u.id === visitor.id) === active) return message;
  const next = active ? [...people, who(visitor)] : people.filter((u) => u.id !== visitor.id);
  if (next.length) reactions[emoji] = next;
  else delete reactions[emoji];
  const { reactions: _, ...rest } = message;
  return Object.keys(reactions).length ? { ...rest, reactions } : rest;
}
