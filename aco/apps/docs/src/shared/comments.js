// 评论不拥有正文。修订讨论只引用现有建议，处理建议不会删除讨论。
export const REACTIONS = ["👍", "❤️", "👏", "🎉", "👀", "🙏"];

// 结果独立于评论消息，不能用一个过期的线程副本覆盖刚同步的回复。
export function withReview(thread, results) {
  if (!thread.suggestionId) return thread;
  const accepted = results.get(thread.suggestionId);
  return typeof accepted === "boolean" ? { ...thread, review: accepted ? "accepted" : "rejected" } : thread;
}

export function discussionSnapshot(map) {
  const results = map.doc?.getMap("reviewResults");
  return [...map.keys()].sort().map((id) => [id, results ? withReview(map.get(id), results) : map.get(id)]);
}

// 自由输入只匹配完整、无歧义的名字。选择候选人时记住 id，避免同名误通知。
export function mentionIds(text, people, picked = []) {
  const names = new Map();
  for (const person of people) {
    if (!person.label || !person.id) continue;
    const ids = names.get(person.label) ?? new Set();
    ids.add(person.id);
    names.set(person.label, ids);
  }
  const out = new Set();
  for (const [label, ids] of names) {
    const uid = picked.find((p) => p.label === label)?.id ?? (ids.size === 1 ? [...ids][0] : null);
    if (!uid || !ids.has(uid)) continue;
    const token = "@" + label;
    for (let i = text.indexOf(token); i !== -1; i = text.indexOf(token, i + 1)) {
      if (i && !/[\s，。！？、]/.test(text[i - 1])) continue;
      if (/^[\p{L}\p{N}_]/u.test(text.slice(i + token.length))) continue;
      out.add(uid);
      break;
    }
  }
  return [...out];
}

export function discussionTarget(doc, id) {
  let blockId = null;
  let before = "";
  let after = "";
  let excerpt = "";
  let from = null;
  doc.descendants((node, pos) => {
    const block = node.attrs.suggest;
    const mark = node.marks.find((m) => m.type.name.startsWith("suggest") && m.attrs.id === id);
    if (!mark && block?.id !== id) return;
    if (from === null) {
      const resolved = doc.resolve(pos);
      blockId = (resolved.depth ? resolved.node(1) : node).attrs["block-id"];
      from = pos;
    }
    if (mark?.type.name === "suggestInsert") after += node.text ?? "";
    else if (mark?.type.name === "suggestDelete") before += node.text ?? "";
    else if (excerpt.length < 100) excerpt += node.textContent;
  });
  if (from === null || !blockId) return null;
  const short = (s) => s.length > 90 ? s.slice(0, 90).replace(/[\uD800-\uDBFF]$/, "") + "…" : s;
  const quote = before && after ? short(before) + " → " + short(after)
    : before ? "删除 " + short(before) : after ? "新增 " + short(after) : short(excerpt) || "内容块变更";
  return { blockId, from, quote };
}

// 只在当前用户可见的讨论里搜索，支持查找被引用的原文、作者和回复。
export function matchesThread(thread, query, filter, visitorId) {
  if (filter === "mine" && !thread.messages.some((m) => m.author?.kind === "user" && m.author.id === visitorId)) return false;
  if (filter === "private" && !thread.private) return false;
  if (filter === "review" && !thread.suggestionId) return false;
  if (filter === "mentioned" && !thread.messages.some((m) => m.mentions?.includes(visitorId))) return false;
  const term = query.trim().toLocaleLowerCase();
  const has = (value) => value?.toLocaleLowerCase().includes(term);
  return !term || has(thread.quote) || thread.messages.some((m) => has(m.text) || has(m.author?.label) || has(m.author?.agent?.name));
}
