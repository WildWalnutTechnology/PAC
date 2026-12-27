// 自定义节点：callout 高亮块、[[doc:id]] 文档引用、原始 HTML 块（合并单元格表格的兜底）。
// 这些模块同时被浏览器（React 渲染）和 Node 服务端（schema + markdown 转换）加载，
// 所以 parseHTML/renderHTML 里不许有只在浏览器才存在的东西。

import { parseMindnote } from "./mindnotes.js";
import { Node, Mark, Extension, InputRule, mergeAttributes } from "@tiptap/core";

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      emoji: { default: "💡" },
      color: { default: "blue" },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-callout]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        "data-callout": "",
        "data-emoji": node.attrs.emoji,
        "data-color": node.attrs.color,
      }),
      0,
    ];
  },

  // ```markdown
  // :::callout{emoji="💡" color="blue"}
  // ...
  // :::
  // ```
  markdownTokenName: "callout",
  markdownTokenizer: {
    name: "callout",
    level: "block",
    start: (src) => src.indexOf(":::callout"),
    tokenize(src, tokens, lexer) {
      const match = src.match(/^:::callout(\{[^\n]*\})?[ \t]*\n([\s\S]*?)\n:::[ \t]*(\n|$)/);
      if (!match) return undefined;
      const attrs = {};
      const attrSrc = match[1] ?? "";
      for (const m of attrSrc.matchAll(/(\w+)="([^"]*)"/g)) attrs[m[1]] = m[2];
      const inner = match[2] ?? "";
      return {
        type: "callout",
        raw: match[0],
        attrs,
        tokens: lexer.blockTokens(inner),
      };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode(
      "callout",
      { emoji: token.attrs?.emoji ?? "💡", color: token.attrs?.color ?? "blue" },
      helpers.parseChildren(token.tokens ?? []),
    );
  },
  renderMarkdown(node, h) {
    const emoji = node.attrs?.emoji ?? "💡";
    const color = node.attrs?.color ?? "blue";
    // 子块之间一律空一行：renderChildren 在「段落 → 列表」之间不加分隔，导出后两者会粘成一段
    const inner = (node.content ?? [])
      .map((child) => h.renderChildren([child]).replace(/\n+$/, ""))
      .filter((s) => s !== "")
      .join("\n\n");
    return `:::callout{emoji="${emoji}" color="${color}"}\n${inner}\n:::`;
  },

  addCommands() {
    return {
      setCallout:
        (attrs = {}) =>
        ({ commands }) =>
          commands.wrapIn(this.name, attrs),
      updateCallout:
        (attrs) =>
        ({ commands }) =>
          commands.updateAttributes(this.name, attrs),
    };
  },
});

export const DocMention = Node.create({
  name: "docMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      id: { default: null },
      title: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: "a[data-doc-mention]",
        getAttrs: (el) => ({
          id: el.getAttribute("data-doc-mention"),
          title: el.getAttribute("data-title"),
        }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "a",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        "data-doc-mention": node.attrs.id,
        "data-title": node.attrs.title ?? "",
        href: `?doc=${encodeURIComponent(node.attrs.id ?? "")}`,
        class: "doc-mention",
      }),
      `📄 ${node.attrs.title ?? node.attrs.id ?? "文档"}`,
    ];
  },

  markdownTokenName: "docMention",
  markdownTokenizer: {
    name: "docMention",
    level: "inline",
    start: (src) => src.indexOf("[["),
    tokenize(src) {
      const match = src.match(/^\[\[doc:([A-Za-z0-9._-]{1,128})(?:\|([^\]]{0,80}))?\]\]/);
      if (!match) return undefined;
      return {
        type: "docMention",
        raw: match[0],
        id: match[1],
        title: match[2] ?? null,
      };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode("docMention", { id: token.id, title: token.title });
  },
  renderMarkdown(node) {
    return `[[doc:${node.attrs.id}${node.attrs.title ? `|${node.attrs.title}` : ""}]]`;
  },
});

// 评论锚点 mark：threadId 指到 ydoc.getMap("comments") 里的线程。
// markdown 导出时丢掉 mark 只留文字，解析 markdown 不产生它。
export const CommentMark = Mark.create({
  name: "comment",
  inclusive: false,
  // 同一段可以有多个独立讨论。y-prosemirror 会用各自的标识保存重叠的标记。
  excludes: "",

  addAttributes() {
    return {
      threadId: { default: null },
      resolved: { default: false },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-comment]" }];
  },

  renderHTML({ mark, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-comment": mark.attrs.threadId,
        ...(mark.attrs.resolved ? { "data-resolved": "" } : {}),
      }),
      0,
    ];
  },

  // 序列化时只输出文字；token 名取一个不存在的，parse 端不会被命中。
  markdownTokenName: "__comment_never__",
  renderMarkdown(node, h) {
    return h.renderChildren(node);
  },
});

// 修订（飞书「使用文档的修订模式」）：修订模式下的增删不直接生效，而是标成建议，
// 由文档协作者接受或拒绝。同一次修改的增和删共用一个 id。markdown 只输出文字。
function suggestMark(name, kind) {
  return Mark.create({
    name,
    inclusive: false,
    excludes: "",
    addAttributes() {
      return { id: { default: null }, byId: { default: null }, by: { default: "" }, at: { default: null } };
    },
    parseHTML() {
      return [
        {
          tag: `${kind === "insert" ? "ins" : "del"}[data-suggest]`,
          getAttrs: (el) => ({
            id: el.getAttribute("data-suggest"),
            byId: el.getAttribute("data-by-id"),
            by: el.getAttribute("data-by") ?? "",
            at: el.getAttribute("data-at"),
          }),
        },
      ];
    },
    renderHTML({ mark }) {
      return [
        kind === "insert" ? "ins" : "del",
        {
          "data-suggest": mark.attrs.id ?? "",
          "data-by-id": mark.attrs.byId ?? "",
          "data-by": mark.attrs.by ?? "",
          "data-at": mark.attrs.at ?? "",
          class: `suggest suggest-${kind}`,
        },
        0,
      ];
    },
    markdownTokenName: `__${name}_never__`,
    renderMarkdown(node, h) {
      return h.renderChildren(node);
    },
  });
}
export const SuggestInsert = suggestMark("suggestInsert", "insert");
export const SuggestDelete = suggestMark("suggestDelete", "delete");

// 格式修订：修订模式下加粗、改颜色等立即显示，同时记下「加了哪个 / 去掉哪个 mark」，
// 拒绝时按记录还原。op: add | remove；mark: 被加上或去掉的 mark JSON。
export const SuggestFormat = Mark.create({
  name: "suggestFormat",
  inclusive: false,
  excludes: "",
  addAttributes() {
    return { id: { default: null }, byId: { default: null }, by: { default: "" }, at: { default: null }, op: { default: "add" }, mark: { default: null } };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-suggest-format]",
        getAttrs: (el) => parseJsonAttr(el.getAttribute("data-suggest-format"), {}),
      },
    ];
  },
  renderHTML({ mark }) {
    return ["span", { "data-suggest-format": JSON.stringify(mark.attrs), "data-suggest": mark.attrs.id ?? "", class: "suggest suggest-format" }, 0];
  },
  markdownTokenName: "__suggestFormat_never__",
  renderMarkdown(node, h) {
    return h.renderChildren(node);
  },
});

// 块级修订：修订模式下新增或删除的整块（图片、小组件、回车新起的段落、列表项……）记在块属性上：
// {kind: "ins"|"del", id, byId, by, at}。不进 markdown。
export const SUGGEST_BLOCK_TYPES = [
  "paragraph", "heading", "blockquote", "codeBlock", "bulletList", "orderedList", "taskList", "listItem", "taskItem",
  "table", "tableRow", "image", "horizontalRule", "callout", "htmlBlock", "mathBlock", "fileBlock", "columns", "boardBlock",
  "embedBlock", "buttonBlock", "countdownBlock", "pollBlock", "eventBlock", "okrBlock", "formBlock", "syncedBlock",
  "linkCard", "tocBlock", "timelineBlock", "glossaryBlock", "translateBlock", "sheetBlock", "subpagesBlock",
];
export const SuggestBlockAttr = Extension.create({
  name: "suggestBlockAttr",
  addOptions() {
    return { types: SUGGEST_BLOCK_TYPES };
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          suggest: {
            default: null,
            keepOnSplit: false,
            parseHTML: (el) => parseJsonAttr(el.getAttribute("data-suggest-block"), null),
            renderHTML: (attrs) =>
              attrs.suggest ? { "data-suggest-block": JSON.stringify(attrs.suggest), "data-suggest-kind": attrs.suggest.kind } : {},
          },
        },
      },
    ];
  },
});

// 原始 HTML 块：markdown 里出现带合并单元格的 <table>（或其它无法表示的 HTML 块）时
// 原样保留、原样渲染。
export const HtmlBlock = Node.create({
  name: "htmlBlock",
  group: "block",
  atom: true,

  addAttributes() {
    return {
      html: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: "div[data-html-block]",
        getAttrs: (el) => ({ html: el.getAttribute("data-html") ?? "" }),
      },
    ];
  },

  renderHTML({ node }) {
    // 服务端渲染/测试环境没有 DOMParser 也能跑；浏览器里显示原始 HTML。
    return ["div", { "data-html-block": "", "data-html": node.attrs.html }];
  },

  markdownTokenName: "html",
  parseMarkdown(token, helpers) {
    return helpers.createNode("htmlBlock", { html: token.raw ?? token.text ?? "" });
  },
  renderMarkdown(node) {
    return node.attrs?.html ?? "";
  },
});

// ---------- 飞书式扩展块 ----------

// 段落/标题的对齐和缩进，图片的对齐。markdown 不表达这些，导出时丢弃。
export const BlockFormat = Extension.create({
  name: "blockFormat",

  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading"],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (el) => el.style?.textAlign || null,
            renderHTML: (a) => (a.textAlign ? { style: `text-align: ${a.textAlign}` } : {}),
          },
          indent: {
            default: 0,
            parseHTML: (el) => Number(el.getAttribute?.("data-indent")) || 0,
            renderHTML: (a) => (a.indent ? { "data-indent": a.indent } : {}),
          },
        },
      },
      {
        // 首行缩进两个字（飞书「首行缩进」偏好：在段首按 Tab）
        types: ["paragraph"],
        attributes: {
          firstIndent: {
            default: false,
            parseHTML: (el) => el.hasAttribute?.("data-first-indent") || /^2em$/.test(el.style?.textIndent ?? ""),
            renderHTML: (a) => (a.firstIndent ? { "data-first-indent": "" } : {}),
          },
        },
      },
      {
        types: ["image"],
        attributes: {
          align: {
            default: "center",
            parseHTML: (el) => el.getAttribute?.("data-align") || "center",
            renderHTML: (a) => ({ "data-align": a.align ?? "center" }),
          },
        },
      },
      {
        types: ["tableCell", "tableHeader"],
        attributes: {
          backgroundColor: {
            default: null,
            parseHTML: (el) => el.getAttribute?.("data-bg") || el.style?.backgroundColor || null,
            renderHTML: (a) => (a.backgroundColor ? { "data-bg": a.backgroundColor, style: `background-color: ${a.backgroundColor}` } : {}),
          },
          verticalAlign: {
            default: null,
            parseHTML: (el) => el.getAttribute?.("data-valign") || el.style?.verticalAlign || null,
            renderHTML: (a) => (a.verticalAlign ? { "data-valign": a.verticalAlign, style: `vertical-align: ${a.verticalAlign}` } : {}),
          },
        },
      },
    ];
  },

  addCommands() {
    const setOnBlocks = (fn) => ({ state, tr, dispatch }) => {
      const { from, to } = state.selection;
      let changed = false;
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name !== "paragraph" && node.type.name !== "heading") return true;
        const next = fn(node.attrs);
        if (next) {
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...next });
          changed = true;
        }
        return false;
      });
      if (changed && dispatch) dispatch(tr);
      return changed;
    };
    return {
      setTextAlign: (align) => setOnBlocks(() => ({ textAlign: align === "left" ? null : align })),
      indentBlock: () => setOnBlocks((a) => (a.indent < 8 ? { indent: (a.indent ?? 0) + 1 } : null)),
      outdentBlock: () => setOnBlocks((a) => (a.indent > 0 ? { indent: a.indent - 1 } : null)),
    };
  },

  addKeyboardShortcuts() {
    const inList = () => {
      const { $from } = this.editor.state.selection;
      for (let d = $from.depth; d > 0; d--) {
        const name = $from.node(d).type.name;
        if (name === "listItem" || name === "taskItem" || name === "tableCell" || name === "tableHeader" || name === "codeBlock") return true;
      }
      return false;
    };
    // 光标在普通段落的最前面（没有选中内容）时返回段落位置
    const atParaStart = () => {
      const { selection } = this.editor.state;
      const { $from, empty } = selection;
      if (!empty || $from.parentOffset !== 0 || $from.parent.type.name !== "paragraph") return null;
      return { pos: $from.before(), node: $from.parent };
    };
    // 飞书「首行缩进」偏好（默认开）：开启时段首按 Tab 只缩进首行，关闭时缩进整个段落
    const firstLinePref = () => {
      try {
        return globalThis.localStorage?.getItem("docs-pref-firstindent") !== "0";
      } catch {
        return true;
      }
    };
    const setFirst = (pos, node, on) =>
      this.editor.view.dispatch(this.editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, firstIndent: on }));
    return {
      "Mod-Shift-l": () => this.editor.commands.setTextAlign("left"),
      "Mod-Shift-e": () => this.editor.commands.setTextAlign("center"),
      "Mod-Shift-r": () => this.editor.commands.setTextAlign("right"),
      Tab: () => {
        if (inList()) return false;
        const at = atParaStart();
        if (at && firstLinePref() && !at.node.attrs.firstIndent) {
          setFirst(at.pos, at.node, true);
          return true;
        }
        return this.editor.commands.indentBlock();
      },
      "Shift-Tab": () => {
        if (inList()) return false;
        const at = atParaStart();
        if (at?.node.attrs.firstIndent) {
          setFirst(at.pos, at.node, false);
          return true;
        }
        return this.editor.commands.outdentBlock();
      },
      // 段首退格：先去掉首行缩进
      Backspace: () => {
        const at = atParaStart();
        if (!at?.node.attrs.firstIndent) return false;
        setFirst(at.pos, at.node, false);
        return true;
      },
    };
  },
});

// 公式块：$$ … $$（客户端用 KaTeX 渲染）。
export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return { latex: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "div[data-math-block]", getAttrs: (el) => ({ latex: el.getAttribute("data-latex") ?? "" }) }];
  },
  renderHTML({ node }) {
    return ["div", { "data-math-block": "", "data-latex": node.attrs.latex }, node.attrs.latex || " "];
  },

  markdownTokenName: "mathBlock",
  markdownTokenizer: {
    name: "mathBlock",
    level: "block",
    start: (src) => src.indexOf("$$"),
    tokenize(src) {
      const m =
        src.match(/^\$\$[ \t]*\n([\s\S]*?)\n\$\$[ \t]*(?:\n|$)/) ??
        src.match(/^\$\$([^\n$]+?)\$\$[ \t]*(?:\n|$)/);
      if (!m) return undefined;
      return { type: "mathBlock", raw: m[0], latex: m[1].trim() };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode("mathBlock", { latex: token.latex ?? "" });
  },
  renderMarkdown(node) {
    return `$$\n${node.attrs?.latex ?? ""}\n$$`;
  },
});

// 行内公式：$…$（两侧不能是空白，结尾后面不能紧跟数字，避免把 "$5 和 $6" 当公式）。
export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return { latex: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "span[data-math-inline]", getAttrs: (el) => ({ latex: el.getAttribute("data-latex") ?? "" }) }];
  },
  renderHTML({ node }) {
    return ["span", { "data-math-inline": "", "data-latex": node.attrs.latex }, node.attrs.latex || " "];
  },

  // 输入 $公式$ 自动转成行内公式
  addInputRules() {
    return [
      new InputRule({
        find: /(^|[^\\$])\$([^$\s](?:[^$\n]*[^$\s])?)\$$/,
        handler: ({ state, range, match }) => {
          const start = range.from + match[1].length;
          state.tr.replaceWith(start, range.to, this.type.create({ latex: match[2] }));
        },
      }),
    ];
  },

  markdownTokenName: "mathInline",
  markdownTokenizer: {
    name: "mathInline",
    level: "inline",
    start: (src) => src.indexOf("$"),
    tokenize(src) {
      const m = src.match(/^\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/);
      if (!m) return undefined;
      return { type: "mathInline", raw: m[0], latex: m[1] };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode("mathInline", { latex: token.latex ?? "" });
  },
  renderMarkdown(node) {
    return `$${node.attrs?.latex ?? ""}$`;
  },
});

// 附件卡片：[📎 文件名](api/assets/…)
export const FileBlock = Node.create({
  name: "fileBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return { src: { default: "" }, name: { default: "附件" }, size: { default: 0 } };
  },
  parseHTML() {
    return [
      {
        tag: "div[data-file-block]",
        getAttrs: (el) => ({
          src: el.getAttribute("data-src") ?? "",
          name: el.getAttribute("data-name") ?? "附件",
          size: Number(el.getAttribute("data-size")) || 0,
        }),
      },
    ];
  },
  renderHTML({ node }) {
    const { src, name, size } = node.attrs;
    return [
      "div",
      { "data-file-block": "", "data-src": src, "data-name": name, "data-size": size },
      ["a", { href: src ? `${src}?download=${encodeURIComponent(name)}` : "#" }, `📎 ${name}`],
    ];
  },

  markdownTokenName: "fileBlock",
  markdownTokenizer: {
    name: "fileBlock",
    level: "block",
    start: (src) => src.indexOf("[📎 "),
    tokenize(src) {
      const m = src.match(/^\[📎 ([^\]\n]+)\]\(([^)\s]+)\)[ \t]*(?:\n|$)/);
      if (!m) return undefined;
      return { type: "fileBlock", raw: m[0], name: m[1], src: m[2] };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode("fileBlock", { name: token.name, src: token.src });
  },
  renderMarkdown(node) {
    return `[📎 ${node.attrs?.name ?? "附件"}](${node.attrs?.src ?? ""})`;
  },
});


// ---------- 画板 / 思维导图 ----------
// 画布内容直接作为文档块数据协同。markdown / HTML 用 base64(JSON) 做无损往返；
// 对可读镜像来说它不是给人手改的格式，但导入回 Docs 能恢复原图。

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToUtf8(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function boardPayload(node) {
  return {
    mode: node.attrs?.mode ?? "whiteboard",
    height: node.attrs?.height ?? 460,
    data: node.attrs?.data ?? null,
  };
}

function parseBoardPayload(text) {
  try {
    const payload = JSON.parse(base64ToUtf8(text));
    return {
      mode: payload?.mode === "mindmap" ? "mindmap" : "whiteboard",
      height: Number(payload?.height) || 460,
      data: payload?.data ?? null,
    };
  } catch {
    return { mode: "whiteboard", height: 460, data: null };
  }
}

export const BoardBlock = Node.create({
  name: "boardBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      mode: { default: "whiteboard" },
      height: { default: 460 },
      data: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: "div[data-board-block]",
        getAttrs: (el) => parseBoardPayload(el.getAttribute("data-board") ?? ""),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-board-block": "",
        "data-board": utf8ToBase64(JSON.stringify(boardPayload(node))),
        "data-mode": node.attrs.mode,
      }),
    ];
  },

  markdownTokenName: "boardBlock",
  markdownTokenizer: {
    name: "boardBlock",
    level: "block",
    start: (src) => src.search(/:::(?:board|mindmap|mindnote)\b/),
    tokenize(src) {
      const note = src.match(/^:::(mindmap|mindnote)(?:[ \t]*\{([^}\n]*)\})?[ \t]*\n([\s\S]*?)\n:::[ \t]*(?:\n|$)/);
      if (note) return { type: "boardBlock", raw: note[0], mind: parseMindnote(note[3], note[1], note[2] ?? "") };
      const match = src.match(/^:::board[ \t]*\n([A-Za-z0-9+/=]+)[ \t]*\n:::[ \t]*(\n|$)/);
      if (!match) return undefined;
      return { type: "boardBlock", raw: match[0], payload: match[1] };
    },
  },
  parseMarkdown(token, helpers) {
    const attrs = token.mind ?? parseBoardPayload(token.payload ?? "");
    return helpers.createNode("boardBlock", attrs);
  },
  renderMarkdown(node) {
    return `:::board\n${utf8ToBase64(JSON.stringify(boardPayload(node)))}\n:::`;
  },
});

// 分栏：columns > column{2,5} > block+。markdown 无损往返（Agent 用 block.update 改分栏不会被拍平）：
// :::columns
// ::::column{width="1"}
// …任意块…
// ::::/column
// …
// :::/columns
// 结束标记带名字，栏里可以再放高亮块等 ::: 块而不会提前闭合。
const COLUMN_RE = /^::::column(\{[^\n]*\})?[ \t]*\n([\s\S]*?)\n::::\/column[ \t]*$/gm;
export const Columns = Node.create({
  name: "columns",
  group: "block",
  content: "column{2,5}",
  isolating: true,
  defining: true,

  parseHTML() {
    return [{ tag: "div[data-columns]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-columns": "" }), 0];
  },
  markdownTokenName: "columns",
  markdownTokenizer: {
    name: "columns",
    level: "block",
    start: (src) => src.indexOf(":::columns"),
    tokenize(src, tokens, lexer) {
      const match = src.match(/^:::columns[ \t]*\n([\s\S]*?)\n:::\/columns[ \t]*(\n|$)/);
      if (!match) return undefined;
      const cols = [...match[1].matchAll(COLUMN_RE)].map((m) => ({
        width: Number((m[1] ?? "").match(/width="?([\d.]+)/)?.[1]) || 1,
        tokens: lexer.blockTokens(m[2] ?? ""),
      }));
      if (cols.length < 2) return undefined;
      return { type: "columns", raw: match[0], cols };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode(
      "columns",
      {},
      (token.cols ?? []).slice(0, 5).map((c) => {
        const kids = helpers.parseChildren(c.tokens ?? []);
        return helpers.createNode("column", { width: c.width }, kids.length ? kids : [helpers.createNode("paragraph", {}, [])]);
      }),
    );
  },
  renderMarkdown(node, h) {
    const cols = (node.content ?? []).map((col) => {
      const inner = (col.content ?? [])
        .map((child) => h.renderChildren([child]).replace(/\n+$/, ""))
        .join("\n\n");
      return `::::column{width="${col.attrs?.width ?? 1}"}\n${inner}\n::::/column`;
    });
    return `:::columns\n${cols.join("\n")}\n:::/columns`;
  },
});

export const Column = Node.create({
  name: "column",
  content: "block+",
  isolating: true,

  addAttributes() {
    return {
      width: {
        default: 1,
        parseHTML: (el) => Number(el.getAttribute("data-width")) || 1,
        renderHTML: (a) => ({ "data-width": a.width, style: `flex: ${a.width} 1 0` }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-column]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-column": "" }), 0];
  },
  renderMarkdown(node, h) {
    return h.renderChildren(node.content ?? [], "\n\n");
  },
});

// @ 日期 / @ 人：行内小胶囊。
export const DateChip = Node.create({
  name: "dateChip",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return { date: { default: null } };
  },
  parseHTML() {
    return [{ tag: "span[data-date-chip]", getAttrs: (el) => ({ date: el.getAttribute("data-date-chip") }) }];
  },
  renderHTML({ node }) {
    return ["span", { "data-date-chip": node.attrs.date ?? "", class: "date-chip" }, formatChipDate(node.attrs.date)];
  },
  renderMarkdown(node) {
    return node.attrs?.date ?? "";
  },
});

export const UserMention = Node.create({
  name: "userMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return { id: { default: null }, label: { default: "" } };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-user-mention]",
        getAttrs: (el) => ({ id: el.getAttribute("data-user-mention"), label: el.getAttribute("data-label") ?? "" }),
      },
    ];
  },
  renderHTML({ node }) {
    return [
      "span",
      { "data-user-mention": node.attrs.id ?? "", "data-label": node.attrs.label, class: "user-mention" },
      `@${node.attrs.label}`,
    ];
  },
  renderMarkdown(node) {
    return `@${node.attrs?.label ?? ""}`;
  },
});

// ---------- 飞书「插入多样内容」：网页/嵌入、HTML、按钮、倒计时、投票 ----------
// markdown 用叶子指令 `::名字{键="JSON 字符串"}` 单独占一行，值按 JSON 字符串转义，
// 数组/对象先 JSON.stringify 再按字符串存，保证往返无损。

export function encodeDirectiveAttrs(attrs, keys) {
  const parts = [];
  for (const key of keys) {
    const v = attrs?.[key];
    if (v === null || v === undefined || v === "") continue;
    const text = typeof v === "string" ? v : JSON.stringify(v);
    parts.push(`${key}=${JSON.stringify(text)}`);
  }
  return parts.length ? `{${parts.join(" ")}}` : "";
}

function decodeDirectiveAttrs(src) {
  const out = {};
  for (const m of (src ?? "").matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) {
    try {
      out[m[1]] = JSON.parse(`"${m[2]}"`);
    } catch {
      out[m[1]] = m[2];
    }
  }
  return out;
}

function parseJsonAttr(value, fallback) {
  if (typeof value !== "string") return value ?? fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

// 叶子块：atom、可选中、可拖动，HTML 里所有属性 JSON 放进 data-attrs，markdown 走叶子指令。
export function leafBlock({ name, directive, attrs, json = [], number = [] }) {
  const keys = Object.keys(attrs);
  const restore = (raw) => {
    const out = {};
    for (const key of keys) {
      let v = raw[key];
      if (v === undefined) continue;
      if (json.includes(key)) v = parseJsonAttr(v, attrs[key]);
      else if (number.includes(key)) v = Number(v) || attrs[key];
      out[key] = v;
    }
    return out;
  };
  const tag = `data-${directive}-block`;
  return Node.create({
    name,
    group: "block",
    atom: true,
    selectable: true,
    draggable: true,

    addAttributes() {
      const out = {};
      for (const key of keys) out[key] = { default: attrs[key] };
      return out;
    },
    parseHTML() {
      return [
        {
          tag: `div[${tag}]`,
          getAttrs: (el) => restore(parseJsonAttr(el.getAttribute("data-attrs") ?? "{}", {})),
        },
      ];
    },
    renderHTML({ node, HTMLAttributes }) {
      const data = {};
      for (const key of keys) data[key] = node.attrs[key];
      return ["div", mergeAttributes(HTMLAttributes, { [tag]: "", "data-attrs": JSON.stringify(data) })];
    },

    markdownTokenName: name,
    markdownTokenizer: {
      name,
      level: "block",
      start: (src) => src.indexOf(`::${directive}`),
      tokenize(src) {
        const re = new RegExp(`^::${directive}(\\{[^\\n]*\\})?[ \\t]*(?:\\n|$)`);
        const m = src.match(re);
        if (!m) return undefined;
        return { type: name, raw: m[0], attrs: decodeDirectiveAttrs(m[1]) };
      },
    },
    parseMarkdown(token, helpers) {
      return helpers.createNode(name, restore(token.attrs ?? {}));
    },
    renderMarkdown(node) {
      return `::${directive}${encodeDirectiveAttrs(node.attrs ?? {}, keys)}`;
    },
  });
}

// 网页 / 嵌入：kind=web 时 url 是原网址（视频、Figma、地图等在客户端换成嵌入地址）；
// kind=html 时 html 是放进沙箱 iframe 的 HTML（HTML 块小组件）。
export const EmbedBlock = leafBlock({
  name: "embedBlock",
  directive: "embed",
  attrs: { kind: "web", url: "", html: "", title: "", height: 420 },
  number: ["height"],
});

// 按钮（飞书「在文档中插入按钮」）：action 是点击后的操作 link 打开超链接 / copy 创建副本 / follow 关注文档更新。
// color：飞书的 16 色，浅色 l-red…l-gray、深色 red…dark；旧值 primary / default 仍可用。align: left/center/right。
export const ButtonBlock = leafBlock({
  name: "buttonBlock",
  directive: "button",
  attrs: { text: "按钮", url: "", action: "link", color: "primary", align: "left" },
});

// 倒计时：target 是 ISO 时间。
export const CountdownBlock = leafBlock({
  name: "countdownBlock",
  directive: "countdown",
  attrs: { title: "", target: "" },
});

// 投票：options [{id,text}]，votes {optionId: [{id,label}]}，multi 多选，anonymous 匿名，closed 已结束。
export const PollBlock = leafBlock({
  name: "pollBlock",
  directive: "poll",
  attrs: { title: "", options: [], votes: {}, multi: false, anonymous: false, closed: false },
  json: ["options", "votes", "multi", "anonymous", "closed"],
});

// 日程卡片：标题、开始/结束（ISO）、全天、地点、参与人 [{id,label}]、备注。
export const EventBlock = leafBlock({
  name: "eventBlock",
  directive: "event",
  attrs: { title: "", start: "", end: "", allDay: false, location: "", attendees: [], note: "" },
  json: ["allDay", "attendees"],
});

// OKR：周期 + 目标列表 [{id,text,krs:[{id,text,progress,score?}]}]。
export const OkrBlock = leafBlock({
  name: "okrBlock",
  directive: "okr",
  attrs: { period: "", owner: "", objectives: [] },
  json: ["objectives"],
});

// 信息收集：问题 [{id,label,type:text|textarea|single|multi|date|number,options?,required?}]，
// 回答 [{id, by:{id,label}, at, values:{问题id: 值}}]。
export const FormBlock = leafBlock({
  name: "formBlock",
  directive: "form",
  attrs: { title: "", description: "", questions: [], responses: [], closed: false, anonymous: false },
  json: ["questions", "responses", "closed", "anonymous"],
});

// 同步块：引用另一篇（或本篇）文档里的一块，内容始终显示源块的最新状态；
// 在任何一处编辑都会写回源块。
export const SyncedBlock = leafBlock({
  name: "syncedBlock",
  directive: "synced",
  attrs: { docId: "", blockId: "", title: "" },
});

// 链接卡片（飞书「插入网页链接」的卡片视图、「插入订阅号文章」）：标题、摘要、封面、站点。
export const LinkCard = leafBlock({
  name: "linkCard",
  directive: "link",
  attrs: { url: "", title: "", description: "", image: "", siteName: "", icon: "", kind: "web" },
});

export function formatChipDate(iso) {
  if (!iso) return "📅 日期";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return `📅 ${iso}`;
  return `📅 ${Number(m[2])}月${Number(m[3])}日`;
}
