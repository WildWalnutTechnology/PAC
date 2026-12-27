// 顶层块操作：在 ProseMirror Node 上做变换（服务端 MCP 写和测试共用）。
// 每个 op 返回 { doc, ...info }，doc 是新的 PM doc。

import { Transform } from "@tiptap/pm/transform";
import { Slice, Fragment } from "@tiptap/pm/model";
import { schema, BLOCK_ID_ATTR } from "./schema.js";

export const blockId = (node) => node.attrs?.[BLOCK_ID_ATTR] ?? null;

// 顶层块列表：[{ id, pos, node }]，pos 是节点起始位置（node before）。
export function listBlocks(doc) {
  const out = [];
  doc.forEach((node, pos) => out.push({ id: blockId(node), pos, node }));
  return out;
}

export function findBlock(doc, id) {
  return listBlocks(doc).find((b) => b.id === id) ?? null;
}

// 光标或选区所在的章节包含下级标题，到同级或更高级的标题前为止。
// 跨章节的选区没有唯一归属，避免把询问范围意外缩小。
export function sectionRange(doc, from, to = from) {
  const index = doc.resolve(from).index(0);
  let start = Math.min(index, doc.childCount - 1);
  while (start >= 0 && doc.child(start).type.name !== "heading") start--;
  if (start < 0) return null;
  const heading = doc.child(start);
  const pos = doc.resolve(from).posAtIndex(start, 0);
  let end = pos + heading.nodeSize;
  for (let i = start + 1; i < doc.childCount; i++) {
    const node = doc.child(i);
    if (node.type.name === "heading" && node.attrs.level <= heading.attrs.level) break;
    end += node.nodeSize;
  }
  return end >= to ? { from: pos, to: end } : null;
}

export class BlockNotFoundError extends Error {
  constructor(id) {
    super(`block_not_found：没有这个内容块 ${id}，请用 doc.read 重新读取`);
    this.code = "block_not_found";
    this.blockId = id;
  }
}

// afterBlockId: undefined/null = 追加到末尾；"start" = 开头；否则在该块之后。
function insertPos(doc, afterBlockId) {
  if (afterBlockId === "start") return 0;
  if (afterBlockId === undefined || afterBlockId === null) return doc.content.size;
  const b = findBlock(doc, afterBlockId);
  if (!b) throw new BlockNotFoundError(afterBlockId);
  return b.pos + b.node.nodeSize;
}

function sliceFromJson(jsonBlocks) {
  const s = schema();
  const nodes = jsonBlocks.map((n) => s.nodeFromJSON(n));
  return new Slice(Fragment.from(nodes), 0, 0);
}

function insertSlice(doc, jsonBlocks, afterBlockId) {
  if (!jsonBlocks.length) return { doc, ids: [] };
  const tr = new Transform(doc);
  const pos = insertPos(doc, afterBlockId);
  tr.replace(pos, pos, sliceFromJson(jsonBlocks));
  return { doc: tr.doc, ids: jsonBlocks.map((n) => n.attrs?.[BLOCK_ID_ATTR] ?? null) };
}

export function insertBlocks(doc, jsonBlocks, afterBlockId) {
  return insertSlice(doc, jsonBlocks, afterBlockId);
}

// 用一批新块替换一个已有块。第一个新块继承原块 id，保持 diff/评论锚点稳定。
export function updateBlock(doc, id, jsonBlocks) {
  const b = findBlock(doc, id);
  if (!b) throw new BlockNotFoundError(id);
  if (jsonBlocks.length) {
    const first = jsonBlocks[0];
    first.attrs = { ...(first.attrs ?? {}), [BLOCK_ID_ATTR]: id };
  }
  const tr = new Transform(doc);
  tr.replace(b.pos, b.pos + b.node.nodeSize, sliceFromJson(jsonBlocks));
  return { doc: tr.doc, ids: jsonBlocks.map((n) => n.attrs?.[BLOCK_ID_ATTR] ?? null) };
}

export function deleteBlocks(doc, ids) {
  const tr = new Transform(doc);
  // 从后往前删，pos 不漂移。
  const found = ids.map((id) => {
    const b = findBlock(doc, id);
    if (!b) throw new BlockNotFoundError(id);
    return b;
  });
  found.sort((a, b) => b.pos - a.pos);
  for (const b of found) tr.delete(b.pos, b.pos + b.node.nodeSize);
  return { doc: tr.doc };
}

// 把若干块整体移到 afterBlockId 之后（"start" = 开头）。保持原相对顺序。
export function moveBlocks(doc, ids, afterBlockId) {
  const moving = ids.map((id) => {
    const b = findBlock(doc, id);
    if (!b) throw new BlockNotFoundError(id);
    return b;
  });
  const movingSet = new Set(ids);
  const nodes = moving.map((b) => b.node);
  const tr = new Transform(doc);
  // 先删（从后往前），再按新位置插。
  [...moving].sort((a, b) => b.pos - a.pos).forEach((b) => tr.delete(b.pos, b.pos + b.node.nodeSize));
  let pos;
  if (afterBlockId === "start") {
    pos = 0;
  } else if (afterBlockId === undefined || afterBlockId === null) {
    pos = tr.doc.content.size;
  } else {
    if (movingSet.has(afterBlockId)) {
      // 移动到自身附近：等于不动，直接返回。
      return { doc };
    }
    const b = findBlock(tr.doc, afterBlockId);
    if (!b) throw new BlockNotFoundError(afterBlockId);
    pos = b.pos + b.node.nodeSize;
  }
  tr.replace(pos, pos, new Slice(Fragment.from(nodes), 0, 0));
  return { doc: tr.doc };
}

// 行内样式可以跨越，段落、单元格和行内对象必须分开匹配，避免一次替换吞掉结构。
/** @param {{from: number, to: number} | null} [range] */
export function findText(doc, query, caseSensitive = true, range = null) {
  const matches = [];
  if (!query) return matches;
  const from = range?.from ?? 0;
  const to = range?.to ?? doc.content.size;
  if (from >= to) return matches;
  // 不对正文整体 toLowerCase，大小写转换可能改变 UTF-16 位置。
  const pattern = caseSensitive ? null : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    let text = "";
    let start = pos + 1;
    const flush = () => {
      if (!text) return;
      const part = text.slice(Math.max(0, from - start), Math.max(0, to - start));
      const base = Math.max(start, from);
      if (pattern) {
        for (const hit of part.matchAll(pattern)) {
          matches.push({ from: base + hit.index, to: base + hit.index + hit[0].length });
        }
      } else {
        for (let i = part.indexOf(query); i >= 0; i = part.indexOf(query, i + query.length)) {
          matches.push({ from: base + i, to: base + i + query.length });
        }
      }
      text = "";
    };
    node.forEach((child, offset) => {
      if (child.isText) text += child.text;
      else {
        flush();
        start = pos + 1 + offset + child.nodeSize;
      }
    });
    flush();
    return false;
  });
  return matches;
}

export function touchesSuggestion(doc, { from, to }) {
  let pending = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.attrs.suggest || node.marks.some((m) => m.type.name.startsWith("suggest"))) pending = true;
    return !pending;
  });
  return pending;
}

// 使用字面文本，避免把替换内容当成 HTML，并保留起始文字的格式。
export function replaceMatches(tr, matches, text) {
  for (let i = matches.length - 1; i >= 0; i--) {
    const { from, to } = matches[i];
    if (!text) tr.delete(from, to);
    else {
      const marks = tr.doc.resolve(from).nodeAfter?.marks;
      tr.replaceWith(from, to, tr.doc.type.schema.text(text, marks));
    }
  }
  return tr;
}

export function replaceText(doc, find, replace, { all = false, blockId } = {}) {
  if (typeof find !== "string" || find === "") {
    throw Object.assign(new Error("find 不能为空"), { code: "invalid_args" });
  }
  const block = blockId ? findBlock(doc, blockId) : null;
  if (blockId && !block) throw new BlockNotFoundError(blockId);
  const range = block && { from: block.pos, to: block.pos + block.node.nodeSize };
  const hits = findText(doc, find, true, range);
  const matches = all ? hits : hits.slice(0, 1);
  if (matches.some((hit) => touchesSuggestion(doc, hit))) {
    throw Object.assign(new Error("匹配范围含有待处理的修订，请先确认修订。"), { code: "invalid_args" });
  }
  const tr = replaceMatches(new Transform(doc), matches, String(replace ?? ""));
  return { doc: tr.doc, count: matches.length };
}
