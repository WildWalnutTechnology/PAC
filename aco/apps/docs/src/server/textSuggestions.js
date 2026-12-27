// 选区位置与浏览器中的 ProseMirror 文档相同，只能搭配同一次读取的正文版本使用。
import { McpToolError } from "@t3tools/pac-app-sdk";
import { Transform } from "@tiptap/pm/transform";
import { blockId } from "../shared/blocks.js";
import { randomUUID } from "../shared/random.js";

function invalid(message) {
  throw Object.assign(new McpToolError(message), { code: "invalid_args", status: 400 });
}

function checkRange(doc, range) {
  const { from, to } = range ?? {};
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || from >= to || to > doc.content.size) invalid("选区范围无效，请重新选择文字。");
  for (const pos of [from, to]) {
    const $pos = doc.resolve(pos);
    const offset = $pos.textOffset;
    if (offset && /[\uDC00-\uDFFF]/.test($pos.parent.child($pos.index()).text[offset])) {
      invalid("选区不能截断字符。");
    }
  }
}

function canSuggest($pos, node) {
  if (!$pos.parent.type.allowsMarkType(node.type.schema.marks.suggestInsert)) return false;
  for (let depth = 1; depth <= $pos.depth; depth++) {
    if ($pos.node(depth).attrs.suggest) return false;
  }
  return !node.marks.some((m) => m.type.name.startsWith("suggest") || m.type.name === "code");
}

function leafText(node) {
  if (node.type.name === "hardBreak") return "\n";
  if (node.type.name === "dateChip") return node.attrs.date ?? "";
  if (node.type.name === "userMention") return "@" + node.attrs.label;
  if (node.type.name === "docMention") return node.attrs.title || "文档";
  return "\uFFFC";
}

// 按连续的同格式文字分段。链接、批注、日期、表格单元格都不能被一条修订跨过。
export function readSelection(doc, range) {
  checkRange(doc, range);
  const { from, to } = range;
  const spans = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    const $start = doc.resolve(start);
    const change = node.marks.find((m) => m.type.name === "suggestInsert" || m.type.name === "suggestDelete");
    spans.push({
      blockId: blockId($start.node(1)), from: start, to: end,
      text: node.text.slice(start - pos, end - pos), canSuggest: canSuggest($start, node),
      ...(change ? { suggestion: change.type.name === "suggestInsert" ? "insert" : "delete" } : {}),
    });
  });
  return { from, to, text: doc.textBetween(from, to, "\n", leafText), spans };
}

export function suggestText(doc, edits, visitor) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 50) invalid("每次请提交 1 到 50 条修订。");
  for (const edit of edits) checkRange(doc, edit);
  const sorted = [...edits].sort((a, b) => b.from - a.from);
  const tr = new Transform(doc);
  const suggestions = [];
  const by = visitor?.kind === "user" ? visitor.label || "协作者" : visitor?.agent?.name || "PAC Agent";
  const at = new Date().toISOString();
  let next = doc.content.size;
  for (const { from, to, original, replace } of sorted) {
    if (to > next) invalid("修订范围重叠，请拆分后再提交。");
    next = from;
    if (typeof replace !== "string" || replace === original || replace.length > 10000 ||
        /[\r\n\u0000]/.test(replace) || !replace.isWellFormed()) {
      invalid("请提供有变化的单行替换文字，最多 10000 个字符。");
    }
    const $from = doc.resolve(from);
    const node = $from.nodeAfter;
    if (!node?.isText || to - from > node.nodeSize || !canSuggest($from, node)) {
      invalid("请在 doc.read 返回的单个可修订片段内修改，保留格式边界和已有修订。");
    }
    if (original !== node.text.slice(0, to - from)) invalid("选区与原文不匹配，请重新核对文字和位置。");
    const id = "s-" + randomUUID();
    const attrs = { id, byId: visitor?.kind === "user" ? visitor.id : "agent", by, at };
    const { suggestDelete, suggestInsert } = doc.type.schema.marks;
    tr.addMark(from, to, suggestDelete.create(attrs));
    if (replace) tr.insert(to, doc.type.schema.text(replace, suggestInsert.create(attrs).addToSet(node.marks)));
    suggestions.push({ id, blockId: blockId($from.node(1)) });
  }
  suggestions.reverse();
  return {
    doc: tr.doc,
    blockIds: [...new Set(suggestions.map((s) => s.blockId))],
    suggestionIds: suggestions.map((s) => s.id),
  };
}
