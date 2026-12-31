import { ui } from "./i18n.js";
// 正文的复制、剪切和粘贴。整理规则在 src/shared/clipboard.js。

import { pastedMap } from "@t3tools/pac-mindmap/io";
import type { Editor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Slice } from "@tiptap/pm/model";
import { cleanClipboard, clipboardText, prefersFiles, readClipboard } from "../shared/clipboard.js";
import { exportMarkdown } from "../shared/markdown.js";
import { appLink } from "../shared/links.js";
import { api, url } from "./api.js";
import { browserLink } from "./documentLinks.js";
import { copyPng, copyRich, isCopying } from "./io.js";
import { domSelection } from "./textSelection.js";
import { toast } from "./ui.js";

/** 文档的可分享链接。不用当前窗口的地址，里面有会话。 */
export const docUrl = (id: string, blockId?: string) => browserLink(id, blockId) ?? appLink(id, blockId);

/** 数据目录的标识：区分「这台电脑上的图片」和「别的电脑复制来的图片」。 */
const instance = () => document.querySelector('meta[name="pac-docs-instance"]')?.getAttribute("content") ?? "";

// 复制事件里只能同步取图，用页面上已经加载好的 <img>。图太多太大时缩小，免得复制卡住。
const MAX_IMAGES = 30;
const MAX_SIDE = 1600;
export function inlineImages(editor: Editor) {
  const loaded = new Map<string, HTMLImageElement>();
  for (const img of editor.view.dom.querySelectorAll("img")) loaded.set(img.getAttribute("src") ?? "", img);
  let count = 0;
  return (src: string): string | null => {
    const img = loaded.get(src);
    if (!img?.complete || !img.naturalWidth || ++count > MAX_IMAGES) return null;
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    try {
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      return /\.jpe?g$/i.test(src) ? canvas.toDataURL("image/jpeg", 0.9) : canvas.toDataURL("image/png");
    } catch {
      return null;
    }
  };
}

function payload(editor: Editor, slice: Slice, cut: boolean) {
  const { dom } = editor.view.serializeForClipboard(slice);
  cleanClipboard(dom, {
    cut,
    from: instance(),
    image: inlineImages(editor),
    docUrl,
  });
  const only = slice.content.childCount === 1 ? slice.content.firstChild : null;
  const image = only?.type.name === "image" && !/^https?:/i.test(only.attrs.src) ? url(only.attrs.src) : null;
  return { html: dom.innerHTML, text: clipboardText(dom), image };
}

// ---------- 复制权限 ----------

type Guard = {
  allowed: () => boolean;
  markdownTitle: string | null;
  deny: () => void;
  allowMapTransfer: (action: "copy" | "export") => boolean;
};
const guards = new WeakMap<HTMLElement, Guard>();

/** 菜单和按钮复制前调用。没有权限时说明原因并返回 false。 */
export function mayCopy(dom: HTMLElement): boolean {
  // 同步块里是嵌套的编辑器，权限跟着外层文档。
  for (let el: HTMLElement | null = dom; el; el = el.parentElement) {
    const guard = guards.get(el);
    if (!guard || guard.allowed()) continue;
    guard.deny();
    return false;
  }
  return true;
}

// Nested maps inherit the outer document's permissions. A detached view or
// a document whose settings have not loaded cannot authorize a transfer.
export function mayTransferMap(dom: HTMLElement, action: "copy" | "export"): boolean {
  let attached = false;
  for (let el: HTMLElement | null = dom; el; el = el.parentElement) {
    const guard = guards.get(el);
    if (!guard) continue;
    if (!guard.allowMapTransfer(action)) return false;
    attached = true;
  }
  return attached;
}

/** 块菜单的「复制」「剪切」。 */
export async function copySlice(editor: Editor, slice: Slice, cut = false): Promise<boolean> {
  const { html, text, image } = payload(editor, slice, cut);
  // 先同步写入图文，再换成带图片本身的版本；后一步不被允许时前一步仍然有效。
  const ok = await copyRich(html, text);
  return (image && !cut && (await copyPng(image, html))) || ok;
}

/** 图片工具条的「复制图片」。 */
export function copyImage(editor: Editor): Promise<boolean> {
  return copySlice(editor, editor.state.selection.content());
}

// ---------- 复制事件 ----------

// 自己管剪贴板的部分：输入框、内嵌表格、思维导图、同步块里的编辑器
const OWN_COPY = "input, textarea, [data-sheet-ui], [data-board-block-ui], .synced-content";

export function attachClipboard(editor: Editor, guard: Guard) {
  const { view } = editor;
  guards.set(view.dom, guard);

  const onCopy = (event: ClipboardEvent) => {
    if (isCopying() || !event.clipboardData || editor.isDestroyed) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    const inside = !!target && view.dom.contains(target);
    const field = target?.closest("input, textarea");
    const range = field && !inside ? null : domSelection(editor);
    if (!inside && !range) return;
    if (inside && target?.closest("[data-mind-editor]")) {
      if (!guard.allowMapTransfer("copy")) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (!guard.allowed()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return guard.deny();
    }
    if (inside && target !== view.dom && target!.closest(OWN_COPY)) return;
    // 只读时选区在浏览器里，编辑器没有对应的选区。
    const live = view.editable && view.hasFocus();
    const { selection } = view.state;
    const slice = live ? (selection.empty ? null : selection.content()) : range && view.state.doc.slice(range.from, range.to, true);
    if (!slice?.size) return;
    const cut = event.type === "cut" && live;
    const selected = live ? selection : range;
    // 全选复制与「复制全文（Markdown）」一致，保留 HTML 供富文本粘贴。
    const markdown = event.type === "copy" && guard.markdownTitle != null &&
      !(live && "node" in selection) && selected?.from === 0 && selected.to === view.state.doc.content.size
      ? exportMarkdown(editor.getJSON(), guard.markdownTitle) : null;
    const { html, text, image } = payload(editor, slice, cut);
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData.setData("text/html", html);
    event.clipboardData.setData("text/plain", markdown ?? text);
    if (markdown != null) event.clipboardData.setData("text/markdown", markdown);
    if (cut) view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"));
    else if (image && markdown == null) void copyPng(image, html);
  };

  // 只读时正文不能获得输入焦点，浏览器的全选会把侧栏和菜单一起选上。
  const onSelectAll = (event: KeyboardEvent) => {
    if (view.editable || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "a") return;
    if ((event.target as Element).closest?.("input, textarea, select, [contenteditable=true]") || document.querySelector(".modal, .popover")) return;
    event.preventDefault();
    window.getSelection()?.selectAllChildren(view.dom);
  };

  document.addEventListener("copy", onCopy, true);
  document.addEventListener("cut", onCopy, true);
  document.addEventListener("keydown", onSelectAll);
  return () => {
    guards.delete(view.dom);
    document.removeEventListener("copy", onCopy, true);
    document.removeEventListener("cut", onCopy, true);
    document.removeEventListener("keydown", onSelectAll);
  };
}

// ---------- 粘贴 ----------

/** 粘贴来的文件是否该直接插入（剪贴板里的 HTML 更完整时用 HTML）。 */
export function pasteFiles(data: DataTransfer | null): File[] {
  const files = [...(data?.files ?? [])];
  if (!files.length) return [];
  const html = data!.getData("text/html");
  return !html || prefersFiles(new DOMParser().parseFromString(html, "text/html").body) ? files : [];
}

export const ClipboardPaste = Extension.create({
  name: "clipboardPaste",
  addProseMirrorPlugins() {
    const editor = this.editor;
    // 图片先用临时地址插入，上传后换成附件地址；上传失败就移除，不把临时地址留给别人。
    const upload = (data: string) => {
      const [, type, body] = /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/i.exec(data) ?? [];
      if (!body) return null;
      let file: Blob;
      try {
        file = new Blob([Uint8Array.from(atob(body.replace(/\s/g, "")), (c) => c.charCodeAt(0))], { type });
      } catch {
        return null;
      }
      const temp = URL.createObjectURL(file);
      const settle = (src: string | null) => {
        URL.revokeObjectURL(temp);
        if (editor.isDestroyed) return;
        const { tr } = editor.state;
        const hits: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "image" && node.attrs.src === temp) hits.push(pos);
        });
        for (const pos of hits.reverse()) {
          const node = tr.doc.nodeAt(pos)!;
          if (src) tr.setNodeMarkup(pos, undefined, { ...node.attrs, src });
          else tr.delete(pos, pos + node.nodeSize);
        }
        if (tr.docChanged) editor.view.dispatch(tr);
      };
      api.uploadAsset(file, type).then(
        (up) => settle(up.url),
        (error) => {
          settle(null);
          toast(error instanceof Error ? error.message : ui("图片上传失败"), "error");
        },
      );
      return temp;
    };
    return [
      new Plugin({
        key: new PluginKey("clipboardPaste"),
        props: {
          handlePaste(_view, event) {
            if (!editor.isEditable || !event.clipboardData || !editor.schema.nodes.boardBlock || editor.isActive("codeBlock")) return false;
            const root = pastedMap(event.clipboardData);
            if (!root) return false;
            return editor.commands.insertContent({
              type: "boardBlock", attrs: { mode: "mindmap", height: 460, data: { children: [root] } },
            });
          },
          transformPastedHTML(html) {
            if (!/data-pac-|<img[^>]+src\s*=\s*["']?data:/i.test(html)) return html;
            const { body } = new DOMParser().parseFromString(html, "text/html");
            return readClipboard(body, { from: instance(), upload }).innerHTML;
          },
        },
      }),
    ];
  },
});
