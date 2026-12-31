import { ui, uiLocale } from "./i18n.js";
// 左侧导航：主页、收藏、回收站、置顶文档、最近访问和我的文档库。
// 地址：?doc=<id>[#block-<id>] 打开文档；?view=home|library|starred|trash 打开列表页。

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, url, subscribeDocs, type DocMeta, type Visitor } from "./api.js";
import { copyDocumentLink, memberEntry } from "./documentLinks.js";
import { anchorHash, readAnchor, splitTarget } from "../shared/links.js";
import { DocTree } from "./DocTree.js";
import { MyTasks, MyTasksButton } from "./MyTasks.js";
import { NoticeBell } from "./Notices.js";
import { LibraryHeading, openMode } from "./settings.js";
import { DocPreview, DocSession, prepareConnection, prepareEditor } from "./DocSession.js";
import type { DocActions } from "./DocPage.js";
import { SearchModal, TemplatesModal, MoveModal, DocIcon } from "./Dialogs.js";
import { NoAccess, shareApi, type ShareView } from "./sharing.js";
import { GUEST } from "./guest.js";
import { CompatBanner, HelpCenter } from "./help.js";
import { I } from "./icons.js";
import { Toasts, toast, confirmDialog, promptDialog, Modal, Menu, Popover, relTime, fullTime, MOD, type MenuEntry } from "./ui.js";
import { WhoAvatar, whoName, whoTitle } from "./agents.js";
import { coverStyle, type Template } from "./data.js";
import { LibraryImport, mapFileTypes } from "@t3tools/pac-mindmap/library";
import { createMindmapData, createMindnoteData, createWhiteboardData } from "./boardSeed.js";
import { pref } from "./prefs.js";
import { cachedPins, savePins, cachedDocs, cachedTarget, saveDocs, saveTarget } from "./cache.js";
import { useDocsLayout } from "./touch.js";
import { PhoneCards, PhoneLibrary, PhoneListStatus, type PhoneOrder } from "./PhoneLibrary.js";

// opening 保留原始目标，确认前只读展示上次缓存的文档。
type View = { kind: "home" | "library" | "starred" | "trash" } | { kind: "doc"; id: string }
  | { kind: "opening"; target: string; id: string | null; failed?: boolean };

/** 文件页 / Agent 打开时带来的目标：文档 id，或镜像里的 .md 路径。 */
function openTarget(): string | null {
  const params = new URL(window.location.href).searchParams;
  return params.get("pac_target") ?? params.get("target");
}

// 应用内链接可以指到某一块（id#block-…）。首屏就换成平常的「目标 + 锚点」，后面只有一种写法。
{
  const target = openTarget();
  const split = target ? splitTarget(target) : null;
  if (split?.blockId) {
    const u = new URL(window.location.href);
    u.searchParams.delete("target");
    u.searchParams.set("pac_target", split.target);
    u.hash = anchorHash(split.blockId);
    history.replaceState(null, "", u);
  }
}

// Only the initial server response can confirm a target. Never reuse it on navigation.
function readOpeningDoc(): DocMeta | null {
  const raw = document.getElementById("pac-opening-doc")?.textContent;
  if (!raw) return null;
  try {
    const { target, doc } = JSON.parse(raw) as { target: string; doc: DocMeta };
    const requested = openTarget() ?? new URL(location.href).searchParams.get("doc");
    return target === requested ? doc : null;
  } catch {
    return null;
  }
}

const openingDoc = readOpeningDoc();

/** 有打开目标时，第一帧即可显示相应的只读预览。 */
function initialView(docs: DocMeta[]): View {
  if (openingDoc) return { kind: "doc", id: openingDoc.id };
  const target = openTarget();
  if (!target) return readLocation();
  const id = docs.some((d) => d.id === target) ? target : cachedTarget(target);
  return { kind: "opening", target, id };
}

function readLocation(): View {
  const params = new URL(window.location.href).searchParams;
  const doc = params.get("doc");
  if (doc) return { kind: "doc", id: doc };
  const v = params.get("view");
  if (v === "library" || v === "starred" || v === "trash") return { kind: v };
  return { kind: "home" };
}

function writeLocation(view: View, push: boolean, hash = "") {
  const u = new URL(window.location.href);
  u.searchParams.delete("pac_target");
  u.searchParams.delete("target");
  u.searchParams.delete("doc");
  u.searchParams.delete("view");
  if (view.kind === "doc") u.searchParams.set("doc", view.id);
  else if (view.kind === "opening") u.searchParams.set("pac_target", view.target);
  else if (view.kind === "library" || view.kind === "starred" || view.kind === "trash") u.searchParams.set("view", view.kind);
  u.hash = hash;
  if (u.toString() === window.location.href) return;
  if (push) history.pushState(null, "", u);
  else history.replaceState(null, "", u);
}

const RECENT_LIMIT = 4;
const listOrder = new Intl.Collator(uiLocale, { numeric: true });

// Consume the HTML fetch preloads while React mounts. Later refreshes always read fresh data.
function firstRead<T>(read: () => Promise<T>) {
  let pending: Promise<T> | undefined = read();
  void pending.catch(() => {}); // The caller handles a failure once mounted.
  return () => {
    const result = pending;
    pending = undefined;
    return result ?? read();
  };
}

const readList = firstRead(api.listDocs);
const readVisitor = firstRead(api.me);

export function App() {
  // 有服务端确认的目标就先同步正文，完整目录在后台刷新。
  const [docs, setDocs] = useState<DocMeta[]>(() => openingDoc ? [openingDoc] : cachedDocs());
  const [loaded, setLoaded] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [visitorState, setVisitorState] = useState<"loading" | "failed" | "ready">("loading");
  const phonePositions = useRef(new Map<string, number>());
  const [phoneList, setPhoneList] = useState(true);
  const [phoneOrder, setPhoneOrder] = useState<PhoneOrder>("default");
  const [view, setView] = useState<View>(() => initialView(docs));
  const viewRef = useRef(view);
  viewRef.current = view;
  const [visitor, setVisitor] = useState<Visitor>({ kind: "user", id: "local", label: ui("访客") });
  const [canShare, setCanShare] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const { compact, phone } = useDocsLayout();
  const [homeTab, setHomeTab] = useState("recent");
  const sourceList = useRef<View>({ kind: "home" });
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [recentsOpen, setRecentsOpen] = useState(true);
  const [allRecents, setAllRecents] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(true);
  const [pins, setPins] = useState(cachedPins);
  const [desktopCollapsed, setDesktopCollapsed] = useState(() => {
    try {
      return localStorage.getItem("docs-sidebar") === "0";
    } catch {
      return false;
    }
  });
  const currentId = view.kind === "doc" || view.kind === "opening" ? view.id : null;
  const current = currentId ? docs.find((d) => d.id === currentId) : undefined;
  const folder = current?.isFolder && view.kind === "doc" ? current : null;
  // 打开文件只切换右侧内容。宽屏侧栏和窄屏抽屉各自保留用户的选择。
  const collapsed = GUEST || (compact ? !drawer : desktopCollapsed);
  const setCollapsed = (value: boolean) => compact ? setDrawer(!value) : setDesktopCollapsed(value);
  const [sidebarW, setSidebarW] = useState(() => {
    try {
      return Number(localStorage.getItem("docs-sidebar-w")) || 260;
    } catch {
      return 260;
    }
  });
  const [modal, setModal] = useState<"search" | "templates" | "my-tasks" | null>(null);
  const importParent = useRef<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [shortcutting, setShortcutting] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSel, setBatchSel] = useState<Set<string>>(new Set());
  const [batchMoving, setBatchMoving] = useState(false);
  useEffect(() => {
    setBatchSel((s) => {
      if (!s.size) return s;
      const ids = new Set(docs.map((d) => d.id));
      const next = new Set([...s].filter((id) => ids.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [docs]);
  const [compatHelp, setCompatHelp] = useState(false);
  const [newMenu, setNewMenu] = useState<HTMLElement | null>(null);
  // 列表已有缓存时，不必等后台刷新完成再准备编辑器。
  const needsEditor = view.kind === "opening" || (view.kind === "doc" && !folder);
  const warmEditor = needsEditor || docs.length > 0 || !!newMenu || modal === "templates";
  useEffect(() => {
    if (warmEditor) prepareEditor();
  }, [warmEditor]);
  const [focusBlock, setFocusBlock] = useState<{ blockId: string; nonce: number } | null>(null);
  const [outsideFile, setOutsideFile] = useState<string | null>(null);
  const [outsideText, setOutsideText] = useState<string | null>(null);
  const [fileError, setFileError] = useState("");
  const importRef = useRef<HTMLInputElement>(null);
  const [mapImport, setMapImport] = useState<{ file: File; parentId: string | null }>();
  const chooseImport = (accept = ".md,.markdown,.docx,.txt," + mapFileTypes, parentId: string | null = null) => {
    if (!importRef.current) return;
    importParent.current = parentId;
    importRef.current.accept = accept;
    importRef.current.click();
  };

  const listRequest = useRef(0);
  const latestList = useRef({ request: 0, docs });
  const refresh = useCallback(async () => {
    const request = ++listRequest.current;
    setListFailed(false);
    const list = await readList().catch((error) => {
      if (request === listRequest.current) setListFailed(true);
      throw error;
    });
    if (request < latestList.current.request) return latestList.current.docs;
    latestList.current = { request, docs: list };
    setDocs(list);
    setListFailed(false);
    setLoaded(true);
    saveDocs(list);
    return list;
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("docs-sidebar", desktopCollapsed ? "0" : "1");
      localStorage.setItem("docs-sidebar-w", String(sidebarW));
    } catch {}
  }, [desktopCollapsed, sidebarW]);

  useEffect(() => subscribeDocs("tree", () => void refresh().catch(() => undefined)), [refresh]);

  // 访客身份由网关签发，电脑重启后会失效，这时重新打开同一个地址就会换一个新的。一分钟最多一次，避免反复刷新。
  useEffect(() => {
    if (!GUEST) return;
    const check = async () => {
      if (document.hidden) return;
      const response = await fetch(url("api/me"), { cache: "no-store" }).catch(() => null);
      if (response?.ok) return void refresh().catch(() => undefined);
      const key = "pac-docs-public-reload";
      if (response?.status !== 401 || Date.now() - Number(sessionStorage.getItem(key)) < 60000) return;
      sessionStorage.setItem(key, String(Date.now()));
      location.reload();
    };
    const timer = setInterval(() => void check(), 30000);
    const visible = () => void check();
    document.addEventListener("visibilitychange", visible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [refresh]);

  /** 最近一次导航：宿主连续切换、或解析途中用户自己点走了，只认最后一个。 */
  const targetSeq = useRef(0);
  const docsRef = useRef(docs);
  docsRef.current = docs;

  const go = useCallback((v: View, push = true, blockId?: string | null) => {
    targetSeq.current++;
    const previous = viewRef.current;
    if (v.kind === "doc" && (previous.kind === "home" || previous.kind === "library" ||
      previous.kind === "starred" || (previous.kind === "doc" && docsRef.current.some((d) => d.id === previous.id && d.isFolder)))) {
      sourceList.current = previous;
    }
    setDrawer(false);
    setOutsideFile(null);
    setView(v);
    writeLocation(v, push, anchorHash(blockId));
    setFocusBlock(blockId ? { blockId, nonce: Date.now() } : null);
  }, []);
  // 从文档库、主页、收藏、搜索打开：按「文档打开方式」在当前页或新标签页打开
  const openDoc = useCallback((id: string, blockId?: string | null) => {
    if (!phone && openMode() === "new") {
      const u = new URL(window.location.href);
      u.search = "";
      u.hash = anchorHash(blockId);
      u.searchParams.set("doc", id);
      if (window.open(u.toString(), "_blank")) return;
    }
    go({ kind: "doc", id }, true, blockId);
  }, [go, phone]);
  // 打开文件页 / Agent 给的目标。不是已知文档 id 时，路径解析和文档列表一起请求，省一个来回。
  const openFileTarget = useCallback(async (fileTarget: string, push: boolean, blockId: string | null = null) => {
    setDrawer(false);
    sourceList.current = { kind: "home" };
    setFocusBlock(blockId ? { blockId, nonce: Date.now() } : null);
    const seq = ++targetSeq.current;
    const known = docsRef.current.some((d) => d.id === fileTarget);
    const hash = push ? anchorHash(blockId) : location.hash;
    setOutsideFile(null);
    // A live tree already confirmed this id in this session, just like a sidebar click.
    // A localStorage entry alone must never take this path.
    if (latestList.current.request > 0 && latestList.current.docs.some((d) => d.id === fileTarget)) {
      const next: View = { kind: "doc", id: fileTarget };
      setView(next);
      writeLocation(next, push, hash);
      void refresh().catch(() => undefined);
      return;
    }
    const shown = known ? fileTarget : cachedTarget(fileTarget);
    const preview: View = { kind: "opening", target: fileTarget, id: shown };
    setView(preview);
    writeLocation(preview, push, hash);
    // Overlap the transport handshake with verification, without joining an unconfirmed document.
    prepareConnection();
    const lookup = known ? null : api.resolveTarget(fileTarget).catch(() => null);
    const list = await refresh().catch(() => null);
    if (seq !== targetSeq.current) return;
    const direct = list?.some((doc) => doc.id === fileTarget);
    const hit = direct ? null : await (lookup ?? api.resolveTarget(fileTarget).catch(() => null));
    if (seq !== targetSeq.current) return;
    const id = direct ? fileTarget : hit?.docId;
    if (list && (id || (hit && !hit.outside))) {
      if (!direct && id) saveTarget(fileTarget, id);
      const next: View = { kind: "doc", id: id ?? fileTarget };
      setView(next);
      writeLocation(next, false, hash);
    } else if (hit?.outside && list) {
      saveTarget(fileTarget, null);
      setOutsideText(null);
      setFileError("");
      setOutsideFile(fileTarget);
    } else {
      setView({ ...preview, failed: true });
    }
  }, [refresh]);

  useEffect(() => {
    const pop = () => {
      setDrawer(false);
      const blockId = readAnchor(location.hash);
      setFocusBlock(blockId ? { blockId, nonce: Date.now() } : null);
      const target = openTarget();
      if (target) void openFileTarget(target, false, blockId);
      else {
        targetSeq.current++;
        setOutsideFile(null);
        setView(readLocation());
      }
    };
    window.addEventListener("popstate", pop);
    return () => { targetSeq.current++; window.removeEventListener("popstate", pop); };
  }, [openFileTarget]);

  const loadVisitor = useCallback(() => {
    setVisitorState("loading");
    void readVisitor().then((me) => {
      setVisitor(me.visitor);
      setCanShare(me.canShare === true && me.visitor.kind === "user");
      setVisitorState("ready");
    }).catch(() => {
      setCanShare(false);
      setVisitorState("failed");
    });
  }, []);

  // 启动：文件页传进来的 pac_target 可能是文档 id，也可能是镜像里的 .md 路径
  useEffect(() => {
    loadVisitor();
    const fileTarget = openTarget();
    if (openingDoc || !fileTarget) {
      if (openingDoc && fileTarget && fileTarget !== openingDoc.id) saveTarget(fileTarget, openingDoc.id);
      writeLocation(viewRef.current, false, location.hash);
      void refresh().catch(() => undefined);
      return;
    }
    void openFileTarget(fileTarget, false);
  }, []);

  // 告诉 PAC 宿主可以原地切换文档，不必重新加载整个页面。
  useEffect(() => {
    if (window.parent === window) return;
    const navigate = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as { type?: unknown; target?: unknown } | null;
      if (data?.type !== "pac.app.navigate") return;
      if (document.documentElement.hasAttribute("data-docs-phone")) setModal(null);
      const split = typeof data.target === "string" && data.target ? splitTarget(data.target) : null;
      if (split) void openFileTarget(split.target, true, split.blockId);
      else go({ kind: "home" });
    };
    window.addEventListener("message", navigate);
    window.parent.postMessage({ type: "pac.app.ready", appId: "pac.docs", navigate: true }, "*");
    return () => window.removeEventListener("message", navigate);
  }, [openFileTarget]);

  useEffect(() => {
    if (!phone || window.parent === window) return;
    const announce = (active: boolean) =>
      window.parent.postMessage({ type: "pac.app.phoneNavigation", appId: "pac.docs", active }, "*");
    const enter = () => announce(true);
    const leave = () => announce(false);
    enter();
    window.addEventListener("pageshow", enter);
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pageshow", enter);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [phone]);

  // 文档上下文统一由 useDocAgent 核对权限和版本后上报。列表页不读取浏览器选区。
  useEffect(() => {
    if (window.parent === window || GUEST || needsEditor) return;
    const context = { type: "pac.app.context", appId: "pac.docs" };
    if (!canShare || !folder) return window.parent.postMessage(context, "*");
    window.parent.postMessage({ ...context, target: folder.id, title: folder.title }, "*");
    return () => window.parent.postMessage(context, "*");
  }, [needsEditor, canShare, folder?.id, folder?.title]);

  const [searchQ, setSearchQ] = useState("");
  const [searchAdv, setSearchAdv] = useState(false);
  // 全局快捷键：⌘K 搜索、⌘⇧F 高级搜索、⌘⌥N 新建、⌘\ 收起侧栏
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape" && compact && drawer && !modal && !moving && !document.querySelector(".popover, .modal")) setDrawer(false);
      if (!mod || GUEST) return;
      if (e.key.toLowerCase() === "k" && !document.activeElement?.closest(".ProseMirror")) {
        e.preventDefault();
        setSearchAdv(false);
        setSearchQ("");
        setModal("search");
      } else if (e.key.toLowerCase() === "f" && e.shiftKey) {
        e.preventDefault();
        setSearchAdv(true);
        setSearchQ("");
        setModal("search");
      } else if (e.key.toLowerCase() === "p" && e.shiftKey) {
        e.preventDefault();
        setSearchAdv(false);
        setSearchQ("");
        setModal("search");
      } else if (e.altKey && (e.key.toLowerCase() === "n" || e.code === "KeyN")) {
        e.preventDefault();
        createDoc(folder?.id ?? null);
      } else if (e.key === "\\") {
        e.preventDefault();
        setCollapsed(!collapsed);
      }
    };
    window.addEventListener("keydown", key);
    // 文字工具栏「更多 › 文档内搜索」：带着选中的文字打开搜索
    const search = (e: Event) => {
      setSearchAdv(false);
      setSearchQ(String((e as CustomEvent).detail?.q ?? ""));
      setModal("search");
    };
    window.addEventListener("pac-docs-search", search);
    // 空文档底部模板条「更多模板」
    const templates = () => setModal("templates");
    window.addEventListener("pac-docs-templates", templates);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pac-docs-search", search);
      window.removeEventListener("pac-docs-templates", templates);
    };
  });

  // 文件页打开的库外 Markdown：向宿主要文件内容（只读预览，可导入）
  useEffect(() => {
    if (!outsideFile || window.parent === window || !/\.(md|markdown|txt)$/i.test(outsideFile)) return;
    let live = true;
    const channel = new MessageChannel();
    channel.port1.onmessage = async ({ data }) => {
      try {
        if (!(data instanceof Blob)) throw new Error(ui("无法读取文件，请从文件页重新打开。"));
        const text = await data.text();
        if (live) setOutsideText(text);
      } catch (error) {
        if (live) setFileError(error instanceof Error ? error.message : String(error));
      }
    };
    // 请求里不带路径和内容，宿主把端口绑定到用户选中的文件。
    window.parent.postMessage("pac.docs.read-open-file", "*", [channel.port2]);
    return () => {
      live = false;
      channel.port1.close();
    };
  }, [outsideFile]);

  const opening = view.kind === "opening" ? view : null;
  const previewStatus = opening?.failed ? ui("无法确认文档，请检查连接后重试")
    : opening ? ui("只读预览 · 正在确认文档") : ui("只读预览 · 等待同步");
  const retryTarget = opening?.failed ? () => void openFileTarget(opening.target, false) : undefined;

  // ---------- 文档操作 ----------

  const createDoc = async (parentId: string | null, tpl?: Template) => {
    try {
      // 由服务端给空白文档的首段分配块 ID。否则首次输入和首段的创建会一起被撤销，
      // ProseMirror 自动补段后再重做，会多出一个空行。
      const meta = await api.createDoc(tpl && tpl.id !== "blank"
        ? { title: tpl.name, parentId, markdown: tpl.markdown() }
        : { title: "", parentId, content: [{ type: "paragraph" }] });
      if (tpl?.icon && tpl.id !== "blank") await api.updateDoc(meta.id, { icon: tpl.icon, ...(tpl.cover ? { cover: tpl.cover } : {}) } as any);
      await refresh();
      go({ kind: "doc", id: meta.id });
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("新建失败"), "error");
    }
  };

  // 飞书「新建 › 文档应用」：画板 / 思维导图——新建一篇正文就是一块大画板的文档
  const createBoardDoc = async (type: "whiteboard" | "mindmap" | "mindnote" | "flow", parentId: string | null = null) => {
    const mode = type === "mindnote" ? "mindmap" : type;
    try {
      // 流程图：用画板模板库里的「流程图」做初始内容
      const data = type === "mindnote" ? createMindnoteData() : mode === "mindmap" ? createMindmapData() : mode === "flow" ? { children: await (await import("./boardTemplates.js")).buildTemplate("flow") } : createWhiteboardData();
      const payload = { mode: mode === "flow" ? "whiteboard" : mode, height: 640, data };
      const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
      const title = type === "mindnote" ? ui("未命名思维笔记") : mode === "mindmap" ? ui("未命名思维导图") : mode === "flow" ? ui("未命名流程图") : ui("未命名画板");
      const meta = await api.createDoc({ title, parentId, markdown: `:::board\n${b64}\n:::\n` } as any);
      await refresh();
      go({ kind: "doc", id: meta.id });
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("新建失败"), "error");
    }
  };

  const recordVisit = useCallback((id: string) => {
    if (GUEST) return;
    void api.visitDoc(id, { private: !pref("visits") }).then(({ viewedAt }) => {
      if (!viewedAt) return;
      setDocs((list) => list.map((doc) => doc.id === id && (!doc.viewedAt || doc.viewedAt < viewedAt)
        ? { ...doc, viewedAt } : doc));
    }).catch(() => undefined);
  }, []);

  const actions: DocActions = useMemo(
    () => ({
      update: async (id, patch) => {
        setDocs((ds) => ds.map((d) => (d.id === id ? ({ ...d, ...patch } as DocMeta) : d)));
        try {
          await api.updateDoc(id, patch as any);
        } catch (e) {
          toast(e instanceof Error ? e.message : ui("保存失败"), "error");
        }
        await refresh();
      },
      trash: async (id, opts) => {
        const doc = docs.find((d) => d.id === id);
        const kids = docs.filter((d) => d.parentId === id).length;
        // 飞书：主页删除时，有访问记录的文档可以改为「仅移除访问记录」；在文档里删除是「删除并返回首页」
        const inDoc = !!opts?.fromDoc;
        const ok = await confirmDialog({
          title: ui("是否删除：{0}？", doc?.title || ui("未命名文档")),
          body:
            (kids ? ui("文档及其所有子文档将进入回收站，30 天后自动彻底删除。") : ui("删除的内容将进入回收站，30 天后自动彻底删除。")) +
            (!inDoc && doc?.viewedAt ? " " + ui("你也可以保留内容，仅移除访问记录。") : ""),
          ok: inDoc ? ui("删除并返回首页") : ui("删除"),
          danger: true,
          alt: !inDoc && doc?.viewedAt
            ? {
                label: ui("仅移除访问记录"),
                onAlt: () =>
                  void api.forgetVisit(id).then(
                    async () => {
                      await refresh();
                      toast(ui("已移除访问记录"));
                    },
                    (e) => toast(e instanceof Error ? e.message : ui("操作失败"), "error"),
                  ),
              }
            : undefined,
        });
        if (!ok) return;
        try {
          await api.trashDoc(id);
          const list = await refresh();
          toast(ui("已移到回收站"), "ok", {
            label: ui("撤销"),
            run: async () => {
              await api.restoreDoc(id);
              await refresh();
              toast(ui("已恢复"));
            },
          });
          const now = viewRef.current;
          if (now.kind === "doc" && !list.some((d) => d.id === now.id)) go({ kind: "home" }, false);
        } catch (e) {
          toast(e instanceof Error ? e.message : ui("删除失败"), "error");
        }
      },
      duplicate: async (id) => {
        try {
          const meta = await api.duplicateDoc(id);
          await refresh();
          toast(ui("已创建副本"));
          go({ kind: "doc", id: meta.id });
        } catch (e) {
          toast(e instanceof Error ? e.message : ui("创建副本失败"), "error");
        }
      },
      move: async (id, parentId) => {
        try {
          await api.updateDoc(id, { parentId } as any);
          await refresh();
          toast(ui("已移动"));
        } catch (e) {
          toast(e instanceof Error ? e.message : ui("移动失败"), "error");
        }
      },
      recordVisit,
      home: () => {
        const source = sourceList.current;
        const valid = source.kind !== "doc" || docs.some((d) => d.id === source.id && d.isFolder);
        go(phone && valid ? source : { kind: "home" });
      },
      search: () => {
        setSearchAdv(false);
        setSearchQ("");
        setModal("search");
      },
      create: (el) => setNewMenu((current) => current === el ? null : el),
      isPinned: (id) => pins.includes(id),
      togglePin: (id) => {
        const pinned = pins.includes(id);
        const next = pinned ? pins.filter((item) => item !== id) : [id, ...pins];
        setPins(next);
        savePins(next);
        setPinsOpen(true);
        toast(pinned ? ui("已从“置顶”移除") : ui("已添加到“置顶”"));
      },
      open: (id, blockId) => go({ kind: "doc", id }, true, blockId),
      like: async (id, liked) => {
        try {
          await api.likeDoc(id, liked);
          await refresh();
        } catch (e) {
          toast(e instanceof Error ? e.message : ui("操作失败"), "error");
        }
      },
      shortcut: (id) => setShortcutting(id),
      moveDialog: setMoving,
    }),
    [docs, pins, refresh, go, recordVisit, phone],
  );

  // 树拖拽：pos "before" = 放到 third 前面（换算成前一个兄弟的 afterId）
  const dragMove = async (id: string, parentId: string | null, third?: string, pos?: "before") => {
    const patch: any = { parentId };
    if (pos === "before" && third) {
      const siblings = docs
        .filter((d) => (d.parentId ?? null) === parentId && d.id !== id)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const idx = siblings.findIndex((s) => s.id === third);
      const prev = idx > 0 ? siblings[idx - 1] : null;
      if (prev) patch.afterId = prev.id;
      else if (siblings.length) patch.order = (siblings[0].order ?? 0) - 1;
      else patch.order = 0;
    } else if (third) {
      patch.afterId = third;
    }
    try {
      await api.updateDoc(id, patch);
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("移动失败"), "error");
    }
    await refresh();
  };

  const importFile = async (file: File, parentId: string | null = null) => {
    if (/\.(mm|xmind|opml)$/i.test(file.name)) {
      if (phone) setModal(null);
      setMapImport({ file, parentId });
      return;
    }
    const title = file.name.replace(/\.(md|markdown|docx|doc|txt)$/i, "") || ui("导入的文档");
    try {
      const meta = await api.importFile(file, parentId, title);
      await refresh();
      toast(ui("导入成功"));
      if (phone) setModal(null);
      go({ kind: "doc", id: meta.id });
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("导入失败"), "error");
    }
  };

  const createFolder = async (parentId: string | null) => {
    const title = await promptDialog({ title: ui("新建文件夹"), placeholder: ui("请输入文件夹名称"), ok: ui("创建") });
    if (title === null) return;
    if (!title) return toast(ui("请输入文件夹名称"), "error");
    try {
      const meta = await api.createDoc({ title, parentId, isFolder: true });
      await refresh();
      setLibraryOpen(true);
      go({ kind: "doc", id: meta.id });
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("新建文件夹失败"), "error");
    }
  };

  // 飞书「新建」菜单：文档 | 文件夹 | 文档应用（画板 / 思维导图 / 流程图）；表格、幻灯片等由其他 PAC 应用提供
  const newItems: MenuEntry[] = [
    // 飞书：新建 › 文档 先打开模板库（第一张卡是「新建空白文档」）；快捷键 ⌘⌥N 仍直接建空白文档
    { label: ui("文档"), icon: <I.docBlue />, onClick: () => setModal("templates") },
    "-",
    { label: ui("文件夹"), icon: <I.folder />, onClick: () => void createFolder(null) },
    "-",
    { group: ui("文档应用") },
    { label: ui("画板"), icon: <I.board />, onClick: () => void createBoardDoc("whiteboard") },
    { label: ui("思维导图"), icon: <I.mindmap />, onClick: () => void createBoardDoc("mindmap") },
    { label: ui("思维笔记"), icon: <I.bullet />, onClick: () => void createBoardDoc("mindnote") },
    { label: ui("流程图"), icon: <I.flow />, onClick: () => void createBoardDoc("flow") },
    "-",
    { label: ui("导入 Word / Markdown"), icon: <I.importIcon />, onClick: () => chooseImport(".md,.markdown,.docx,.txt") },
    { label: ui("导入思维导图"), icon: <I.mindmap />, onClick: () => chooseImport(mapFileTypes) },
  ];

  const startResize = (e: React.MouseEvent) => {
    const startX = e.clientX;
    const startW = e.currentTarget.parentElement?.getBoundingClientRect().width ?? sidebarW;
    const move = (ev: MouseEvent) => setSidebarW(Math.max(200, Math.min(420, startW + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  // 地址里打开的是快捷方式时，转到它指向的文档
  useEffect(() => {
    if (view.kind !== "doc") return;
    const meta = docs.find((d) => d.id === view.id);
    if (!meta?.shortcutOf) return;
    const target = docs.find((d) => d.id === meta.shortcutOf && !d.trashedAt);
    if (target) go({ kind: "doc", id: target.id }, false);
    else { toast(ui("快捷方式已失效：原文档已删除"), "error"); go({ kind: "home" }, false); }
  }, [view, docs, go]);

  const starred = docs.filter((d) => d.starred && !d.shortcutOf);
  const pinned = useMemo(() => {
    const byId = new Map(docs.map((d) => [d.id, d]));
    return pins.flatMap((id) => byId.get(id) ?? []);
  }, [docs, pins]);
  // 同一文档只在一个位置标出。文档库收起后，先看置顶，再看最近访问。
  const shortcutCurrent = libraryOpen ? null : currentId;
  const currentPinned = pinsOpen && pinned.some((d) => d.id === shortcutCurrent);

  const recent = useMemo(() => {
    return docs
      .filter((d) => d.viewedAt && !d.shortcutOf && !d.isFolder)
      .sort((a, b) => b.viewedAt!.localeCompare(a.viewedAt!));
  }, [docs]);

  const phoneRecent = useMemo(() => !phone || view.kind !== "home" ? [] : docs
    .filter((d) => !d.shortcutOf && !d.isFolder && (d.viewedAt || (d.createdBy?.id === visitor.id && !d.visitForgotten)))
    .sort((a, b) => (b.viewedAt || b.createdAt).localeCompare(a.viewedAt || a.createdAt)),
  [docs, phone, view.kind, visitor.id]);
  const backFromLibrary = () => {
    if (folder) {
      const parent = docs.find((d) => d.id === folder.parentId && d.isFolder);
      go(parent ? { kind: "doc", id: parent.id } : { kind: "library" });
    } else if (view.kind !== "home") go({ kind: "home" });
    else if (window.parent !== window) window.parent.postMessage({ type: "pac.app.home", appId: "pac.docs" }, "*");
    else if (window.history.length > 1) window.history.back();
    else setDrawer(true);
  };

  return (
    <div className={compact ? "layout overlay" : "layout"}>
      {compact && drawer && <button className="drawer-mask" aria-label={ui("关闭侧边栏")} onClick={() => setDrawer(false)} />}
      {!collapsed && (
        <aside className="sidebar" aria-label={ui("文档导航")} style={{ width: sidebarW }}>
          <div className="sidebar-top">
            <div className="brand">
              <button className="icon-btn" title={ui("收起侧边栏 {0}+\\", MOD)} onClick={() => setCollapsed(true)}>
                <I.sidebar />
              </button>
              <I.docBlue size={22} />
              <span className="brand-name">PAC Docs</span>
            </div>
            <button className="sidebar-search" onClick={actions.search}>
              <I.search size={16} /><span>{ui("搜索")}</span><kbd>{MOD} K</kbd>
            </button>
          </div>
          <nav className="side-nav">
            <button className={view.kind === "home" ? "active" : ""} onClick={() => go({ kind: "home" })}>
              <I.home size={18} /> {ui("主页")}
            </button>
            <button className={view.kind === "starred" ? "active" : ""} onClick={() => go({ kind: "starred" })}>
              <I.star size={18} /> {ui("收藏")} {starred.length > 0 && <span className="count">{starred.length}</span>}
            </button>
            <button className={view.kind === "trash" ? "active" : ""} onClick={() => go({ kind: "trash" })}>
              <I.trash size={18} /> {ui("回收站")}
            </button>
          </nav>
          <div className="sidebar-pages">
            {pinned.length > 0 && <>
              <div className="side-section">
                <button className="section-toggle" aria-expanded={pinsOpen} onClick={() => setPinsOpen(!pinsOpen)}>
                  {ui("置顶文档")} <I.chevronRight size={12} />
                </button>
              </div>
              {pinsOpen && <div className="pinned-list">
                {pinned.map((d) => (
                  <div key={d.id} className={shortcutCurrent === d.id ? "pinned-row active" : "pinned-row"}>
                    <button aria-current={shortcutCurrent === d.id ? "page" : undefined} title={d.title}
                      onPointerEnter={d.isFolder ? undefined : prepareConnection} onClick={() => actions.open(d.id)}>
                      <DocIcon doc={d} /><span className="name-text">{d.title || ui("未命名文档")}</span>
                    </button>
                    <button className="icon-btn small" title={ui("取消置顶")} onClick={() => actions.togglePin(d.id)}><I.pin /></button>
                  </div>
                ))}
              </div>}
            </>}
            <section aria-label={ui("最近访问")}>
              <div className="side-section">
                <button className="section-toggle" aria-expanded={recentsOpen} onClick={() => setRecentsOpen(!recentsOpen)}>
                  {ui("最近访问")} <I.chevronRight size={12} />
                </button>
                {recentsOpen && recent.length > RECENT_LIMIT && (
                  <button className="link-btn" onClick={() => setAllRecents(!allRecents)}>
                    {allRecents ? ui("收起") : ui("查看全部")}
                  </button>
                )}
              </div>
              {recentsOpen && (
                <div className="recent-list">
                  {!recent.length && <div className="tree-empty">{ui("暂无访问记录")}</div>}
                  {(allRecents ? recent : recent.slice(0, RECENT_LIMIT)).map((d) => (
                    <div key={d.id} className={!currentPinned && shortcutCurrent === d.id ? "pinned-row active" : "pinned-row"}>
                      <button aria-current={!currentPinned && shortcutCurrent === d.id ? "page" : undefined}
                        onPointerEnter={prepareConnection} onClick={() => openDoc(d.id)} title={d.title} draggable
                        onDragStart={(e) => { e.dataTransfer.setData("text/doc-id", d.id); e.dataTransfer.effectAllowed = "move"; }}>
                        <DocIcon doc={d} /><span className="name-text">{d.title || ui("未命名文档")}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
            <div className="side-section">
              {batchMode && (
                <input
                  type="checkbox"
                  className="tree-check"
                  aria-label={ui("全选文档")}
                  checked={!!docs.length && docs.every((d) => batchSel.has(d.id))}
                  ref={(el) => {
                    if (el) el.indeterminate = batchSel.size > 0 && !docs.every((d) => batchSel.has(d.id));
                  }}
                  onChange={() => setBatchSel(docs.every((d) => batchSel.has(d.id)) ? new Set() : new Set(docs.map((d) => d.id)))}
                />
              )}
              <div className="library-heading">
                <LibraryHeading docs={docs} visitor={visitor} onOpen={() => { setLibraryOpen(true); go({ kind: "library" }); }} />
                <button className="section-toggle" aria-label={libraryOpen ? ui("收起我的文档库") : ui("展开我的文档库")}
                  aria-expanded={libraryOpen} onClick={() => setLibraryOpen(!libraryOpen)}>
                  <I.chevronRight size={12} />
                </button>
              </div>
              <span className="side-section-actions">
                <button className="icon-btn small" title={ui("新建")} onClick={(e) => actions.create(e.currentTarget)}>
                  <I.plus />
                </button>
                <button
                  className={batchMode ? "tree-batch-exit" : "icon-btn small"}
                  title={batchMode ? ui("退出批量操作") : ui("批量操作")}
                  data-testid="tree-batch-toggle"
                  onClick={() => {
                    setLibraryOpen(true);
                    setBatchMode((b) => !b);
                    setBatchSel(new Set());
                  }}
                >
                  {batchMode ? ui("退出") : <I.batch size={14} />}
                </button>
              </span>
            </div>
            <div className="library-tree" hidden={!libraryOpen}>
              <DocTree
                docs={docs}
                currentId={currentId}
                batchMode={batchMode}
                selected={batchSel}
                onToggleSelect={(id) =>
                  setBatchSel((s) => {
                    const n = new Set(s);
                    n.has(id) ? n.delete(id) : n.add(id);
                    return n;
                  })
                }
                onOpen={(id) => openDoc(id)}
                onNewChild={(pid) => createDoc(pid)}
                onNewFolder={createFolder}
                onRename={(id, title) => actions.update(id, { title })}
                onTrash={(id) => actions.trash(id)}
                onDuplicate={(id) => actions.duplicate(id)}
                isPinned={actions.isPinned}
                onTogglePin={actions.togglePin}
                onToggleStar={(id) => {
                  const d = docs.find((x) => x.id === id);
                  actions.update(id, { starred: !d?.starred } as any);
                  toast(d?.starred ? ui("已取消收藏") : ui("已收藏"));
                }}
                onMoveDialog={setMoving}
                onShortcutDialog={setShortcutting}
                onCopyLink={(id) => void copyDocumentLink(id, docs.find((d) => d.id === id)?.title ?? "")}
                onMove={dragMove}
              />
            </div>
          </div>
          {batchMode && (
            <div className="tree-batch-bar">
              <div className="tree-batch-head">
                <span>{ui("批量操作 已选 {0} 项", batchSel.size)}</span>
                <button
                  className="icon-btn small"
                  title={ui("退出批量操作")}
                  onClick={() => {
                    setBatchMode(false);
                    setBatchSel(new Set());
                  }}
                >
                  <I.close size={14} />
                </button>
              </div>
              <div className="tree-batch-actions">
                <button
                  className="icon-btn small"
                  title={ui("创建副本")}
                  disabled={!docs.some((d) => batchSel.has(d.id) && !d.shortcutOf && !d.isFolder)}
                  onClick={async () => {
                    const targets = docs.filter((d) => batchSel.has(d.id) && !d.shortcutOf && !d.isFolder);
                    if (!targets.length) return;
                    for (const d of targets) await api.duplicateDoc(d.id).catch(() => undefined);
                    setBatchSel(new Set());
                    await refresh();
                    toast(ui("已创建副本"));
                  }}
                >
                  <I.copy size={15} />
                </button>
                <button
                  className="icon-btn small"
                  title={ui("移动到")}
                  disabled={!batchSel.size}
                  onClick={() => setBatchMoving(true)}
                >
                  <I.move size={15} />
                </button>
                <button
                  className="icon-btn small"
                  title={ui("置顶文档")}
                  disabled={!batchSel.size}
                  onClick={() => {
                    const targets = docs.filter((d) => batchSel.has(d.id) && !d.shortcutOf).map((d) => d.id);
                    if (!targets.length) return;
                    const allPinned = targets.every((id) => pins.includes(id));
                    const next = allPinned
                      ? pins.filter((id) => !targets.includes(id))
                      : [...targets.filter((id) => !pins.includes(id)), ...pins];
                    setPins(next);
                    savePins(next);
                    setBatchSel(new Set());
                    toast(allPinned ? ui("已取消置顶") : ui("已置顶"));
                  }}
                >
                  <I.pin size={15} />
                </button>
                <button
                  className="icon-btn small danger"
                  title={ui("删除")}
                  disabled={!batchSel.size}
                  onClick={async () => {
                    const n = batchSel.size;
                    const ok = await confirmDialog({
                      title: ui("是否删除选中的 {0} 个项目？", n),
                      body: ui("删除的内容进入回收站，30 天后自动彻底删除"),
                      ok: ui("删除"),
                      danger: true,
                    });
                    if (!ok) return;
                    const byId = new Map(docs.map((d) => [d.id, d]));
                    const topIds = [...batchSel].filter((id) => {
                      let cur = byId.get(id)?.parentId ?? null;
                      while (cur) {
                        if (batchSel.has(cur)) return false;
                        cur = byId.get(cur)?.parentId ?? null;
                      }
                      return true;
                    });
                    for (const id of topIds) await api.trashDoc(id).catch(() => undefined);
                    setBatchSel(new Set());
                    const list = await refresh();
                    const now = viewRef.current;
                    if (now.kind === "doc" && !list.some((d) => d.id === now.id)) go({ kind: "home" }, false);
                    toast(ui("已移到回收站"));
                  }}
                >
                  <I.trash size={15} />
                </button>
              </div>
            </div>
          )}
          <div className="sidebar-resizer" onMouseDown={startResize} />
        </aside>
      )}

      <main className="main" inert={compact && drawer}>
        <CompatBanner onHelp={() => setCompatHelp(true)} />
        {compatHelp && <HelpCenter initial="compat" onClose={() => setCompatHelp(false)} />}
        {outsideFile ? (
          <OutsideFile
            path={outsideFile}
            text={outsideText}
            error={fileError}
            onImport={() => {
              const name = outsideFile.split("/").pop() || outsideFile;
              if (outsideText !== null) void importFile(new File([outsideText], name));
            }}
            onClose={() => go({ kind: "home" }, false)}
            collapsed={collapsed}
            onExpand={() => setCollapsed(false)}
          />
        ) : GUEST && loaded && !current ? (
          <Missing id={currentId} onHome={() => {}} onUnlocked={() => void refresh()} />
        ) : phone && !GUEST && (folder || (view.kind !== "doc" && view.kind !== "opening")) ? (
          <PhoneLibrary
            positions={phonePositions.current}
            loaded={loaded}
            failed={listFailed}
            visitorState={visitorState}
            retry={() => {
              if (visitorState === "failed") loadVisitor();
              if (listFailed) void refresh().catch(() => undefined);
            }}
            list={phoneList}
            onListChange={setPhoneList}
            order={phoneOrder}
            onOrderChange={setPhoneOrder}
            tab={view.kind === "doc" || view.kind === "opening" ? "library" : view.kind}
            folder={folder}
            onTab={(kind) => go({ kind })}
            onBack={backFromLibrary}
            createItems={[
              { label: ui("空白文档"), icon: <I.docBlue />, onClick: () => void createDoc(folder?.id ?? null) },
              { label: ui("从模板新建"), icon: <I.template />, onClick: () => setModal("templates") },
              { label: ui("导入 Word / Markdown"), icon: <I.upload />, onClick: () => chooseImport(".md,.markdown,.docx,.txt", folder?.id ?? null) },
              { label: ui("新建文件夹"), icon: <I.folder />, onClick: () => void createFolder(folder?.id ?? null) },
              "-",
              { label: ui("画板"), icon: <I.board />, onClick: () => void createBoardDoc("whiteboard", folder?.id) },
              { label: ui("思维导图"), icon: <I.mindmap />, onClick: () => void createBoardDoc("mindmap", folder?.id) },
              { label: ui("思维笔记"), icon: <I.bullet />, onClick: () => void createBoardDoc("mindnote", folder?.id) },
              { label: ui("导入思维导图"), icon: <I.mindmap />, onClick: () => chooseImport(mapFileTypes, folder?.id ?? null) },
              { label: ui("流程图"), icon: <I.flow />, onClick: () => void createBoardDoc("flow", folder?.id) },
            ]}
            onSearch={actions.search}
            notices={<NoticeBell circle onOpen={actions.open} />}
            menu={[
              { label: ui("文档导航"), icon: <I.sidebar />, onClick: () => setDrawer(true) },
              { label: ui("我的任务"), icon: <I.task />, onClick: () => setModal("my-tasks") },
              { label: ui("高级搜索"), icon: <I.find />, onClick: () => { setSearchQ(""); setSearchAdv(true); setModal("search"); } },
            ]}
          >
            {(list, trashQuery) => folder || view.kind === "library" ? (
              <FolderView key={folder?.id ?? "library"} folder={folder} docs={docs} actions={actions}
                onRoot={() => go({ kind: "library" })} onCreate={() => createDoc(folder?.id ?? null)}
                onNewFolder={() => createFolder(folder?.id ?? null)} collapsed onExpand={() => setDrawer(true)} phoneList={list} phoneOrder={phoneOrder} />
            ) : view.kind === "trash" ? (
              <TrashView collapsed onExpand={() => setDrawer(true)} onChanged={refresh} phone query={trashQuery} />
            ) : (
              <PhoneCards list={list} order={phoneOrder} create={view.kind === "home" ? () => void createDoc(null) : undefined} recent={view.kind === "home"} docs={view.kind === "starred" ? starred : phoneRecent}
                open={actions.open} menu={(doc) => <DocRowMenu doc={doc} actions={actions} phone />}
                empty={view.kind === "starred" ? ui("收藏的文档会显示在这里") : ui("暂无最近文档")} />
            )}
          </PhoneLibrary>
        ) : folder || view.kind === "library" ? (
          <FolderView
            key={folder?.id ?? "library"}
            folder={folder}
            docs={docs}
            actions={actions}
            onRoot={() => go({ kind: "library" })}
            onCreate={() => createDoc(folder?.id ?? null)}
            onNewFolder={() => createFolder(folder?.id ?? null)}
            collapsed={collapsed}
            onExpand={() => setCollapsed(false)}
          />
        ) : view.kind === "doc" || view.kind === "opening" ? (
          current ? (
            <DocSession
              key={current.id}
              doc={current}
              confirmed={!opening}
              canShare={canShare}
              previewStatus={previewStatus}
              retry={retryTarget}
              docs={docs}
              visitor={visitor}
              actions={actions}
              phone={phone}
              sidebarCollapsed={collapsed}
              onExpandSidebar={() => {
                setCollapsed(false);
                setLibraryOpen(true);
                document.querySelector(".library-tree .tree-row.active")?.scrollIntoView({ block: "nearest" });
              }}
              focusBlock={focusBlock}
            />
          ) : opening ? (
            <DocPreview key={opening.target} id={opening.id ?? undefined} title={opening.target} home={actions.home}
              status={previewStatus} retry={retryTarget}
              expandSidebar={collapsed ? () => setCollapsed(false) : undefined} />
          ) : phone && !loaded && listFailed ? (
            <DocPreview title={ui("文档加载失败")} status={ui("请检查网络后重试")} home={actions.home}
              retry={() => void refresh().catch(() => undefined)} />
          ) : loaded ? (
            <Missing id={view.kind === "doc" ? view.id : null} onHome={() => go({ kind: "home" })} onUnlocked={() => void refresh()} />
          ) : (
            <DocPreview title={ui("正在打开文档…")} status={ui("正在确认文档")} home={actions.home}
              expandSidebar={collapsed ? () => setCollapsed(false) : undefined} />
          )
        ) : view.kind === "home" ? (
          <HomeView
            tab={homeTab}
            setTab={setHomeTab}
            docs={docs.filter((d) => !d.shortcutOf)}
            visitor={visitor}
            onOpen={(id) => openDoc(id)}
            onCreate={() => createDoc(null)}
            onTemplates={() => setModal("templates")}
            onImport={chooseImport}
            collapsed={collapsed}
            onExpand={() => setCollapsed(false)}
            actions={actions}
          />
        ) : view.kind === "starred" ? (
          <ListView
            title={ui("收藏")}
            empty={ui("收藏的文档会显示在这里")}
            library={docs}
            docs={starred}
            onOpen={(id) => openDoc(id)}
            collapsed={collapsed}
            onExpand={() => setCollapsed(false)}
            actions={actions}
          />
        ) : (
          <TrashView collapsed={collapsed} onExpand={() => setCollapsed(false)} onChanged={refresh} />
        )}
      </main>

      <input
        ref={importRef}
        type="file"
        accept={".md,.markdown,.docx,.txt," + mapFileTypes}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) importFile(f, importParent.current);
          e.target.value = "";
        }}
      />
      {mapImport && <LibraryImport source={mapImport.file} close={() => setMapImport(undefined)}
        create={async (title, root) => {
          const content = [
            { type: "boardBlock", attrs: { mode: "mindmap", height: 640, data: { children: [root] } } },
            { type: "paragraph" },
          ];
          const meta = await api.createDoc({ title, parentId: mapImport.parentId, content });
          go({ kind: "doc", id: meta.id });
          void refresh().catch(() => toast(ui("思维笔记已创建，列表刷新失败"), "error"));
        }} />}
      {newMenu && <Menu anchor={newMenu} items={newItems} onClose={() => setNewMenu(null)} />}
      {modal === "my-tasks" && !GUEST && <MyTasks onClose={() => setModal(null)} onOpen={actions.open} />}
      {modal === "search" && (
        <SearchModal
          phone={phone}
          docs={docs}
          visitor={visitor}
          initial={searchQ}
          initialAdvanced={searchAdv}
          onOpen={(id, b) => openDoc(id, b)}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "templates" && (
        <TemplatesModal
          phoneImport={phone ? (accept) => chooseImport(accept, folder?.id ?? null) : undefined}
          parentId={phone ? folder?.id ?? null : null}
          docs={docs.filter((d) => !d.shortcutOf)}
          onClose={() => setModal(null)}
          onPick={(t, pid) => {
            setModal(null);
            createDoc(pid, t);
          }}
          onPickCustom={async (id, pid) => {
            setModal(null);
            const meta = await api.useTemplate(id, pid);
            await refresh();
            go({ kind: "doc", id: meta.id });
          }}
          onPickDoc={async (id, pid) => {
            setModal(null);
            try {
              const meta = await api.useDocTemplate(id, pid);
              await refresh();
              go({ kind: "doc", id: meta.id });
            } catch (e) {
              toast(e instanceof Error ? e.message : ui("新建失败"), "error");
            }
          }}
        />
      )}
      {shortcutting && docs.find((d) => d.id === shortcutting) && (
        <MoveModal
          shortcut
          doc={docs.find((d) => d.id === shortcutting)!}
          docs={docs}
          onClose={() => setShortcutting(null)}
          onMove={async (pid) => {
            try {
              await api.createShortcut(shortcutting, pid);
              await refresh();
              toast(ui("已添加快捷方式"));
            } catch (e) {
              toast(e instanceof Error ? e.message : ui("添加失败"), "error");
            }
          }}
        />
      )}
      {moving && docs.find((d) => d.id === moving) && (
        <MoveModal doc={docs.find((d) => d.id === moving)!} docs={docs} onMove={(pid) => actions.move(moving, pid)} onClose={() => setMoving(null)} />
      )}
      {batchMoving && batchSel.size > 0 && (
        <MoveModal
          docs={docs}
          excludeIds={batchSel}
          pick={{ title: ui("移动选中的 {0} 项到", batchSel.size), ok: ui("移动到此处"), initial: null }}
          onMove={async (pid) => {
            const byId = new Map(docs.map((d) => [d.id, d]));
            const topIds = [...batchSel].filter((id) => {
              let cur = byId.get(id)?.parentId ?? null;
              while (cur) {
                if (batchSel.has(cur)) return false;
                cur = byId.get(cur)?.parentId ?? null;
              }
              return true;
            });
            const failed = new Set<string>();
            for (const id of topIds) {
              try {
                await api.updateDoc(id, { parentId: pid });
              } catch {
                failed.add(id);
              }
            }
            setBatchSel(failed);
            await refresh();
            if (failed.size) toast(ui("{0} 项未能移动，请检查权限和目标位置", failed.size), "error");
            else toast(ui("已移动"));
          }}
          onClose={() => setBatchMoving(false)}
        />
      )}
      <Toasts />
    </div>
  );
}

// ---------- 列表页公共部分 ----------

function PageHead({ title, path, collapsed, onExpand, children }: {
  title: string;
  path?: React.ReactNode;
  collapsed: boolean;
  onExpand: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="page-head">
      {collapsed && (
        <button className="icon-btn" title={ui("展开侧边栏")} onClick={onExpand}>
          <I.sidebar />
        </button>
      )}
      {path ? (
        <nav className="folder-path" aria-label={ui("文件夹路径")}>
          <div className="folder-ancestors">{path}</div>
          <I.chevronRight size={12} />
          <h1 aria-current="page" title={title}>{title}</h1>
        </nav>
      ) : <h1>{title}</h1>}
      <span className="flex1" />
      {children}
    </header>
  );
}

function FolderView({ folder, docs, actions, onRoot, onCreate, onNewFolder, collapsed, onExpand, phoneList, phoneOrder }: {
  phoneOrder?: PhoneOrder;
  phoneList?: boolean;
  folder: DocMeta | null;
  docs: DocMeta[];
  actions: DocActions;
  onRoot: () => void;
  onCreate: () => void;
  onNewFolder: () => void;
  collapsed: boolean;
  onExpand: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const ancestors: DocMeta[] = [];
  let parent = folder?.parentId ? byId.get(folder.parentId) : undefined;
  while (parent) {
    ancestors.unshift(parent);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  const children = docs
    .filter((doc) => folder ? doc.parentId === folder.id : !doc.parentId || !byId.has(doc.parentId))
    .sort((a, b) => Number(!!b.isFolder) - Number(!!a.isFolder) || a.order - b.order);
  const candidates = picking && folder ? docs.filter((doc) =>
    !doc.shortcutOf && !doc.isFolder && doc.parentId !== folder.id && !ancestors.includes(doc)
    && (doc.title || ui("未命名文档")).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  ) : [];

  return (
    <div className={phoneList === undefined ? "page folder-page" : "pd-folder"}>
      {phoneList === undefined ? <>
      <PageHead
        title={folder?.title || ui("我的文档库")}
        collapsed={collapsed}
        onExpand={onExpand}
        path={folder && (!GUEST || ancestors.length > 0) && (
          <>
            {!GUEST && <button onClick={onRoot}>{ui("我的文档库")}</button>}
            {ancestors.map((doc, index) => (
              <React.Fragment key={doc.id}>
                {(!GUEST || index > 0) && <I.chevronRight size={12} />}
                <button title={doc.title} onClick={() => actions.open(doc.id)}>{doc.title || ui("未命名文档")}</button>
              </React.Fragment>
            ))}
          </>
        )}
      >
        <div className="folder-actions">
          <button className="btn primary" onClick={onCreate}><I.plus />{ui("新建文档")}</button>
          <button className="btn" onClick={onNewFolder}><I.folder />{ui("新建文件夹")}</button>
          {folder && <button className="btn" onClick={() => { setQuery(""); setSelected(null); setPicking(true); }}><I.move />{ui("移入文档")}</button>}
        </div>
        <button className="icon-btn" title={ui("搜索")} onClick={actions.search}><I.search /></button>
        {folder && <DocRowMenu doc={folder} actions={actions} />}
      </PageHead>
      <div className="page-body">
        {children.length ? (
          <DocTable library={docs} docs={children} onOpen={actions.open} actions={actions} timeLabel={ui("最近更新")} time={(d) => d.updatedAt} />
        ) : (
          <div className="empty-block">
            <I.folder size={44} className="folder-icon" />
            <p>{folder ? ui("文件夹为空") : ui("文档库为空")}</p>
          </div>
        )}
      </div>
      </> : <>
        {folder && <div className="pd-folder-tools">
          <button className="pd-button" onClick={() => { setQuery(""); setSelected(null); setPicking(true); }}><I.move />{ui("移入文档")}</button>
          <DocRowMenu doc={folder} actions={actions} phone />
        </div>}
        <PhoneCards list={phoneList} order={phoneOrder} create={onCreate} docs={children} open={actions.open}
          menu={(doc) => <DocRowMenu doc={doc} actions={actions} phone />} empty={folder ? ui("文件夹为空") : ui("文档库为空")} />
      </>}
      {picking && folder && (
        <Modal
          title={ui("移入「{0}」", folder.title)}
          onClose={() => setPicking(false)}
          footer={<>
            <button className="btn" onClick={() => setPicking(false)}>{ui("取消")}</button>
            <button className="btn primary" disabled={!candidates.some((doc) => doc.id === selected)}
              onClick={() => {
                if (!selected) return;
                setPicking(false);
                actions.move(selected, folder.id);
              }}>
              {ui("移入")}
            </button>
          </>}
        >
          <input className="prompt-input" autoFocus placeholder={ui("搜索文档")} value={query}
            onChange={(e) => { setQuery(e.target.value); setSelected(null); }} />
          <div className="move-list">
            {candidates.map((doc) => (
              <button className={selected === doc.id ? "move-row folder-source active" : "move-row folder-source"}
                key={doc.id} aria-pressed={selected === doc.id} onClick={() => setSelected(doc.id)}>
                <DocIcon doc={doc} />
                <span className="name-text">{doc.title || ui("未命名文档")}</span>
                <small>{doc.parentId ? byId.get(doc.parentId)?.title : ui("我的文档库")}</small>
              </button>
            ))}
            {!candidates.length && <p className="muted">{ui("没有可移入的文档")}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}

function DocRowMenu({ doc, actions, phone }: { doc: DocMeta; actions: DocActions; phone?: boolean }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [following, setFollowing] = useState<boolean | null>(null);
  useEffect(() => {
    if (!el || doc.shortcutOf || doc.isFolder) return;
    let live = true;
    api.getFollow(doc.id).then((f) => live && setFollowing(f.following), () => {});
    return () => {
      live = false;
    };
  }, [el, doc.id, doc.shortcutOf]);
  return (
    <>
      <button
        className="icon-btn small row-more"
        title={ui("更多操作")}
        aria-expanded={!!el}
        aria-label={ui("更多操作 · {0}", doc.title || ui("未命名文档"))}
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation();
          setEl(el ? null : e.currentTarget);
        }}
      >
        <I.more />
      </button>
      {el && (
        <Menu
          anchor={el}
          placement="bottom-end"
          onClose={() => setEl(null)}
          phoneTitle={phone ? doc.title || ui("未命名文档") : undefined}
          phoneDetail={phone ? [doc.createdBy && whoName(doc.createdBy), ui("修改于 {0}", fullTime(doc.updatedAt))].filter(Boolean).join(" · ") : undefined}
          // 飞书主页行菜单：复制链接 / 创建副本 / 添加快捷方式到 / 添加到“置顶” / 收藏 / 关注文档更新 / 删除
          items={[
            { label: ui("复制链接"), icon: <I.link />, onClick: () => void copyDocumentLink(doc.id, doc.title) },
            { label: ui("在新窗口打开"), icon: <I.share />, onClick: () => { if (!window.open(`?doc=${encodeURIComponent(doc.id)}`, "_blank")) actions.open(doc.id); } },
            "-",
            { label: ui("移动到"), icon: <I.move />, onClick: () => actions.moveDialog(doc.id) },
            ...(doc.isFolder ? [{
              label: ui("重命名"), icon: <I.edit />, onClick: async () => {
                const title = await promptDialog({ title: ui("重命名文件夹"), defaultValue: doc.title });
                if (title && title !== doc.title) await actions.update(doc.id, { title });
              },
            } as MenuEntry] : [{ label: ui("创建副本"), icon: <I.copy />, onClick: () => actions.duplicate(doc.id) } as MenuEntry]),
            ...(actions.shortcut && !doc.shortcutOf ? [{ label: ui("添加快捷方式到"), icon: <I.folder />, onClick: () => actions.shortcut!(doc.id) } as MenuEntry] : []),
            { label: actions.isPinned(doc.id) ? ui("从“置顶”移除") : ui("添加到“置顶”"), icon: <I.pin />, onClick: () => actions.togglePin(doc.id) },
            { label: doc.starred ? ui("取消收藏") : ui("收藏"), icon: doc.starred ? <I.starFill /> : <I.star />, onClick: () => actions.update(doc.id, { starred: !doc.starred } as any) },
            "-",
            ...(doc.shortcutOf || doc.isFolder
              ? []
              : [{
                  label: following ? ui("取消关注文档更新") : ui("关注文档更新"),
                  icon: <I.bell />,
                  disabled: following === null,
                  onClick: () =>
                    void api.setFollow(doc.id, !following).then(
                      (f) => toast(f ? ui("已关注，文档有更新时会通知你") : ui("已取消关注")),
                      (e) => toast(e instanceof Error ? e.message : ui("操作失败"), "error"),
                    ),
                } as MenuEntry, "-" as MenuEntry]),
            { label: ui("删除"), icon: <I.trash />, danger: true, onClick: () => actions.trash(doc.id) },
          ]}
        />
      )}
    </>
  );
}

// 飞书主页列表的列（「显示设置」里可以显示/隐藏）和可排序的时间列
export type ColKey = "location" | "owner" | "updated" | "created" | "visited";
export const HOME_COLS: [ColKey, string][] = [["location", ui("位置")], ["owner", ui("所有者")], ["updated", ui("修改时间")], ["created", ui("创建时间")], ["visited", ui("最近访问")]];
type SortKey = "title" | "updated" | "created" | "visited";
const colTime = (d: DocMeta, k: SortKey) => (k === "updated" ? d.updatedAt : k === "created" ? d.createdAt : k === "visited" ? d.viewedAt : undefined);
/** 飞书列表里的时间：今天 15:01 / 3月13日 11:18 / 2025年3月13日 */
function listTime(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const hm = d.toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return ui("今天 {0}", hm);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return ui("昨天 {0}", hm);
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleString(uiLocale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString(uiLocale, { dateStyle: "long" });
}

function DocTable({
  docs,
  library,
  onOpen,
  actions,
  timeLabel,
  time,
  cols,
  sort: sortProp,
  onSort,
  grid: gridProp,
}: {
  docs: DocMeta[];
  library: DocMeta[];
  onOpen: (id: string) => void;
  actions: DocActions;
  timeLabel?: string;
  time?: (d: DocMeta) => string | undefined;
  /** 主页：显示哪些列、按哪列排序、列表还是卡片（由视图保存） */
  cols?: ColKey[];
  sort?: { key: SortKey; asc: boolean };
  onSort?: (s: { key: SortKey; asc: boolean }) => void;
  grid?: boolean;
}) {
  const [gridState, setGrid] = useState(false);
  const grid = gridProp ?? gridState;
  const [sortState, setSortState] = useState<{ key: SortKey | "time"; asc: boolean } | null>(null);
  const sort = sortProp ?? sortState;
  const byId = useMemo(() => new Map(library.map((d) => [d.id, d])), [library]);
  const ordered = useMemo(() => {
    if (!sort) return docs;
    const key = (d: DocMeta) => (sort.key === "title" ? d.title : sort.key === "time" ? time?.(d) : colTime(d, sort.key)) ?? "";
    return [...docs].sort((a, b) => listOrder.compare(key(a), key(b)) * (sort.asc ? 1 : -1));
  }, [docs, sort, time]);
  const setSort = (key: SortKey | "time") => {
    const next = { key, asc: sort?.key === key ? !sort.asc : key === "title" };
    if (onSort && key !== "time") onSort(next as { key: SortKey; asc: boolean });
    else setSortState(next);
  };
  const heading = (field: SortKey | "time", label: string) => (
    <button key={field} className={"c-" + (field === "title" ? "name" : "time")} onClick={() => setSort(field)}>
      {label}
      {sort?.key === field && <I.arrowUp size={12} className={sort.asc ? "" : "rot180"} />}
    </button>
  );
  const timeCols = cols ? (cols.filter((c) => c !== "location" && c !== "owner") as SortKey[]) : null;
  const showLoc = !cols || cols.includes("location");
  const showOwner = !cols || cols.includes("owner");
  const label = (k: string) => HOME_COLS.find(([c]) => c === k)?.[1] ?? "";
  const firstTime = (d: DocMeta) => (timeCols ? colTime(d, timeCols[0] ?? "visited") : time?.(d));
  // 列可以显示/隐藏时，按实际列数排版
  const columnStyle = cols && timeCols
    ? {
        "--doc-columns": [showLoc ? "16%" : "", showOwner ? "13%" : "", ...timeCols.map(() => "128px"), "28px"].join(" "),
        "--doc-fields": [...cols.map(() => "96px"), "40px"].join(" "),
        "--doc-count": cols.length,
      } as React.CSSProperties
    : undefined;
  return (
    <div className={`doc-table${timeCols ? " home-table" : ""}${grid ? " cards" : ""}`} style={columnStyle}>
      <div className="doc-table-head">
        {heading("title", ui("标题"))}
        {showLoc && <span className="c-location">{ui("位置")}</span>}
        {showOwner && <span className="c-owner">{ui("所有者")}</span>}
        {timeCols ? timeCols.map((k) => heading(k, label(k))) : heading("time", timeLabel ?? "")}
        {gridProp === undefined ? (
          <button className="icon-btn small" title={grid ? ui("列表视图") : ui("卡片视图")} onClick={() => setGrid(!grid)}>
            {grid ? <I.bullet /> : <I.grid />}
          </button>
        ) : (
          <span />
        )}
      </div>
      {grid ? <div className="quick-grid">
        {ordered.map((d) => (
          <div className="quick-card" key={d.id}>
            <button title={d.title} onPointerEnter={d.isFolder ? undefined : prepareConnection} onClick={() => onOpen(d.id)}>
              <div className="quick-cover" style={coverStyle(d.cover, d.coverY, "thumbnail") ?? undefined}>
                <span className="quick-icon"><DocIcon doc={d} size={28} /></span>
              </div>
              <div className="quick-title">{d.title || ui("未命名文档")}</div>
              <div className="quick-sub">{timeCols ? listTime(firstTime(d)) : relTime(firstTime(d))}</div>
            </button>
            <DocRowMenu doc={d} actions={actions} />
          </div>
        ))}
      </div> : ordered.map((d) => (
        <div key={d.id} className="doc-table-row" onPointerEnter={d.isFolder ? undefined : prepareConnection} onClick={() => onOpen(d.id)}
          draggable
          onDragStart={(e) => { e.dataTransfer.setData("text/doc-id", d.id); e.dataTransfer.effectAllowed = "move"; }}
          onDragOver={(e) => {
            if (!d.isFolder || !e.dataTransfer.types.includes("text/doc-id")) return;
            e.preventDefault();
            e.currentTarget.classList.add("drop-inside");
          }}
          onDragLeave={(e) => e.currentTarget.classList.remove("drop-inside")}
          onDrop={(e) => {
            e.currentTarget.classList.remove("drop-inside");
            if (!d.isFolder) return;
            e.preventDefault();
            const id = e.dataTransfer.getData("text/doc-id");
            if (id && id !== d.id && byId.has(id)) actions.move(id, d.id);
          }}>
          <button className="c-name" title={d.title}>
            <DocIcon doc={d} size={22} />
            <span className="name-text">{d.title || ui("未命名文档")}</span>
            {d.starred && <I.starFill size={13} />}
          </button>
          {!showLoc ? null : d.parentId && byId.has(d.parentId) ? (
            <button className="c-location" onClick={(e) => { e.stopPropagation(); onOpen(d.parentId!); }}>
              {byId.get(d.parentId)?.title || ui("未命名文档")}
            </button>
          ) : <span className="c-location">{ui("我的文档库")}</span>}
          {showOwner && <span className="c-owner" title={d.createdBy ? whoTitle(d.createdBy) : undefined}>
            {d.createdBy ? (
              <>
                <WhoAvatar who={d.createdBy} size={18} />
                <span className="name-text">{whoName(d.createdBy)}</span>
              </>
            ) : (
              "—"
            )}
          </span>}
          {timeCols ? (
            timeCols.map((k) => (
              <span key={k} className="c-time" title={fullTime(colTime(d, k))}>
                {listTime(colTime(d, k)) || "—"}
              </span>
            ))
          ) : (
            <span className="c-time" title={fullTime(time?.(d))}>
              {relTime(time?.(d)) || "—"}
            </span>
          )}
          <span className="c-op">
            <DocRowMenu doc={d} actions={actions} />
          </span>
        </div>
      ))}
    </div>
  );
}

// ---------- 主页 ----------

type ViewCfg = { type: "" | "doc" | "shortcut"; cols: ColKey[]; sort: { key: SortKey; asc: boolean }; grid: boolean };
type HomeViews = { custom: { id: string; name: string }[]; cfg: Record<string, ViewCfg> };
const HOME_VIEWS_KEY = "docs-home-views";
function loadHomeViews(): HomeViews {
  try {
    const v = JSON.parse(localStorage.getItem(HOME_VIEWS_KEY) || "null");
    if (v && Array.isArray(v.custom) && v.cfg && typeof v.cfg === "object") return v;
  } catch {}
  return { custom: [], cfg: {} };
}
function viewCfg(hv: HomeViews, id: string): ViewCfg {
  const custom = id.startsWith("v-");
  // 飞书默认：最近访问按访问时间、归我所有/新视图按创建时间倒序；新视图显示修改时间
  const base: ViewCfg = {
    type: "",
    cols: custom ? ["location", "owner", "updated", "created"] : ["location", "owner", "created", "visited"],
    sort: id === "recent" ? { key: "visited", asc: false } : id === "starred" ? { key: "updated", asc: false } : { key: "created", asc: false },
    grid: false,
  };
  return { ...base, ...(hv.cfg[id] ?? {}) };
}

function HomeView({
  tab,
  setTab,
  docs,
  visitor,
  onOpen,
  onCreate,
  onTemplates,
  onImport,
  collapsed,
  onExpand,
  actions,
}: {
  docs: DocMeta[];
  visitor: Visitor;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onTemplates: () => void;
  onImport: (accept?: string) => void;
  tab: string;
  setTab: (id: string) => void;
  collapsed: boolean;
  onExpand: () => void;
  actions: DocActions;
}) {
  // 飞书主页：最近访问 / 归我所有 / 收藏 / 自建视图（＋）；每个标签记住自己的筛选、显示列、排序和列表/卡片
  const [hv, setHv] = useState<HomeViews>(loadHomeViews);
  const saveHv = (next: HomeViews) => {
    setHv(next);
    try {
      localStorage.setItem(HOME_VIEWS_KEY, JSON.stringify(next));
    } catch {}
  };
  const tabs: [string, string][] = [["recent", ui("最近访问")], ["mine", ui("归我所有")], ["starred", ui("收藏")], ...hv.custom.map((v) => [v.id, v.name] as [string, string])];
  const cur = tabs.some(([id]) => id === tab) ? tab : "recent";
  const cfg = viewCfg(hv, cur);
  const setCfg = (patch: Partial<ViewCfg>) => saveHv({ ...hv, cfg: { ...hv.cfg, [cur]: { ...cfg, ...patch } } });
  const [pop, setPop] = useState<{ kind: "filter" | "display" | "view"; el: HTMLElement; id?: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const views = useRef<HTMLDivElement>(null);
  useEffect(() => {
    views.current?.querySelector(".tab-wrap.on, .tab-rename")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [cur, renaming]);
  const addView = () => {
    const id = `v-${Date.now().toString(36)}`;
    saveHv({ ...hv, custom: [...hv.custom, { id, name: ui("未命名视图") }] });
    setTab(id);
    setRenaming(id);
  };
  const [upload, setUpload] = useState<HTMLElement | null>(null);
  const list = useMemo(() => {
    let l = docs;
    if (cur === "mine") l = l.filter((d) => d.createdBy?.id === visitor.id && d.createdBy.kind === visitor.kind);
    if (cur === "starred") l = l.filter((d) => d.starred);
    if (cur === "recent") l = l.filter((d) => d.viewedAt || (d.createdBy?.id === visitor.id && !d.visitForgotten));
    if (cfg.type === "doc") l = l.filter((d) => !d.shortcutOf);
    if (cfg.type === "shortcut") l = l.filter((d) => d.shortcutOf);
    return l;
  }, [docs, cur, cfg.type, visitor.id, visitor.kind]);
  const filters = <>
    <button className={`icon-btn small ${cfg.type ? "on" : ""}`} title={ui("筛选")} data-testid="home-filter"
      aria-expanded={pop?.kind === "filter"} onClick={(e) => setPop(pop?.kind === "filter" ? null : { kind: "filter", el: e.currentTarget })}><I.filter /></button>
    <button className="icon-btn small" title={ui("显示设置")} data-testid="home-display"
      aria-expanded={pop?.kind === "display"} onClick={(e) => setPop(pop?.kind === "display" ? null : { kind: "display", el: e.currentTarget })}><I.display /></button>
  </>;
  return (
    <div className="page">
      <PageHead title={ui("主页")} collapsed={collapsed} onExpand={onExpand}>
        {!GUEST && <MyTasksButton onOpen={actions.open} />}
        {!GUEST && <NoticeBell onOpen={actions.open} />}
        <button className="icon-btn" title={ui("搜索文档")} onClick={actions.search}><I.search /></button>
      </PageHead>
      <div className="page-body">
        <div className="quick-create">
          <div className="qc-card">
            {/* 飞书：点整张「新建」卡都弹出新建菜单 */}
            <button className="qc-new" onClick={(e) => actions.create(e.currentTarget.parentElement!)}>
              <I.createDoc /><span><b>{ui("新建")}</b><em>{ui("新建文档开始协作")}</em></span>
            </button>
            <button title={ui("更多新建方式")} onClick={(e) => actions.create(e.currentTarget.parentElement!)}>
              <I.chevronDown size={14} />
            </button>
          </div>
          <div className="qc-card">
            <button onClick={() => onImport()}>
              <I.uploadDoc /><span><b>{ui("上传")}</b><em>{ui("上传本地文件")}</em></span>
            </button>
            <button title={ui("上传选项")} onClick={(e) => setUpload(upload ? null : e.currentTarget.parentElement)}>
              <I.chevronDown size={14} />
            </button>
          </div>
          <div className="qc-card">
            <button onClick={onTemplates}>
              <I.templates /><span><b>{ui("模板库")}</b><em>{ui("选择模板快速新建")}</em></span>
            </button>
          </div>
        </div>
        {upload && <Menu anchor={upload} onClose={() => setUpload(null)} items={[
          { label: ui("Word 文档"), icon: <I.docBlue />, hint: ".docx", onClick: () => onImport(".docx") },
          { label: "Markdown", icon: <I.code />, hint: ".md", onClick: () => onImport(".md,.markdown") },
          { label: ui("纯文本"), icon: <I.text />, hint: ".txt", onClick: () => onImport(".txt") },
          { label: ui("思维导图"), icon: <I.mindmap />, hint: "XMind / MM / OPML", onClick: () => onImport(mapFileTypes) },
        ]} />}
        <div className="tabs home-tabs">
          <div className="home-views" ref={views} role="group" aria-label={ui("文档视图")}>
            {tabs.map(([id, name]) =>
              renaming === id ? (
                <input
                  key={id}
                  className="tab-rename"
                  aria-label={ui("视图名称")}
                  autoFocus
                  defaultValue={name}
                  maxLength={30}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim() || ui("未命名视图");
                    saveHv({ ...hv, custom: hv.custom.map((c) => (c.id === id ? { ...c, name: v } : c)) });
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") e.currentTarget.value = name;
                    if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
                  }}
                />
              ) : (
                <span key={id} className={`tab-wrap ${cur === id ? "on" : ""}`}>
                  <button title={name} aria-pressed={cur === id} className={cur === id ? "on" : ""} onClick={() => setTab(id)} onDoubleClick={() => id.startsWith("v-") && setRenaming(id)}>
                    {name}
                  </button>
                  {id.startsWith("v-") && cur === id && (
                    <button className="icon-btn small tab-more" title={ui("更多")} aria-haspopup="menu" aria-expanded={pop?.kind === "view"}
                      onClick={(e) => setPop(pop?.kind === "view" ? null : { kind: "view", el: e.currentTarget, id })}>
                      <I.moreV size={14} />
                    </button>
                  )}
                </span>
              ),
            )}
          </div>
          <button className="tab-add" title={ui("新建视图")} onClick={addView}><I.plus size={15} /></button>
          <span className="tabs-spacer" />
          {filters}
          <span className="view-switch" role="group" aria-label={ui("显示方式")}>
            <button className={`icon-btn small ${!cfg.grid ? "on" : ""}`} aria-pressed={!cfg.grid} title={ui("列表视图")} onClick={() => setCfg({ grid: false })}><I.bullet /></button>
            <button className={`icon-btn small ${cfg.grid ? "on" : ""}`} aria-pressed={cfg.grid} title={ui("卡片视图")} onClick={() => setCfg({ grid: true })}><I.grid /></button>
          </span>
        </div>
        {pop?.kind === "filter" && (
          <Popover anchor={pop.el} onClose={() => setPop(null)}>
            <div className="home-filter">
              <div className="home-pop-title">{ui("设置筛选条件")}</div>
              <label>
                {ui("类型")}
                <select value={cfg.type} onChange={(e) => setCfg({ type: e.target.value as ViewCfg["type"] })}>
                  <option value="">{ui("请选择文档类型")}</option>
                  <option value="doc">{ui("文档")}</option>
                  <option value="shortcut">{ui("快捷方式")}</option>
                </select>
              </label>
            </div>
          </Popover>
        )}
        {pop?.kind === "display" && (
          <Popover anchor={pop.el} onClose={() => setPop(null)}>
            <div className="home-display">
              {HOME_COLS.map(([k, label]) => {
                const on = cfg.cols.includes(k);
                return (
                  <button
                    key={k}
                    data-col={k}
                    className={on ? "" : "off"}
                    onClick={() => setCfg({ cols: on ? cfg.cols.filter((c) => c !== k) : HOME_COLS.map(([c]) => c).filter((c) => c === k || cfg.cols.includes(c)) })}
                  >
                    <span>{label}</span>
                    {on ? <I.eye /> : <I.eyeOff />}
                  </button>
                );
              })}
            </div>
          </Popover>
        )}
        {pop?.kind === "view" && pop.id && (
          <Menu
            anchor={pop.el}
            onClose={() => setPop(null)}
            items={[
              { label: ui("重命名"), icon: <I.edit />, onClick: () => setRenaming(pop.id!) },
              {
                label: ui("删除"),
                icon: <I.trash />,
                danger: true,
                onClick: () => {
                  const { [pop.id!]: _drop, ...rest } = hv.cfg;
                  saveHv({ custom: hv.custom.filter((c) => c.id !== pop.id), cfg: rest });
                  setTab("recent");
                },
              },
            ]}
          />
        )}
        <DocTable
          key={cur}
          library={docs}
          docs={list}
          onOpen={onOpen}
          actions={actions}
          cols={cfg.cols}
          sort={cfg.sort}
          onSort={(sort) => setCfg({ sort })}
          grid={cfg.grid}
        />
        {!list.length && (
          <div className="empty-block">
            <svg width="116" height="108" viewBox="0 0 116 108" aria-hidden="true">
              <ellipse cx="59" cy="86" rx="50" ry="9" fill="var(--bg-2)" />
              <path d="M20 43 53 6l48 17-32 49z" fill="#bacefd"/>
              <path d="M48 9q-8-3-13 4L9 62l49 19 34-54Z" fill="#e1eaff"/>
              <path d="m44 21 27 10m-33 0 27 10m-33 0 14 5" stroke="#99b7ff" strokeWidth="3" strokeLinecap="round"/>
              <path d="M11 52C-6 13 44 28 76 54s36 45 4 38" fill="none" stroke="#3370ff" strokeWidth="5" strokeDasharray="29 5 7 6 18 58 48 5" />
              <path d="M91 9v14M84 16h14" stroke="#18b7a2" strokeWidth="4" strokeLinecap="round" />
            </svg>
            <p>{tab === "starred" ? ui("收藏的文档会显示在这里") : ui("当前列表暂无内容")}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ListView({
  library,
  title,
  empty,
  docs,
  onOpen,
  collapsed,
  onExpand,
  actions,
}: {
  title: string;
  empty: string;
  library: DocMeta[];
  docs: DocMeta[];
  onOpen: (id: string) => void;
  collapsed: boolean;
  onExpand: () => void;
  actions: DocActions;
}) {
  return (
    <div className="page">
      <PageHead title={title} collapsed={collapsed} onExpand={onExpand} />
      <div className="page-body">
        {docs.length ? (
          <DocTable library={library} docs={docs} onOpen={onOpen} actions={actions} timeLabel={ui("最近更新")} time={(d) => d.updatedAt} />
        ) : (
          <div className="empty-block">
            <I.star size={40} />
            <p>{empty}</p>
            <span className="muted">{ui("在文档顶部点击 ☆ 即可收藏")}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- 回收站 ----------

function TrashView({ collapsed, onExpand, onChanged, phone, query = "" }: { collapsed: boolean; onExpand: () => void; onChanged: () => void; phone?: boolean; query?: string }) {
  // 和飞书一样：名称 / 操作者 / 剩余时间，右上角列表/卡片切换，行尾 ⋯（恢复、彻底删除），勾选后底部批量操作
  const [list, setList] = useState<DocMeta[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [grid, setGrid] = useState(false);
  const [menu, setMenu] = useState<{ el: HTMLElement; doc: DocMeta } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setSel(new Set()); }, [query]);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    return api.listTrash().then((l) => {
      setList(l);
      setSel((s) => new Set([...s].filter((id) => l.some((d) => d.id === id))));
    }, () => setFailed(true));
  };
  useEffect(() => {
    load();
  }, []);
  const left = (d: DocMeta) => {
    const end = d.trashExpiresAt ? Date.parse(d.trashExpiresAt) : Date.parse(d.trashedAt ?? "") + 30 * 86400_000;
    const ms = end - Date.now();
    if (!(ms > 0)) return ui("即将删除");
    if (ms < 86400_000) return ms < 3600_000 ? ui("不到 1 小时") : ui("{0} 小时", Math.floor(ms / 3600_000));
    return ui("{0} 天", Math.ceil(ms / 86400_000));
  };
  const restore = async (ds: DocMeta[]) => {
    if (busy) return;
    setBusy(true);
    let errors = 0;
    for (const d of ds) await api.restoreDoc(d.id).catch(() => errors++);
    setBusy(false);
    if (phone && errors) toast(ui("{0} 个项目恢复失败，请重试", errors));
    else toast(ds.length === 1 ? ui("已恢复「{0}」", ds[0].title || ui("未命名文档")) : ui("已恢复 {0} 个项目", ds.length));
    load();
    onChanged();
  };
  const purge = async (ds: DocMeta[]) => {
    const one = ds.length === 1;
    const ok = await confirmDialog({
      title: one ? ui("是否彻底删除这个项目?") : ui("是否彻底删除这 {0} 个项目?", ds.length),
      body: phone && one
        ? ui("「{0}」删除后无法恢复。", ds[0].title || ui("未命名文档"))
        : one ? ui("彻底删除该项目后，将无法恢复。") : ui("彻底删除这些项目后，将无法恢复。"),
      ok: ui("删除"),
      danger: true,
    });
    if (!ok || busy) return;
    setBusy(true);
    let errors = 0;
    for (const d of ds) await api.deleteDoc(d.id).catch(() => errors++);
    setBusy(false);
    toast(phone && errors ? ui("{0} 个项目删除失败，请重试", errors) : ui("已彻底删除"));
    load();
  };
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const visible = phone && query.trim() ? list?.filter((d) =>
    (d.title || ui("未命名文档")).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) : list;
  const picked = (visible ?? []).filter((d) => sel.has(d.id));
  const all = !!visible?.length && picked.length === visible.length;
  if (phone) {
    if (!visible || failed) return <PhoneListStatus failed={failed} retry={load} />;
    if (!visible.length) return <div className="pd-empty" role="status">
      <I.trash size={32} />{query.trim() ? ui("没有匹配的项目") : ui("回收站是空的")}
    </div>;
    const detail = (d: DocMeta) =>
      [d.trashedBy && whoName(d.trashedBy), left(d) === ui("即将删除") ? left(d) : ui("剩余 {0}", left(d)), d.descendants && ui("含 {0} 篇子文档", d.descendants)]
        .filter(Boolean).join(" · ");
    return <>
      <div className="pd-trash-tools">
        <button className="pd-button" onClick={() => setSel(all ? new Set() : new Set(visible.map((d) => d.id)))}>
          {all ? ui("取消全选") : ui("全选")}
        </button>
        {picked.length ? <>
          <span>{ui("已选 {0} 项", picked.length)}</span>
          <button className="pd-button" disabled={busy} onClick={() => restore(picked)}>{ui("恢复")}</button>
          <button className="pd-button danger" disabled={busy} onClick={() => purge(picked)}>{ui("彻底删除")}</button>
        </> : <button className="pd-button" aria-label={grid ? ui("列表视图") : ui("卡片视图")} onClick={() => setGrid(!grid)}>
          {grid ? <I.bullet /> : <I.grid />}
        </button>}
      </div>
      <div className={grid ? "pd-files" : "pd-files list"}>
        {visible.map((d) => (
          <article key={d.id} className="pd-card">
            <label className="pd-open">
              <input type="checkbox" checked={sel.has(d.id)} onChange={() => toggle(d.id)} />
              {grid && <span className="pd-cover" style={coverStyle(d.cover, d.coverY, "thumbnail") ?? undefined}>
                {!d.cover && <DocIcon doc={d} size={32} />}
              </span>}
              <span className="pd-file-info">
                <b>{d.title || ui("未命名文档")}</b>
                <span className="pd-meta">{detail(d)}</span>
              </span>
            </label>
            <button className="icon-btn row-more" aria-label={ui("更多操作，{0}", d.title || ui("未命名文档"))}
              disabled={busy} onClick={(event) => setMenu({ el: event.currentTarget, doc: d })}>
              <I.more />
            </button>
          </article>
        ))}
      </div>
      {menu && <Menu anchor={menu.el} phoneTitle={menu.doc.title || ui("未命名文档")} phoneDetail={detail(menu.doc)}
        onClose={() => setMenu(null)} items={[
          { label: ui("恢复"), icon: <I.restore />, onClick: () => restore([menu.doc]) },
          { label: ui("彻底删除"), danger: true, icon: <I.trash />, onClick: () => purge([menu.doc]) },
        ]} />}
    </>;
  }
  return (
    <div className="page">
      {!phone && <PageHead title={ui("回收站")} collapsed={collapsed} onExpand={onExpand} />}
      <div className={`page-body trash-page${sel.size ? " selecting" : ""}${grid ? " is-grid" : ""}`}>
        {list && list.length === 0 && (
          <div className="empty-block">
            <I.trash size={40} />
            <p>{ui("回收站是空的")}</p>
          </div>
        )}
        {list && list.length > 0 && (
          <div className="doc-table">
            <div className="doc-table-head trash-row">
              <span className="c-name">
                <input
                  type="checkbox"
                  className="trash-check"
                  aria-label={ui("全选")}
                  checked={all}
                  ref={(el) => {
                    if (el) el.indeterminate = !all && sel.size > 0;
                  }}
                  onChange={() => setSel(all ? new Set() : new Set(list.map((d) => d.id)))}
                />
                {ui("名称")}
              </span>
              {!grid ? (
                <>
                  <span className="c-owner">{ui("操作者")}</span>
                  <span className="c-time">{ui("剩余时间")}</span>
                </>
              ) : (
                <>
                  <span />
                  <span />
                </>
              )}
              <span className="c-op">
                <button className="icon-btn small" title={grid ? ui("切换至列表视图") : ui("切换至卡片视图")} onClick={() => setGrid(!grid)}>
                  {grid ? <I.bullet /> : <I.grid />}
                </button>
              </span>
            </div>
            {grid ? (
              <div className="quick-grid trash-grid">
                {list.map((d) => (
                  <div
                    key={d.id}
                    className={`quick-card trash-card${sel.has(d.id) ? " picked" : ""}`}
                    onClick={() => sel.size && toggle(d.id)}
                  >
                    <div className="quick-cover trash-card-cover" style={coverStyle(d.cover, d.coverY, "thumbnail") ?? undefined}>
                      <input
                        type="checkbox"
                        className="trash-check"
                        aria-label={ui("选择")}
                        checked={sel.has(d.id)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggle(d.id)}
                      />
                      {!d.cover && <DocIcon doc={d} size={42} />}
                    </div>
                    <div className="trash-card-foot">
                      <DocIcon doc={d} size={18} />
                      <div className="trash-card-meta">
                        <div className="trash-card-title">{d.title || ui("未命名文档")}</div>
                        <div className="trash-card-sub">
                          {d.trashedBy ? whoName(d.trashedBy) : "—"} {ui("· 剩余")} {left(d)}
                        </div>
                      </div>
                      <button
                        className="icon-btn small row-more"
                        title={ui("更多操作")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenu({ el: e.currentTarget, doc: d });
                        }}
                      >
                        <I.more />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              list.map((d) => (
                <div key={d.id} className={`doc-table-row static trash-row${sel.has(d.id) ? " picked" : ""}`} onClick={() => sel.size && toggle(d.id)}>
                  <span className="c-name">
                    <input
                      type="checkbox"
                      className="trash-check"
                      aria-label={ui("选择")}
                      checked={sel.has(d.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggle(d.id)}
                    />
                    <DocIcon doc={d} size={20} />
                    <span className="name-text">{d.title || ui("未命名文档")}</span>
                    {!!d.descendants && <span className="muted small">{ui("含 {0} 篇子文档", d.descendants)}</span>}
                  </span>
                  <span className="c-owner" title={d.trashedBy ? whoTitle(d.trashedBy) : undefined}>
                    {d.trashedBy ? (
                      <>
                        <WhoAvatar who={d.trashedBy} size={18} />
                        <span className="name-text">{whoName(d.trashedBy)}</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </span>
                  <span className="c-time" title={d.trashedAt ? ui("删除于 {0}", relTime(d.trashedAt)) : undefined}>{left(d)}</span>
                  <span className="c-op">
                    <button
                      className="icon-btn small row-more"
                      title={ui("更多操作")}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenu({ el: e.currentTarget, doc: d });
                      }}
                    >
                      <I.more />
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
      {!!sel.size && (
        <div className="trash-bar">
          <input
            type="checkbox"
            className="trash-check"
            aria-label={ui("取消选择")}
            checked
            ref={(el) => {
              if (el) el.indeterminate = !all;
            }}
            onChange={() => setSel(new Set())}
          />
          <button className="btn trash-restore" onClick={() => restore(picked)}>
            {ui("恢复")}
          </button>
          <button className="btn trash-purge" onClick={() => purge(picked)}>
            {ui("彻底删除")}
          </button>
        </div>
      )}
      {menu && (
        <Menu
          anchor={menu.el}
          onClose={() => setMenu(null)}
          items={[
            { label: ui("恢复"), icon: <I.restore />, onClick: () => restore([menu.doc]) },
            { label: ui("彻底删除"), icon: <I.trash />, onClick: () => purge([menu.doc]) },
          ]}
        />
      )}
    </div>
  );
}

function Missing({ id, onHome, onUnlocked }: { id: string | null; onHome: () => void; onUnlocked: () => void }) {
  // 文档在，只是没有权限（或要输入访问密码）
  const [denied, setDenied] = useState<ShareView | null>(null);
  const [entry, setEntry] = useState<string | null>(null);
  useEffect(() => {
    setEntry(null);
    if (GUEST && id) memberEntry(id, readAnchor(location.hash)).then(setEntry, () => {});
  }, [id]);
  useEffect(() => {
    setDenied(null);
    if (!id) return;
    shareApi.get(id).then((v) => !v.role && setDenied(v), () => {});
  }, [id]);
  if (denied && id && (denied.needsPassword || !GUEST)) {
    return <NoAccess docId={id} info={{ password: denied.needsPassword, owner: denied.owner, requestable: !!denied.owner }} onUnlocked={onUnlocked} onHome={onHome} />;
  }
  if (GUEST) {
    return (
      <div className="empty-block full">
        <I.doc size={44} />
        <p>{ui("这个链接没有公开的内容")}</p>
        <span className="muted">{entry ? ui("如果你有这台云电脑的访问权限，可以登录后打开。否则请向分享给你的人要一个新链接") : ui("请向分享给你的人要一个新链接")}</span>
        {entry && <a style={{ textDecoration: "none" }} className="btn primary" href={entry} data-testid="member-entry">{ui("登录 PAC 打开")}</a>}
      </div>
    );
  }
  return (
    <div className="empty-block full">
      <I.doc size={44} />
      <p>{ui("文档不存在或已被删除")}</p>
      <span className="muted">{ui("如果是误删，可以去回收站里找回")}</span>
      <button className="btn primary" onClick={onHome}>
        {ui("返回主页")}
      </button>
    </div>
  );
}

function OutsideFile({
  path,
  text,
  error,
  onImport,
  onClose,
  collapsed,
  onExpand,
}: {
  path: string;
  text: string | null;
  error: string;
  onImport: () => void;
  onClose: () => void;
  collapsed: boolean;
  onExpand: () => void;
}) {
  return (
    <div className="page">
      <PageHead title={path.split("/").pop() || path} collapsed={collapsed} onExpand={onExpand}>
        {text !== null && (
          <button className="btn primary" onClick={onImport}>
            {ui("导入并编辑")}
          </button>
        )}
        <button className="btn" onClick={onClose}>
          {ui("关闭")}
        </button>
      </PageHead>
      <div className="page-body">
        <div className="outside-notice">
          <I.info size={14} /> {ui("这个文件不在文档库中：")}<em>{path}</em>
          {text === null && <span>{ui("可以在「新建 → 导入」里把它收进文档库。")}</span>}
          {error && <span role="alert">{error}</span>}
        </div>
        {text !== null && <pre className="outside-text">{text}</pre>}
      </div>
    </div>
  );
}
