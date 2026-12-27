// 复制到剪贴板的内容。编辑器的 HTML 靠应用自己的样式表显示，还带着块 id 和相对地址；
// 这里换成 Word、飞书、邮件都认得的行内样式，并从同一份内容得到纯文本。
// 粘回文档时 readClipboard 去掉只给外部看的部分。只用标准 DOM 接口，测试里用 happy-dom 跑。

import { computeGrid } from "./sheet.js";

const ASSET = /^(?:\.?\/)?api\/assets\/[\w.-]+$/;
const EMPTY_BLOCK = "p,h1,h2,h3,h4,h5,h6";
const CALLOUT = {
  blue: ["#e1eaff", "#bacefd"], yellow: ["#fff8db", "#fde38a"], green: ["#d9f5d6", "#b7edb1"], red: ["#fde2e2", "#fbbfbc"],
  orange: ["#feead2", "#fed4a4"], purple: ["#ece2fe", "#cdb2fa"], gray: ["#eff0f1", "#dee0e3"],
};
const LEAF_NAMES = {
  board: "画板", countdown: "倒计时", poll: "投票", event: "日程", okr: "OKR", form: "信息收集", synced: "同步块",
  toc: "目录", timeline: "时间轴", glossary: "词条", subpages: "子页面列表",
};

const style = (el, css) => {
  const own = el.getAttribute("style");
  // 编辑器会把单元格底色等样式当成用户设置的，粘回文档时换回原样。
  if (!el.hasAttribute("data-pac-style")) el.setAttribute("data-pac-style", own ?? "");
  el.setAttribute("style", own ? `${css};${own}` : css);
};
const all = (root, selector) => [...root.querySelectorAll(selector)];
const unwrap = (el) => el.replaceWith(...el.childNodes);
const create = (el, tag, text, attrs = {}) => {
  const out = el.ownerDocument.createElement(tag);
  if (text) out.textContent = text;
  for (const [key, value] of Object.entries(attrs)) out.setAttribute(key, value);
  return out;
};
/** 只给外部看的内容，粘回文档时去掉。 */
const outside = (el, text) => create(el, "span", text, { "data-pac-skip": "" });

function fillLeaf(el, data) {
  if (el.hasAttribute("data-sheet-block")) {
    let grid = computeGrid(data);
    while (grid.length > 1 && grid.at(-1).every((v) => !v)) grid = grid.slice(0, -1);
    const width = Math.max(1, ...grid.map((row) => row.findLastIndex((v) => v) + 1));
    const table = create(el, "table");
    const body = table.appendChild(create(el, "tbody"));
    for (const row of grid) {
      const tr = body.appendChild(create(el, "tr"));
      for (const value of row.slice(0, width)) tr.appendChild(create(el, "td", String(value ?? "")));
    }
    el.appendChild(table);
    return;
  }
  const href = /^https?:\/\//i.test(data.url ?? "") ? data.url : "";
  const kind = Object.keys(LEAF_NAMES).find((key) => el.hasAttribute(`data-${key}-block`));
  const title = data.title || data.text || data.translation || data.source || data.term || href;
  const text = kind ? `[${LEAF_NAMES[kind]}]${title ? ` ${title}` : ""}` : title;
  if (text) el.appendChild(href ? create(el, "a", text, { href }) : create(el, "p", text));
}

/** @typedef {{ cut?: boolean, from?: string, image?: (src: string) => string | null, docUrl?: (id: string, blockId?: string) => string | null }} CleanOptions */
/** @typedef {{ from?: string, upload?: (dataUrl: string) => string | null }} ReadOptions */

/**
 * 整理编辑器序列化出来的 HTML（就地修改 root）。
 * image(src)：应用内图片换成 data: 地址，拿不到时返回 null；docUrl(id, blockId)：文档的可分享链接。
 * @param {Element} root
 * @param {CleanOptions} [options]
 */
export function cleanClipboard(root, { cut = false, from = "", image = () => null, docUrl = () => null } = {}) {
  // 建议删除的文字不复制；评论和修订标记不跟着副本走。剪切是搬动，保留评论。
  if (!cut) for (const el of all(root, "del[data-suggest]")) el.remove();
  for (const el of all(root, `ins[data-suggest],del[data-suggest],span[data-suggest-format]${cut ? "" : ",span[data-comment]"}`)) unwrap(el);

  for (const el of all(root, "a[href]")) {
    const href = el.getAttribute("href");
    if (/^[a-z][a-z\d+.-]*:/i.test(href)) continue;
    // 相对地址会被浏览器补成当前窗口的地址，窗口地址里有会话。
    const params = new URL(href, "http://x.invalid/");
    const id = params.searchParams.get("doc");
    const link = id && docUrl(id, params.hash.startsWith("#block-") ? params.hash.slice(7) : undefined);
    if (!el.hasAttribute("data-doc-mention")) el.setAttribute("data-pac-href", href);
    if (link) el.setAttribute("href", link);
    else el.removeAttribute("href");
  }
  for (const el of all(root, "img")) {
    const src = el.getAttribute("src") ?? "";
    if (/^(https?|data):/i.test(src)) continue;
    const data = image(src);
    if (ASSET.test(src)) el.setAttribute("data-pac-src", src);
    if (data) el.setAttribute("src", data);
    else el.removeAttribute("src");
    style(el, "max-width:100%");
  }

  for (const el of all(root, "[data-attrs]")) {
    try {
      fillLeaf(el, JSON.parse(el.getAttribute("data-attrs")));
    } catch {
      // 认不出的内容只保留原属性，粘回文档仍然完整
    }
  }
  for (const el of all(root, "[data-board-block]")) el.appendChild(create(el, "p", "[画板]"));

  for (const li of all(root, 'li[data-type="taskItem"]')) {
    const done = li.getAttribute("data-checked") === "true";
    for (const child of [...li.children]) {
      if (child.localName === "label") child.remove();
      else if (child.localName === "div") unwrap(child);
    }
    style(li, "list-style-type:none");
    (li.querySelector(EMPTY_BLOCK) ?? li).prepend(outside(li, done ? "☑ " : "☐ "));
  }
  for (const el of all(root, "[data-callout]")) {
    const [bg, line] = CALLOUT[el.getAttribute("data-color")] ?? CALLOUT.blue;
    style(el, `background-color:${bg};border:1px solid ${line};border-radius:6px;padding:8px 12px`);
    const emoji = el.getAttribute("data-emoji");
    if (emoji) {
      const first = el.firstElementChild;
      if (first?.matches(EMPTY_BLOCK)) first.prepend(outside(el, `${emoji} `));
      else el.prepend(outside(el, emoji));
    }
  }
  for (const el of all(root, "blockquote")) style(el, "border-left:2px solid #bbbfc4;margin:0;padding-left:12px;color:#646a73");
  for (const el of all(root, "pre")) {
    style(el, "background-color:#f5f6f7;border-radius:4px;padding:8px 12px;font-family:Menlo,Consolas,monospace;font-size:13px;white-space:pre-wrap");
  }
  for (const el of all(root, "code")) {
    if (!el.closest("pre")) style(el, "background-color:#f5f6f7;border-radius:3px;padding:0 4px;font-family:Menlo,Consolas,monospace");
  }
  for (const el of all(root, "table")) style(el, "border-collapse:collapse");
  for (const el of all(root, "th,td")) {
    style(el, `border:1px solid #dee0e3;padding:6px 8px;vertical-align:top${el.localName === "th" ? ";background-color:#f5f6f7;text-align:left" : ""}`);
  }
  for (const el of all(root, "[data-indent]")) style(el, `margin-left:${Number(el.getAttribute("data-indent")) * 2 || 0}em`);
  for (const el of all(root, "[data-first-indent]")) style(el, "text-indent:2em");
  for (const el of all(root, "li > p, td > p, th > p")) style(el, "margin:0");

  for (const el of all(root, "*")) {
    for (const name of ["data-block-id", "data-suggest-block", "data-suggest-kind", "contenteditable"]) el.removeAttribute(name);
    const lang = el.localName === "code" && /\blanguage-[\w+#.-]+/.exec(el.getAttribute("class") ?? "")?.[0];
    if (lang) el.setAttribute("class", lang);
    else el.removeAttribute("class");
  }
  root.firstElementChild?.setAttribute("data-pac-from", from);
  return root;
}

const BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "div", "blockquote", "ul", "ol", "li", "pre", "table", "hr"]);

function inlineText(node) {
  if (node.nodeType === 3) return node.data;
  if (node.nodeType !== 1) return "";
  if (node.localName === "br") return "\n";
  if (node.localName === "img") return `[图片${node.getAttribute("alt") ? `: ${node.getAttribute("alt")}` : ""}]`;
  return [...node.childNodes].map(inlineText).join("");
}

/** 整理后的内容对应的纯文本：一段一行，列表带符号和缩进，表格按制表符分列（可直接贴进 Excel）。 */
export function clipboardText(root) {
  const lines = (parent) => {
    const out = [];
    let inline = "";
    const flush = () => {
      if (inline) out.push(...inline.split("\n"));
      inline = "";
    };
    for (const node of parent.childNodes) {
      const tag = node.localName;
      if (node.nodeType !== 1 || !BLOCKS.has(tag)) {
        inline += inlineText(node);
        continue;
      }
      flush();
      if (tag === "ul" || tag === "ol") {
        let n = Number(node.getAttribute("start")) || 1;
        for (const li of node.children) {
          const task = li.getAttribute("data-type") === "taskItem";
          const mark = task ? "" : tag === "ol" ? `${n++}. ` : "- ";
          const [first = "", ...rest] = lines(li);
          out.push(mark + first, ...rest.map((line) => `  ${line}`));
        }
      } else if (tag === "table") {
        for (const tr of all(node, "tr")) {
          out.push([...tr.children].map((cell) => lines(cell).join(" ").replace(/\s+/g, " ").trim()).join("\t"));
        }
      } else if (tag === "pre") out.push(...node.textContent.split("\n"));
      else if (tag === "hr") out.push("---");
      else {
        const inner = lines(node);
        out.push(...(inner.length || !node.matches(EMPTY_BLOCK) ? inner : [""]));
      }
    }
    flush();
    return out;
  };
  const only = root.children.length === 1 && root.firstElementChild.localName === "img";
  return only ? "" : lines(root).join("\n").replace(/^\n+|\n+$/g, "");
}

/**
 * 粘贴前还原（就地修改 root）：去掉只给外部看的内容，应用内图片和链接换回原地址。
 * upload(dataUrl)：图片不在这台电脑上，返回临时地址，上传后再替换。
 * @param {Element} root
 * @param {ReadOptions} [options]
 */
export function readClipboard(root, { from = "", upload = () => null } = {}) {
  const source = root.querySelector("[data-pac-from]")?.getAttribute("data-pac-from") ?? null;
  const own = source !== null && source === from;
  for (const el of all(root, "[data-pac-skip]")) el.remove();
  for (const el of all(root, "[data-pac-style]")) {
    const kept = el.getAttribute("data-pac-style");
    if (kept) el.setAttribute("style", kept);
    else el.removeAttribute("style");
    el.removeAttribute("data-pac-style");
  }
  for (const el of all(root, "img")) {
    const kept = el.getAttribute("data-pac-src");
    if (own && kept && ASSET.test(kept)) el.setAttribute("src", kept);
    else if (/^data:image\//i.test(el.getAttribute("src") ?? "")) {
      const temp = upload(el.getAttribute("src"));
      if (temp) el.setAttribute("src", temp);
    }
    el.removeAttribute("data-pac-src");
  }
  for (const el of all(root, "[data-pac-href]")) {
    const kept = el.getAttribute("data-pac-href");
    if (own && !/^[a-z][a-z\d+.-]*:|^\/\//i.test(kept)) el.setAttribute("href", kept);
    el.removeAttribute("data-pac-href");
  }
  // 别的电脑上的文档和附件在这里打不开，只留文字和链接。
  if (source !== null && !own) {
    for (const el of all(root, "a[data-doc-mention]")) el.removeAttribute("data-doc-mention");
    for (const el of all(root, "[data-file-block]")) el.replaceWith(create(el, "p", el.textContent));
  }
  for (const el of all(root, "[data-pac-from]")) el.removeAttribute("data-pac-from");
  return root;
}

/** 剪贴板里既有 HTML 又有图片文件时用哪个。Excel、Word 会附一张截图；只复制一张图时才该用文件。 */
export function prefersFiles(root) {
  if (root.querySelector("[data-pac-from]")) return false;
  return !root.querySelector("table") && !root.textContent.trim();
}
