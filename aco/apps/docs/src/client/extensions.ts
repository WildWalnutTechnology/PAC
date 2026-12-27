import { headingKey, ui, peerName } from "./i18n.js";
// 编辑器扩展 = 共享 schema + 客户端专属（协同光标、占位、菜单、节点视图、查找、折叠）。

import { Extension, type AnyExtension } from "@tiptap/core";
import { PluginKey, type Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";
import { Placeholder } from "@tiptap/extension-placeholder";
import { Suggestion } from "@tiptap/suggestion";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import type * as Y from "yjs";

import { sharedExtensions } from "../shared/schema.js";
import { CalloutView, MathBlockView, MathInlineView, FileBlockView, CodeBlockView } from "./nodeViews.js";
import { BoardBlockView } from "./BoardBlockView.js";
import { DateChipView } from "./DateChipView.js";
import { EmbedBlockView, ButtonBlockView, CountdownBlockView, PollBlockView } from "./widgets.js";
import { SyncedBlockView, EventBlockView, OkrBlockView, FormBlockView, registerNestedExtensions } from "./widgets2.js";
import { SubpagesView } from "./subpages.js";
import { TocBlockView, TimelineBlockView, GlossaryBlockView, TranslateBlockView, GlossaryTerms } from "./widgets3.js";
import { PrivateComments } from "./personal.js";
import { SuggestMode } from "./suggest.js";
import { ClipboardPaste } from "./clipboard.js";
import { LinkCardView, LinkPaste } from "./linkcard.js";
import { SheetBlockView, SheetRefView } from "./sheet.js";
import { createSlashSuggestion, createMentionSuggestion, type InsertHelpers } from "./menus.js";
import { AutoCapitalize, FindReplace, FeishuKeys, MarkdownPaste, createHeadingFold, HeadingNumbers, TaskMeta } from "./plugins.js";

const VIEWS: Record<string, any> = {
  callout: CalloutView,
  mathBlock: MathBlockView,
  mathInline: MathInlineView,
  fileBlock: FileBlockView,
  codeBlock: CodeBlockView,
  boardBlock: BoardBlockView,
  dateChip: DateChipView,
  embedBlock: EmbedBlockView,
  buttonBlock: ButtonBlockView,
  countdownBlock: CountdownBlockView,
  pollBlock: PollBlockView,
  syncedBlock: SyncedBlockView,
  eventBlock: EventBlockView,
  okrBlock: OkrBlockView,
  formBlock: FormBlockView,
  tocBlock: TocBlockView,
  timelineBlock: TimelineBlockView,
  glossaryBlock: GlossaryBlockView,
  translateBlock: TranslateBlockView,
  subpagesBlock: SubpagesView,
  linkCard: LinkCardView,
  sheetBlock: SheetBlockView,
  sheetRef: SheetRefView,
};

function suggestionExt(name: string, options: any) {
  return Extension.create({
    name,
    addProseMirrorPlugins() {
      return [Suggestion({ ...options, pluginKey: new PluginKey(name), editor: this.editor })];
    },
  });
}

// 语言高亮仅在编辑器中使用，服务端构建 schema 不需要加载各语言的语法。
const lowlight = createLowlight(common);

// 共享扩展套上客户端节点视图（服务端没有 DOM，只用 schema）。
export function withViews(exts: AnyExtension[]): AnyExtension[] {
  return exts.map((ext) => {
    if (ext.name === "uniqueID") {
      // 撤销首次输入会恢复无 ID 的空段。此时补 ID 会被 Yjs 视为新编辑并清空重做栈。
      return ext.configure({ filterTransaction: (tr: Transaction) => !tr.getMeta(ySyncPluginKey)?.isUndoRedoOperation });
    }
    if (ext.name === "taskItem") {
      return ext.configure({
        a11y: {
          checkboxLabel: (node: { textContent: string }) =>
            node.textContent ? ui("任务复选框：{0}", node.textContent) : ui("任务复选框"),
        },
      });
    }
    if (ext.name === "image") {
      return (ext as any).extend({
        addNodeView() {
          const parent = this.parent?.();
          return (props: any) => {
            const view = parent ? parent(props) : null;
            if (!view?.dom) return view as any;
            const cap = document.createElement("div");
            cap.className = "img-caption";
            const sync = (title: unknown) => {
              cap.textContent = typeof title === "string" ? title : "";
            };
            sync(props.node?.attrs?.title);
            const host = view.dom.querySelector?.("[data-resize-wrapper]") ?? view.dom;
            host.appendChild(cap);
            const prevUpdate = view.update?.bind(view);
            view.update = (nextNode: any, decorations: any, innerDecorations: any) => {
              const res = prevUpdate ? prevUpdate(nextNode, decorations, innerDecorations) : true;
              if (res !== false) sync(nextNode?.attrs?.title);
              return res;
            };
            return view;
          };
        },
      });
    }
    const View = VIEWS[ext.name];
    if (!View) return ext;
    const base = ext.name === "codeBlock" ? ext.configure({ lowlight }) : ext;
    return (base as any).extend({
      addNodeView() {
        if (ext.name === "boardBlock") {
          // 主题文字编辑、拖动和粘贴由画布处理；文档块手柄仍由外层编辑器处理。
          return ReactNodeViewRenderer(View, {
            stopEvent: ({ event }) => {
              if (!(event.target instanceof Element)) return false;
              // 保留 Tiptap 的原生拖动保护。否则用画笔时浏览器会拖走整个文档块。
              if (event.type === "dragstart" && event.target.matches(".node-boardBlock")) {
                event.preventDefault();
                return true;
              }
              return !!event.target.closest("[data-board-block-ui]");
            },
          });
        }
        if (ext.name === "sheetBlock") {
          // 表格自己管键盘、鼠标、剪贴板：选格、拖选、输入、复制粘贴都不让外层编辑器处理，
          // 也不让拖选单元格变成拖动整块。
          return ReactNodeViewRenderer(View, {
            stopEvent: ({ event }) => {
              const t = event.target;
              if (!(t instanceof Element)) return false;
              const inside = !!t.closest("[data-sheet-ui]");
              if (event.type === "dragstart" && inside) {
                event.preventDefault();
                return true;
              }
              return inside;
            },
            ignoreMutation: () => true,
          });
        }
        if (ext.name === "syncedBlock") {
          // 内嵌了一个子编辑器：里面的事件和 DOM 变化都不归外层编辑器管。
          return ReactNodeViewRenderer(View, {
            stopEvent: ({ event }) => {
              const t = event.target;
              if (!(t instanceof Element)) return false;
              if (event.type === "dragstart") return false;
              return !!t.closest(".synced-content, .synced-picker, input, textarea, button, a");
            },
            ignoreMutation: () => true,
          });
        }
        if (["embedBlock", "buttonBlock", "countdownBlock", "pollBlock", "eventBlock", "okrBlock", "formBlock", "linkCard", "tocBlock", "timelineBlock", "glossaryBlock", "translateBlock", "subpagesBlock"].includes(ext.name)) {
          // 小组件里的输入框、按钮自己处理事件，不让编辑器抢走焦点或选中整块。
          return ReactNodeViewRenderer(View, {
            stopEvent: ({ event }) => {
              const t = event.target;
              if (!(t instanceof Element)) return false;
              if (event.type === "dragstart") return false;
              return !!t.closest("input, textarea, select, button, a, label, .embed-resize");
            },
          });
        }
        return ReactNodeViewRenderer(View);
      },
    });
  });
}

registerNestedExtensions(() => withViews(sharedExtensions() as AnyExtension[]));

export function editorExtensions(opts: {
  docId: string;
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  user: { id: string; kind?: string; name: string; color: string };
  getDocs: () => { id: string; title: string; icon?: string }[];
  getPeople: () => { id: string; label: string }[];
  helpers: InsertHelpers;
}): AnyExtension[] {
  return [
    ...withViews(sharedExtensions() as AnyExtension[]),
    Collaboration.configure({ document: opts.ydoc }),
    CollaborationCaret.configure({
      provider: opts.provider,
      user: opts.user,
      render: (user) => CollaborationCaret.options.render({ ...user, name: peerName(user) }),
    }),
    // 占位文字只看节点本身：回调在 Yjs 更新途中也会被调用，那时 editor.state 可能还是旧文档，
    // 不能拿 pos 去 resolve（会抛 Position out of range 并打断协同同步）。
    // 列表项、表格里的空段落靠 CSS 换成别的提示或隐藏。
    Placeholder.configure({
      includeChildren: true,
      placeholder: ({ node }) => {
        if (node.type.name === "heading") return ui(headingKey((node.attrs.level ?? 1)));
        if (node.type.name === "paragraph") return ui("输入“/”快速插入内容");
        return "";
      },
    }),
    suggestionExt("slashMenu", createSlashSuggestion(opts.helpers)),
    suggestionExt(
      "atMenu",
      createMentionSuggestion({ char: "@", getDocs: opts.getDocs, getPeople: opts.getPeople }),
    ),
    suggestionExt(
      "docLinkMenu",
      createMentionSuggestion({ char: "[[", getDocs: opts.getDocs, getPeople: opts.getPeople, docsOnly: true }),
    ),
    ClipboardPaste,
    LinkPaste.configure({ docTitle: (id: string) => opts.getDocs().find((d) => d.id === id)?.title ?? null }),
    FindReplace,
    FeishuKeys,
    MarkdownPaste,
    HeadingNumbers,
    GlossaryTerms,
    TaskMeta.configure({ getPeople: opts.getPeople }),
    PrivateComments.configure({ docId: opts.docId }),
    SuggestMode.configure({ user: { id: opts.user.id, name: opts.user.name } }),
    createHeadingFold(opts.docId),
    AutoCapitalize,
  ];
}
