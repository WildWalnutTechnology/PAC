// 飞书「在文档中插入电子表格」「在文档中引用表格中的数据」：
// sheetBlock 是嵌在文档里的电子表格（数据全在节点属性里随 Yjs 协同），
// sheetRef 是行内胶囊，显示同一文档里某个 sheetBlock 某格/某区域的实时计算值。
// 和 nodes.js 一样会在服务端加载，不能用浏览器专有的东西。

import { Node, mergeAttributes } from "@tiptap/core";
import { leafBlock } from "./nodes.js";

// cells: {"A1": "原始输入"}；colWidths: {"A": 120}；styles: {"A1": {b, align, bg}}；
// freeze: 首行冻结为表头。markdown：::sheet{id="块id" title="…" rows="6" cols="5" cells="{…}" …}
// sheetRef 靠块 id 找到表，所以 markdown 里也带上块 id，导出再导入后引用仍然有效。
const SheetLeaf = leafBlock({
  name: "sheetBlock",
  directive: "sheet",
  attrs: { title: "", rows: 6, cols: 5, cells: {}, colWidths: {}, styles: {}, freeze: false },
  json: ["cells", "colWidths", "styles", "freeze"],
  number: ["rows", "cols"],
});
const leafRender = SheetLeaf.config.renderMarkdown;
const leafParse = SheetLeaf.config.parseMarkdown;

export const SheetBlock = SheetLeaf.extend({
  renderMarkdown(node, h) {
    const md = leafRender(node, h);
    const id = node.attrs?.["block-id"];
    if (!id) return md;
    const idAttr = `id=${JSON.stringify(String(id))}`;
    return md === "::sheet" ? `::sheet{${idAttr}}` : md.replace(/^::sheet\{/, `::sheet{${idAttr} `);
  },
  parseMarkdown(token, helpers) {
    const node = leafParse(token, helpers);
    const id = token.attrs?.id;
    if (id && node && typeof node === "object") node.attrs = { ...(node.attrs ?? {}), "block-id": String(id) };
    return node;
  },
});

// 区域写法：A1 或 A1:B3（列 1–3 个字母）。
export const SHEET_REF_RE = /^[A-Z]{1,3}[0-9]{1,7}(?::[A-Z]{1,3}[0-9]{1,7})?$/;

// markdown：{{sheet:块id!A1|标签}}（标签可省）。
export const SheetRef = Node.create({
  name: "sheetRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      docBlockId: { default: "" },
      ref: { default: "A1" },
      label: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-sheet-ref]",
        getAttrs: (el) => ({
          docBlockId: el.getAttribute("data-sheet-ref") ?? "",
          ref: el.getAttribute("data-ref") ?? "A1",
          label: el.getAttribute("data-label") ?? "",
        }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-sheet-ref": node.attrs.docBlockId ?? "",
        "data-ref": node.attrs.ref ?? "",
        "data-label": node.attrs.label ?? "",
        class: "sheet-ref",
      }),
      `${node.attrs.label ? `${node.attrs.label}!` : ""}${node.attrs.ref ?? ""}`,
    ];
  },

  markdownTokenName: "sheetRef",
  markdownTokenizer: {
    name: "sheetRef",
    level: "inline",
    start: (src) => src.indexOf("{{sheet:"),
    tokenize(src) {
      const m = src.match(
        /^\{\{sheet:([A-Za-z0-9._-]{1,128})!([A-Z]{1,3}[0-9]{1,7}(?::[A-Z]{1,3}[0-9]{1,7})?)(?:\|([^{}|\n]{0,80}))?\}\}/,
      );
      if (!m) return undefined;
      return { type: "sheetRef", raw: m[0], docBlockId: m[1], ref: m[2], label: m[3] ?? "" };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode("sheetRef", { docBlockId: token.docBlockId, ref: token.ref, label: token.label ?? "" });
  },
  renderMarkdown(node) {
    const a = node.attrs ?? {};
    const label = String(a.label ?? "").replace(/[{}|\n]/g, " ").slice(0, 80);
    return `{{sheet:${a.docBlockId ?? ""}!${a.ref ?? "A1"}${label ? `|${label}` : ""}}}`;
  },
});
