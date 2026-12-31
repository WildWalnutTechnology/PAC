import { headingKey, ui, peerName } from "./i18n.js";
import { copyDocumentLink } from "./documentLinks.js";
// 编辑器：Yjs 文档 + Hocuspocus provider + Tiptap。每个 docId 一个实例（key 重建）。
// 飞书式交互：块手柄（类型图标 / 空行 +）→ 块菜单；选中文字 → 白色浮动工具栏；
// 链接悬停卡片；表格、图片工具条；评论锚点。

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEditor, useEditorState, EditorContent, type Editor } from "@tiptap/react";
import { BubbleMenuView, type BubbleMenuPluginProps } from "@tiptap/extension-bubble-menu";
import { DictPanel, ReadingDict } from "./Dictionary.js";
import { keepOffline, restoreOffline } from "./offline.js";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import type { PendingComment } from "./SidePanel.js";
import { documentRevision } from "./agentSelection.js";

import { api, subscribeDocs, url, type Visitor, type DocMeta, type CommentThread } from "./api.js";
import { copyImage, copySlice, mayCopy, pasteFiles } from "./clipboard.js";
import { imageExtension, copyText, downloadAssetUrl, downloadUrl, openExternalUrl } from "./io.js";
import { audioTarget } from "../shared/audio.js";
import { editorExtensions } from "./extensions.js";
import { MindAwareness } from "./mindmap/presence.js";
import { MindReferences } from "./mindmap/references.js";
import { BoardReading } from "./BoardBlockView.js";
import { I, HeadingIcon } from "./icons.js";
import { Popover, MenuList, type MenuEntry, toast, colorFor, MOD } from "./ui.js";
import { WhoAvatar, whoName } from "./agents.js";
import { FONT_COLORS, BG_COLORS_LIGHT, BG_COLORS_DARK } from "./data.js";
import { insertAtCursor, insertItems, InsertMenu, PhoneInsertMenu, type InsertHelpers } from "./menus.js";
import { copySyncClip, saveSnippetDialog } from "./widgets2.js";
import { isPrivate, refreshPrivate } from "./personal.js";
import { focusBoardElement } from "./boardComments.js";
import { revealBlock, revealElement, revealPosition, showAnchor } from "./plugins.js";
import { sectionRange } from "../shared/blocks.js";

export const DOC_COMMENT = "__doc__";

// These menus only need a view. Registering a separate ProseMirror plugin for each
// one would tear down and rebuild every plugin view on each mount and unmount.
function BubbleMenu({ editor, pluginKey, className, children, ...options }:
  Omit<BubbleMenuPluginProps, "element"> & { className: string; children: React.ReactNode }
) {
  const [element] = useState(() => document.createElement("div"));
  const menu = useRef<BubbleMenuView | null>(null);
  const config = useRef(options);
  React.useLayoutEffect(() => {
    element.className = className;
    config.current = options;
    menu.current?.updateOptions(options);
  });

  useEffect(() => {
    if (editor.isDestroyed) return;
    element.style.position = "absolute";
    element.style.visibility = "hidden";
    const view = new BubbleMenuView({ ...config.current, editor, pluginKey, element, view: editor.view });
    menu.current = view;
    let previous = editor.state;
    const update = () => {
      const old = previous;
      previous = editor.state;
      view.update(editor.view, old);
    };
    editor.on("transaction", update);
    return () => {
      editor.off("transaction", update);
      view.destroy();
      menu.current = null;
    };
  }, [editor, pluginKey, element]);

  return createPortal(children, element);
}

type CommentBody = import("./api.js").CommentBody;

export interface CommentApi {
  docId: string;
  drafts?: import("./commentDrafts.js").CommentDrafts;
  people: () => { id: string; label: string }[];
  add: (body: CommentBody, range: PendingComment, priv: boolean) => Promise<CommentThread>;
  addDocComment: (body: CommentBody) => Promise<CommentThread>;
  reply: (threadId: string, body: CommentBody) => Promise<unknown>;
  resolve: (threadId: string, resolved: boolean) => Promise<unknown>;
  react: (threadId: string, messageId: string, emoji: string, active: boolean) => Promise<unknown>;
  removeMessage: (threadId: string, msgId: string) => Promise<unknown>;
  focusAnchor: (threadId: string) => void;
  canComment?: boolean;
  canManage?: boolean;
  copyLink?: (threadId: string) => void;
  ask?: (threadId: string) => void;
}

export interface Peer {
  id: string;
  name: string;
  color: string;
}

export function DocEditor(props: {
  docId: string;
  touchTools: HTMLElement | null;
  reading: boolean;
  provider: HocuspocusProvider;
  visitor: Visitor;
  docs: DocMeta[];
  onStatus: (s: "saved" | "saving" | "offline") => void;
  onPeers: (p: Peer[]) => void;
  onEditor: (e: Editor | null) => void;
  onOpenDoc: (id: string, anchor?: string | null) => void;
  onActiveThread: (id: string | null) => void;
  commentApiRef: React.MutableRefObject<CommentApi | null>;
  onRequestComment: (range: { from: number; to: number; quote: string }) => void;
  canComment: boolean;
}) {
  const { docId, provider } = props;
  const ydoc = provider.document;

  // 保存状态：unsyncedChanges>0 → 保存中；synced → 已保存；断开 → 离线
  useEffect(() => {
    let connected = provider.isSynced;
    const set = () => {
      if (!connected || !navigator.onLine) return props.onStatus("offline");
      props.onStatus(provider.unsyncedChanges > 0 ? "saving" : "saved");
    };
    const onStatus = ({ status }: { status: string }) => {
      connected = status === "connected";
      set();
    };
    provider.on("status", onStatus);
    provider.on("unsyncedChanges", set);
    provider.on("synced", set);
    window.addEventListener("online", set);
    window.addEventListener("offline", set);
    set();
    if (restoreOffline(docId, ydoc)) toast(ui("已恢复离线时的改动，联网后会自动同步"));
    const stopOffline = keepOffline(docId, ydoc, provider);
    return () => {
      stopOffline();
      window.removeEventListener("online", set);
      window.removeEventListener("offline", set);
      provider.off("status", onStatus);
      provider.off("unsyncedChanges", set);
      provider.off("synced", set);
    };
  }, [provider]);

  const docsRef = useRef(props.docs);
  docsRef.current = props.docs;
  const peersRef = useRef<Peer[]>([]);
  const cbRef = useRef(props);
  cbRef.current = props;

  const helpers = useMemo(
    () => ({
      uploadImage: async (file: File) => (await api.uploadAsset(file)).url,
      uploadFile: (file: File) => api.uploadFile(file),
    }),
    [],
  );

  const insertFiles = (editor: Editor, files: File[], pos?: number) => {
    for (const file of files) {
      const p = file.type.startsWith("image/")
        ? api.uploadAsset(file).then(({ url }) => ({ type: "image", attrs: { src: url, alt: file.name } }))
        : api.uploadFile(file).then((up) => ({ type: "fileBlock", attrs: { src: up.url, name: file.name, size: up.size } }));
      p.then(
        (node) => {
          const chain = editor.chain().focus();
          if (pos !== undefined) chain.insertContentAt(pos, node).run();
          else chain.insertContent(node).run();
        },
        (e) => toast(e instanceof Error ? e.message : ui("上传失败"), "error"),
      );
    }
  };

  const getDocs = useCallback(() => docsRef.current.filter((d) => d.id !== docId).map((d) => ({ id: d.id, title: d.title, icon: d.icon })), [docId]);
  const getPeople = useCallback(() => {
    const me = cbRef.current.visitor;
    const out = new Map<string, { id: string; label: string }>([[me.id, { id: me.id, label: me.label || whoName(me) }]]);
    for (const p of peersRef.current) out.set(p.id, { id: p.id, label: p.name });
    for (const d of docsRef.current) {
      if (d.createdBy?.kind === "user") out.set(d.createdBy.id, { id: d.createdBy.id, label: d.createdBy.label || whoName(d.createdBy) });
      if (d.updatedBy?.kind === "user") out.set(d.updatedBy.id, { id: d.updatedBy.id, label: d.updatedBy.label || whoName(d.updatedBy) });
      if (d.id === docId) for (const member of d.members ?? []) {
        if (member.kind === "user") out.set(member.id, { id: member.id, label: member.label || member.id });
      }
    }
    return [...out.values()];
  }, [docId]);
  const references = useMemo(() => ({
    lookup: (query: string, docsOnly: boolean) => {
      const q = query.toLocaleLowerCase();
      const people = docsOnly ? [] : getPeople().map((p) => ({ ...p, kind: "person" as const }));
      const docs = getDocs().map((d) => ({ id: d.id, label: (d.title || ui("未命名文档")).slice(0, 160), kind: "doc" as const }));
      return [...people, ...docs].filter((r) => r.label.toLocaleLowerCase().includes(q));
    },
    open: (id: string) => cbRef.current.onOpenDoc(id),
  }), [getDocs, getPeople]);

  const extensions = useMemo(() => editorExtensions({
    docId,
    ydoc,
    provider,
    user: { id: props.visitor.id, kind: props.visitor.kind, name: props.visitor.kind === "thread" ? whoName(props.visitor) : props.visitor.label, color: colorFor(props.visitor.id) },
    getDocs, getPeople,
    helpers,
  }), [docId, ydoc, provider, props.visitor, helpers, getDocs, getPeople]);

  const editor = useEditor(
    {
      editable: !props.reading,
      extensions,
      editorProps: {
        attributes: { "data-editor": docId, "aria-label": ui("文档正文"), "aria-multiline": "true", spellcheck: "false" },
        handleDOMEvents: {
          // ProseMirror prevents native dragging even on a non-editable surface.
          // Leave reading-mode text selection to the browser, keeping link handlers.
          mousedown: (view, event) => !view.editable && event.button === 0 &&
            !(event.target as Element).closest("a, button, input, .fold-toggle, [data-comment]"),
        },
        handlePaste: (view, event) => {
          const files = pasteFiles(event.clipboardData);
          if (files.length && editorRef.current) {
            insertFiles(editorRef.current, files);
            return true;
          }
          return false;
        },
        handleDrop: (view, event) => {
          const files = [...(event.dataTransfer?.files ?? [])];
          if (files.length && editorRef.current) {
            event.preventDefault();
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
            insertFiles(editorRef.current, files, at?.pos);
            return true;
          }
          return false;
        },
        handleClick: (view, pos, event) => {
          const target = event.target as HTMLElement;
          const mention = target.closest?.("a.doc-mention, a[data-doc-mention]");
          if (mention) {
            event.preventDefault();
            const id = mention.getAttribute("data-doc-mention");
            if (id) cbRef.current.onOpenDoc(id);
            return true;
          }
          const a = target.closest?.("a");
          if (a && (event.metaKey || event.ctrlKey)) {
            openExternalUrl(a.getAttribute("href") ?? "", cbRef.current.onOpenDoc);
            return true;
          }
          const c = target.closest?.("span[data-comment]") as HTMLElement | null;
          cbRef.current.onActiveThread(c && !c.hasAttribute("data-resolved") ? c.getAttribute("data-comment") : null);
          return false;
        },
      },
    },
    [docId],
  );
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  useEffect(() => {
    props.onEditor(editor);
    return () => props.onEditor(null);
  }, [editor]);

  // 只切换本地编辑状态，保留同一个 Yjs 会话，阅读时也能收到远端修改。
  React.useLayoutEffect(() => {
    if (!editor) return;
    const editable = !props.reading;
    if (editor.isEditable !== editable) editor.setEditable(editable, false);
    const syncControls = () => {
      // 画板只禁用画布本身：评论标记和「评论」按钮在阅读模式下也要能点。
      editor.view.dom.querySelectorAll<HTMLElement>(".board-block:not([data-mind-editor]) .drawnix, .callout-emoji-btn, .code-lang, .callout-tools, input[type=checkbox]")
        .forEach((control) => {
          if (control.inert) return;
          control.inert = true;
          control.dataset.readingControl = "";
        });
    };
    if (!props.reading) return;
    syncControls();
    const observer = new MutationObserver(syncControls);
    observer.observe(editor.view.dom, { subtree: true, childList: true });
    return () => {
      observer.disconnect();
      if (!editor.isDestroyed) {
        editor.view.dom.querySelectorAll<HTMLElement>("[data-reading-control]").forEach((control) => {
          control.inert = false;
          delete control.dataset.readingControl;
        });
      }
    };
  }, [editor, props.reading]);

  // 协作者
  useEffect(() => {
    const update = () => {
      const states = provider.awareness?.getStates() ?? new Map();
      const out: Peer[] = [];
      const seen = new Set<string>();
      states.forEach((s: any, clientId: number) => {
        if (clientId === provider.awareness?.clientID || !s.user) return;
        const key = `${s.user.name}-${s.user.color}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ id: String(s.user.id ?? s.user.name), name: peerName(s.user), color: s.user.color });
      });
      peersRef.current = out;
      props.onPeers(out);
    };
    provider.awareness?.on("change", update);
    update();
    return () => provider.awareness?.off("change", update);
  }, [provider]);

  // agent-edit SSE：顶部 "某线程 正在编辑" + 被改的块闪一下
  const [agentChip, setAgentChip] = useState<Visitor | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const unsubscribe = subscribeDocs("agent-edit", (e) => {
      const data = JSON.parse(e.data);
      if (data.docId !== docId) return;
      setAgentChip(data.visitor ?? { kind: "thread", id: "unknown", label: "Agent" });
      clearTimeout(timer);
      timer = setTimeout(() => setAgentChip(null), 3000);
      const root = document.querySelector(`[data-editor="${docId}"]`);
      for (const bid of data.blockIds ?? []) {
        const el = root?.querySelector(`[data-block-id="${bid}"]`);
        if (el) {
          el.classList.add("agent-flash");
          setTimeout(() => el.classList.remove("agent-flash"), 2200);
        }
      }
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [docId]);

  // 公开评论统一在服务端的最新讨论上增量写入。当前页面只观察协同结果。
  useEffect(() => {
    if (!editor) return;
    const comments = ydoc.getMap<CommentThread>("comments");
    const people = () => {
      const doc = docsRef.current.find((d) => d.id === docId);
      const out = new Map<string, { id: string; label: string }>();
      for (const p of peersRef.current) out.set(p.id, { id: p.id, label: p.name });
      for (const t of comments.values()) for (const { author } of t.messages) {
        if (author?.kind === "user") out.set(author.id, { id: author.id, label: author.label || whoName(author) });
      }
      for (const member of doc?.members ?? []) {
        if (member.kind === "user") out.set(member.id, { id: member.id, label: member.label || member.id });
      }
      for (const u of [doc?.owner, doc?.createdBy, doc?.updatedBy, cbRef.current.visitor]) {
        if (u?.kind === "user") out.set(u.id, { id: u.id, label: u.label || whoName(u) });
      }
      return [...out.values()];
    };
    const privUpdate = async (threadId: string, op: Parameters<typeof api.updatePrivateComment>[2]) => {
      await api.updatePrivateComment(docId, threadId, op);
      await refreshPrivate(docId);
    };
    const apiImpl: CommentApi = {
      people, docId,
      add: async (body, pending, priv) => {
        const { from, to, elementId, suggestionId } = pending;
        const { doc } = editor.state;
        if (pending.doc && pending.doc !== doc) throw new Error(ui("正文已更新，请重新选择评论位置"));
        if (elementId && pending.blockId) {
          return api.addComment(docId, { blockId: pending.blockId, elementId, ...body, quote: pending.quote });
        }
        const $from = doc.resolve(from);
        const blockId = pending.blockId ?? ($from.depth ? $from.node(1) : $from.nodeAfter)?.attrs["block-id"];
        if (!blockId) throw new Error(ui("请重新选择评论位置"));
        if (priv) {
          const quote = doc.textBetween(from, to, "").slice(0, 200);
          const start = $from.depth ? $from.start(1) : from;
          const t = await api.addPrivateComment(docId, { blockId, text: body.text, quote, quoteOffset: doc.textBetween(start, from, "").length });
          await refreshPrivate(docId);
          return t;
        }
        const revision = await documentRevision(provider);
        if (!revision || !provider.isSynced || provider.unsyncedChanges || editor.isDestroyed || editor.state.doc !== doc) {
          throw new Error(ui("请等正文同步后再确认评论位置"));
        }
        return api.addComment(docId, { blockId, ...body, expectedRevision: revision,
          ...(suggestionId ? { suggestionId } : { range: { from, to } }) });
      },
      addDocComment: (body) => api.addComment(docId, { blockId: DOC_COMMENT, ...body }),
      reply: (id, body) => isPrivate(id) ? privUpdate(id, { reply: body.text }) : api.replyComment(docId, id, body),
      resolve: (id, resolved) => isPrivate(id) ? privUpdate(id, { resolved }) : api.resolveComment(docId, id, resolved),
      react: (id, msgId, emoji, active) => api.reactComment(docId, id, msgId, emoji, active),
      removeMessage: (id, msgId) => isPrivate(id) ? privUpdate(id, { removeMessage: msgId }) : api.removeComment(docId, id, msgId),
      focusAnchor: (threadId) => {
        if (editor.isDestroyed) return;
        const thread = comments.get(threadId);
        if (thread?.elementId) {
          revealBlock(editor.view, thread.blockId);
          return focusBoardElement(thread.blockId, thread.elementId);
        }
        const selector = thread?.suggestionId ? `[data-suggest="${CSS.escape(thread.suggestionId)}"]`
          : `[data-comment="${CSS.escape(threadId)}"]`;
        const el = revealElement(editor.view, selector)
          ?? (thread && (thread.blockOnly || thread.suggestionId) ? revealBlock(editor.view, thread.blockId) : null);
        if (el) showAnchor(el);
      },
    };
    props.commentApiRef.current = apiImpl;
    return () => { props.commentApiRef.current = null; };
  }, [editor, ydoc, docId, provider]);

  // 块手柄
  const [hover, setHover] = useState<{ node: PMNode; pos: number } | null>(null);
  const [blockMenu, setBlockMenu] = useState<HTMLElement | null>(null);
  const [plusMenu, setPlusMenu] = useState<{ el: HTMLElement; pos: number; create: boolean } | null>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const colDragRef = useRef(false);

  const hitColGap = (target: EventTarget | null, x: number, y: number) => {
    const colsWrap = (target as HTMLElement | null)?.closest?.("div[data-columns]") as HTMLElement | null;
    if (!colsWrap) return null;
    const children = Array.from(colsWrap.children).filter((el): el is HTMLElement => el.matches("div[data-column]"));
    for (let i = 0; i < children.length - 1; i++) {
      const r1 = children[i].getBoundingClientRect();
      const r2 = children[i + 1].getBoundingClientRect();
      if (y >= Math.min(r1.top, r2.top) && y <= Math.max(r1.bottom, r2.bottom) && x >= r1.right - 6 && x <= r2.left + 6) {
        return { colsWrap, idx: i, r1, r2 };
      }
    }
    return null;
  };

  return (
    <div
      className="editor-wrap"
      onDoubleClick={(e) => {
        const img = (e.target as HTMLElement).closest?.(".ProseMirror img") as HTMLImageElement | null;
        const src = img?.getAttribute("src");
        if (src) setLightbox(src);
      }}
      onPointerMove={(e) => {
        if (props.reading || colDragRef.current) return;
        e.currentTarget.style.cursor = hitColGap(e.target, e.clientX, e.clientY) ? "col-resize" : "";
      }}
      onPointerDown={(e) => {
        if (props.reading || !editor || e.button !== 0 || colDragRef.current) return;
        const hit = hitColGap(e.target, e.clientX, e.clientY);
        if (!hit) return;
        const posInWrap = editor.view.posAtDOM(hit.colsWrap, 0);
        const $p = editor.state.doc.resolve(posInWrap);
        let colsPos = -1;
        let colsNode: PMNode | null = null;
        for (let d = $p.depth; d >= 0; d--) {
          const n = d === 0 ? editor.state.doc : $p.node(d);
          if (n.type.name === "columns") {
            colsPos = d === 0 ? 0 : $p.before(d);
            colsNode = n;
            break;
          }
        }
        if (!colsNode || colsPos < 0 || hit.idx + 1 >= colsNode.childCount) return;
        let off = colsPos + 1;
        let posA = -1;
        let posB = -1;
        let nodeA: PMNode | null = null;
        let nodeB: PMNode | null = null;
        for (let k = 0; k < colsNode.childCount; k++) {
          const child = colsNode.child(k);
          if (k === hit.idx) { posA = off; nodeA = child; }
          if (k === hit.idx + 1) { posB = off; nodeB = child; }
          off += child.nodeSize;
        }
        if (!nodeA || !nodeB) return;
        const wA = Number(nodeA.attrs.width) || 1;
        const wB = Number(nodeB.attrs.width) || 1;
        const sumW = wA + wB;
        const totalPx = Math.max(80, hit.r2.right - hit.r1.left);
        e.preventDefault();
        document.body.classList.add("resizing");
        const startX = e.clientX;
        const move = (ev: MouseEvent) => {
          const delta = ((ev.clientX - startX) / totalPx) * sumW;
          const nextA = Math.round(Math.max(0.2, Math.min(sumW - 0.2, wA + delta)) * 100) / 100;
          const nextB = Math.round(Math.max(0.2, sumW - nextA) * 100) / 100;
          const nA = editor.state.doc.nodeAt(posA);
          const nB = editor.state.doc.nodeAt(posB);
          if (!nA || !nB || nA.type.name !== "column" || nB.type.name !== "column") return;
          editor.view.dispatch(
            editor.state.tr
              .setNodeMarkup(posA, undefined, { ...nA.attrs, width: nextA })
              .setNodeMarkup(posB, undefined, { ...nB.attrs, width: nextB }),
          );
        };
        const up = () => {
          colDragRef.current = false;
          document.body.classList.remove("resizing");
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        colDragRef.current = true;
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }}
    >
      {agentChip && (
        <div className="agent-chip">
          <WhoAvatar who={agentChip} size={18} />
          {whoName(agentChip, "Agent")} {ui("正在编辑")}
        </div>
      )}
      <BoardReading.Provider value={props.reading}>
        <MindReferences.Provider value={references}>
          <MindAwareness.Provider value={provider.awareness}>
            <EditorContent editor={editor} className="editor" />
          </MindAwareness.Provider>
        </MindReferences.Provider>
      </BoardReading.Provider>
      {!props.reading && editor && (
        <DragHandle
          editor={editor}
          onNodeChange={({ node, pos }) => {
            if (!blockMenu) setHover(node ? { node, pos } : null);
          }}
        >
          <div className={`block-handle-cluster${hover?.node.type.name === "heading" ? " heading-tools" : ""}`}>
            <button
              className="block-handle block-add"
              onClick={(e) => {
                if (!hover) return;
                const empty = isEmptyPara(hover.node);
                setPlusMenu({
                  el: e.currentTarget,
                  pos: empty ? hover.pos + 1 : hover.pos + hover.node.nodeSize,
                  create: !empty,
                });
              }}
              title={ui("点击插入内容")}
            >
              <I.plus size={14} />
            </button>
            <button
              ref={handleRef}
              className="block-handle block-menu-btn"
              onClick={(e) => hover && setBlockMenu(e.currentTarget)}
              title={ui("点击打开菜单，拖拽移动")}
            >
              <BlockTypeIcon node={hover?.node ?? null} />
              <I.drag size={12} className="block-handle-grip" />
            </button>
          </div>
        </DragHandle>
      )}
      {!props.reading && editor && plusMenu && (
        <Popover anchor={plusMenu.el} onClose={() => setPlusMenu(null)} placement="bottom-start" className="insert-menu-popover">
          <InsertMenu
            items={insertItems(helpers)}
            onClose={() => setPlusMenu(null)}
            onPick={(item) => {
              let at = plusMenu.pos;
              if (plusMenu.create) {
                editor.chain().focus().insertContentAt(at, { type: "paragraph" }).run();
                at += 1;
              }
              editor.chain().focus().setTextSelection(at).run();
              item.command(editor, { from: at, to: at });
              setPlusMenu(null);
            }}
          />
        </Popover>
      )}
      {!props.reading && editor && blockMenu && hover && (
        <Popover anchor={blockMenu} onClose={() => setBlockMenu(null)} placement="bottom-start">
          <BlockMenu
            editor={editor}
            node={hover.node}
            pos={hover.pos}
            docId={docId}
            helpers={helpers}
            onClose={() => setBlockMenu(null)}
            onComment={(range) => props.onRequestComment(range)}
          />
        </Popover>
      )}
      {editor && <TextToolbar editor={editor} reading={props.reading} docId={docId} helpers={helpers}
        touchTools={props.touchTools} onComment={props.onRequestComment} />}
      {editor && <ReadingDict editor={editor}
        onComment={props.canComment ? props.onRequestComment : undefined} />}
      {!props.reading && editor && <LinkCard editor={editor} docId={docId} />}
      {!props.reading && editor && <TableToolbar editor={editor} />}
      {!props.reading && editor && <ImageToolbar editor={editor} onPreview={setLightbox} uploadImage={helpers.uploadImage} />}
      {!props.reading && editor && <ColumnsToolbar editor={editor} />}
      {lightbox && <ImageLightbox src={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}

function isEmptyPara(node: PMNode) {
  return node.type.name === "paragraph" && node.content.size === 0;
}

function BlockTypeIcon({ node }: { node: PMNode | null }) {
  if (!node) return <I.text size={14} />;
  switch (node.type.name) {
    case "heading":
      return <HeadingIcon level={node.attrs.level} size={14} />;
    case "bulletList":
      return <I.bullet size={14} />;
    case "orderedList":
      return <I.ordered size={14} />;
    case "taskList":
      return <I.task size={14} />;
    case "codeBlock":
      return <I.code size={14} />;
    case "blockquote":
      return <I.quote size={14} />;
    case "callout":
      return <I.callout size={14} />;
    case "table":
      return <I.table size={14} />;
    case "image":
      return <I.image size={14} />;
    case "horizontalRule":
      return <I.divider size={14} />;
    case "mathBlock":
      return <I.formula size={14} />;
    case "fileBlock":
      return <I.attach size={14} />;
    case "boardBlock":
      return node.attrs.mode === "mindmap" ? <I.mindmap size={14} /> : <I.board size={14} />;
    case "columns":
      return <I.columns size={14} />;
    case "embedBlock":
      return node.attrs.kind === "html" ? <I.code size={14} /> : <I.globe size={14} />;
    case "buttonBlock":
      return <I.button size={14} />;
    case "countdownBlock":
      return <I.timer size={14} />;
    case "pollBlock":
      return <I.poll size={14} />;
    case "syncedBlock":
      return <I.sync size={14} />;
    case "eventBlock":
      return <I.event size={14} />;
    case "okrBlock":
      return <I.target size={14} />;
    case "formBlock":
      return <I.form size={14} />;
    case "sheetBlock":
      return <I.table size={14} />;
    default:
      return <I.text size={14} />;
  }
}

// ---------- 块菜单 ----------

const TURN_INTO: { key: string; title: string; icon: React.ReactNode; run: (e: Editor) => void; active: (n: PMNode) => boolean }[] = [
  { key: "p", title: ui("正文"), icon: <I.text />, run: (e) => e.chain().setParagraph().run(), active: (n) => n.type.name === "paragraph" },
  ...([1, 2, 3, 4, 5, 6] as const).map((l) => ({
    key: `h${l}`,
    title: ui(headingKey(l)),
    icon: <HeadingIcon level={l} />,
    run: (e: Editor) => e.chain().setHeading({ level: l }).run(),
    active: (n: PMNode) => n.type.name === "heading" && n.attrs.level === l,
  })),
  { key: "ol", title: ui("有序列表"), icon: <I.ordered />, run: (e) => e.chain().toggleOrderedList().run(), active: (n) => n.type.name === "orderedList" },
  { key: "ul", title: ui("无序列表"), icon: <I.bullet />, run: (e) => e.chain().toggleBulletList().run(), active: (n) => n.type.name === "bulletList" },
  { key: "task", title: ui("任务"), icon: <I.task />, run: (e) => e.chain().toggleTaskList().run(), active: (n) => n.type.name === "taskList" },
  { key: "code", title: ui("代码块"), icon: <I.code />, run: (e) => e.chain().toggleCodeBlock().run(), active: (n) => n.type.name === "codeBlock" },
  { key: "quote", title: ui("引用"), icon: <I.quote />, run: (e) => e.chain().toggleBlockquote().run(), active: (n) => n.type.name === "blockquote" },
  {
    key: "callout",
    title: ui("高亮块"),
    icon: <I.callout />,
    run: (e) => (e.chain() as any).setCallout({ emoji: "💡", color: "yellow" }).run(),
    active: (n) => n.type.name === "callout",
  },
];

const docTitle = () => (document.querySelector(".doc-title") as HTMLTextAreaElement | null)?.value || ui("未命名文档");

const TEXT_TYPES = new Set(["paragraph", "heading", "bulletList", "orderedList", "taskList", "codeBlock", "blockquote", "callout"]);

function BlockMenu({
  editor,
  node,
  pos,
  docId,
  helpers,
  onClose,
  onComment,
}: {
  editor: Editor;
  node: PMNode;
  pos: number;
  docId: string;
  helpers: { uploadImage: (f: File) => Promise<string>; uploadFile: (f: File) => Promise<{ url: string; name: string; size: number }> };
  onClose: () => void;
  onComment: (r: { from: number; to: number; quote: string }) => void;
}) {
  const isText = TEXT_TYPES.has(node.type.name);
  const inner = { from: pos + 1, to: pos + node.nodeSize - 1 };
  const selectInside = () => editor.chain().focus().setTextSelection(inner);
  // 选中了多个块时一起复制 / 剪切，否则只处理当前块。
  const targets = () => {
    const { selection, doc } = editor.state;
    const own = { from: pos, to: pos + node.nodeSize };
    if (selection.empty || selection.from >= own.to || selection.to <= own.from) return own;
    const blocks = selectedBlocks(editor);
    const last = blocks[blocks.length - 1];
    return blocks.length > 1 && doc.nodeAt(pos) === node ? { from: blocks[0].pos, to: last.pos + last.node.nodeSize } : own;
  };
  const turn = (fn: (e: Editor) => void) => {
    editor.chain().focus().setTextSelection(pos + 1).run();
    // 列表/引用/高亮块先解包成段落，再转成目标类型
    const name = node.type.name;
    if (name === "bulletList") editor.chain().toggleBulletList().run();
    else if (name === "orderedList") editor.chain().toggleOrderedList().run();
    else if (name === "taskList") editor.chain().toggleTaskList().run();
    else if (name === "blockquote") editor.chain().toggleBlockquote().run();
    else if (name === "callout") editor.chain().lift("callout").run();
    fn(editor);
    onClose();
  };
  const align = (a: string) => {
    if (node.type.name === "image") {
      editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, align: a }));
    } else {
      selectInside().run();
      (editor.commands as any).setTextAlign(a);
    }
  };
  const colorRow = (list: { name: string; value: string }[], kind: "text" | "bg") => (
    <div className="palette-row">
      {list.map((c) => (
        <button
          key={c.value}
          title={c.name}
          className={`palette-swatch ${kind}`}
          style={kind === "text" ? { color: c.value } : { background: c.value }}
          onClick={() => {
            const ch = selectInside();
            if (kind === "text") ch.setColor(c.value).run();
            else ch.setHighlight({ color: c.value }).run();
            onClose();
          }}
        >
          {kind === "text" ? "A" : ""}
        </button>
      ))}
    </div>
  );
  const items: MenuEntry[] = [];
  if (isText) {
    items.push({
      label: "",
      render: () => (
        <div className="turn-grid">
          {TURN_INTO.slice(0, 4).concat(TURN_INTO.slice(7)).map((t) => (
            <button key={t.key} title={t.title} className={t.active(node) ? "on" : ""} onClick={() => turn(t.run)}>
              {t.icon}
            </button>
          ))}
        </div>
      ),
    });
    items.push("-");
  }
  // 飞书块菜单：「缩进和对齐」合在一个子菜单里
  if (isText || node.type.name === "image") {
    const indentable = node.type.name === "paragraph" || node.type.name === "heading";
    const cur = (node.type.name === "image" ? node.attrs.align : node.attrs.textAlign) || "left";
    items.push({
      label: indentable ? ui("缩进和对齐") : ui("对齐方式"),
      icon: <I.alignLeft />,
      // 飞书：先对齐（当前方式打勾），再缩进；没有缩进时「减少缩进」置灰
      submenu: [
        { label: ui("左对齐"), icon: <I.alignLeft />, hint: `${MOD}+⇧+L`, checked: cur === "left", onClick: () => align("left") },
        { label: ui("居中对齐"), icon: <I.alignCenter />, hint: `${MOD}+⇧+E`, checked: cur === "center", onClick: () => align("center") },
        { label: ui("右对齐"), icon: <I.alignRight />, hint: `${MOD}+⇧+R`, checked: cur === "right", onClick: () => align("right") },
        ...(indentable
          ? ([
              "-",
              { label: ui("增加缩进"), icon: <I.indent />, hint: "Tab", onClick: () => { selectInside().run(); (editor.commands as any).indentBlock(); } },
              { label: ui("减少缩进"), icon: <I.outdent />, hint: "⇧+Tab", disabled: !node.attrs.indent, onClick: () => { selectInside().run(); (editor.commands as any).outdentBlock(); } },
            ] as MenuEntry[])
          : []),
      ],
    });
  }
  if (isText && node.type.name !== "codeBlock") {
    items.push({
      label: ui("颜色"),
      icon: <I.textColor />,
      submenu: [
        {
          label: "",
          render: () => (
            <div className="palette">
              <div className="palette-title">{ui("字体颜色")}</div>
              {colorRow(FONT_COLORS, "text")}
              <div className="palette-title">{ui("背景颜色")}</div>
              {colorRow(BG_COLORS_LIGHT, "bg")}
              {colorRow(BG_COLORS_DARK, "bg")}
              <button
                className="palette-reset"
                onClick={() => {
                  selectInside().unsetColor().unsetHighlight().run();
                  onClose();
                }}
              >
                {ui("恢复默认")}
              </button>
            </div>
          ),
        },
      ],
    });
  }
  if (items.length && items[items.length - 1] !== "-") items.push("-");
  if (isText && node.textContent) {
    items.push({
      label: ui("评论"),
      icon: <I.comment />,
      hint: `${MOD}+Alt+M`,
      onClick: () => {
        // 评论锚在块里第一段到最后一段文字上
        let from = -1;
        let to = -1;
        node.descendants((n, p) => {
          if (n.isText) {
            if (from < 0) from = pos + 1 + p;
            to = pos + 1 + p + n.nodeSize;
          }
          return true;
        });
        if (from >= 0) onComment({ from, to, quote: node.textContent.slice(0, 200) });
      },
    });
  }
  // 飞书顺序：评论 剪切 复制 翻译 删除 | 转换为子文档 保存为模板 复制链接 | 在下方添加
  items.push(
    {
      label: ui("剪切"),
      icon: <I.cut />,
      hint: `${MOD}+X`,
      onClick: () => {
        if (!mayCopy(editor.view.dom)) return;
        const { doc } = editor.state;
        const { from, to } = targets();
        void copySlice(editor, doc.slice(from, to), true).then((ok) => {
          if (!ok) return toast(ui("剪切失败"), "error");
          if (editor.isDestroyed || !editor.state.doc.eq(doc)) return toast(ui("内容有更新，已复制，没有删除原内容"), "info");
          editor.view.dispatch(editor.state.tr.delete(from, to));
          editor.view.focus();
          toast(ui("已剪切"));
        });
      },
    },
    {
      label: ui("复制"),
      icon: <I.copy />,
      hint: `${MOD}+C`,
      onClick: () => {
        if (!mayCopy(editor.view.dom)) return;
        const { from, to } = targets();
        void copySlice(editor, editor.state.doc.slice(from, to)).then((ok) => toast(ok ? ui("已复制") : ui("复制失败"), ok ? "ok" : "error"));
      },
    },
    ...(node.type.name === "heading" && pos < editor.state.doc.content.size && editor.state.doc.resolve(pos).depth === 0 ? [{
      label: ui("复制整个章节"),
      icon: <I.copy />,
      onClick: () => {
        if (!mayCopy(editor.view.dom)) return;
        const { doc } = editor.state;
        const range = pos < doc.content.size && doc.nodeAt(pos) === node && sectionRange(doc, pos);
        if (!range) return toast(ui("章节已变化，请重新选择"));
        void copySlice(editor, doc.slice(range.from, range.to))
          .then((ok) => toast(ok ? ui("已复制整个章节") : ui("复制失败"), ok ? "ok" : "error"));
      },
    }] : []),
    {
      label: ui("创建副本"),
      icon: <I.copy />,
      onClick: () => {
        const json = node.toJSON();
        stripBlockIds(json);
        editor.chain().focus().insertContentAt(pos + node.nodeSize, json).run();
      },
    },
    ...(isText && node.textContent.trim()
      ? [{
          label: ui("翻译"),
          icon: <I.translate />,
          onClick: () => {
            const q = node.textContent.trim();
            editor.chain().focus().insertContentAt(pos + node.nodeSize, { type: "translateBlock", attrs: { source: q, target: /[一-鿿]/.test(q) ? "en" : "zh" } }).run();
          },
        } as MenuEntry]
      : []),
    {
      label: ui("删除"),
      icon: <I.trash />,
      danger: true,
      hint: "Del",
      onClick: () => {
        editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
        editor.view.focus();
      },
    },
    "-",
    {
      label: ui("转换为子文档"),
      icon: <I.doc />,
      onClick: () => convertToSubdoc(editor, docId, [{ pos, node }]),
    },
    {
      label: ui("保存为模板"),
      icon: <I.template />,
      onClick: () => {
        // 选中了多个块时一起保存，否则只存当前块。
        const sel = editor.state.selection;
        const blocks: any[] = [];
        if (!sel.empty && sel.from <= pos && sel.to >= pos + 1) {
          editor.state.doc.forEach((n, p) => {
            if (p + n.nodeSize > sel.from && p < sel.to) blocks.push(n.toJSON());
          });
        }
        if (!blocks.length) blocks.push(node.toJSON());
        onClose();
        saveSnippetDialog(blocks);
      },
    },
    {
      label: ui("复制链接"),
      icon: <I.link />,
      onClick: () => {
        void copyDocumentLink(docId, docTitle(), node.attrs["block-id"]);
      },
    },
    ...(node.type.name !== "syncedBlock" && node.attrs["block-id"]
      ? [{
          label: ui("创建同步块"),
          icon: <I.sync />,
          onClick: () => {
            copySyncClip(docId, node.attrs["block-id"], docTitle());
            onClose();
          },
        } as MenuEntry]
      : []),
    "-",
    {
      label: ui("在下方添加"),
      icon: <I.plus />,
      submenu: insertItems(helpers).map((it) => ({
        label: ui(it.title),
        icon: it.icon,
        onClick: () => {
          const at = pos + node.nodeSize;
          editor.chain().focus().insertContentAt(at, { type: "paragraph" }).setTextSelection(at + 1).run();
          it.command(editor, { from: at + 1, to: at + 1 });
        },
      })),
    },
  );
  return <MenuList items={items} onClose={onClose} />;
}

/** 飞书「转换为子文档」：把这些块搬到新建的子文档，原处换成指向它的链接。 */
function convertToSubdoc(editor: Editor, docId: string, blocks: { pos: number; node: PMNode }[]) {
  if (!blocks.length) return;
  const start = blocks[0].pos;
  const end = blocks[blocks.length - 1].pos + blocks[blocks.length - 1].node.nodeSize;
  const first = blocks[0].node;
  const title = first.textContent.trim().slice(0, 60) || ui("未命名文档");
  // 第一块是标题时作子文档标题，正文里不再重复
  const content = blocks.filter((_, i) => !(i === 0 && first.type.name === "heading" && blocks.length > 1)).map((b) => b.node.toJSON());
  api.createDoc({ title, parentId: docId, content }).then(
    (d) => {
      if (editor.isDestroyed) return;
      // 期间内容被改动过就不替换，只在原位置插入链接
      const size = editor.state.doc.content.size;
      const same = editor.state.doc.nodeAt(start) === first;
      const mention = { type: "paragraph", content: [{ type: "docMention", attrs: { id: d.id, title: d.title } }] };
      const chain = editor.chain().focus();
      (same ? chain.insertContentAt({ from: start, to: Math.min(end, size) }, mention) : chain.insertContentAt(Math.min(start, size), mention)).run();
      toast(ui("已转换为子文档"));
    },
    (err) => toast(err instanceof Error ? err.message : ui("转换失败"), "error"),
  );
}

function stripBlockIds(json: any) {
  if (json.attrs && "block-id" in json.attrs) json.attrs = { ...json.attrs, "block-id": null };
  if (json.marks) json.marks = json.marks.filter((m: any) => m.type !== "comment");
  (json.content ?? []).forEach(stripBlockIds);
}

// ---------- 选中文字的浮动工具栏 ----------

/** 选区覆盖到的顶层块（位置 + 节点）。 */
function selectedBlocks(editor: Editor) {
  const { from, to } = editor.state.selection;
  const out: { pos: number; node: PMNode }[] = [];
  editor.state.doc.forEach((n, p) => {
    if (p + n.nodeSize > from && p < to) out.push({ pos: p, node: n });
  });
  return out;
}

// Yjs 在编辑器 transaction 之后才更新重做栈，不能复用文字格式的选区快照。
function TouchHistory({ editor, compact }: { editor: Editor; compact?: boolean }) {
  const history = yUndoPluginKey.getState(editor.state)?.undoManager;
  const subscribe = React.useCallback((notify: () => void) => {
    history?.on("stack-item-added", notify);
    history?.on("stack-item-popped", notify);
    history?.on("stack-cleared", notify);
    return () => {
      history?.off("stack-item-added", notify);
      history?.off("stack-item-popped", notify);
      history?.off("stack-cleared", notify);
    };
  }, [history]);
  const canUndo = React.useSyncExternalStore(subscribe, () => history?.canUndo());
  const canRedo = React.useSyncExternalStore(subscribe, () => history?.canRedo());
  return <>
    <button className="tb-btn" title={ui("撤销")} disabled={!canUndo} onMouseDown={(e) => e.preventDefault()} onClick={() => editor.commands.undo()}><I.undo /></button>
    {!compact && <button className="tb-btn" title={ui("重做")} disabled={!canRedo} onMouseDown={(e) => e.preventDefault()} onClick={() => editor.commands.redo()}><I.redo /></button>}
  </>;
}

function FormatButton({ k, title, on, icon, run }: { k: string; title: string; on?: boolean; icon: React.ReactNode; run: (el: HTMLElement) => void }) {
  return (
    <button data-k={k} className={`tb-btn ${on ? "on" : ""}`} title={title} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={(e) => run(e.currentTarget)}>
      {icon}
    </button>
  );
}

function TextToolbar({ editor, reading, docId, onComment, helpers, touchTools }: {
  editor: Editor;
  reading: boolean;
  docId: string;
  onComment: (r: { from: number; to: number; quote: string }) => void;
  helpers: InsertHelpers;
  touchTools: HTMLElement | null;
}) {
  const [pop, setPop] = useState<{ kind: "turn" | "align" | "color" | "link" | "dict" | "more" | "insert" | "block"; el: HTMLElement | DOMRect; q?: string } | null>(null);
  const selText = () => {
    const { from, to } = editor.state.selection;
    return editor.state.doc.textBetween(from, to, " ").trim();
  };
  // 飞书文字工具栏「更多」：复制选区链接 / 翻译 / 站内搜索 / 网页搜索 / 转换为子文档 / 保存为模板 / 收录到词典
  const moreItems = (anchor: HTMLElement | DOMRect): MenuEntry[] => [
    {
      label: ui("复制选区链接"),
      icon: <I.link />,
      onClick: () => {
        const first = selectedBlocks(editor)[0];
        if (first) void copyDocumentLink(docId, docTitle(), first.node.attrs["block-id"]);
      },
    },
    {
      label: ui("翻译"),
      icon: <I.translate />,
      onClick: () => {
        const q = selText();
        const blocks = selectedBlocks(editor);
        if (!q || !blocks.length) return;
        const last = blocks[blocks.length - 1];
        const target = /[一-鿿]/.test(q) ? "en" : "zh";
        editor.chain().focus().insertContentAt(last.pos + last.node.nodeSize, { type: "translateBlock", attrs: { source: q, target } }).run();
      },
    },
    {
      label: ui("站内搜索"),
      icon: <I.search />,
      onClick: () => window.dispatchEvent(new CustomEvent("pac-docs-search", { detail: { q: selText() } })),
    },
    {
      label: ui("网页搜索"),
      icon: <I.globe />,
      onClick: () => openExternalUrl(`https://www.bing.com/search?q=${encodeURIComponent(selText())}`),
    },
    "-",
    {
      label: ui("转换为子文档"),
      icon: <I.doc />,
      onClick: () => convertToSubdoc(editor, docId, selectedBlocks(editor)),
    },
    {
      label: ui("保存为模板"),
      icon: <I.template />,
      onClick: () => {
        const blocks = selectedBlocks(editor).map((b) => b.node.toJSON());
        if (blocks.length) saveSnippetDialog(blocks);
      },
    },
    {
      label: ui("收录到词典"),
      icon: <I.glossary />,
      onClick: () => {
        const term = selText().slice(0, 80);
        if (!term) return;
        let at = -1;
        let terms: any[] = [];
        editor.state.doc.descendants((n, p) => {
          if (at < 0 && n.type.name === "glossaryBlock") {
            at = p;
            terms = (n.attrs.terms ?? []) as any[];
          }
          return at < 0;
        });
        if (terms.some((t) => String(t?.term ?? "").trim().toLowerCase() === term.toLowerCase())) {
          toast(ui("「{0}」已在词典里", term));
          return;
        }
        const entry = { id: Math.random().toString(36).slice(2, 10), term, definition: "" };
        if (at >= 0) {
          editor.chain().command(({ tr }) => {
            tr.setNodeAttribute(at, "terms", [...terms, entry]);
            return true;
          }).run();
        } else {
          editor.chain().insertContentAt(editor.state.doc.content.size, { type: "glossaryBlock", attrs: { terms: [entry] } }).run();
        }
        toast(ui("已把「{0}」收录到词典，在文末的词条里填写释义", term));
      },
    },
    {
      label: ui("查词典"),
      icon: <I.search />,
      onClick: () => {
        const q = selText();
        if (q) setTimeout(() => setPop({ kind: "dict", el: anchor, q }), 0);
      },
    },
  ];
  const [linkValue, setLinkValue] = useState("");
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => reading || (!touchTools && !pop && e.state.selection.empty) ? null : ({
      focused: !!touchTools && e.isFocused,
      task: !!touchTools && e.isActive("taskList"),
      hasSelection: !e.state.selection.empty,
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: e.isActive("link"),
      color: e.getAttributes("textStyle").color as string | undefined,
      highlight: e.getAttributes("highlight").color as string | undefined,
      heading: e.isActive("heading") ? (e.getAttributes("heading").level as number) : 0,
      align: (e.getAttributes("paragraph").textAlign || e.getAttributes("heading").textAlign || "left") as string,
    }),
  });
  useEffect(() => {
    if (!pop) return;
    if (reading) return setPop(null);
    const close = () => setPop(null);
    editor.on("selectionUpdate", close);
    return () => { editor.off("selectionUpdate", close); };
  }, [editor, pop, reading]);
  useEffect(() => {
    const openLink = () => {
      if (editor.isDestroyed || !editor.isEditable) return;
      const { left, top, bottom } = editor.view.coordsAtPos(editor.state.selection.from);
      setLinkValue(editor.getAttributes("link").href ?? "");
      setPop({ kind: "link", el: new DOMRect(left, top, 0, bottom - top) });
    };
    const comment = () => doComment();
    window.addEventListener("pac-docs-link", openLink);
    window.addEventListener("pac-docs-comment", comment);
    return () => {
      window.removeEventListener("pac-docs-link", openLink);
      window.removeEventListener("pac-docs-comment", comment);
    };
  });
  const doComment = () => {
    const { from, to } = editor.state.selection;
    if (from === to) return;
    onComment({ from, to, quote: editor.state.doc.textBetween(from, to, " ").slice(0, 200) });
  };
  const applyLink = () => {
    const v = linkValue.trim();
    if (!v) editor.chain().focus().extendMarkRange("link").unsetLink().run();
    else {
      const href = /^(https?:|mailto:|\/|\?|#)/.test(v) ? v : `https://${v}`;
      if (editor.state.selection.empty && !editor.isActive("link")) {
        // 以纯文本节点插入，避免把粘贴的内容作为 HTML 解释。
        try {
          const target = new URL(href, document.baseURI);
          if (!["https:", "http:", "mailto:"].includes(target.protocol)) throw new Error();
        } catch {
          toast(ui("请输入有效的链接"), "error");
          return;
        }
        editor.chain().focus().command(({ tr, state }) => {
          const link = state.schema.marks.link;
          tr.replaceSelectionWith(state.schema.text(v, [link.create({ href })]), false);
          tr.removeStoredMark(link);
          return true;
        }).run();
      } else {
        editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
      }
    }
    setPop(null);
  };
  if (!st) return null;
  const turnLabel = st.heading ? `H${st.heading}` : ui("正文");
  const bold = <FormatButton k="bold" title={ui("粗体 {0}+B", MOD)} on={st.bold} icon={<I.bold />} run={() => editor.chain().focus().toggleBold().run()} />;
  const controls = (
    <>
      {touchTools && <>
        <FormatButton k="heading" title={ui("标题 1")} on={st.heading === 1} icon={<HeadingIcon level={1} />}
          run={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} />
        {bold}
        <FormatButton k="task" title={ui("待办事项")} on={st.task} icon={<I.task />}
          run={() => editor.chain().focus().toggleTaskList().run()} />
        <FormatButton k="mention" title={ui("提及")} icon="@" run={() => editor.chain().focus().insertContent("@").run()} />
        <FormatButton k="image" title={ui("图片")} icon={<I.image />} run={() => {
          const item = insertItems(helpers).find((it) => it.title === "图片");
          if (item) insertAtCursor(editor, item);
        }} />
      </>}
      <button className="tb-btn tb-turn" title={ui("转换为")} onMouseDown={(e) => e.preventDefault()} onClick={(e) => setPop({ kind: "turn", el: e.currentTarget })}>
        {turnLabel} <I.chevronDown size={11} />
      </button>
      <button className="tb-btn tb-turn" title={ui("对齐")} onMouseDown={(e) => e.preventDefault()} onClick={(e) => setPop({ kind: "align", el: e.currentTarget })}>
        {st.align === "center" ? <I.alignCenter /> : st.align === "right" ? <I.alignRight /> : <I.alignLeft />} <I.chevronDown size={11} />
      </button>
      <span className="tb-sep" />
      {!touchTools && bold}
      <FormatButton k="strike" title={ui("删除线 {0}+Shift+X", MOD)} on={st.strike} icon={<I.strike />} run={() => editor.chain().focus().toggleStrike().run()} />
      <FormatButton k="italic" title={ui("斜体 {0}+I", MOD)} on={st.italic} icon={<I.italic />} run={() => editor.chain().focus().toggleItalic().run()} />
      <FormatButton k="underline" title={ui("下划线 {0}+U", MOD)} on={st.underline} icon={<I.underline />} run={() => editor.chain().focus().toggleUnderline().run()} />
      <FormatButton
        k="link"
        title={ui("链接 {0}+K", MOD)}
        on={st.link}
        icon={<I.link />}
        run={(el) => {
          setLinkValue(editor.getAttributes("link").href ?? "");
          setPop({ kind: "link", el });
        }}
      />
      <FormatButton k="code" title={ui("行内代码 {0}+E", MOD)} on={st.code} icon={<I.code />} run={() => editor.chain().focus().toggleCode().run()} />
      <button className="tb-btn tb-color" title={ui("字体和背景颜色")} onMouseDown={(e) => e.preventDefault()} onClick={(e) => setPop({ kind: "color", el: e.currentTarget })}>
        <span className="tb-color-a" style={{ color: st.color ?? undefined, background: st.highlight ?? undefined }}>
          A
        </span>
        <I.chevronDown size={11} />
      </button>
      {st.hasSelection && <>
        <button className="tb-btn tb-more" title={ui("更多")} onMouseDown={(e) => e.preventDefault()} onClick={(e) => setPop({ kind: "more", el: e.currentTarget })}>
          <I.grid />
        </button>
        <span className="tb-sep" />
        <button className="tb-btn tb-comment" title={ui("评论 {0}+Alt+M", MOD)} onMouseDown={(e) => e.preventDefault()} onClick={doComment}>
          <I.comment />
        </button>
      </>}

      {pop?.kind === "more" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <MenuList onClose={() => setPop(null)} items={moreItems(pop.el)} />
        </Popover>
      )}

      {pop?.kind === "dict" && pop.q && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <DictPanel editor={editor} query={pop.q} onClose={() => setPop(null)} />
        </Popover>
      )}
      {pop?.kind === "turn" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <MenuList
            onClose={() => setPop(null)}
            items={TURN_INTO.map((t) => ({
              label: t.title,
              icon: t.icon,
              checked: t.key === (st.heading ? `h${st.heading}` : editor.isActive("paragraph") ? "p" : ""),
              onClick: () => {
                editor.chain().focus().run();
                t.run(editor);
              },
            }))}
          />
        </Popover>
      )}
      {pop?.kind === "align" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <MenuList
            onClose={() => setPop(null)}
            items={[
              { label: ui("左对齐"), icon: <I.alignLeft />, checked: st.align === "left", onClick: () => (editor.commands as any).setTextAlign("left") },
              { label: ui("居中对齐"), icon: <I.alignCenter />, checked: st.align === "center", onClick: () => (editor.commands as any).setTextAlign("center") },
              { label: ui("右对齐"), icon: <I.alignRight />, checked: st.align === "right", onClick: () => (editor.commands as any).setTextAlign("right") },
            ]}
          />
        </Popover>
      )}
      {pop?.kind === "color" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <ColorPalette
            current={{ color: st.color, bg: st.highlight }}
            onText={(c) => (c ? editor.chain().focus().setColor(c).run() : editor.chain().focus().unsetColor().run())}
            onBg={(c) => (c ? editor.chain().focus().setHighlight({ color: c }).run() : editor.chain().focus().unsetHighlight().run())}
            onReset={() => {
              editor.chain().focus().unsetColor().unsetHighlight().run();
              setPop(null);
            }}
          />
        </Popover>
      )}
      {pop?.kind === "link" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <div className="link-edit">
            <input
              autoFocus
              placeholder={ui("粘贴或输入链接")}
              value={linkValue}
              onChange={(e) => setLinkValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") applyLink();
                if (e.key === "Escape") setPop(null);
              }}
            />
            <button className="btn primary small" onClick={applyLink}>
              {ui("确定")}
            </button>
          </div>
        </Popover>
      )}
    </>
  );
  if (touchTools) {
    const { $from } = editor.state.selection;
    const editing = st.focused || !!pop;
    const insert = <FormatButton k="insert" title={ui("插入内容")} icon={<I.plus size={20} />} run={(el) => {
      setPop({ kind: "insert", el });
      editor.commands.blur();
    }} />;
    return createPortal(
      <div role="toolbar" aria-label={ui("编辑文档")} className={editing ? "touch-edit-bar" : "touch-edit-bar pd-idle"}>
        {!editing ? <>
          <TouchHistory editor={editor} compact />
          {insert}
          <FormatButton k="format" title={ui("文本格式")} icon={<I.text />} run={(el) => {
            editor.commands.focus();
            setPop({ kind: "turn", el: el.getBoundingClientRect() });
          }} />
          <FormatButton k="mention" title={ui("提及")} icon="@" run={() => editor.chain().focus().insertContent("@").run()} />
          <FormatButton k="edit" title={ui("编辑内容")} icon={<I.edit />} run={() => editor.commands.focus()} />
        </> : <>
        <div className="touch-edit-scroll">
          {insert}
          {controls}
          <TouchHistory editor={editor} />
          {$from.depth > 0 && <FormatButton k="block" title={ui("内容块菜单")} icon={<I.drag />} run={(el) => setPop({ kind: "block", el })} />}
        </div>
        <button className="tb-btn touch-done" title={ui("收起键盘")} onMouseDown={(event) => event.preventDefault()}
          onClick={() => { setPop(null); editor.commands.blur(); }}>{ui("完成")}</button>
        {pop?.kind === "insert" && (
            <PhoneInsertMenu items={insertItems(helpers)} onClose={() => setPop(null)} onPick={(item) => {
              if (editor.isEditable) insertAtCursor(editor, item);
              setPop(null);
            }} />
        )}
        {pop?.kind === "block" && $from.depth > 0 && (
          <Popover anchor={pop.el} placement="top-start" onClose={() => setPop(null)}>
            <BlockMenu editor={editor} docId={docId} helpers={helpers} node={$from.node(1)}
              pos={$from.before(1)} onClose={() => setPop(null)} onComment={onComment} />
          </Popover>
        )}
        </>}
      </div>,
      touchTools,
    );
  }
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="textToolbar"
      className="text-toolbar selection-toolbar"
      options={{ placement: "top", offset: 8, shift: { padding: 8 } }}
      shouldShow={({ editor: e, state, view, element }) => {
        if (!e.isEditable || state.selection.empty) return false;
        // 编辑器失焦（点了别处）就收起；焦点在工具栏或它弹出的面板里时保留
        const active = document.activeElement;
        if (!view.hasFocus() && !element.contains(active) && !active?.closest?.(".popover")) return false;
        if (state.selection instanceof NodeSelection) return false;
        if (e.isActive("codeBlock")) return false;
        const text = state.doc.textBetween(state.selection.from, state.selection.to, " ");
        return text.trim().length > 0 || (state.selection as any).$anchorCell !== undefined;
      }}
    >
      {controls}
    </BubbleMenu>
  );
}

export function ColorPalette({
  current,
  onText,
  onBg,
  onReset,
}: {
  current: { color?: string; bg?: string };
  onText: (c: string | null) => void;
  onBg: (c: string | null) => void;
  onReset: () => void;
}) {
  return (
    <div className="palette">
      <div className="palette-title">{ui("字体颜色")}</div>
      <div className="palette-row">
        <button className={`palette-swatch text ${!current.color ? "on" : ""}`} title={ui("默认")} onClick={() => onText(null)}>
          A
        </button>
        {FONT_COLORS.map((c) => (
          <button
            key={c.value}
            title={c.name}
            className={`palette-swatch text ${current.color === c.value ? "on" : ""}`}
            style={{ color: c.value }}
            onClick={() => onText(c.value)}
          >
            A
          </button>
        ))}
      </div>
      <div className="palette-title">{ui("背景颜色")}</div>
      {[BG_COLORS_LIGHT, BG_COLORS_DARK].map((row, i) => (
        <div className="palette-row" key={i}>
          {i === 0 && (
            <button className={`palette-swatch bg none ${!current.bg ? "on" : ""}`} title={ui("无")} onClick={() => onBg(null)} />
          )}
          {row.map((c) => (
            <button
              key={c.value}
              title={c.name}
              className={`palette-swatch bg ${current.bg === c.value ? "on" : ""}`}
              style={{ background: c.value }}
              onClick={() => onBg(c.value)}
            />
          ))}
        </div>
      ))}
      <button className="palette-reset" onClick={onReset}>
        {ui("恢复默认")}
      </button>
    </div>
  );
}

// ---------- 链接悬停卡片 ----------

function LinkCard({ editor, docId }: { editor: Editor; docId: string }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const href = useEditorState({ editor, selector: ({ editor: e }) => (e.isActive("link") ? (e.getAttributes("link").href as string) : "") });
  useEffect(() => setEditing(false), [href]);
  if (!href) return null;
  const target = audioTarget(href);
  const audioUrl = target ? url(`api/docs/${docId}/audio?href=${encodeURIComponent(href)}`) : "";
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="linkCard"
      className="link-card"
      options={{ placement: "bottom-start", offset: 6 }}
      shouldShow={({ editor: e, state }) => e.isActive("link") && state.selection.empty}
    >
      {editing ? (
        <div className="link-edit">
          <input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const v = value.trim();
                const chain = editor.chain().focus().extendMarkRange("link");
                if (v) chain.setLink({ href: /^(https?:|mailto:|\/|\?|#)/.test(v) ? v : `https://${v}` }).run();
                else chain.unsetLink().run();
                setEditing(false);
              }
              if (e.key === "Escape") setEditing(false);
            }}
          />
        </div>
      ) : (
        <>
          <a className="link-card-url" href={href} target="_blank" rel="noreferrer" title={href} onClick={(e) => { e.preventDefault(); openExternalUrl(href); }}>
            <I.link size={14} /> <span>{href}</span>
          </a>
          <span className="tb-sep" />
          {target && <>
            <button className="tb-btn" title={ui("下载原音频")} onClick={() => void downloadUrl(audioUrl, target.split("/").pop() || "audio")}>
              <I.download />
            </button>
            <label className="tb-btn" title={ui("将原音频添加到文档，供下载及 Word 导出")}>
              {ui("添加音频")}
              <input hidden type="file" accept="audio/*" onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                if (file.name !== target.split("/").pop()) return toast(ui("请选择链接对应的同名音频"), "error");
                try {
                  const res = await fetch(audioUrl, { method: "PUT", body: file });
                  if (!res.ok) throw new Error((await res.json()).message);
                  toast(ui("已添加音频，导出 Word 时会包含原文件"));
                } catch (error) {
                  toast(error instanceof Error ? error.message : ui("添加音频失败"), "error");
                }
              }} />
            </label>
          </>}
          <button className="tb-btn" title={ui("编辑链接")} onClick={() => { setValue(href); setEditing(true); }}>
            <I.edit />
          </button>
          <button className="tb-btn" title={ui("复制链接")} onClick={() => void copyText(href).then((ok) => toast(ok ? ui("已复制链接") : ui("复制失败"), ok ? "ok" : "error"))}>
            <I.copy />
          </button>
          <button className="tb-btn" title={ui("取消链接")} onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}>
            <I.close />
          </button>
        </>
      )}
    </BubbleMenu>
  );
}

// ---------- 表格工具条 ----------

function TableToolbar({ editor }: { editor: Editor }) {
  const [pop, setPop] = useState<{ kind: "bg" | "align" | "more"; el: HTMLElement } | null>(null);
  const can = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e.isActive("table")) return null;
      const commands = e.can();
      return { merge: commands.mergeCells(), split: commands.splitCell() };
    },
  });
  useEffect(() => { if (!can) setPop(null); }, [can]);
  if (!can) return null;
  const run = (fn: (c: any) => any) => () => fn(editor.chain().focus()).run();
  const togglePop = (kind: "bg" | "align" | "more", el: HTMLElement) =>
    setPop((cur) => (cur?.kind === kind && cur.el === el ? null : { kind, el }));

  const equalizeCols = () => {
    const { state, view } = editor;
    const { $from } = state.selection;
    let tablePos = -1;
    let tableNode: PMNode | null = null;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type.name === "table") {
        tablePos = $from.before(d);
        tableNode = $from.node(d);
        break;
      }
    }
    if (!tableNode || tablePos < 0) return;
    const tr = state.tr;
    tableNode.descendants((n, relPos) => {
      if ((n.type.name === "tableCell" || n.type.name === "tableHeader") && n.attrs.colwidth) {
        tr.setNodeMarkup(tablePos + 1 + relPos, undefined, { ...n.attrs, colwidth: null });
      }
      return n.type.name === "table" || n.type.name === "tableRow";
    });
    if (tr.docChanged) view.dispatch(tr);
    view.focus();
  };

  const clearCells = () => {
    const { state, view } = editor;
    const tr = state.tr;
    const cells: { pos: number; node: PMNode }[] = [];
    const sel = state.selection as any;
    if (typeof sel.forEachCell === "function") {
      sel.forEachCell((cell: PMNode, pos: number) => cells.push({ pos, node: cell }));
    } else {
      const { $from } = sel;
      for (let d = $from.depth; d > 0; d--) {
        const n = $from.node(d);
        if (n.type.name === "tableCell" || n.type.name === "tableHeader") {
          cells.push({ pos: $from.before(d), node: n });
          break;
        }
      }
    }
    cells.sort((a, b) => b.pos - a.pos);
    const emptyPara = state.schema.nodes.paragraph.create();
    for (const { pos, node } of cells) {
      tr.replaceWith(pos + 1, pos + node.nodeSize - 1, emptyPara);
    }
    if (cells.length) view.dispatch(tr);
    view.focus();
  };

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="tableToolbar"
      className="table-toolbar"
      options={{ placement: "top", offset: 10 }}
      shouldShow={({ editor: e, state }) => e.isEditable && e.isActive("table") && (state.selection.empty || (state.selection as any).$anchorCell !== undefined)}
      getReferencedVirtualElement={() => {
        const { $from } = editor.state.selection;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === "table") {
            const dom = editor.view.nodeDOM($from.before(d)) as HTMLElement | null;
            const el = dom?.querySelector?.("table") ?? dom;
            if (el) return { getBoundingClientRect: () => el.getBoundingClientRect(), getClientRects: () => el.getClientRects() } as any;
          }
        }
        return null;
      }}
    >
      <button className="tb-btn wide" onClick={run((c) => c.addRowBefore())}>{ui("上方插入行")}</button>
      <button className="tb-btn wide" onClick={run((c) => c.addRowAfter())}>{ui("下方插入行")}</button>
      <span className="tb-sep" />
      <button className="tb-btn wide" onClick={run((c) => c.addColumnBefore())}>{ui("左侧插入列")}</button>
      <button className="tb-btn wide" onClick={run((c) => c.addColumnAfter())}>{ui("右侧插入列")}</button>
      <span className="tb-sep" />
      {can.merge && <button className="tb-btn wide" onClick={run((c) => c.mergeCells())}>{ui("合并单元格")}</button>}
      {can.split && <button className="tb-btn wide" onClick={run((c) => c.splitCell())}>{ui("拆分单元格")}</button>}
      <button className={`tb-btn ${pop?.kind === "bg" ? "on" : ""}`} title={ui("背景颜色")} onClick={(e) => togglePop("bg", e.currentTarget)}>
        <I.palette />
      </button>
      <button className={`tb-btn ${pop?.kind === "align" ? "on" : ""}`} title={ui("对齐方式")} onClick={(e) => togglePop("align", e.currentTarget)}>
        <I.alignLeft />
      </button>
      <button className={`tb-btn ${pop?.kind === "more" ? "on" : ""}`} title={ui("更多")} onClick={(e) => togglePop("more", e.currentTarget)}>
        <I.more />
      </button>
      {pop?.kind === "bg" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <div className="palette">
            <div className="palette-title">{ui("单元格背景色")}</div>
            {[BG_COLORS_LIGHT, BG_COLORS_DARK].map((list, idx) => (
              <div className="palette-row" key={idx}>
                {list.map((c) => (
                  <button
                    key={c.value}
                    title={c.name}
                    className="palette-swatch bg"
                    style={{ background: c.value }}
                    onClick={() => {
                      editor.chain().focus().setCellAttribute("backgroundColor", c.value).run();
                      setPop(null);
                    }}
                  />
                ))}
              </div>
            ))}
            <button
              className="palette-reset"
              onClick={() => {
                editor.chain().focus().setCellAttribute("backgroundColor", null).run();
                setPop(null);
              }}
            >
              {ui("恢复默认")}
            </button>
          </div>
        </Popover>
      )}
      {pop?.kind === "align" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <div className="table-align-pop">
            <div className="palette-title">{ui("水平对齐")}</div>
            <div className="table-align-row">
              <button className="btn small" onClick={() => { (editor.commands as any).setTextAlign("left"); setPop(null); }}>
                <I.alignLeft size={14} /> {ui("左对齐")}
              </button>
              <button className="btn small" onClick={() => { (editor.commands as any).setTextAlign("center"); setPop(null); }}>
                <I.alignCenter size={14} /> {ui("居中")}
              </button>
              <button className="btn small" onClick={() => { (editor.commands as any).setTextAlign("right"); setPop(null); }}>
                <I.alignRight size={14} /> {ui("右对齐")}
              </button>
            </div>
            <div className="palette-title">{ui("垂直对齐")}</div>
            <div className="table-align-row">
              <button className="btn small" onClick={() => { editor.chain().focus().setCellAttribute("verticalAlign", "top").run(); setPop(null); }}>
                {ui("顶对齐")}
              </button>
              <button className="btn small" onClick={() => { editor.chain().focus().setCellAttribute("verticalAlign", "middle").run(); setPop(null); }}>
                {ui("垂直居中")}
              </button>
              <button className="btn small" onClick={() => { editor.chain().focus().setCellAttribute("verticalAlign", "bottom").run(); setPop(null); }}>
                {ui("底对齐")}
              </button>
            </div>
          </div>
        </Popover>
      )}
      {pop?.kind === "more" && (
        <Popover anchor={pop.el} onClose={() => setPop(null)}>
          <MenuList
            onClose={() => setPop(null)}
            items={[
              { label: ui("标题行"), icon: <I.table />, onClick: run((c) => c.toggleHeaderRow()) },
              { label: ui("标题列"), icon: <I.table />, onClick: run((c) => c.toggleHeaderColumn()) },
              { label: ui("均分列宽"), icon: <I.columns />, onClick: equalizeCols },
              "-",
              { label: ui("清空内容"), icon: <I.close />, onClick: clearCells },
              { label: ui("删除行"), icon: <I.trash />, onClick: run((c) => c.deleteRow()) },
              { label: ui("删除列"), icon: <I.trash />, onClick: run((c) => c.deleteColumn()) },
              { label: ui("删除表格"), icon: <I.trash />, danger: true, onClick: run((c) => c.deleteTable()) },
            ]}
          />
        </Popover>
      )}
    </BubbleMenu>
  );
}

// ---------- 图片原图预览与工具条 ----------

function ImageLightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "=" || e.key === "+") {
        setZoom((z) => Math.min(3, Math.round(((z === "fit" ? 1 : z) + 0.25) * 100) / 100));
      } else if (e.key === "-") {
        setZoom((z) => Math.max(0.25, Math.round(((z === "fit" ? 1 : z) - 0.25) * 100) / 100));
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose]);
  const ext = imageExtension(src);
  return createPortal(
    <div className="img-lightbox-mask" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="img-lightbox-stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <img
          src={src}
          alt=""
          className={zoom === "fit" ? "fit" : ""}
          style={zoom === "fit" ? undefined : { transform: `scale(${zoom})` }}
        />
      </div>
      <div className="img-lightbox-bar">
        <button className="tb-btn" title={ui("缩小")} onClick={() => setZoom((z) => Math.max(0.25, Math.round(((z === "fit" ? 1 : z) - 0.25) * 100) / 100))}>
          <I.minus />
        </button>
        <span className="img-lightbox-pct">{zoom === "fit" ? ui("适应") : `${Math.round(zoom * 100)}%`}</span>
        <button className="tb-btn" title={ui("放大")} onClick={() => setZoom((z) => Math.min(3, Math.round(((z === "fit" ? 1 : z) + 0.25) * 100) / 100))}>
          <I.plus />
        </button>
        <button className={`tb-btn wide ${zoom === "fit" ? "on" : ""}`} onClick={() => setZoom(zoom === "fit" ? 1 : "fit")}>
          {zoom === "fit" ? "100%" : ui("适应窗口")}
        </button>
        <span className="tb-sep" />
        <button className="tb-btn" title={ui("下载")} onClick={() => void downloadUrl(downloadAssetUrl(url(src), `image${ext}`), `image${ext}`)}>
          <I.download />
        </button>
        <button className="tb-btn" title={ui("关闭 Esc")} onClick={onClose}>
          <I.close />
        </button>
      </div>
    </div>,
    document.body,
  );
}

function ImageToolbar({ editor, onPreview, uploadImage }: { editor: Editor; onPreview: (src: string) => void; uploadImage: (f: File) => Promise<string> }) {
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e.isActive("image")
        ? {
            align: (e.getAttributes("image").align as string) ?? "center",
            src: e.getAttributes("image").src as string,
            title: (e.getAttributes("image").title as string) ?? "",
          }
        : null,
  });
  const [cap, setCap] = useState<{ el: HTMLElement; pos: number; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const replacePosRef = useRef<number | null>(null);

  const setAlign = (align: string) => {
    const sel = editor.state.selection;
    if (!(sel instanceof NodeSelection)) return;
    const tr = editor.state.tr.setNodeMarkup(sel.from, undefined, { ...sel.node.attrs, align });
    editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, sel.from)));
  };

  const commitCaption = () => {
    if (!cap) return;
    const node = editor.state.doc.nodeAt(cap.pos);
    if (node?.type.name === "image") {
      const tr = editor.state.tr.setNodeMarkup(cap.pos, undefined, { ...node.attrs, title: cap.text.trim() || null });
      editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, cap.pos)));
    }
    setCap(null);
  };

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          const pos = replacePosRef.current;
          replacePosRef.current = null;
          if (!file || pos === null) return;
          try {
            const nextSrc = await uploadImage(file);
            const node = editor.state.doc.nodeAt(pos);
            if (node?.type.name === "image") {
              const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: nextSrc, alt: file.name });
              editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
              toast(ui("已替换图片"));
            }
          } catch (err) {
            toast(err instanceof Error ? err.message : ui("上传失败"), "error");
          }
        }}
      />
      {st && (
        <BubbleMenu
          editor={editor}
          pluginKey="imageToolbar"
          className="text-toolbar"
          options={{ placement: "top", offset: 8 }}
          shouldShow={({ editor: e }) => e.isEditable && e.isActive("image")}
        >
          <button className={`tb-btn ${st.align === "left" ? "on" : ""}`} title={ui("左对齐")} onClick={() => setAlign("left")}>
            <I.alignLeft />
          </button>
          <button className={`tb-btn ${st.align === "center" ? "on" : ""}`} title={ui("居中")} onClick={() => setAlign("center")}>
            <I.alignCenter />
          </button>
          <button className={`tb-btn ${st.align === "right" ? "on" : ""}`} title={ui("右对齐")} onClick={() => setAlign("right")}>
            <I.alignRight />
          </button>
          <span className="tb-sep" />
          <button
            className={`tb-btn wide ${st.title ? "on" : ""}`}
            title={ui("图片说明")}
            onClick={(e) => {
              const sel = editor.state.selection;
              if (!(sel instanceof NodeSelection)) return;
              setCap({ el: e.currentTarget, pos: sel.from, text: st.title });
            }}
          >
            {st.title ? ui("编辑说明") : ui("添加说明")}
          </button>
          <button
            className="tb-btn"
            title={ui("复制图片")}
            onClick={() => {
              if (mayCopy(editor.view.dom)) void copyImage(editor).then((ok) => toast(ok ? ui("已复制图片") : ui("复制失败"), ok ? "ok" : "error"));
            }}
          >
            <I.copy />
          </button>
          <button className="tb-btn" title={ui("预览原图")} onClick={() => onPreview(st.src)}>
            <I.expand />
          </button>
          <button
            className="tb-btn"
            title={ui("替换图片")}
            onClick={() => {
              const sel = editor.state.selection;
              if (sel instanceof NodeSelection) {
                replacePosRef.current = sel.from;
                fileRef.current?.click();
              }
            }}
          >
            <I.upload />
          </button>
          <button
            className="tb-btn"
            title={ui("下载")}
            onClick={() => {
              const ext = imageExtension(st.src);
              void downloadUrl(downloadAssetUrl(url(st.src), `image${ext}`), `image${ext}`);
            }}
          >
            <I.download />
          </button>
          <button className="tb-btn" title={ui("删除")} onClick={() => editor.chain().focus().deleteSelection().run()}>
            <I.trash />
          </button>
        </BubbleMenu>
      )}
      {cap && (
        <Popover anchor={cap.el} onClose={() => setCap(null)}>
          <div className="link-pop">
            <input
              autoFocus
              placeholder={ui("输入图片说明")}
              value={cap.text}
              onChange={(e) => setCap({ ...cap, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commitCaption();
                } else if (e.key === "Escape") {
                  setCap(null);
                }
              }}
            />
            <button className="btn primary small" onClick={commitCaption}>{ui("确定")}</button>
          </div>
        </Popover>
      )}
    </>
  );
}

// ---------- 分栏工具条 ----------

function ColumnsToolbar({ editor }: { editor: Editor }) {
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e.isActive("columns")) return null;
      const { $from } = e.state.selection;
      let colsPos = -1;
      let colsNode: PMNode | null = null;
      let activeIdx = 0;
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === "column") activeIdx = $from.index(d - 1);
        if ($from.node(d).type.name === "columns") {
          colsPos = $from.before(d);
          colsNode = $from.node(d);
          break;
        }
      }
      return colsNode ? { colsPos, count: colsNode.childCount, activeIdx, from: e.state.selection.from } : null;
    },
  });

  if (!st) return null;
  const info = () => {
    const colsNode = editor.state.doc.nodeAt(st.colsPos);
    if (!colsNode || colsNode.type.name !== "columns") return null;
    const cols: { pos: number; node: PMNode }[] = [];
    let off = st.colsPos + 1;
    for (let i = 0; i < colsNode.childCount; i++) {
      const child = colsNode.child(i);
      cols.push({ pos: off, node: child });
      off += child.nodeSize;
    }
    return { colsPos: st.colsPos, colsNode, cols, activeIdx: st.activeIdx };
  };

  const addCol = () => {
    const cur = info();
    if (!cur || cur.cols.length >= 5) return;
    const target = cur.cols[cur.activeIdx] ?? cur.cols[cur.cols.length - 1];
    editor.chain().focus().insertContentAt(target.pos + target.node.nodeSize, { type: "column", content: [{ type: "paragraph" }] }).run();
  };

  const removeCol = () => {
    const cur = info();
    if (!cur || cur.cols.length <= 2) return;
    const target = cur.cols[cur.activeIdx] ?? cur.cols[cur.cols.length - 1];
    editor.view.dispatch(editor.state.tr.delete(target.pos, target.pos + target.node.nodeSize));
    editor.view.focus();
  };

  const equalizeWidths = () => {
    const cur = info();
    if (!cur) return;
    const tr = editor.state.tr;
    for (const c of cur.cols) {
      if (c.node.attrs.width !== 1) tr.setNodeMarkup(c.pos, undefined, { ...c.node.attrs, width: 1 });
    }
    if (tr.docChanged) editor.view.dispatch(tr);
    editor.view.focus();
  };

  const unwrapCols = () => {
    const cur = info();
    if (!cur) return;
    const blocks: PMNode[] = [];
    for (const c of cur.cols) c.node.forEach((n) => blocks.push(n));
    editor.view.dispatch(editor.state.tr.replaceWith(cur.colsPos, cur.colsPos + cur.colsNode.nodeSize, Fragment.from(blocks)));
    editor.view.focus();
  };

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="columnsToolbar"
      className="text-toolbar"
      options={{ placement: "top", offset: 10 }}
      shouldShow={({ editor: e }) => e.isEditable && e.isActive("columns") && !e.isActive("table") && !e.isActive("image")}
      getReferencedVirtualElement={() => {
        const { $from } = editor.state.selection;
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === "columns") {
            const dom = editor.view.nodeDOM($from.before(d)) as HTMLElement | null;
            if (dom) return { getBoundingClientRect: () => dom.getBoundingClientRect(), getClientRects: () => dom.getClientRects() } as any;
          }
        }
        return null;
      }}
    >
      {st && (
        <>
          <button className="tb-btn wide" disabled={st.count >= 5} onClick={addCol}>{ui("添加一栏")}</button>
          <button className="tb-btn wide" disabled={st.count <= 2} onClick={removeCol}>{ui("删除当前栏")}</button>
          <span className="tb-sep" />
          <button className="tb-btn wide" onClick={equalizeWidths}>{ui("等分列宽")}</button>
          <button className="tb-btn wide" onClick={unwrapCols}>{ui("取消分栏")}</button>
        </>
      )}
    </BubbleMenu>
  );
}

export function scrollToBlock(editor: Editor, blockId: string, flash = true) {
  const topic = /^([\w.-]+)\.mind\.([\w-]+)$/.exec(blockId);
  const el = revealBlock(editor.view, topic?.[1] ?? blockId);
  if (!el) return false;
  showAnchor(el, flash && !topic);
  if (topic) focusBoardElement(topic[1], topic[2]);
  return true;
}

export function placeCursorInBlock(editor: Editor, blockId: string) {
  let target = -1;
  editor.state.doc.descendants((n, p) => {
    if (target >= 0) return false;
    if (n.attrs?.["block-id"] === blockId) {
      target = p;
      return false;
    }
    return true;
  });
  if (target < 0) return;
  revealPosition(editor.view, target);
  const tr = editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(target + 1)));
  editor.view.dispatch(tr);
}
