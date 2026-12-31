import { commentsTitle, memberName, ui, listSeparator } from "./i18n.js";
// 文档页：顶栏 | 封面 + 图标 + 标题 + 文档信息 | 左侧目录 · 正文 · 右侧评论 | 文末点赞与全文评论。

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import type { Editor } from "@tiptap/react";

import { appSource, createPacAppBridge } from "@t3tools/pac-app-sdk/browser";
import { useDocAgent } from "./DocAgent.js";
import { TasksPanel } from "./TasksPanel.js";
import { api, subscribeDocs, type Backlink, type CommentNotices, type CommentThread, type DocMeta, type Visitor } from "./api.js";
import { blockAnchor, commentAnchor, readAnchor, threadAt } from "../shared/links.js";
import { discussionTarget } from "../shared/comments.js";
import { copyDocumentLink } from "./documentLinks.js";
import { attachSelectionScroll, domSelection, selectedMarkdown } from "./textSelection.js";
import { useDocBackSwipe, watchCaret } from "./touch.js";
import { attachClipboard } from "./clipboard.js";
import { copyText, downloadUrl, printDoc, safeFilename, triggerBlobDownload } from "./io.js";
import { exportMarkdown } from "../shared/markdown.js";
import { Presentation } from "./Presentation.js";
import { NoticeBell } from "./Notices.js";
import { useDocSettings, ClassTag, Watermark, PermissionsModal, TransferOwnerModal, deny, gate, levelMenu, type PermKey } from "./settings.js";
import { copyForWechat } from "./linkcard.js";
import { VersionSwitcher } from "./Versions.js";
import { listSuggestions, settleSuggestions, BLOCK_NAMES, type Suggestion } from "./suggest.js";
import { DocEditor, type CommentApi, type Peer, scrollToBlock, DOC_COMMENT } from "./DocEditor.js";
import { Outline, PhoneOutline, useOutline, useThreads, CommentsColumn, CommentsPanel, DocFooter, HistoryPanel, type PendingComment } from "./SidePanel.js";
import { publishBoardThreads, BOARD_COMMENT_EVENT, ACTIVATE_THREAD_EVENT, type BoardCommentRequest } from "./boardComments.js";
import { DocInfoModal, MoveModal, ShortcutsModal } from "./Dialogs.js";
import { MentionsModal, HistoryComments, EmptyDocTemplates } from "./docMenuPanels.js";
import { docWidgetItems, insertAtCursor } from "./menus.js";
import { openWidgetCenter, removedWidgets } from "./widgetCenter.js";
import { GUEST } from "./guest.js";
import { ShareDialog, shareApi, type ShareView } from "./sharing.js";
import { HelpCenter, ExtensionBanner, useExtensionWatch, type HelpTab } from "./help.js";
import { EmojiPicker } from "./nodeViews.js";
import { replaceMatches, touchesSuggestion } from "../shared/blocks.js";
import { dispatchReview, dispatchSeparately, documentTasks, findState, revealPosition, setFind } from "./plugins.js";
import { I } from "./icons.js";
import { Avatar, Menu, Popover, promptDialog, relTime, toast, MOD, hmTime, type MenuEntry } from "./ui.js";
import { WhoAvatar, DocByline, whoName } from "./agents.js";
import { COVER_ART, COVER_PRESETS, EMOJI_GROUPS, coverStyle } from "./data.js";

export interface DocActions {
  recordVisit: (id: string) => void;
  home: () => void;
  search: () => void;
  create: (el: HTMLElement) => void;
  isPinned: (id: string) => boolean;
  togglePin: (id: string) => void;
  update: (id: string, patch: Partial<DocMeta>) => Promise<void>;
  /** fromDoc：在文档里删除（飞书「删除并返回首页」） */
  trash: (id: string, opts?: { fromDoc?: boolean }) => void;
  duplicate: (id: string) => void;
  moveDialog: (id: string) => void;
  move: (id: string, parentId: string | null) => void;
  open: (id: string, blockId?: string | null) => void;
  like: (id: string, liked: boolean) => void;
  /** 「添加快捷方式到」：打开选位置弹窗 */
  shortcut?: (id: string) => void;
}

// 复制全文：优先使用当前编辑器的内容，无编辑器时直接使用服务端的完整导出。
function copyMarkdown(doc: DocMeta, editor: Editor | null) {
  const run = async () => {
    const body = editor ? exportMarkdown(editor.getJSON(), doc.title) : await api.exportMarkdown(doc.id);
    const ok = await copyText(body);
    toast(ok ? ui("已复制全文（Markdown）") : ui("复制失败"), ok ? "ok" : "error");
  };
  void run().catch(() => toast(ui("复制失败"), "error"));
}

export function DocPage({
  reading: readingPref,
  setReading,
  provider,
  canShare,
  doc,
  docs,
  visitor,
  actions,
  phone,
  sidebarCollapsed,
  onExpandSidebar,
  focusBlock,
}: {
  reading: boolean;
  setReading: (value: boolean) => void;
  provider: HocuspocusProvider;
  canShare: boolean;
  doc: DocMeta;
  docs: DocMeta[];
  visitor: Visitor;
  actions: DocActions;
  phone: boolean;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  focusBlock: { blockId: string; nonce: number } | null;
}) {
  // 分享设置：只有阅读权限时强制阅读模式（服务端的连接也是只读的）
  const [share, setShare] = useState<ShareView | null>(null);
  const [shareFailed, setShareFailed] = useState(false);
  const shareRequest = useRef(0);
  const refreshShare = useCallback(() => {
    const seq = ++shareRequest.current;
    shareApi.get(doc.id).then((view) => {
      if (seq !== shareRequest.current) return;
      setShare(view);
      setShareFailed(false);
    }, () => {
      if (seq === shareRequest.current) setShareFailed(true);
    });
  }, [doc.id]);
  useEffect(() => {
    // 用户组成员变化并不会改动文档或上级的 members，收到树更新时须重新核对实际角色。
    refreshShare();
    const off = subscribeDocs("tree", refreshShare);
    window.addEventListener("focus", refreshShare);
    window.addEventListener("online", refreshShare);
    return () => {
      shareRequest.current++;
      off();
      window.removeEventListener("focus", refreshShare);
      window.removeEventListener("online", refreshShare);
    };
  }, [refreshShare]);
  const viewOnly = GUEST || share?.docId !== doc.id || (share.role !== "manage" && share.role !== "edit");
  const canReadHistory = !viewOnly;
  const reading = readingPref || viewOnly;
  const [requestedEdit, setRequestedEdit] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [touchTools, setTouchTools] = useState<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<"saved" | "saving" | "offline">("saved");
  const createVersionFlow = async () => {
    const name = (await promptDialog({ title: ui("另存为版本"), body: ui("新版本会复制当前内容、独立编辑"), placeholder: ui("例如 V2.0"), ok: ui("创建") }))?.trim();
    if (!name) return;
    try {
      const v = await api.createVersion(doc.id, name);
      toast(ui("已创建版本 {0}", name));
      actions.open(v.id);
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("创建版本失败"), "error");
    }
  };
  const clipFlow = async () => {
    const link = (await promptDialog({ title: ui("剪存网页到文档库"), body: ui("粘贴要剪存的网页链接，正文会保存为一篇新文档"), placeholder: "https://...", ok: ui("剪存") }))?.trim();
    if (!link) return;
    toast(ui("正在剪存…"));
    try {
      const meta = await api.clipPage(link, doc.parentId);
      toast(ui("已剪存「{0}」", meta.title));
      actions.open(meta.id);
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("剪存失败"), "error");
    }
  };
  const saveTemplateFlow = async () => {
    if (!editor) return;
    const name = (await promptDialog({ title: ui("另存为模板快照"), body: ui("保存后在「模板库 › 我的模板」里使用"), defaultValue: doc.title || ui("我的模板"), placeholder: ui("模板名称"), ok: ui("保存") }))?.trim();
    if (!name) return;
    try {
      await api.addTemplate(name, editor.getJSON().content ?? []);
      toast(ui("已保存为模板「{0}」", name));
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("保存失败"), "error");
    }
  };
  const toggleTemplate = () => {
    const on = !doc.isTemplate;
    void actions.update(doc.id, { isTemplate: on ? true : null } as any);
    toast(on ? ui("转换成功，可一键使用或分享") : ui("已取消模板"));
  };
  const [following, setFollowing] = useState(false);
  const [commentNotices, setCommentNotices] = useState<CommentNotices | null>(null);
  const [savingNotices, setSavingNotices] = useState(false);
  useEffect(() => {
    let live = true;
    if (GUEST) return;
    api.getFollow(doc.id).then((f) => {
      if (!live) return;
      setFollowing(f.following);
      setCommentNotices(f.comments);
    }, () => {});
    return () => {
      live = false;
    };
  }, [doc.id]);
  const updateCommentNotices = async (next: CommentNotices) => {
    if (savingNotices || next === commentNotices) return;
    setSavingNotices(true);
    try {
      setCommentNotices(await api.setCommentNotices(doc.id, next));
      toast(next === "all" ? ui("已关注本文档的全部公开评论") : next === "involved" ? ui("仅提醒参与的讨论、提及和回应") : ui("评论提醒跟随文档关注状态"));
    } catch {
      toast(ui("未能保存评论通知设置，请重试"), "error");
    } finally {
      setSavingNotices(false);
    }
  };
  const toggleFollow = () => {
    const next = !following;
    setFollowing(next);
    api.setFollow(doc.id, next).then(
      (f) => {
        setFollowing(f);
        toast(f ? ui("已关注文档更新") : ui("已取消关注文档更新"));
      },
      () => {
        setFollowing(!next);
        toast(ui("操作失败"), "error");
      },
    );
  };
  const [peers, setPeers] = useState<Peer[]>([]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [showTop, setShowTop] = useState(false);
  const [tick, setTick] = useState(0);
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingComment | null>(null);
  const [panel, setPanel] = useState<"comments" | "tasks" | null>(null);
  const tasks = editor && !GUEST ? documentTasks(editor.state) : [];
  const toggleTasks = () => {
    setFindOpen(false);
    setPanel((previous) => previous === "tasks" ? null : "tasks");
  };
  const [dialog, setDialog] = useState<"info" | "share" | "move" | "shortcuts" | "history" | "help" | "mentions" | null>(null);
  const [histComments, setHistComments] = useState<HTMLElement | null>(null);
  const [helpTab, setHelpTab] = useState<HelpTab>("docs");
  const [helpMenu, setHelpMenu] = useState<HTMLElement | null>(null);
  const openHelp = (tab: HelpTab) => {
    setHelpTab(tab);
    setDialog("help");
  };
  // 浏览器扩展改写编辑区时提示（每篇文档关掉一次就不再提示）
  const extensions = useExtensionWatch(editor ? (editor.view.dom as HTMLElement) : null);
  const [extClosed, setExtClosed] = useState(false);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [findOpen, setFindOpen] = useState<false | "find" | "replace">(false);
  const [presenting, setPresenting] = useState(false);
  const [modeMenu, setModeMenu] = useState<HTMLElement | null>(null);
  // 修订模式：每个人自己选，记在本机
  const suggestPref = `docs-suggest:${doc.id}`;
  const [suggesting, setSuggestingRaw] = useState(() => {
    try {
      return localStorage.getItem(suggestPref) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      setSuggestingRaw(localStorage.getItem(suggestPref) === "1");
    } catch {}
  }, [suggestPref]);
  const setSuggesting = (on: boolean) => {
    setSuggestingRaw(on);
    try {
      if (on) localStorage.setItem(suggestPref, "1");
      else localStorage.removeItem(suggestPref);
    } catch {}
    if (on !== suggesting) toast(on ? ui("已进入修订模式，你的修改会作为建议") : ui("已退出修订模式"));
  };
  useEffect(() => {
    const s = (editor?.storage as any)?.suggestMode;
    if (s) s.on = suggesting && !reading;
  }, [editor, suggesting, reading]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [suggestAnchor, setSuggestAnchor] = useState<{ el: HTMLElement; id: string | null } | null>(null);
  useEffect(() => {
    if (!editor) return;
    let raf = 0;
    const read = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => !editor.isDestroyed && setSuggestions(listSuggestions(editor.state.doc)));
    };
    read();
    editor.on("update", read);
    // 点正文里的修订弹出这一条的接受 / 拒绝
    const dom = editor.view.dom;
    const click = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest?.("ins.suggest, del.suggest, span.suggest-format, .suggest-block[data-suggest]") as HTMLElement | null;
      if (el?.dataset.suggest) setSuggestAnchor({ el, id: el.dataset.suggest });
    };
    dom.addEventListener("click", click);
    return () => {
      cancelAnimationFrame(raf);
      editor.off("update", read);
      dom.removeEventListener("click", click);
    };
  }, [editor]);
  const [tocMenu, setTocMenu] = useState<HTMLElement | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    // The observer also reports the initial size, without forcing layout during mount.
    const observer = new ResizeObserver(([entry]) => setCanvasWidth(entry.contentRect.width));
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);
  const [showToc, setShowToc] = useState(() => {
    try {
      return localStorage.getItem("docs-toc") !== "0";
    } catch {
      return true;
    }
  });
  const commentApiRef = useRef<CommentApi | null>(null);
  const threads = useThreads(provider.document, doc.id);
  const outline = useOutline(editor);
  // 所有权 / 密级 / 权限设置（settings.tsx）：受限的操作提示原因并可向所有者申请
  const { settings: access, setSettings: setAccess } = useDocSettings(doc, docs);
  const isOwner = !!access?.isOwner;
  const can = (p: PermKey) => access?.can[p] ?? true;
  const hideAvatars = !!access?.hideAvatars && !isOwner;
  const strict = doc.classification === "confidential" || doc.classification === "secret";
  const [ownerDialog, setOwnerDialog] = useState<"perms" | "transfer" | null>(null);
  useEffect(() => {
    if (!editor) return;
    return attachClipboard(editor, {
      allowed: () => access?.can.copy ?? true,
      markdownTitle: access?.can.export ? doc.title : null,
      deny: () => deny(doc.id, "copy", access),
      allowMapTransfer: (action) => {
        if (!access) {
          toast(ui("暂时无法确认文档权限，请稍后重试"), "info");
          return false;
        }
        if (access.can[action]) return true;
        deny(doc.id, action, access);
        return false;
      },
    });
  }, [editor, access, doc.id, doc.title]);
  useEffect(() => {
    if (!access || access.can.export) return;
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        e.stopImmediatePropagation();
        deny(doc.id, "export", access);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [access, doc.id]);
  const agent = useDocAgent({
    editor, docId: doc.id, title: doc.title, provider,
    enabled: !GUEST && canShare && !!share?.role && !!access?.can.copy && !doc.trashedAt,
    saved: status === "saved", editable: !reading && !!share?.role,
  });
  const canComment = !GUEST && !!share?.role && !!access?.can.comment && !doc.trashedAt;
  // 仅在当前文档会话保留回复草稿，面板切换或评论暂时被筛掉时不丢字。
  const drafts = useRef<import("./commentDrafts.js").CommentDrafts>(new Map());
  const guardedCommentApi = {
    get current(): CommentApi | null {
      const a = commentApiRef.current;
      if (!a) return null;
      return {
        ...a, drafts: drafts.current, canComment, canManage: share?.role === "manage",
        copyLink: !GUEST && access?.can.copy ? (id) => {
          const anchor = commentAnchor(id);
          if (anchor) void copyDocumentLink(doc.id, (doc.title || ui("未命名文档")) + " " + ui("· 评论"), anchor);
        } : undefined,
        ask: agent.ready && canComment ? agent.discuss : undefined,
      };
    },
  };
  const [panelJump, setPanelJump] = useState(0);
  const openThread = useCallback((id: string) => {
    setPanel("comments");
    setPending(null);
    setActiveThread(id);
    setPanelJump((value) => value + 1);
    requestAnimationFrame(() => commentApiRef.current?.focusAnchor(id));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("docs-toc", showToc ? "1" : "0");
    } catch {}
  }, [showToc]);

  // 记一次打开（主页"最近访问"用）
  useEffect(() => {
    actions.recordVisit(doc.id);
    setActiveThread(null);
    setPending(null);
    setFindOpen(false);
  }, [doc.id, actions.recordVisit]);

  // 编辑器内容变化 → 评论卡片重新对齐
  useEffect(() => {
    if (!editor) return;
    let raf = 0;
    const bump = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setTick((t) => t + 1));
    };
    editor.on("update", bump);
    return () => {
      editor.off("update", bump);
      cancelAnimationFrame(raf);
    };
  }, [editor]);

  // 由通知、链接或浏览器历史打开讨论时重置筛选，已解决的评论也能定位。
  useEffect(() => {
    const want = focusBlock?.blockId ?? readAnchor(location.hash);
    if (!want || !editor) return;
    const threadId = threadAt(want);
    if (threadId) {
      if (provider.document.getMap("comments").has(threadId)) openThread(threadId);
      else toast(ui("评论不存在或已删除"), "info");
      return;
    }
    let tries = 0;
    const t = setInterval(() => {
      if (scrollToBlock(editor, want) || ++tries > 30) clearInterval(t);
    }, 100);
    return () => clearInterval(t);
  }, [focusBlock?.nonce, editor, provider, openThread]);

  // 节点视图（同步块等）请求打开某文档的某一块
  useEffect(() => {
    const open = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; blockId?: string | null }>).detail;
      if (d?.id) actions.open(d.id, d.blockId ?? null);
    };
    window.addEventListener("pac-docs-open", open);
    return () => window.removeEventListener("pac-docs-open", open);
  }, [actions.open]);

  // ⌘F 查找 / ⌘⇧H 查找和替换
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-mind-editor], .mm-popover")) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && !e.altKey && !e.shiftKey && (k === "f" || e.code === "KeyF")) {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen("find");
        setTimeout(() => (document.querySelector(".find-bar input") as HTMLInputElement | null)?.select(), 0);
      } else if (mod && e.shiftKey && !e.altKey && (k === "h" || e.code === "KeyH")) {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(reading ? "find" : "replace");
        setTimeout(() => (document.querySelector(".find-bar input") as HTMLInputElement | null)?.select(), 0);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [reading]);

  const requestComment = useCallback((range: PendingComment) => {
    if (!canComment) return deny(doc.id, "comment", access);
    setPanel(null);
    setPending({ ...range, doc: editor?.state.doc });
    setActiveThread(null);
  }, [access, canComment, doc.id, editor]);

  // 画板图形评论：画板工具条「评论」、点画板里的评论标记
  useEffect(() => {
    const onBoardComment = (e: Event) => {
      const d = (e as CustomEvent<BoardCommentRequest>).detail;
      if (d?.blockId && d.elementId) requestComment({ from: d.pos, to: d.pos, quote: d.quote, blockId: d.blockId, elementId: d.elementId });
    };
    const onActivate = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (!id) return;
      setPending(null);
      setActiveThread(id);
    };
    window.addEventListener(BOARD_COMMENT_EVENT, onBoardComment);
    window.addEventListener(ACTIVATE_THREAD_EVENT, onActivate);
    return () => {
      window.removeEventListener(BOARD_COMMENT_EVENT, onBoardComment);
      window.removeEventListener(ACTIVATE_THREAD_EVENT, onActivate);
    };
  }, [requestComment]);
  useEffect(() => publishBoardThreads(threads, activeThread), [threads, activeThread]);
  useEffect(() => () => publishBoardThreads([], null), []);

  const crumbs = useMemo(() => {
    const out: DocMeta[] = [];
    const byId = new Map(docs.map((d) => [d.id, d]));
    let cur = doc.parentId ? byId.get(doc.parentId) : undefined;
    while (cur) {
      out.unshift(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return out;
  }, [doc, docs]);

  const openThreads = threads.filter((t) => !t.resolved && t.blockId !== DOC_COMMENT);
  const unresolved = threads.filter((t) => !t.resolved).length;
  const floatingComments = phone || canvasWidth < 800;
  const showGutter = !panel && (!!pending || (floatingComments
    ? openThreads.some((thread) => thread.id === activeThread)
    : openThreads.length > 0));
  const compactToc = phone || canvasWidth < (showGutter ? 1220 : 940);
  const inlineToc = !compactToc && showToc && outline.length > 0;
  const backSwipe = useDocBackSwipe(phone && !panel && !findOpen && !showGutter ? actions.home : null);
  const full = doc.width === "full";
  const wide = doc.width === "wide";
  const small = doc.fontSize === "small";
  const numbered = !!doc.headingNumbers;

  // 正文里的按钮（飞书「执行操作」）：创建副本、关注文档更新，和「⋯」菜单同一套权限与行为
  const buttonRef = useRef({ copy: () => {}, follow: () => {} });
  buttonRef.current = {
    copy: () => {
      const entry = gate({ label: ui("创建副本"), onClick: () => actions.duplicate(doc.id) }, "export", doc.id, access);
      if (typeof entry === "object" && "onClick" in entry) entry.onClick?.();
    },
    follow: () => (following ? toast(ui("你已关注文档更新")) : toggleFollow()),
  };
  useEffect(() => {
    const on = (e: Event) => {
      const action = (e as CustomEvent<{ action: string }>).detail?.action;
      if (action === "copy") buttonRef.current.copy();
      else if (action === "follow") buttonRef.current.follow();
    };
    window.addEventListener("pac-docs-button", on);
    return () => window.removeEventListener("pac-docs-button", on);
  }, []);

  // 飞书文档顶栏「⋯」的分组和顺序：页宽 / 演示 | 关注 / 查找 | 快捷方式 / 移动 / 置顶 / 收藏 |
  // 模板 / 副本 / 下载 / 翻译 | 打印 | 另存为版本 | 文档权限 | 文档信息 / 历史 | 更多 | 删除
  const setWidth = (w: "wide" | "full" | null) => actions.update(doc.id, { width: w } as any);
  useEffect(() => {
    if (!editor || !scrollerRef.current) return;
    return phone ? watchCaret(editor, scrollerRef.current) : attachSelectionScroll(editor, scrollerRef.current);
  }, [editor, phone]);

  const selection = more && editor && access ? selectedMarkdown(editor) : null;
  const folderOf = GUEST ? docs.find((d) => d.id === doc.parentId) : undefined;
  const phoneItems: MenuEntry[] = [];
  if (phone && more) {
    phoneItems.push({ label: ui("分享"), icon: <I.share />, onClick: () => setDialog("share") });
    if (canReadHistory) phoneItems.push({ label: ui("历史版本"), icon: <I.history />, onClick: () => setDialog("history") });
    phoneItems.push({ label: ui("切换文档模式"), icon: <I.edit />, onClick: () => setModeMenu(more) });
    phoneItems.push({ label: ui("通知"), render: () => <NoticeBell menu docId={doc.id} onOpen={(id, anchor) => {
      setMore(null);
      actions.open(id, anchor);
    }} /> });
    if (!reading && !doc.icon) phoneItems.push({ label: ui("添加图标"), icon: <I.smile />,
      onClick: () => actions.update(doc.id, { icon: randomOf(EMOJI_GROUPS[0].list) }) });
    if (!reading && !doc.cover) phoneItems.push({ label: ui("添加封面"), icon: <I.image />,
      onClick: () => actions.update(doc.id, { cover: randomOf(COVER_ART).cover, coverY: 50 }) });
    if (suggestions.length) phoneItems.push({ label: ui("查看修订（{0}）", suggestions.length), icon: <I.suggest />,
      onClick: () => setSuggestAnchor({ el: more, id: null }) });
    phoneItems.push({ label: ui("展开侧边栏"), icon: <I.sidebar />, onClick: onExpandSidebar }, "-");
  }
  // 公开链接只留阅读用得到的几项
  const guestItems: MenuEntry[] = [
    { label: ui("演示模式"), icon: <I.present />, hint: `${MOD}+⇧+P`, disabled: !editor, onClick: () => setPresenting(true) },
    { label: ui("查找"), icon: <I.find />, hint: `${MOD}+F`, onClick: () => setFindOpen("find") },
  ];
  const moreItems: MenuEntry[] = GUEST ? guestItems : [
    ...phoneItems,
    ...(selection ? [
      gate(gate({
        label: ui("复制选区为 Markdown"), icon: <I.copy />,
        onClick: () => void copyText(selection()).then((ok) =>
          toast(ok ? ui("已复制选区（Markdown）") : ui("复制失败"), ok ? "ok" : "error")),
      }, "copy", doc.id, access), "export", doc.id, access),
      gate({
        label: ui("下载选区为 .md"), icon: <I.download />,
        onClick: () => triggerBlobDownload(new Blob([selection()], { type: "text/markdown;charset=utf-8" }),
          ui("{0}-选区.md", safeFilename(doc.title))),
      }, "export", doc.id, access),
      "-" as const,
    ] : []),
    {
      label: ui("页宽设置"),
      icon: <I.width />,
      submenu: [
        { label: ui("默认"), checked: !full && !wide, onClick: () => setWidth(null) },
        { label: ui("较宽"), checked: wide, onClick: () => setWidth("wide") },
        { label: ui("全宽"), checked: full, onClick: () => setWidth("full") },
      ],
    },
    { label: ui("演示模式"), icon: <I.present />, hint: `${MOD}+⇧+P`, disabled: !editor, onClick: () => setPresenting(true) },
    "-",
    { label: ui("关注文档更新"), icon: <I.bell />, checked: following, onClick: toggleFollow },
    { label: ui("文档任务"), icon: <I.task />, disabled: !editor, onClick: toggleTasks },
    { label: reading ? ui("查找") : ui("查找和替换"), icon: <I.find />, hint: `${MOD}+F`, onClick: () => setFindOpen(reading ? "find" : "replace") },
    "-",
    ...(actions.shortcut ? [{ label: ui("添加快捷方式到"), icon: <I.link />, onClick: () => actions.shortcut?.(doc.id) }] : []),
    { label: ui("移动到"), icon: <I.move />, onClick: () => setDialog("move") },
    { label: actions.isPinned(doc.id) ? ui("从“置顶”移除") : ui("添加到“置顶”"), icon: <I.pin />, onClick: () => actions.togglePin(doc.id) },
    {
      label: doc.starred ? ui("取消收藏") : ui("添加到收藏"),
      icon: doc.starred ? <I.starFill /> : <I.star />,
      onClick: () => { void actions.update(doc.id, { starred: !doc.starred } as any); toast(doc.starred ? ui("已取消收藏") : ui("已收藏")); },
    },
    "-",
    // 飞书「转换为模板」开关：文档本身成为模板，出现在模板库「我的模板」
    { label: ui("转换为模板"), icon: <I.template />, checked: !!doc.isTemplate, disabled: viewOnly, onClick: () => toggleTemplate() },
    gate({ label: ui("创建副本"), icon: <I.copy />, onClick: () => actions.duplicate(doc.id) }, "export", doc.id, access),
    gate({
      label: ui("下载为"),
      icon: <I.download />,
      submenu: [
        { label: "Word (.docx)", onClick: () => void downloadUrl(api.exportUrl(doc.id, "docx"), `${safeFilename(doc.title)}.docx`) },
        { label: "PDF", onClick: () => printDoc(true) },
        { label: "Markdown (.md)", onClick: () => void downloadUrl(api.exportUrl(doc.id, "markdown"), `${safeFilename(doc.title)}.md`) },
      ],
    }, "export", doc.id, access),
    {
      label: ui("翻译"),
      icon: <I.translate />,
      submenu: [
        ...["英文", "简体中文", "日文", "韩文", "法文", "德文"].map((l) =>
          gate({ label: ui("全文翻译为{0}", ui(l)), onClick: () => agent.translate(l) }, "export", doc.id, access)),
        "-" as const,
        { label: ui("翻译所选文字为英文"), disabled: reading, onClick: () => agent.translateSelection(ui("英文")) },
        { label: ui("翻译所选文字为简体中文"), disabled: reading, onClick: () => agent.translateSelection(ui("简体中文")) },
      ],
    },
    "-",
    gate({ label: ui("打印"), icon: <I.print />, hint: `${MOD}+P`, onClick: () => printDoc(false) }, "export", doc.id, access),
    "-",
    gate({ label: ui("另存为版本"), icon: <I.branch />, onClick: () => createVersionFlow() }, "export", doc.id, access),
    ...(isOwner
      ? ([
          "-",
          {
            label: ui("文档权限"),
            icon: <I.lock />,
            submenu: [
              { label: ui("权限设置"), onClick: () => setOwnerDialog("perms") },
              { label: ui("设置密级"), submenu: levelMenu(doc, setAccess) },
              { label: ui("转移所有者"), onClick: () => setOwnerDialog("transfer") },
            ],
          },
        ] as MenuEntry[])
      : []),
    "-",
    // 飞书「文档小组件 ›」：已添加的文档级小组件（批量格式、排版、词条、快译）| 更多小组件 / 管理小组件
    {
      label: ui("文档小组件"),
      icon: <I.widget />,
      disabled: !editor || reading,
      submenu: (() => {
        const all = docWidgetItems();
        const removed = removedWidgets();
        const pick = (item: (typeof all)[number]) => editor && insertAtCursor(editor, item);
        const tools = ["批量设置格式", "文字排版助手", "词条助手", "快译"]
          .map((t) => all.find((i) => i.title === t))
          .filter((i): i is (typeof all)[number] => !!i && !removed.has(i.title));
        return [
          ...tools.map((i) => ({ label: ui(i.title), icon: i.icon, onClick: () => pick(i) })),
          ...(tools.length ? ["-" as const] : []),
          { label: ui("更多小组件"), icon: <I.plus />, onClick: () => openWidgetCenter(all, pick) },
          { label: ui("管理小组件"), icon: <I.manage />, onClick: () => openWidgetCenter(all, pick, { manage: true }) },
        ] as MenuEntry[];
      })(),
    },
    "-",
    { label: ui("文档信息"), icon: <I.info />, onClick: () => setDialog("info") },
    { label: ui("提及的人"), icon: <I.user />, disabled: !editor, onClick: () => setDialog("mentions") },
    ...(!phone && canReadHistory ? [{ label: ui("历史记录"), icon: <I.history />, onClick: () => setDialog("history") }] : []),
    { label: ui("历史评论"), icon: <I.comment />, onClick: () => setHistComments(more) },
    "-",
    {
      label: ui("更多"),
      icon: <I.more />,
      submenu: [
        { label: ui("AI 速览"), icon: <I.sparkle />, disabled: reading, hint: agent.available ? undefined : ui("需在 PAC 中"), onClick: agent.summary },
        { label: ui("剪存网页到文档库"), icon: <I.globe />, onClick: () => clipFlow() },
        gate(gate({ label: ui("复制全文（Markdown）"), icon: <I.copy />, onClick: () => copyMarkdown(doc, editor) }, "copy", doc.id, access), "export", doc.id, access),
        gate({ label: ui("另存为模板快照"), icon: <I.template />, onClick: () => saveTemplateFlow() }, "export", doc.id, access),
        gate({ label: ui("复制为公众号格式"), icon: <I.copy />, disabled: !editor, onClick: () => editor && copyForWechat(editor) }, "copy", doc.id, access),
        "-",
        { label: ui("小字号"), icon: <I.fontSize />, checked: small, onClick: () => actions.update(doc.id, { fontSize: small ? null : "small" } as any) },
        { label: ui("显示目录"), icon: <I.toc />, checked: inlineToc, disabled: !outline.length,
          onClick: () => compactToc ? setTocMenu(more) : setShowToc(!showToc) },
        { label: ui("章节标题编号"), icon: <I.numbered />, checked: numbered, onClick: () => actions.update(doc.id, { headingNumbers: numbered ? null : true } as any) },
        { label: ui("显示文档信息"), icon: <I.info />, checked: !doc.hideInfo, onClick: () => actions.update(doc.id, { hideInfo: doc.hideInfo ? null : true } as any) },
        "-",
        { label: ui("快捷键"), icon: <I.keyboard />, hint: `${MOD}+/`, onClick: () => setDialog("shortcuts") },
        { label: ui("帮助中心"), icon: <I.help />, onClick: () => openHelp("docs") },
      ],
    },
    "-",
    { label: ui("删除"), icon: <I.trash />, onClick: () => actions.trash(doc.id, { fromDoc: true }) },
  ];

  const modeRef = useRef({ viewOnly, setSuggesting, setReading });
  modeRef.current = { viewOnly, setSuggesting, setReading };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "/") {
        e.preventDefault();
        setDialog("shortcuts");
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPresenting(true);
      }
      const { viewOnly: ro, setSuggesting: setSug, setReading: setRead } = modeRef.current;
      if (e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && (e.code === "KeyE" || e.key.toLowerCase() === "e")) {
        if (!ro) {
          e.preventDefault();
          setSug(false);
          setRead(false);
        }
      } else if ((e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey && (e.code === "KeyX" || e.key.toLowerCase() === "x")) {
        if (!ro) {
          e.preventDefault();
          setSug(true);
          setRead(false);
        }
      } else if (e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && (e.code === "KeyV" || e.key.toLowerCase() === "v")) {
        e.preventDefault();
        setRead(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // Keep the highlighted author in the position chosen by the translation.
  const [beforeAuthor, afterAuthor] = ui("该模板由 {0} 创建，可一键使用或分享", "\uFFFC").split("\uFFFC");

  return (
    <div className={`doc-page ${small ? "small-text" : ""} ${reading ? "reading" : ""} ${numbered ? "heading-numbers" : ""} ${can("export") ? "" : "no-print"}`}>
      <header className="doc-topbar">
        {(!GUEST || folderOf) && <button className="icon-btn back-home" title={folderOf ? ui("返回文件夹") : phone ? ui("返回列表") : ui("返回主页")}
          onClick={() => folderOf ? actions.open(folderOf.id) : actions.home()}><I.chevronLeft size={18} /></button>}
        {sidebarCollapsed && !phone && (
          <button className="icon-btn open-library" title={ui("展开侧边栏")} onClick={onExpandSidebar}><I.sidebar /></button>
        )}
        {phone ? (
          <>
            <button className="icon-btn" title={ui("文档目录")} onClick={(e) => setTocMenu(e.currentTarget)}><I.toc size={22} /></button>
            {!GUEST && <button className="pd-button pd-mode" onClick={(e) => setModeMenu(e.currentTarget)}>
              {reading ? ui("阅读") : suggesting ? ui("修订") : ui("编辑")}<I.chevronDown size={14} />
            </button>}
            <span className="pd-status" role="status">{status === "saving" && ui("保存中")}</span>
          </>
        ) : <nav className="crumbs">
          <div className="crumb-current">
            <span className="crumb-title" title={doc.title}>{doc.title || ui("未命名文档")}</span>
            {doc.isTemplate && <span className="tpl-tag">{ui("模板")}</span>}
            <ClassTag level={doc.classification} />
            <VersionSwitcher doc={doc} docs={docs} reading={reading} onOpen={(id) => actions.open(id)} />
            <button
              className="icon-btn star-btn"
              aria-pressed={!!doc.starred}
              title={doc.starred ? ui("取消收藏") : ui("收藏")}
              onClick={() => {
                actions.update(doc.id, { starred: !doc.starred } as any);
                toast(doc.starred ? ui("已取消收藏") : ui("已收藏"));
              }}
            >
              {doc.starred ? <I.starFill /> : <I.star />}
            </button>
          </div>
          <div className="crumb-path">
            <button title={ui("我的文档库")} onClick={onExpandSidebar}><I.folder size={13} />{ui("我的文档库")}</button>
            {crumbs.slice(-2).map((c) => (
              <React.Fragment key={c.id}>
                <span>/</span>
                <button onClick={() => actions.open(c.id)} title={c.title}>{c.title || ui("未命名文档")}</button>
              </React.Fragment>
            ))}
            <span role="status" className={`save-state ${status}`} title={ui("最近修改：{0}{1}", relTime(doc.updatedAt), doc.updatedBy ? ` · ${whoName(doc.updatedBy)}` : "")}>
              {status === "saving" ? ui("保存中…") : status === "offline" ? GUEST ? ui("连接中断，正在重试") : ui("已离线，改动会在重连后同步") : GUEST ? ui("只读") : ui("已保存到云端")}
            </span>
          </div>
        </nav>}
        <div className="topbar-right">
          <div className="peers">
            {hideAvatars && peers.length > 0 && <span className="peer-more" title={ui("所有者已隐藏访问者头像")}>{ui("{0} 人正在查看", peers.length)}</span>}
            {!hideAvatars && peers.slice(0, phone ? 2 : 5).map((p, i) => (
              <span key={i} className="peer" style={{ borderColor: p.color }}>
                <Avatar name={p.name} color={p.color} size={phone ? 36 : 26} title={ui("{0} 正在查看", p.name)} />
              </span>
            ))}
            {!hideAvatars && peers.length > (phone ? 2 : 5) && <span className="peer-more">+{peers.length - (phone ? 2 : 5)}</span>}
          </div>
          {!phone && !GUEST && <button className="btn primary share-btn" title={ui("分享")} onClick={() => setDialog("share")}>
            <I.share /><span>{ui("分享")}</span>
          </button>}
          {!phone && !GUEST && <button className="btn mode-btn" title={ui("切换文档模式")} aria-haspopup="menu" aria-expanded={!!modeMenu}
            aria-label={ui("切换文档模式，当前为{0}", reading ? ui("阅读") : suggesting ? ui("修订") : ui("编辑"))}
            onClick={(e) => setModeMenu(modeMenu ? null : e.currentTarget)}>
            {reading ? <I.doc /> : suggesting ? <I.suggest /> : <I.edit />}<span>{reading ? ui("阅读") : suggesting ? ui("修订") : ui("编辑")}</span><I.chevronDown size={12} />
          </button>}
          {!phone && suggestions.length > 0 && (
            <button className="btn suggest-count" title={ui("查看修订")} aria-label={ui("查看 {0} 条修订", suggestions.length)} onClick={(e) => setSuggestAnchor({ el: e.currentTarget, id: null })}>
              <I.suggest size={14} /><span>{ui("修订")}</span>{suggestions.length}
            </button>
          )}
          <button className={`icon-btn ${panel === "comments" ? "on" : ""}`} title={commentsTitle} aria-expanded={panel === "comments"}
            aria-label={unresolved ? ui("评论（{0} 条未解决）", unresolved) : commentsTitle}
            onClick={() => setPanel(panel === "comments" ? null : "comments")}>
            <I.comment />
            {unresolved > 0 && <span className="badge">{unresolved}</span>}
          </button>
          {!phone && !GUEST && <NoticeBell docId={doc.id} onOpen={actions.open} />}
          <button className="icon-btn" title={ui("更多")} aria-haspopup="menu" aria-expanded={!!more}
            onMouseDown={(e) => e.preventDefault()} onClick={(e) => setMore(more ? null : e.currentTarget)}>
            <I.more size={18} />
          </button>
          <span className="bar-divider" />
          <button className="icon-btn bar-search" title={ui("搜索文档")} onClick={actions.search}><I.search size={18} /></button>
          <button className="icon-btn bar-create" title={ui("新建")} onClick={(e) => actions.create(e.currentTarget)}><I.plus size={18} /></button>
          <span className="bar-user"><WhoAvatar who={visitor} size={30} /></span>
        </div>
      </header>
      {phone && status === "offline" && <div role="status" className={`pd-status ${status}`}>
        {GUEST ? ui("连接中断，正在重试") : ui("已离线，改动会在重连后同步")}
      </div>}

      <div className="doc-main">
        {strict && <Watermark visitor={visitor} />}
        <div
          className="doc-scroll"
          data-selection-tools={canvasWidth < 440 ? "wrap" : canvasWidth < 560 ? "compact" : undefined}
          {...backSwipe}
          ref={scrollerRef}
          onScroll={(e) => setShowTop(e.currentTarget.scrollTop > 400)}
        >
          {!extClosed && <ExtensionBanner names={extensions} onHelp={() => openHelp("compat")} onClose={() => setExtClosed(true)} />}
          {/* 飞书「转换为模板」后：顶栏下方通栏提示条 + 「使用该模板」 */}
          {doc.isTemplate && (
            <div className="tpl-banner" data-testid="template-banner">
              <I.template size={16} /> <span>{beforeAuthor}<b className="tpl-by">@{doc.createdBy ? whoName(doc.createdBy) : ui("未知")}</b>{afterAuthor}</span>
              <span className="spacer" />
              <button className="btn tpl-use" onClick={async () => {
                try {
                  const meta = await api.useDocTemplate(doc.id, doc.parentId ?? null);
                  actions.open(meta.id);
                } catch (e) {
                  toast(e instanceof Error ? e.message : ui("新建失败"), "error");
                }
              }}>{ui("使用该模板")}</button>
            </div>
          )}
          {shareFailed && !share && (
            <div className="read-only-banner" role="alert">
              <I.lock size={14} /> {ui("暂时无法确认权限，当前仅可阅读")}
              <button className="link-btn" onClick={refreshShare}>{ui("重试")}</button>
            </div>
          )}
          {share?.role === "view" && (
            <div className="read-only-banner" data-testid="read-only-banner">
              <I.lock size={14} /> {ui("你只有阅读权限")}
              {share?.owner && (requestedEdit ? <span>{ui("· 已向所有者申请编辑权限")}</span> : (
                <button className="link-btn" onClick={() => shareApi.request(doc.id, "edit").then(() => { setRequestedEdit(true); toast(ui("申请已发送")); }, (e) => toast(e.message, "error"))}>{ui("申请编辑权限")}</button>
              ))}
            </div>
          )}
          <Cover doc={doc} reading={reading} onUpdate={(p) => actions.update(doc.id, p)} />
          <div className={`doc-canvas ${full ? "full" : wide ? "wide" : ""} ${doc.cover ? "has-cover" : ""}`}>
            {inlineToc && (
              <div className="toc-col">
                <Outline editor={editor} title={doc.title} items={outline} scrollerRef={scrollerRef} numbered={numbered} onClose={() => setShowToc(false)} />
              </div>
            )}
            <div className="doc-body">
              <DocHeader doc={doc} reading={reading} canShare={canShare} onUpdate={(p) => actions.update(doc.id, p)}
                editor={editor} phone={phone}
                taskButton={tasks.length > 0 && (
                  <button className="doc-tasks-btn" title={ui("查看文档任务")} aria-expanded={panel === "tasks"}
                    onMouseDown={(e) => e.preventDefault()} onClick={toggleTasks}>
                    <I.task size={14} />{ui("任务")} {tasks.filter(({ task }) => task.done).length}/{tasks.length}
                  </button>
                )} />
              {phone && <VersionSwitcher doc={doc} docs={docs} reading={reading} onOpen={(id) => actions.open(id)} />}
              <DocEditor
                reading={reading}
                touchTools={touchTools}
                key={doc.id}
                docId={doc.id}
                provider={provider}
                visitor={visitor}
                docs={docs}
                onStatus={setStatus}
                onPeers={setPeers}
                onEditor={setEditor}
                onOpenDoc={actions.open}
                onActiveThread={(id) => {
                  setActiveThread(id);
                  setPending(null);
                }}
                commentApiRef={commentApiRef}
                onRequestComment={requestComment}
                canComment={canComment}
              />
              {!reading && (
                <EmptyDocTemplates
                  editor={editor}
                  onApply={(t) => {
                    const blank = !doc.title || doc.title === ui("未命名文档") || doc.title === "未命名文档" || doc.title === "无标题";
                    if (blank || (!doc.icon && t.icon)) {
                      void actions.update(doc.id, { ...(blank ? { title: t.name } : {}), ...(!doc.icon && t.icon ? { icon: t.icon } : {}) } as any);
                    }
                  }}
                  onMore={() => window.dispatchEvent(new CustomEvent("pac-docs-templates"))}
                />
              )}
              {!GUEST && <Backlinks docId={doc.id} onOpen={actions.open} />}
              <DocFooter
                threads={threads}
                commentApi={guardedCommentApi}
                visitor={visitor}
                likes={doc.likes ?? []}
                hideAvatars={hideAvatars}
                onLike={(liked) => actions.like(doc.id, liked)}
                activeId={activeThread}
                onActivate={setActiveThread}
              />
            </div>
            <div className={`comment-gutter ${showGutter ? "" : "hidden"} ${floatingComments ? "floating" : ""}`}>
              {showGutter && !phone && floatingComments && !pending && (
                <button className="icon-btn small dismiss-thread" title={ui("关闭评论")} onClick={() => setActiveThread(null)}><I.close /></button>
              )}
              {showGutter && (
                <CommentsColumn
                  phone={phone}
                  threads={threads}
                  activeId={activeThread}
                  onActivate={(id) => {
                    setActiveThread(id);
                    setPending(null);
                  }}
                  commentApi={guardedCommentApi}
                  visitor={visitor}
                  editor={editor}
                  pending={pending}
                  onPendingDone={() => setPending(null)}
                  tick={tick}
                />
              )}
            </div>
          </div>
        </div>
        {panel === "tasks" && editor && !GUEST && (
          <TasksPanel editor={editor} tasks={tasks} visitorId={visitor.id}
            onOpen={actions.open} docId={doc.id}
            editable={!reading && !suggesting && !!share?.role && !doc.trashedAt}
            onClose={() => setPanel(null)} />
        )}
        {panel === "comments" && (
          <CommentsPanel
            key={panelJump}
            notices={commentNotices}
            savingNotices={savingNotices}
            onNotices={updateCommentNotices}
            phone={phone}
            threads={threads}
            activeId={activeThread}
            onActivate={setActiveThread}
            commentApi={guardedCommentApi}
            visitor={visitor}
            onClose={() => { setPanel(null); if (phone) setActiveThread(null); }}
          />
        )}
        {findOpen && editor && <FindBar reading={reading} initialTab={findOpen} editor={editor} onClose={() => setFindOpen(false)} />}
        <div className="float-btns">
          {showTop && (
            <button className="float-btn" title={ui("回到顶部")} onClick={() => scrollerRef.current?.scrollTo({ top: 0, behavior: "smooth" })}>
              <I.arrowUp />
            </button>
          )}
          {!inlineToc && outline.length > 0 && (
            <button className="float-btn" title={ui("显示目录")} onClick={(e) => compactToc ? setTocMenu(tocMenu ? null : e.currentTarget) : setShowToc(true)}>
              <I.toc />
            </button>
          )}
          <button className="float-btn" title={ui("帮助")} aria-label={ui("帮助")} onClick={(e) => setHelpMenu(helpMenu ? null : e.currentTarget)}>
            <I.help />
          </button>
          {helpMenu && (
            <Menu anchor={helpMenu} onClose={() => setHelpMenu(null)} items={[
              { label: ui("帮助中心"), icon: <I.help />, onClick: () => openHelp("docs") },
              { label: ui("快捷键"), icon: <I.keyboard />, hint: `${MOD}+/`, onClick: () => setDialog("shortcuts") },
              { label: ui("画板常见问题"), icon: <I.doc />, onClick: () => openHelp("board") },
              { label: ui("浏览器兼容性"), icon: <I.doc />, onClick: () => openHelp("compat") },
              { label: ui("更新日志"), icon: <I.doc />, onClick: () => openHelp("changelog") },
            ]} />
          )}
        </div>
      </div>

      {phone && <div className="touch-tools" ref={setTouchTools} />}
      {tocMenu && phone && <PhoneOutline editor={editor} doc={doc} docs={docs} items={outline} scrollerRef={scrollerRef}
        onOpen={actions.open} onClose={() => setTocMenu(null)} />}
      {tocMenu && !phone && <Popover anchor={tocMenu} placement="bottom-end" className="toc-popup" onClose={() => setTocMenu(null)}>
        <Outline editor={editor} title={doc.title} items={outline} scrollerRef={scrollerRef} numbered={numbered} onClose={() => setTocMenu(null)} onJump={() => setTocMenu(null)} />
      </Popover>}
      {modeMenu && <Menu phoneTitle={phone ? ui("切换文档模式") : undefined} anchor={modeMenu} placement="bottom-end" onClose={() => setModeMenu(null)} items={[
        { label: ui("编辑"), icon: <I.edit />, checked: !reading && !suggesting, disabled: viewOnly, hint: viewOnly ? ui("无编辑权限") : undefined, onClick: () => { setSuggesting(false); setReading(false); } },
        { label: ui("修订"), icon: <I.suggest />, hint: viewOnly ? ui("无编辑权限") : ui("修改作为建议"), disabled: viewOnly, checked: !reading && suggesting, onClick: () => { setSuggesting(true); setReading(false); } },
        { label: ui("阅读"), icon: <I.doc />, checked: reading, onClick: () => setReading(true) },
      ]} />}
      {suggestAnchor && editor && (
        <Popover anchor={suggestAnchor.el} placement="bottom-end" onClose={() => setSuggestAnchor(null)}>
          <SuggestPanel
            items={suggestAnchor.id ? suggestions.filter((s) => s.id === suggestAnchor.id) : suggestions}
            threads={threads}
            canComment={canComment}
            onDiscuss={(s, thread) => {
              setSuggestAnchor(null);
              if (thread) return openThread(thread.id);
              const hit = discussionTarget(editor.state.doc, s.id);
              if (!hit) return toast(ui("修订已变化，请重新选择"), "info");
              revealPosition(editor.view, hit.from);
              requestComment({ ...hit, to: hit.from, suggestionId: s.id });
            }}
            canSettle={!reading && !GUEST && !!share?.role}
            onSettle={(accept, ids) => {
              if (reading || !editor.isEditable) return;
              // 只处理审阅面板里已经展示的修订，避免「全部接受」带上刚同步来的新建议。
              const shown = ids ? suggestions.filter((item) => ids.includes(item.id)) : suggestions;
              const current = new Map(listSuggestions(editor.state.doc).map((item) => [item.id, item]));
              if (!shown.length || shown.some((item) => JSON.stringify(current.get(item.id)) !== JSON.stringify(item))) {
                return toast(ui("修订已更新，请核对后重试"), "info");
              }
              const reviewed = shown.map((item) => item.id);
              settleSuggestions(editor.state, (tr) => dispatchReview(editor.view, tr, reviewed, accept), accept, reviewed);
              if (!ids || suggestAnchor.id || current.size === shown.length) setSuggestAnchor(null);
            }}
            onJump={(s) => {
              revealPosition(editor.view, s.from);
              editor.chain().setTextSelection(s.from).scrollIntoView().run();
            }}
          />
        </Popover>
      )}
      {more && <Menu phoneTitle={phone ? doc.title || ui("未命名文档") : undefined} anchor={more} items={moreItems} onClose={() => setMore(null)} placement="bottom-end" />}
      {dialog === "info" && <DocInfoModal doc={doc} editor={editor} commentCount={threads.length} onClose={() => setDialog(null)} />}
      {ownerDialog === "perms" && access && <PermissionsModal doc={doc} settings={access} onChange={setAccess} onClose={() => setOwnerDialog(null)} />}
      {ownerDialog === "transfer" && <TransferOwnerModal doc={doc} owner={access?.owner ?? null} onClose={() => setOwnerDialog(null)} />}
      {dialog === "share" && <ShareDialog doc={doc} canExport={can("export")} isFolder={docs.some((d) => d.parentId === doc.id)} onClose={() => { setDialog(null); refreshShare(); }} />}
      {dialog === "shortcuts" && <ShortcutsModal onClose={() => setDialog(null)} />}
      {dialog === "help" && <HelpCenter initial={helpTab} extensions={extensions} onClose={() => setDialog(null)} />}
      {dialog === "move" && <MoveModal doc={doc} docs={docs} onMove={(pid) => actions.move(doc.id, pid)} onClose={() => setDialog(null)} />}
      {dialog === "history" && canReadHistory && <HistoryPanel docId={doc.id} title={doc.title} onClose={() => setDialog(null)}
        phoneDoc={phone ? doc : undefined} editor={editor} viewOnly={viewOnly} />}
      {dialog === "mentions" && <MentionsModal docId={doc.id} editor={editor} onClose={() => setDialog(null)} />}
      {histComments && (
        <HistoryComments
          anchor={histComments}
          threads={threads}
          commentApi={guardedCommentApi}
          onOpen={openThread}
          onClose={() => setHistComments(null)}
        />
      )}
      {presenting && editor && <Presentation editor={editor} doc={doc} onClose={() => setPresenting(false)} />}
    </div>
  );
}

// ---------- 修订列表：逐条或全部接受 / 拒绝 ----------

function SuggestPanel({
  items,
  threads,
  canComment,
  onDiscuss,
  canSettle,
  onSettle,
  onJump,
}: {
  items: Suggestion[];
  threads: CommentThread[];
  canComment: boolean;
  onDiscuss: (s: Suggestion, thread?: CommentThread) => void;
  canSettle: boolean;
  onSettle: (accept: boolean, ids?: string[]) => void;
  onJump: (s: Suggestion) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const preview = (item: Suggestion, text: string) =>
    text.length > 120 && !expanded.has(item.id) ? text.slice(0, 120).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
  return (
    <div className="suggest-panel">
      <div className="suggest-panel-head">
        <b>{ui("修订 {0}", items.length)}</b>
        {canSettle && items.length > 1 && (
          <span>
            <button className="link-btn" onClick={() => onSettle(true)}>{ui("全部接受")}</button>
            <button className="link-btn danger" onClick={() => onSettle(false)}>{ui("全部拒绝")}</button>
          </span>
        )}
      </div>
      {items.length === 0 && <div className="muted suggest-empty">{ui("没有待处理的修订")}</div>}
      <div className="suggest-list">
        {items.map((s) => {
          const thread = threads.find((t) => t.suggestionId === s.id && !t.resolved)
            ?? threads.find((t) => t.suggestionId === s.id);
          return (
          <div className="suggest-item" key={s.id} onClick={() => onJump(s)}>
            <div className="suggest-meta">
              <button className="suggest-who" title={ui("定位到正文")}>{s.byId ? memberName({ id: s.byId, label: s.by }) : s.by}</button>
              {s.at && <span className="muted">{relTime(s.at)}</span>}
            </div>
            {s.deleted && (
              <div className="suggest-line">{ui("删除")} <del>{preview(s, s.deleted)}</del></div>
            )}
            {s.inserted && (
              <div className="suggest-line">{s.deleted ? ui("替换为") : ui("插入")} <ins>{preview(s, s.inserted)}</ins></div>
            )}
            {(s.inserted.length > 120 || s.deleted.length > 120) && (
              <button className="link-btn suggest-expand" aria-expanded={expanded.has(s.id)} onClick={(e) => {
                e.stopPropagation();
                const next = new Set(expanded);
                if (next.has(s.id)) next.delete(s.id);
                else next.add(s.id);
                setExpanded(next);
              }}>{expanded.has(s.id) ? ui("收起") : ui("展开完整修订")}</button>
            )}
            {s.formats.length > 0 && <div className="suggest-line">{ui("设置格式：{0}", s.formats.join(listSeparator))}</div>}
            {s.blocks.length > 0 && (
              <div className="suggest-line">
                {s.blocks.map((b, i) => (
                  <span key={i} className={`suggest-chip ${b.kind}`}>{b.kind === "ins" ? ui("新增{0}", BLOCK_NAMES[b.type] ?? b.type) : ui("删除{0}", BLOCK_NAMES[b.type] ?? b.type)}</span>
                ))}
              </div>
            )}
            {(thread || canComment) && <button className="link-btn suggest-discuss" onClick={(e) => {
              e.stopPropagation();
              onDiscuss(s, thread);
            }}>
              <I.comment size={14} /> {thread ? ui("查看讨论（{0}）", thread.messages.length) : ui("讨论修订")}
            </button>}
            {canSettle && (
              <div className="suggest-actions">
                <button className="btn small primary" onClick={(e) => { e.stopPropagation(); onSettle(true, [s.id]); }}>
                  <I.check size={12} /> {ui("接受")}
                </button>
                <button className="btn small" onClick={(e) => { e.stopPropagation(); onSettle(false, [s.id]); }}>
                  <I.close size={12} /> {ui("拒绝")}
                </button>
              </div>
            )}
          </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- 双向链接：引用了当前文档的文档 ----------

function Backlinks({ docId, onOpen }: { docId: string; onOpen: (id: string, blockId?: string | null) => void }) {
  const [list, setList] = useState<Backlink[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let request = 0;
    const load = () => {
      const seq = ++request;
      api.getBacklinks(docId).then((l) => {
        if (seq === request) setList(l);
      }, () => { if (seq === request) setList([]); });
    };
    load();
    const off = subscribeDocs("tree", load);
    window.addEventListener("focus", load);
    return () => {
      request++;
      off();
      window.removeEventListener("focus", load);
    };
  }, [docId]);
  if (!list.length) return null;
  return (
    <section className="backlinks" aria-label={ui("双向链接")}>
      <button className="backlinks-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <I.backlink size={14} />
        <span>{ui("{0} 篇文档引用了当前文档", list.length)}</span>
        <I.chevronDown size={12} className={open ? "rot180" : ""} />
      </button>
      {open && (
        <ul className="backlinks-list">
          {list.map((b) => (
            <li key={b.docId}>
              <button className="backlink-doc" onClick={() => onOpen(b.docId)}>
                <span className="backlink-icon">{b.icon ?? <I.docBlue size={14} />}</span>
                <span className="backlink-title">{b.title || ui("未命名文档")}</span>
                <span className="muted small">{relTime(b.updatedAt)}</span>
              </button>
              {b.refs.map((r) => (
                <button key={r.blockId + "/" + (r.topicId ?? "")} className="backlink-ref" onClick={() => onOpen(b.docId, blockAnchor(r.blockId, r.topicId))}>
                  {r.snippet || ui("（引用）")}
                </button>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------- 封面 ----------

function Cover({ doc, reading, onUpdate }: { doc: DocMeta; reading: boolean; onUpdate: (p: Partial<DocMeta>) => void }) {
  const [reposition, setReposition] = useState<number | null>(null);
  const drag = useRef<{ y: number; start: number; travel: number } | null>(null);
  const style = coverStyle(doc.cover, (reading ? null : reposition) ?? doc.coverY ?? 50);
  if (!style) return null;
  const isImage = !/^gradient:/.test(doc.cover ?? "");
  return (
    <div
      className={`doc-cover ${!reading && reposition !== null ? "repositioning" : ""}`}
      style={style}
      onPointerDown={(e) => {
        if (reading || reposition === null || !e.isPrimary || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        // 精选图统一为 3:1。按图片被裁去的高度换算位移，窄屏也能上下调整。
        const travel = doc.cover?.startsWith("art:") ? Math.max(44, el.clientWidth / 3 - el.clientHeight) : 300;
        drag.current = { y: e.clientY, start: reposition, travel };
      }}
      onPointerMove={(e) => {
        if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const dy = e.clientY - drag.current.y;
        setReposition(Math.max(0, Math.min(100, drag.current.start - (dy * 100) / drag.current.travel)));
      }}
      onLostPointerCapture={() => { drag.current = null; }}
    >
      {reading ? null : reposition !== null ? (
        <div className="cover-actions show">
          <span className="cover-tip">{ui("拖动图片调整位置")}</span>
          <button
            onClick={() => {
              onUpdate({ coverY: Math.round(reposition) });
              setReposition(null);
            }}
          >
            {ui("保存位置")}
          </button>
          <button onClick={() => setReposition(null)}>{ui("取消")}</button>
        </div>
      ) : (
        <div className="cover-actions">
          <CoverMenuButton
            current={doc.cover}
            isImage={isImage}
            onUpdate={onUpdate}
            onReposition={() => setReposition(doc.coverY ?? 50)}
          />
        </div>
      )}
    </div>
  );
}

function CoverMenuButton({ current, isImage, onUpdate, onReposition }: {
  current?: string;
  isImage: boolean;
  onUpdate: (patch: Partial<DocMeta>) => void;
  onReposition: () => void;
}) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={btnRef}
        aria-expanded={!!(menu || picker)}
        onClick={(e) => {
          if (picker) setPicker(null);
          else setMenu(menu ? null : e.currentTarget);
        }}
      >
        <I.image size={14} /> {ui("编辑封面")}
      </button>
      {menu && (
        <Menu
          anchor={menu}
          placement="bottom-end"
          onClose={() => setMenu(null)}
          items={[
            { label: ui("选择图片"), icon: <I.image />, onClick: () => setPicker(btnRef.current) },
            ...(isImage ? [{ label: ui("调整图片位置"), icon: <I.move />, onClick: onReposition }] : []),
            { label: ui("移除封面"), icon: <I.trash />, onClick: () => onUpdate({ cover: null, coverY: null } as any) },
          ]}
        />
      )}
      {picker && (
        <Popover anchor={picker} onClose={() => setPicker(null)} placement="bottom-end">
          <CoverPicker
            current={current}
            onPick={(cover) => {
              onUpdate({ cover, coverY: 50 });
              setPicker(null);
            }}
            onRemove={() => {
              onUpdate({ cover: null, coverY: null } as any);
              setPicker(null);
            }}
          />
        </Popover>
      )}
    </>
  );
}

function CoverPicker({ current, onPick, onRemove }: {
  current?: string;
  onPick: (cover: string) => void;
  onRemove: () => void;
}) {
  const [tab, setTab] = useState<"official" | "upload">("official");
  const [busy, setBusy] = useState(false);
  const pickRandom = () => {
    const pool = [...COVER_ART.map((a) => a.cover), ...COVER_PRESETS.map((_, i) => `gradient:${i}`)];
    const choices = pool.length > 1 ? pool.filter((c) => c !== current) : pool;
    onPick(choices[Math.floor(Math.random() * choices.length)]);
  };
  return (
    <div className="cover-picker">
      <div className="cover-picker-head">
        <div className="cover-picker-tabs">
          <button type="button" className={tab === "official" ? "on" : ""} onClick={() => setTab("official")}>
            {ui("官方图库")}
          </button>
          <button type="button" className={tab === "upload" ? "on" : ""} onClick={() => setTab("upload")}>
            {ui("本地上传")}
          </button>
        </div>
        <div className="cover-picker-ops">
          <button type="button" className="btn small" onClick={pickRandom}>
            {ui("随机")}
          </button>
          <button type="button" className="btn small" onClick={onRemove}>
            {ui("移除")}
          </button>
        </div>
      </div>
      {tab === "official" ? (
        <>
          <div className="palette-title">{ui("精选封面")}</div>
          <div className="cover-grid cover-art">
            {COVER_ART.map(({ cover, title, thumbnail }) => (
              <button key={cover} title={title} aria-label={title} aria-pressed={current === cover}
                onClick={() => onPick(cover)} style={{ backgroundImage: `url("${thumbnail}")` }} />
            ))}
          </div>
          <div className="palette-title">{ui("渐变")}</div>
          <div className="cover-grid">
            {COVER_PRESETS.map((c, i) => (
              <button key={i} aria-label={ui("渐变 {0}", i + 1)} aria-pressed={current === `gradient:${i}`} style={{ background: c }} onClick={() => onPick(`gradient:${i}`)} />
            ))}
          </div>
        </>
      ) : (
        <div className="cover-upload-pane">
          <label className="btn primary block upload-btn">
            <I.upload size={14} /> {busy ? ui("上传中…") : ui("选择本地图片")}
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setBusy(true);
                try {
                  const { url } = await api.uploadAsset(f);
                  onPick(url);
                } catch {
                  toast(ui("上传失败"), "error");
                } finally {
                  setBusy(false);
                }
              }}
            />
          </label>
          <div className="muted small">{ui("建议宽度 1500 像素以上")}</div>
        </div>
      )}
    </div>
  );
}

// ---------- 图标 + 标题 + 文档信息 ----------

const randomOf = <T,>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];

function DocHeader({ doc, reading, canShare, onUpdate, editor, phone, taskButton }: {
  doc: DocMeta; reading: boolean; canShare: boolean; onUpdate: (p: Partial<DocMeta>) => Promise<void>;
  editor: Editor | null; phone: boolean; taskButton: React.ReactNode;
}) {
  const source = canShare ? appSource(doc.source) : null;
  // 飞书：未命名的文档标题栏留空，显示「请输入标题」（「无标题」是旧数据里的默认名）
  const untitled = (t: string) => !t || t === ui("未命名文档") || t === "未命名文档" || t === "无标题";
  const [title, setTitle] = useState(untitled(doc.title) ? "" : doc.title);
  const [iconPicker, setIconPicker] = useState<HTMLElement | null>(null);
  const dirtyTitle = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (!dirtyTitle.current) setTitle(untitled(doc.title) ? "" : doc.title);
  }, [doc.title, doc.id]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    const resize = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    resize();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      resize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [title, doc.fontSize]);
  // 新建的空文档：光标直接落在标题上
  useEffect(() => {
    if (untitled(doc.title)) {
      const age = Date.now() - new Date(doc.createdAt).getTime();
      if (age < 5000 && !reading) {
        const focus = setTimeout(() => {
          if (document.activeElement === document.body) ref.current?.focus();
        }, 50);
        return () => clearTimeout(focus);
      }
    }
  }, [doc.id]);
  const save = (v: string) => {
    clearTimeout(timer.current);
    if (!dirtyTitle.current || reading) return;
    dirtyTitle.current = false;
    const next = v.trim() || ui("未命名文档");
    if (next !== doc.title) onUpdate({ title: next });
  };
  return (
    <div className={`doc-head ${doc.icon ? "has-icon" : ""}`}>
      {doc.icon && (
        <button disabled={reading} className="doc-big-icon" onClick={(e) => setIconPicker(e.currentTarget)} title={ui("更换图标")}>
          {phone && ["🗓️", "📅", "🗓"].includes(doc.icon) ? <I.calendar size={38} /> : doc.icon}
        </button>
      )}
      <div className="doc-head-actions">
        {!doc.icon && (
          <button onClick={() => onUpdate({ icon: randomOf(EMOJI_GROUPS[0].list) } as any)}>
            <I.smile size={14} /> {ui("添加图标")}
          </button>
        )}
        {!doc.cover && (
          <button onClick={() => onUpdate({ cover: randomOf(COVER_ART).cover, coverY: 50 })}>
            <I.image size={14} /> {ui("添加封面")}
          </button>
        )}
      </div>
      <textarea
        ref={ref}
        className="doc-title"
        readOnly={reading}
        enterKeyHint="next"
        aria-label={ui("文档标题")}
        rows={1}
        placeholder={ui("请输入标题")}
        value={title}
        onChange={(e) => {
          dirtyTitle.current = true;
          const v = e.target.value.replace(/\n/g, "");
          setTitle(v);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => save(v), 600);
        }}
        onBlur={(e) => save(e.target.value)}
        onKeyDown={(e) => {
          if (reading || e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            save(title);
            editor?.chain().focus("start").run();
          }
          if (e.key === "ArrowDown") {
            editor?.chain().focus("start").run();
          }
        }}
      />
      <div className="doc-meta" hidden={!phone && !!doc.hideInfo && !source}>
        {!doc.hideInfo && (phone ? <>
          {doc.createdBy && <span>{whoName(doc.createdBy)}　·</span>}
          <time dateTime={doc.updatedAt} title={relTime(doc.updatedAt)}>{ui("{0} 更新", hmTime(doc.updatedAt))}</time>
        </> : <DocByline doc={doc} />)}
        {!doc.hideInfo && taskButton}
        {phone && <>
          <ClassTag level={doc.classification} small />
          <button className="pd-button pd-star" title={doc.starred ? ui("取消收藏") : ui("收藏")}
            aria-pressed={!!doc.starred} onClick={() => onUpdate({ starred: !doc.starred })}>
            {doc.starred ? <I.starFill size={20} /> : <I.star size={20} />}
          </button>
        </>}
        {source && window.parent !== window && (
          <button
            type="button"
            className="btn doc-source"
            title={ui("打开来源的当前内容，引用版本可能已变更")}
            onClick={(event) => {
              if (!event.nativeEvent.isTrusted) return;
              const host = createPacAppBridge({ appId: "pac.docs" });
              try {
                if (!host.openSource(source)) toast(ui("无法打开来源，请在 PAC 中重试"));
              } finally {
                host.dispose();
              }
            }}
          >
            <I.link size={14} />
            {ui("打开来源")}{source.appId === "pac.sheets" ? ui("表格") : source.appId === "pac.docs" ? ui("文档") : ui("日程")}
            {source.range && ` ${source.range}`}
            {source.revision && " " + ui("· 引用版本 {0}", String(source.revision).slice(0, 10))}
          </button>
        )}
      </div>
      {iconPicker && (
        <Popover anchor={iconPicker} onClose={() => setIconPicker(null)}>
          <EmojiPicker
            onPick={(e) => {
              onUpdate({ icon: e } as any);
              setIconPicker(null);
            }}
            onRemove={() => {
              onUpdate({ icon: null } as any);
              setIconPicker(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

// ---------- 查找替换 ----------

function FindBar({ editor, reading, initialTab = "find", onClose }: {
  editor: Editor;
  reading: boolean;
  initialTab?: "find" | "replace";
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"find" | "replace">(reading ? "find" : initialTab);
  useEffect(() => {
    setTab(reading ? "find" : initialTab);
  }, [initialTab, reading]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [range] = useState(() => {
    const sel = domSelection(editor) ?? editor.state.selection;
    return sel.from < sel.to ? { from: sel.from, to: sel.to } : null;
  });
  const [q, setQ] = useState(() => range && range.to - range.from <= 100
    ? editor.state.doc.textBetween(range.from, range.to, " ") : "");
  const [replace, setReplace] = useState("");
  const [caseSensitive, setCase] = useState(false);
  const [onlySelection, setOnlySelection] = useState(false);
  const [, force] = useState(0);
  useLayoutEffect(() => {
    const upd = () => force((n) => n + 1);
    editor.on("transaction", upd);
    setFind(editor.view, { open: true, selection: range });
    return () => {
      editor.off("transaction", upd);
      if (editor.isDestroyed) return;
      const state = findState(editor.state);
      const hit = state.matches[state.index];
      if (hit) revealPosition(editor.view, hit.from);
      setFind(editor.view, { open: false, query: "", selection: null, onlySelection: false });
    };
  }, [editor, range]);
  useLayoutEffect(() => {
    setFind(editor.view, { query: q, caseSensitive, onlySelection, index: 0 });
  }, [editor, q, caseSensitive, onlySelection]);
  const st = findState(editor.state);
  const current = st.matches[st.index];
  useLayoutEffect(() => {
    if (!current) return;
    const hit = editor.view.dom.querySelector(".find-hit.current");
    hit?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [editor, current]);
  const go = (delta: number) => {
    if (!st.matches.length) return;
    const index = (st.index + delta + st.matches.length) % st.matches.length;
    setFind(editor.view, { index });
  };
  const applyReplace = (all: boolean) => {
    if (reading || !editor.isEditable || !current) return;
    const { state, view } = editor;
    if (st !== findState(state)) return;
    const matches = all ? st.matches : [current];
    if (matches.some((hit) => touchesSuggestion(state.doc, hit))) {
      return toast(ui("匹配范围内有待处理的修订，请先确认修订"));
    }
    const tr = state.tr;
    replaceMatches(tr, matches, replace);
    dispatchSeparately(view, tr);
    if (all) return toast(ui("已替换 {0} 处", matches.length));
    const next = findState(editor.state).matches;
    const end = tr.mapping.map(current.to);
    setFind(view, { index: Math.max(0, next.findIndex((m) => m.from >= end)) });
  };
  return (
    <div className="find-bar">
      <div className="find-head">
        <div className="find-tabs">
          <button type="button" className={tab === "find" ? "on" : ""} onClick={() => setTab("find")}>
            {ui("查找")}
          </button>
          {!reading && (
            <button type="button" className={tab === "replace" ? "on" : ""} onClick={() => setTab("replace")}>
              {ui("替换")}
            </button>
          )}
        </div>
        <button type="button" className="icon-btn small" title={ui("关闭 Esc")} onClick={onClose}>
          <I.close size={14} />
        </button>
      </div>
      <div className="find-row">
        <div className="find-input">
          <I.search size={14} />
          <input
            autoFocus
            placeholder={ui("在文档内查找")} maxLength={1000}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === "Enter") go(e.shiftKey ? -1 : 1);
            }}
          />
          <span className="find-count" aria-live="polite">{q && st.matches.length ? `${st.index + 1}/${st.matches.length}` : "0/0"}</span>
          <button type="button" className={`icon-btn small text ${caseSensitive ? "on" : ""}`} title={ui("区分大小写")} aria-pressed={caseSensitive} onClick={() => setCase((c) => !c)}>
            Aa
          </button>
        </div>
      </div>
      {range && <label className="find-limit">
        <input type="checkbox" checked={onlySelection} disabled={!st.selection && !onlySelection}
          onChange={(e) => setOnlySelection(e.target.checked)} />
        {ui("仅在选中范围内查找")}
      </label>}
      {range && !st.selection && <div className="find-stale" role="status">{ui("原选区已变化，请关闭查找后重新选择。")}</div>}
      {!reading && tab === "replace" && (
        <div className="find-replace-field">
          <div className="find-label">{ui("替换为")}</div>
          <div className="find-row">
            <div className="find-input">
              <input
                placeholder={ui("请输入文字")}
                aria-label={ui("替换为")}
                value={replace}
                onChange={(e) => setReplace(e.target.value)}
                onKeyDown={(e) => {
                  if (!e.nativeEvent.isComposing && e.key === "Enter") applyReplace(false);
                }}
              />
            </div>
          </div>
        </div>
      )}
      <div className="find-actions">
        <button type="button" className="btn small" disabled={!st.matches.length} title={ui("上一处 ⇧Enter")} onClick={() => go(-1)}>
          {ui("上一处")}
        </button>
        <button type="button" className="btn small" disabled={!st.matches.length} title={ui("下一处 Enter")} onClick={() => go(1)}>
          {ui("下一处")}
        </button>
        {!reading && tab === "replace" && (
          <>
            <button type="button" className="btn small" disabled={!st.matches.length} onClick={() => applyReplace(false)}>
              {ui("替换")}
            </button>
            <button type="button" className="btn small primary" disabled={!st.matches.length} onClick={() => applyReplace(true)}>
              {ui("全部替换")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
