import { ui } from "./i18n.js";
// 网页链接（飞书「在文档中插入网页链接」「插入订阅号文章」）：
//   · 粘贴一个网址后弹出「链接 / 标题 / 卡片 / 预览」，和飞书一样切换展示方式；
//   · 卡片 = linkCard 块（标题、摘要、封面、站点），公众号文章显示「公众号」标记；
//   · 预览 = 网页嵌入块。
// 另外：「复制为公众号格式」把正文连同样式复制到剪贴板（飞书「快捷发布订阅号文章」），
// 粘进公众号后台编辑器保持排版。

import React, { useEffect, useState } from "react";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";

import { api, type LinkInfo } from "./api.js";
import { I } from "./icons.js";
import { promptDialog, toast, useEditable } from "./ui.js";
import { readDocumentLink } from "./documentLinks.js";
import { anchorHash } from "../shared/links.js";
import { docUrl, inlineImages } from "./clipboard.js";
import { copyRich, openExternalUrl } from "./io.js";
import { toEmbed } from "./widgets.js";

const URL_RE = /^https?:\/\/[^\s<>"]+$/i;

export function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// ---------- 卡片 ----------

export function LinkCardView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const a = node.attrs as LinkInfo;
  const editable = useEditable(editor);
  const [loading, setLoading] = useState(false);
  const refresh = () => {
    if (!a.url) return;
    setLoading(true);
    api
      .unfurl(a.url)
      .then((info) => updateAttributes({ ...info, url: a.url }))
      .catch((e) => toast(e instanceof Error ? e.message : ui("获取网页信息失败"), "error"))
      .finally(() => setLoading(false));
  };
  // 只有网址没有标题（比如 MCP 或 markdown 写进来的）：补抓一次
  useEffect(() => {
    if (editable && a.url && !a.title) refresh();
  }, [a.url]);
  const replaceWith = (content: any) => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor.chain().focus().insertContentAt({ from: pos, to: pos + node.nodeSize }, content).run();
  };
  const toLink = () =>
    replaceWith({ type: "paragraph", content: [{ type: "text", text: a.title || a.url, marks: [{ type: "link", attrs: { href: a.url } }] }] });
  const toPreview = () => {
    const t = toEmbed(a.url);
    if (!t) return;
    replaceWith({ type: "embedBlock", attrs: { kind: "web", url: a.url, title: a.title || t.provider, height: t.ratio ? 400 : 480 } });
  };
  return (
    <NodeViewWrapper className={`lc-block ${selected ? "selected" : ""}`} data-link-card="">
      <div className="lc-card" contentEditable={false}>
        {/* 不用 <a>：编辑器对正文链接的悬停工具条和下划线不该作用在卡片上 */}
        <div
          className="lc-main"
          role="link"
          tabIndex={0}
          title={a.url}
          onClick={() => openExternalUrl(a.url)}
          onKeyDown={(e) => e.key === "Enter" && openExternalUrl(a.url)}
        >
          <div className="lc-text">
            <div className="lc-title">{a.title || (loading ? ui("正在获取网页信息…") : a.url)}</div>
            {a.description && <div className="lc-desc">{a.description}</div>}
            <div className="lc-site">
              {a.icon ? <img src={a.icon} alt="" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = "none")} /> : <I.globe size={14} />}
              <span>{a.siteName || hostOf(a.url)}</span>
              {a.kind === "wechat" && <span className="lc-badge">{ui("公众号文章")}</span>}
            </div>
          </div>
          {a.image && (
            <div className="lc-cover">
              <img src={a.image} alt="" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.parentElement!.style.display = "none")} />
            </div>
          )}
        </div>
        {editable && (
          <div className="lc-tools">
            <button className="icon-btn small" title={ui("刷新网页信息")} onClick={refresh} disabled={loading}>
              <I.restore size={13} />
            </button>
            <button className="btn small" onClick={toLink}>{ui("转为链接")}</button>
            <button className="btn small" onClick={toPreview}>{ui("转为预览")}</button>
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 粘贴网址后的「链接 / 标题 / 卡片 / 预览」 ----------

type View = "link" | "title" | "card" | "preview";

export async function convertLink(editor: Editor, from: number, to: number, url: string, view: View) {
  const still = () => editor.state.doc.textBetween(from, to) === url || view === "link";
  if (view === "link") return;
  if (view === "preview") {
    const t = toEmbed(url);
    if (!t || !still()) return;
    const node = { type: "embedBlock", attrs: { kind: "web", url, title: t.provider, height: t.ratio ? 400 : 480 } };
    replaceLinkWithBlock(editor, from, to, node);
    return;
  }
  let info: LinkInfo;
  try {
    info = await api.unfurl(url);
  } catch (e) {
    toast(e instanceof Error ? e.message : ui("获取网页信息失败"), "error");
    return;
  }
  if (!still()) return;
  if (view === "title") {
    const link = editor.schema.marks.link.create({ href: url });
    editor.view.dispatch(editor.state.tr.replaceWith(from, to, editor.schema.text(info.title || url, [link])));
    return;
  }
  replaceLinkWithBlock(editor, from, to, { type: "linkCard", attrs: { ...info, url } });
}

// 段落里只有这个链接：整段换成块；否则把链接删掉、块放在段落后面。
function replaceLinkWithBlock(editor: Editor, from: number, to: number, node: any) {
  const $from = editor.state.doc.resolve(from);
  const para = $from.parent;
  const start = $from.before();
  const end = $from.after();
  const only = para.textContent.trim() === editor.state.doc.textBetween(from, to).trim();
  const chain = editor.chain().focus();
  if (only && $from.depth >= 1) chain.insertContentAt({ from: start, to: end }, node).run();
  else chain.deleteRange({ from, to }).insertContentAt(end - (to - from), node).run();
}

function openChooser(editor: Editor, from: number, to: number, url: string) {
  document.querySelector(".link-view-pop")?.remove();
  const pop = document.createElement("div");
  pop.className = "link-view-pop";
  const items: [View, string][] = [["link", ui("链接")], ["title", ui("标题")], ["card", ui("卡片")], ["preview", ui("预览")]];
  const label = document.createElement("span");
  label.className = "link-view-label";
  label.textContent = ui("显示为");
  pop.append(label);
  for (const [view, text] of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.v = view;
    button.classList.toggle("on", view === "link");
    button.textContent = text;
    pop.append(button);
  }
  const close = () => {
    pop.remove();
    document.removeEventListener("mousedown", outside, true);
    document.removeEventListener("keydown", key, true);
    clearTimeout(timer);
  };
  const outside = (e: MouseEvent) => !pop.contains(e.target as Node) && close();
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (!["Shift", "Meta", "Control", "Alt"].includes(e.key)) close();
  };
  const timer = setTimeout(close, 12000);
  pop.addEventListener("mousedown", (e) => e.preventDefault());
  pop.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    close();
    convertLink(editor, from, to, url, b.dataset.v as View);
  });
  document.body.appendChild(pop);
  try {
    const c = editor.view.coordsAtPos(to);
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 280, c.left - 20))}px`;
    pop.style.top = `${c.bottom + 6}px`;
  } catch {}
  setTimeout(() => {
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", key, true);
  });
}

export const LinkPaste = Extension.create({
  name: "linkPaste",
  priority: 1000, // 在 Markdown 粘贴之前处理
  addOptions() {
    return { docTitle: (_id: string): string | null => null };
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    const { docTitle } = this.options;
    return [
      new Plugin({
        key: new PluginKey("linkPaste"),
        props: {
          handlePaste: (view, event) => {
            const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
            if (event.clipboardData?.files?.length) return false;
            const { $from, from } = view.state.selection;
            // 飞书：粘贴文档链接显示成文档标题。整篇用文档引用，指向某一块的保留锚点。
            const own = $from.parent.type.spec.code ? null : readDocumentLink(text);
            const title = own && docTitle(own.id);
            if (own && title !== null) {
              const { nodes, marks } = view.state.schema;
              const href = `?doc=${encodeURIComponent(own.id)}${anchorHash(own.blockId)}`;
              const node = own.blockId
                ? view.state.schema.text(title || ui("未命名文档"), [marks.link.create({ href })])
                : nodes.docMention.create({ id: own.id, title: title || ui("未命名文档") });
              view.dispatch(view.state.tr.replaceSelectionWith(node, false).scrollIntoView());
              return true;
            }
            if (!URL_RE.test(text)) return false;
            if ($from.parent.type.spec.code || !view.state.schema.marks.link) return false;
            const link = view.state.schema.marks.link.create({ href: text });
            view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.text(text, [link]), false).scrollIntoView());
            openChooser(editor, from, from + text.length, text);
            return true;
          },
        },
      }),
    ];
  },
});

// 斜杠菜单「链接卡片」「订阅号文章」：输入网址后插入卡片。
export async function insertLinkCard(editor: Editor, hint = ui("粘贴网页链接")) {
  const url = (await promptDialog({ title: hint, placeholder: "https://...", ok: ui("插入") }))?.trim();
  if (!url) return;
  if (!URL_RE.test(url)) return toast(ui("请输入 http(s) 开头的网址"), "error");
  editor.chain().focus().insertContent({ type: "linkCard", attrs: { url, title: "", kind: /mp\.weixin\.qq\.com/.test(url) ? "wechat" : "web" } }).run();
}

// ---------- 复制为公众号格式 ----------

const KEEP = [
  "color", "background-color", "font-size", "font-weight", "font-style", "text-decoration-line", "text-align", "line-height",
  "margin-top", "margin-bottom", "padding-top", "padding-bottom", "padding-left", "padding-right", "border-left", "border-radius",
  "list-style-type", "letter-spacing",
];

export async function copyForWechat(editor: Editor) {
  const src = editor.view.dom as HTMLElement;
  const clone = src.cloneNode(true) as HTMLElement;
  // 原节点和克隆节点一一对应，把计算后的样式写成内联样式
  const a = [src, ...src.querySelectorAll<HTMLElement>("*")];
  const b = [clone, ...clone.querySelectorAll<HTMLElement>("*")];
  a.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const target = b[i];
    if (!target) return;
    target.setAttribute("style", KEEP.map((k) => `${k}:${cs.getPropertyValue(k)}`).join(";"));
  });
  // 按类名去掉界面上的部分，再清理类名
  clone.querySelectorAll(".ProseMirror-widget, .ProseMirror-separator, .task-meta-btn, .code-head, .code-lines, li > label, button, input, .embed-tools, .poll-tools, .lc-tools, [hidden]").forEach((el) => el.remove());
  // 应用内的图片和链接是相对地址，补全后会带上当前窗口的会话，所以图片直接内嵌，文档用可分享的链接。
  const image = inlineImages(editor);
  clone.querySelectorAll("[src]").forEach((el) => {
    const src = el.getAttribute("src")!;
    if (/^(https?|data):/i.test(src)) return;
    const data = el.localName === "img" ? image(src) : null;
    if (data) el.setAttribute("src", data);
    else el.removeAttribute("src");
  });
  clone.querySelectorAll("a[href]").forEach((el) => {
    const href = el.getAttribute("href")!;
    if (/^[a-z][a-z\d+.-]*:/i.test(href)) return;
    const id = new URL(href, "http://x.invalid/").searchParams.get("doc");
    if (id) el.setAttribute("href", docUrl(id));
    else el.removeAttribute("href");
  });
  for (const target of [clone, ...clone.querySelectorAll<HTMLElement>("*")]) {
    target.removeAttribute("class");
    target.removeAttribute("contenteditable");
    for (const attr of [...target.attributes]) if (attr.name.startsWith("data-")) target.removeAttribute(attr.name);
  }
  const html = `<section style="font-size:16px;line-height:1.75;color:#1f2329">${clone.innerHTML}</section>`;
  const text = src.innerText;
  const ok = await copyRich(html, text);
  if (ok) {
    toast(ui("已复制，可直接粘贴到公众号编辑器"));
    return html;
  }
  toast(ui("复制失败，请检查剪贴板权限"), "error");
  return null;
}
