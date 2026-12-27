// markdown ⇄ ProseMirror 文档。两边都用：服务端 MCP 读写、客户端展示。

import { renderTableToMarkdown, Table, TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import { Marked } from "marked";
import { BoardBlock, Callout } from "./nodes.js";
import { mindRoot } from "./mindnotes.js";
import { toMarkdown } from "@t3tools/pac-mindmap/serialize";
import { randomUUID } from "./random.js";
import { markdown, schema, sharedExtensions, BLOCK_ID_ATTR, ID_TYPES } from "./schema.js";

const ID_TYPE_SET = new Set(ID_TYPES);

// 给 JSON 树里所有该有 id 的节点补上块 id（重复的也换新）。
export function assignBlockIds(json, seen = new Set()) {
  if (Array.isArray(json)) {
    for (const n of json) assignBlockIds(n, seen);
    return json;
  }
  if (!json || typeof json !== "object") return json;
  if (ID_TYPE_SET.has(json.type)) {
    const id = json.attrs?.[BLOCK_ID_ATTR];
    if (!id || seen.has(id)) {
      json.attrs = { ...(json.attrs ?? {}), [BLOCK_ID_ATTR]: randomUUID() };
    }
    seen.add(json.attrs[BLOCK_ID_ATTR]);
  }
  if (json.content) assignBlockIds(json.content, seen);
  return json;
}

export function markdownToJson(md) {
  const doc = markdown().parse(String(md ?? ""));
  return assignBlockIds(doc);
}

// markdown → 顶层块数组（block.insert/update 用）。
export function markdownToBlocks(md) {
  return markdownToJson(md).content ?? [];
}

export function jsonToMarkdown(docJson) {
  return markdown().serialize(docJson ?? { type: "doc", content: [] });
}

export function nodeToMarkdown(nodeJson) {
  return jsonToMarkdown({ type: "doc", content: [nodeJson] }).trim();
}

// 纯文本输出默认保留待确认的原文。分享检查还需要核对全部接受后的文字。
// 不改编辑器、版本快照或原始序列化结果。未遇到文字修订时保持原对象。
export function withoutTextSuggestions(node, version = "original") {
  if (!node) return node;
  if (node.type === "text") {
    const omit = version === "proposed" ? "suggestDelete" : "suggestInsert";
    const keep = version === "proposed" ? "suggestInsert" : "suggestDelete";
    if (node.marks?.some((m) => m.type === omit)) return null;
    if (node.marks?.some((m) => m.type === keep)) {
      return { ...node, marks: node.marks.filter((m) => m.type !== keep) };
    }
    return node;
  }
  let content;
  for (let i = 0; i < (node.content?.length ?? 0); i++) {
    const child = node.content[i];
    const next = withoutTextSuggestions(child, version);
    if (child !== next) content ??= node.content.slice(0, i);
    if (content && next) content.push(next);
  }
  return content ? { ...node, content } : node;
}

export function jsonToPmNode(docJson) {
  return schema().nodeFromJSON(docJson);
}

export function pmNodeToJson(node) {
  return node.toJSON();
}

export const newBlockId = randomUUID;

// 下载和复制使用普通 Markdown。编辑、镜像和历史仍用可往返的 PAC 语法。
const exportBoard = BoardBlock.extend({
  renderMarkdown(node, helpers) {
    const root = mindRoot(node.attrs);
    return root ? toMarkdown(root).trimEnd() : this.parent(node, helpers);
  },
});

const exportCallout = Callout.extend({
  renderMarkdown(node, h) {
    const body = h.renderChildren(node.content ?? [], "\n\n");
    const emoji = node.attrs?.emoji ?? "💡";
    const gap = node.content?.[0]?.type === "paragraph" ? " " : "\n\n";
    const text = emoji && body ? emoji + gap + body : emoji || body;
    return text.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
  },
});

const exportTable = Table.extend({
  renderMarkdown(node, h) {
    // Tiptap 按 UTF-16 长度填充列，中文和英文混排时会错位。保留转义和对齐标记。
    const table = renderTableToMarkdown(node, h).trim();
    if (!table) return "";
    const rows = table.split("\n").map((line) =>
      (line.match(/(?:\\.|[^|\\])+/g) ?? []).map((cell) => cell.trim()),
    );
    const width = (text) => text.replace(/[\u3000-\u9fff\uff01-\uff60]/gu, "  ").length;
    const markers = rows[1].map((cell) => cell.replace(/-/g, ""));
    const widths = markers.map((marker) => 3 + marker.length);
    for (const [i, row] of rows.entries()) {
      if (i === 1) continue;
      row.forEach((cell, j) => { widths[j] = Math.max(widths[j], width(cell)); });
    }
    return rows.map((row, i) => {
      const cells = row.map((cell, j) => {
        if (i === 1) return cell.replace(/-+/, "-".repeat(widths[j] - markers[j].length));
        return cell + " ".repeat(widths[j] - width(cell));
      });
      return `| ${cells.join(" | ")} |`;
    }).join("\n");
  },
});

let exporter;
export function exportMarkdown(doc, title = "") {
  exporter ??= new MarkdownManager({
    marked: new Marked(),
    extensions: sharedExtensions({
      callout: exportCallout,
      board: exportBoard,
      tables: [exportTable, TableKit.configure({ table: false })],
    }),
  });
  const content = withoutTextSuggestions(doc)?.content ?? [];
  const name = (title ?? "").trim().replace(/[\r\n]+/g, " ");
  const first = content[0];
  const hasTitle = first?.type === "heading" && first.attrs?.level === 1 &&
    first.content?.map((part) => part.text).join("").trim() === name;
  const blocks = name && !hasTitle
    ? [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: name }] }, ...content]
    : content;
  return exporter.serialize({ type: "doc", content: blocks }).replace(/^\n+|\n+$/g, "");
}
