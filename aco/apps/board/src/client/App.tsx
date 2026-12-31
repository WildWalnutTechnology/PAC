import { ui, uiLocale } from "./i18n";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BoardChangeData } from "@plait-board/react-board";
import { Drawnix } from "@drawnix/drawnix";
import type { PlaitElement, PlaitTheme } from "@plait/core";
import { PlaitBoard, PlaitPointerType, toImage, toSvgData } from "@plait/core";
import { measureElement, DEFAULT_FONT_FAMILY } from "@plait/common";
import {
  apiUrl, listBoards, getBoard, createBoard, saveBoard,
  renameBoard, deleteBoard, postExportResult,
} from "./api";
import { BoardSidebar, SidebarCollapsedButton, loadCollapsed, saveCollapsed } from "./BoardSidebar";
import { enableBoardTouch, fitPhoneBoard, useBoardLayout, useBoardViewport } from "./boardTouch";
import { boardTheme, createBoardDraft } from "./boardDraft.js";
import { PhoneBoardLibrary, type BoardStart } from "./PhoneBoardLibrary";
import { PhoneBoardEditor, initialPointer } from "./PhoneBoardEditor";
import { createMindmapData, getRoot, type Topic } from "@t3tools/pac-mindmap/model";
import type { RecoveredText } from "@t3tools/pac-mindmap/merge";
import { LibraryImport, outlineFileTypes } from "@t3tools/pac-mindmap/library";
import { mindChannel } from "./mindPresence";
import { BoardMindEditor, MindPicker } from "./BoardMindEditor";
import { SHAPE_TEXT_RATIO } from "../shared/elements.js";

type BoardDoc = {
  id: string; title: string; version: number;
  children: PlaitElement[]; theme?: PlaitTheme;
  updatedAt?: string; updatedBy?: { kind: string; id: string; label: string };
};

import type { BoardMeta } from "./BoardSidebar";

const FONT_SIZE = 14;
const TEXT_PAD = 4 * 2 + 8; // ShapeDefaultSpace.rectangleAndText*2 + stroke slack
const iPhoneHost = /iPhone|iPod/i.test(navigator.userAgent)
  || new URLSearchParams(window.location.search).get("pac_layout") === "phone";

function currentTarget() {
  const params = new URLSearchParams(window.location.search);
  return splitTarget(params.get("target") ?? params.get("pac_target"));
}

function splitTarget(raw: string | null) {
  const match = raw?.match(/^([\w-]+)#mind-([\w-]+)\.([\w-]+)$/);
  return match ? { id: match[1], rootId: match[2], topic: match[3] } : { id: raw };
}

const viewportKey = (id: string) => `pac-board-viewport:${id}`;
const loadViewport = (id: string) => {
  try { return JSON.parse(localStorage.getItem(viewportKey(id)) ?? "null"); } catch { return null; }
};

/** Re-measure server-created elements and grow rects so text never clips. */
function fixAutosize(board: PlaitBoard, children: PlaitElement[]): PlaitElement[] {
  let changed = false;
  const strip = (el: any) => {
    if (el?.pacAutosize) { delete el.pacAutosize; changed = true; }
    (el?.children ?? []).forEach(strip);
  };
  const next = children.map((el: any) => {
    strip(el);
    if (el.type === "geometry" && el.shape !== "text" && el.text && el.points?.length === 2) {
      const [a, b] = el.points;
      const w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
      try {
        const size = measureElement(board, el.text, { fontSize: FONT_SIZE, fontFamily: DEFAULT_FONT_FAMILY });
        // non-rectangular shapes give the text only part of the rect
        // (Plait's widthRatio: diamond/parallelogram/triangle 1/2, ellipse/hexagon 3/4)
        const ratio = SHAPE_TEXT_RATIO[el.shape] ?? 1;
        const needW = size.width / ratio + TEXT_PAD;
        const needH = (el.shape === "triangle" || el.shape === "merge")
          ? (size.height * 5) / 3 + TEXT_PAD
          : size.height / (ratio === 1 ? 1 : ratio) + TEXT_PAD;
        if (needW > w || needH > h) {
          const nw = Math.max(w, needW), nh = Math.max(h, needH);
          el.points = [a, [a[0] + nw, a[1] + nh]];
          changed = true;
        }
      } catch { /* measuring failed; keep estimate */ }
    }
    return el;
  });
  return changed ? next : children;
}

export function App() {
  const [doc, setDoc] = useState<BoardDoc | null>(null);
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [value, setValue] = useState<PlaitElement[]>([]);
  const [theme, setTheme] = useState<PlaitTheme>();
  const [choice, setChoice] = useState<{ id: string; rootId: string | null; topic?: string; rev?: number } | null>(() => {
    const target = currentTarget();
    return target.rootId ? { id: target.id!, rootId: target.rootId, topic: target.topic } : null;
  });
  const maps = useMemo(() => value.map((element) => getRoot({ children: [element] })).filter((root): root is Topic => !!root), [value]);
  const mode = choice && doc?.id === choice.id ? choice : null;
  const activeMap = mode ? maps.find((map) => map.id === mode.rootId)
    : value.length === 1 && maps[0]?.pacView ? maps[0] : undefined;
  const channel = useMemo(() => activeMap && doc ? mindChannel(doc.id) : undefined, [doc?.id, activeMap?.id]);
  const [selectedTopics, setSelectedTopics] = useState<ReadonlySet<string>>();
  const [recovery, setRecovery] = useState<(RecoveredText & { boardId: string })[]>([]);
  const recovered = useMemo(() => recovery.filter((item) =>
    item.boardId === doc?.id && item.rootId === activeMap?.id), [recovery, doc?.id, activeMap?.id]);
  const [commentsRev, setCommentsRev] = useState(0);
  const [justCreated, setJustCreated] = useState(false);
  const [start, setStart] = useState<BoardStart>();
  const { touch, phone, compact, compactTools, narrow } = useBoardLayout();
  const [listReady, setListReady] = useState(false);
  const [phoneReady, setPhoneReady] = useState(false);
  const [failedTarget, setFailedTarget] = useState<string>();
  const library = useRef({ query: null as string | null, grid: true, scroll: 0, beforeSearch: 0 });
  // The phone list is a transient overlay. Never persist opening it as a desktop preference.
  const [listOpen, setListOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => ({
    wide: loadCollapsed(false), narrow: loadCollapsed(true),
  }));
  const sidebarCollapsed = compact ? !listOpen : narrow ? collapsed.narrow : collapsed.wide;
  const toggleSidebar = (next: boolean) => {
    if (compact) {
      setListOpen(!next);
      return;
    }
    setCollapsed((prev) => ({ ...prev, [narrow ? "narrow" : "wide"]: next }));
    saveCollapsed(narrow, next);
  };

  const boardRef = useRef<PlaitBoard | null>(null);
  useBoardViewport(boardRef);
  useLayoutEffect(() => {
    if (activeMap) boardRef.current = null;
  }, [activeMap]);
  const docRef = useRef<BoardDoc | null>(null);
  const draftRef = useRef<ReturnType<typeof createBoardDraft> | null>(null);
  const applyingRef = useRef(false);
  const mergeRevision = useRef(0);
  const navigation = useRef(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const sseRef = useRef<EventSource | null>(null);
  const refreshSequence = useRef(0);
  const [listStale, setListStale] = useState(false);

  docRef.current = doc;

  const refreshList = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    try {
      const fresh = await listBoards();
      if (sequence !== refreshSequence.current) return;
      setBoards(fresh);
      setListReady(true);
      setListStale(false);
    } catch {
      if (sequence === refreshSequence.current) setListStale(true);
    }
  }, []);

  const flushDraft = useCallback(async () => {
    const draft = draftRef.current;
    if (!draft) return true;
    try {
      await draft.flush();
      if (draft !== draftRef.current) return false;
      if (!draft.dirty) setSaveFailed(false);
      return !draft.dirty;
    } catch {
      if (draft === draftRef.current) setSaveFailed(true);
      return false;
    }
  }, []);

  const applyRemote = useCallback((remote: BoardDoc) => {
    if (draftRef.current?.id !== remote.id) boardRef.current = null;
    draftRef.current?.dispose();
    setSaveFailed(false);
    setLoadFailed(false);
    setFailedTarget(undefined);
    const draft = createBoardDraft(remote, {
      previewAutosize: phone && iPhoneHost,
      save: saveBoard,
      load: getBoard,
      onConflict: (items: RecoveredText[]) => {
        if (draftRef.current === draft) setRecovery((pending) =>
          pending.concat(items.map((item) => ({ ...item, boardId: remote.id }))));
      },
      onError: () => {
        if (draftRef.current === draft) setSaveFailed(true);
      },
      onSaved: (saved: BoardDoc, replacement?: Pick<BoardDoc, "children" | "theme">) => {
        if (draftRef.current !== draft) return;
        setSaveFailed(false);
        if (replacement) {
          mergeRevision.current++;
          setValue(replacement.children);
          setTheme(replacement.theme);
        }
        setDoc((cur) => cur?.id === saved.id
          ? { ...cur, ...saved, ...replacement }
          : cur);
      },
    });
    draftRef.current = draft;
    applyingRef.current = true;
    try {
      const incoming = remote.children ?? [];
      const board = boardRef.current;
      const children = board
        ? draft.autosize(incoming, remote.theme, (items: PlaitElement[]) => fixAutosize(board, items))
        : incoming;
      setValue(children);
      setTheme(boardTheme(remote.theme));
      setDoc({ ...remote, children });
    } finally {
      setTimeout(() => { applyingRef.current = false; }, 0);
    }
  }, [phone]);

  const openBoard = useCallback(async (id: string) => {
    const visit = ++navigation.current;
    if (!(await flushDraft()) || visit !== navigation.current) return;
    const remote: BoardDoc = await getBoard(id);
    if (visit !== navigation.current) return;
    // A touch may have edited the current board while this request was in flight.
    if (draftRef.current?.dirty) {
      if (!(await flushDraft()) || visit !== navigation.current || docRef.current?.id === id) return;
    }
    const draft = draftRef.current;
    if (draft?.id === id && remote.version <= draft.version) return true;
    applyRemote(remote);
    setJustCreated(false);
    return true;
  }, [applyRemote, flushDraft]);

  const openFromLibrary = async (id: string, match?: BoardMeta["match"]) => {
    if (id !== docRef.current?.id && !(await openBoard(id))) return;
    if (match) setChoice((prev) => ({ id, rootId: match.rootId, topic: match.topicId, rev: (prev?.rev ?? 0) + 1 }));
    if (narrow) toggleSidebar(true);
  };

  const leaveBoard = useCallback(async (deleted = false) => {
    const visit = ++navigation.current;
    if (!deleted && (!(await flushDraft()) || visit !== navigation.current)) return;
    if (!deleted && draftRef.current?.dirty) return;
    draftRef.current?.dispose();
    draftRef.current = null;
    boardRef.current = null;
    docRef.current = null;
    setDoc(null);
    setValue([]);
    setTheme(undefined);
    setSaveFailed(false);
    setLoadFailed(false);
    setFailedTarget(undefined);
    setJustCreated(false);
    void refreshList();
  }, [flushDraft, refreshList]);

  const fileInput = useRef<HTMLInputElement>(null);
  const [mapFile, setMapFile] = useState<File>();
  const chooseMap = () => fileInput.current?.click();
  const importMap = <>
    <input type="file" hidden accept={outlineFileTypes} ref={fileInput} aria-label={ui("选择导入的导图文件")}
      onChange={(event) => {
        if (event.target.files?.[0]) setMapFile(event.target.files[0]);
        event.target.value = "";
      }} />
    {mapFile && <LibraryImport source={mapFile} close={() => setMapFile(undefined)}
      create={(title, root) => newBoard(true, { title, root })} />}
  </>;

  async function newBoard(kind: boolean | BoardStart = false, imported?: { title: string; root: Topic }) {
    const mind = kind === true;
    const visit = ++navigation.current;
    if (!(await flushDraft()) || visit !== navigation.current) {
      if (imported) throw new Error(ui("当前画板尚未保存，请稍后再导入"));
      return;
    }
    const created: BoardDoc = imported ? await createBoard(imported.title, [imported.root]) : mind
      ? await createBoard(ui("未命名思维导图"), [{ ...createMindmapData().children[0], pacView: "map" }])
      : await createBoard(ui("未命名画板"));
    if (visit !== navigation.current) return;
    if (!(await flushDraft()) || visit !== navigation.current) return;
    if (narrow && !phone) toggleSidebar(true);
    setStart(typeof kind === "string" ? kind : undefined);
    setJustCreated(!imported);
    applyRemote(created);
    void refreshList();
  }

  useEffect(() => {
    const save = () => { void flushDraft(); };
    const onVisibility = () => { if (document.hidden) save(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", save);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", save);
    };
  }, [flushDraft]);

  // ------------------------------------------------------------- bootstrap

  const bootstrap = useCallback(async () => {
    const visit = ++navigation.current;
    setLoadFailed(false);
    try {
      const list: BoardMeta[] = await listBoards();
      if (visit !== navigation.current) return;
      setBoards(list);
      setListStale(false);
      setListReady(true);
      const target = currentTarget().id;
      if (phone && !list.some(item => item.id === target)) {
        if (target) setLoadFailed(true);
        setPhoneReady(true);
        return;
      }
      const pick = (target && list.find((b) => b.id === target)) || list[0];
      if (pick) {
        await openBoard(pick.id);
      } else {
        const created: BoardDoc = await createBoard(ui("未命名画板"));
        if (visit !== navigation.current) return;
        setJustCreated(true);
        applyRemote(created);
        await refreshList();
      }
    } catch {
      if (!docRef.current) {
        setLoadFailed(true);
        if (phone) setPhoneReady(true);
      }
    }
  }, [applyRemote, openBoard, refreshList, phone]);

  useEffect(() => { void bootstrap(); }, [bootstrap]);

  // ------------------------------------------------------------- PAC host bridge

  const navigateBoard = useCallback((target: string) => {
    const { id, rootId, topic } = splitTarget(target);
    if (!id) return;
    const select = () => {
      if (rootId) setChoice((prev) => ({ id, rootId, topic, rev: (prev?.rev ?? 0) + 1 }));
    };
    setFailedTarget(undefined);
    if (id === docRef.current?.id) return select();
    const pending = openBoard(id).then((opened) => { if (opened) select(); });
    const visit = navigation.current;
    void pending.catch(() => {
      if (visit !== navigation.current) return;
      if (phone) setFailedTarget(target);
      else if (!docRef.current) setLoadFailed(true);
    });
  }, [openBoard, phone]);

  useEffect(() => {
    if (!phone || (!phoneReady && !activeMap) || window.parent === window) return;
    const notify = (active: boolean) => window.parent.postMessage({
      type: "pac.app.phoneNavigation", appId: "pac.board", active,
    }, "*");
    const show = () => {
      notify(true);
      window.parent.postMessage({ type: "pac.app.ready", appId: "pac.board", navigate: true }, "*");
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) show(); };
    const hide = () => notify(false);
    show();
    window.addEventListener("pageshow", restore);
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("pagehide", hide);
      hide();
    };
  }, [phone, phoneReady, !!activeMap]);

  useEffect(() => {
    if (window.parent === window) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as { type?: unknown; target?: unknown } | null;
      if (data?.type !== "pac.app.navigate") return;
      if (phone && data.target == null) {
        void leaveBoard();
        return;
      }
      if (typeof data.target === "string" && data.target) {
        navigateBoard(data.target);
      }
    };
    window.addEventListener("message", onMessage);
    if (!phone) window.parent.postMessage({ type: "pac.app.ready", appId: "pac.board", navigate: true }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, [navigateBoard, leaveBoard, phone]);

  useEffect(() => {
    if (!phone || doc || window.parent === window) return;
    window.parent.postMessage({ type: "pac.app.context", appId: "pac.board", title: "PAC Board" }, "*");
  }, [phone, doc?.id]);

  useEffect(() => {
    if (window.parent === window || !doc) return;
    const timer = window.setTimeout(() => {
      const board = boardRef.current as
        | (PlaitBoard & { selection?: { ranges?: unknown[] }; getSelectedElements?: () => PlaitElement[] })
        | null;
      const selected =
        typeof board?.getSelectedElements === "function" ? board.getSelectedElements() : [];
      // The desktop accepts up to 50 IDs. Never hand a partial set of mind
      // topics to the host as if it represented the complete selection.
      const topics = activeMap ? selectedTopics : undefined;
      const tooMany = !!topics && topics.size > 50;
      const selectedIds = activeMap ? (topics && !tooMany ? [...topics] : []) : selected
        .map((el) => (typeof (el as { id?: unknown }).id === "string" ? (el as { id: string }).id : ""))
        .filter(Boolean)
        .slice(0, 20);
      window.parent.postMessage(
        {
          type: "pac.app.context",
          appId: "pac.board",
          target: doc.id,
          title: doc.title,
          ...(selectedIds.length > 0 || tooMany
            ? {
                selection: {
                  kind: "element",
                  ids: selectedIds,
                  summary: topics
                    ? tooMany ? ui("已选中 {0} 个导图主题，超过 50 项，未传递主题 ID", topics.size) : ui("已选中 {0} 个导图主题", topics.size)
                    : ui("已选中 {0} 项", selectedIds.length),
                },
              }
            : {}),
        },
        "*",
      );
    }, 350);
    return () => window.clearTimeout(timer);
  }, [doc, value, activeMap, selectedTopics]);

  // Both the delete response and the SSE event announce the same removal. Retire
  // the draft synchronously so only one of them opens (or creates) a replacement.
  const afterDelete = useCallback(async (id: string) => {
    if (docRef.current?.id !== id || !draftRef.current) return;
    if (phone) return leaveBoard(true);
    draftRef.current.dispose();
    draftRef.current = null;
    boardRef.current = null;
    const visit = ++navigation.current;
    const list = await listBoards();
    if (visit !== navigation.current) return;
    setBoards(list);
    if (list[0]) return openBoard(list[0].id);
    const created: BoardDoc = await createBoard(ui("未命名画板"));
    if (visit !== navigation.current) return;
    setJustCreated(true);
    applyRemote(created);
    await refreshList();
  }, [applyRemote, openBoard, refreshList, phone, leaveBoard]);

  // ------------------------------------------------------------- SSE

  useEffect(() => {
    if (!doc && !phone) return;
    // Only a native board can answer whole-canvas export requests.
    const query = !doc ? "" : activeMap ? new URLSearchParams({ note: doc.id, root: activeMap.id })
      : new URLSearchParams({ board: doc.id });
    const es = new EventSource(apiUrl("api/events" + (query ? "?" + query : "")));
    const disconnect = channel?.connect(es);
    sseRef.current = es;
    es.addEventListener("board-changed", async (ev) => {
      const data = JSON.parse((ev as MessageEvent).data);
      const draft = draftRef.current;
      if (!draft || data.id !== draft.id || data.version <= draft.version) return;
      // An SSE notification can precede our own PUT response or arrive before
      // React renders its version. Compare with the acknowledged draft, and
      // don't lose a collaborator's newer event that arrived during that PUT.
      const visit = navigation.current;
      if (draft.dirty && !(await flushDraft())) return;
      if (visit !== navigation.current || draft !== draftRef.current || data.version <= draft.version) return;
      openBoard(draft.id).catch((e) => console.error(e));
    });
    if (activeMap) {
      const refresh = () => setCommentsRev((revision) => revision + 1);
      // Reconnects can miss SSE notifications while offline.
      es.addEventListener("open", refresh);
      es.addEventListener("mind-comments", (ev) => {
        if (JSON.parse(ev.data).id === doc?.id) refresh();
      });
    }
    es.addEventListener("boards-changed", () => refreshList());
    es.addEventListener("board-deleted", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data);
      void afterDelete(data.id).catch((e) => console.error("切换画板失败", e));
    });
    es.addEventListener("export-request", async (ev) => {
      const { requestId, format } = JSON.parse((ev as MessageEvent).data);
      const board = boardRef.current;
      const d = docRef.current;
      if (!board || !d) return;
      try {
        if (format === "svg") {
          const svgData = await toSvgData(board, { fillStyle: "white", padding: 20, ratio: 4 } as any);
          const text = String(svgData);
          const wm = text.match(/width="?([\d.]+)/), hm = text.match(/height="?([\d.]+)/);
          await postExportResult(d.id, requestId, {
            data: text, format: "svg",
            width: wm ? Number(wm[1]) : undefined, height: hm ? Number(hm[1]) : undefined,
          });
        } else {
          const dataUrl = await toImage(board, { fillStyle: "white" } as any);
          const img = new Image();
          img.src = String(dataUrl);
          await img.decode().catch(() => {});
          await postExportResult(d.id, requestId, {
            data: String(dataUrl).split(",")[1] ?? "", format: "png",
            width: img.naturalWidth || undefined, height: img.naturalHeight || undefined,
          });
        }
      } catch (e) {
        console.error("导出失败", e);
      }
    });
    return () => { disconnect?.(); es.close(); sseRef.current = null; };
  }, [doc?.id, activeMap?.id, channel, openBoard, afterDelete, refreshList, flushDraft, phone]);

  // ------------------------------------------------------------- render

  const actions = {
    rename: async (id: string, title: string) => {
      const current = id === docRef.current?.id;
      if (current && !(await flushDraft())) throw new Error(ui("画板尚未保存"));
      const meta = current ? await getBoard(id) : boards.find((b) => b.id === id);
      if (!meta) throw new Error(ui("画板不存在"));
      const saved: BoardDoc = await renameBoard(id, meta.version, title);
      if (id === docRef.current?.id && !draftRef.current?.dirty) applyRemote(saved);
      await refreshList();
    },
    remove: async (id: string) => {
      await deleteBoard(id);
      await refreshList();
      await afterDelete(id);
    },
  };

  if (phone && !doc) return (
    <div className="pac-board-app" data-touch="" data-phone="">
      {importMap}
      <PhoneBoardLibrary importMap={chooseMap} boards={boards} ready={listReady} failed={loadFailed || !!failedTarget}
        stale={listStale} refresh={refreshList}
        retry={failedTarget ? () => navigateBoard(failedTarget) : bootstrap} library={library.current}
        create={newBoard} open={openFromLibrary} actions={actions} />
    </div>
  );

  if (!doc) return (
    <div className="board-loading">
      {loadFailed ? <div role="alert">{ui("画板加载失败")} <button onClick={bootstrap}>{ui("重试")}</button></div> : ui("加载中…")}
    </div>
  );

  const onChange = ({ children, operations, theme: nextTheme }: BoardChangeData) => {
    if (applyingRef.current || draftRef.current?.id !== doc.id) return;
    // Imported files replace children directly. Skip viewport-only updates only for the same value.
    const viewportOnly = operations.every((op) => op.type === "set_viewport" || op.type === "set_selection");
    if (children === value && viewportOnly) return;
    setValue(children);
    setTheme(nextTheme);
    draftRef.current?.update(children, nextTheme, viewportOnly);
  };

  const onViewportChange = (viewport: any) => {
    if (draftRef.current?.id !== doc.id) return;
    try { localStorage.setItem(viewportKey(doc.id), JSON.stringify(viewport)); } catch { }
  };

  const saveMap = (next: Topic) => {
    if (draftRef.current?.id !== doc.id || next.id !== activeMap?.id) return false;
    const children = value.map((item) => item.id === next.id ? next as PlaitElement : item);
    if (new Blob([JSON.stringify({ children, theme })]).size > 5 * 1024 * 1024 - 128) return false;
    setValue(children);
    draftRef.current.update(children, theme);
    // The editor commits discrete edits. Flush them without the pointer-move
    // debounce, coalescing any changes made in this same keyboard event.
    queueMicrotask(() => { void flushDraft(); });
    return true;
  };
  const initialViewport = loadViewport(doc.id);
  return (
    <div className="pac-board-app" data-touch={touch || undefined} data-compact={compact || undefined} data-phone={phone || undefined}>
      {importMap}
      {saveFailed && (
        <div className="board-save-error" role="alert">
          {ui("画板尚未保存，请保持页面打开。")}
          <button onClick={() => { void flushDraft(); }}>{ui("重试")}</button>
        </div>
      )}
      {phone && failedTarget && !saveFailed && (
        <div className="board-save-error" role="alert">
          {ui("无法打开指定画板")}
          <button onClick={() => navigateBoard(failedTarget)}>{ui("重试")}</button>
          <button onClick={() => setFailedTarget(undefined)}>{ui("关闭")}</button>
        </div>
      )}
      {!phone && compact && !sidebarCollapsed && (
        <button className="board-backdrop" aria-label={ui("关闭画板列表")} onClick={() => toggleSidebar(true)} />
      )}
      {!phone && !sidebarCollapsed && (
        <BoardSidebar
          boards={boards}
          currentId={doc.id}
          compact={compact}
          onToggle={toggleSidebar}
          onOpen={openFromLibrary}
          onNew={newBoard}
          onImport={chooseMap}
          onRename={actions.rename}
          onDelete={actions.remove}
        />
      )}
      <div className="board-area" inert={compact && !sidebarCollapsed}>
        {!phone && sidebarCollapsed && <SidebarCollapsedButton title={doc.title} onToggle={toggleSidebar} />}
        {activeMap ? (
          <BoardMindEditor phone={phone} key={doc.id + ":" + activeMap.id} root={activeMap} boardId={doc.id} channel={channel!}
            recovered={recovered} acknowledge={() => setRecovery((pending) => {
              const used = new Set(recovered);
              return pending.filter((item) => !used.has(item));
            })}
            onSelected={setSelectedTopics} commentsRev={commentsRev}
            flush={async () => {
              // onSaved can rebase the map before React renders its new history.
              const revision = mergeRevision.current;
              return await flushDraft() && revision === mergeRevision.current;
            }}
            target={mode?.topic} targetRev={mode?.rev} save={saveMap} close={() => setChoice({ id: doc.id, rootId: null })} />
        ) : <>
        <MindPicker maps={maps} open={(rootId) => setChoice({ id: doc.id, rootId })} />
        <Drawnix
        key={doc.id}
        compactTools={compactTools}
        controls={phone ? <PhoneBoardEditor record={doc} actions={actions} back={() => void leaveBoard()} /> : undefined}
        initialToolState={touch ? { pointer: phone && justCreated ? initialPointer(start) : PlaitPointerType.selection } : undefined}
        value={value}
        viewport={initialViewport ?? undefined}
        theme={theme}
        initialLanguage={uiLocale}
        onChange={onChange}
        onViewportChange={onViewportChange}
        tutorial={!phone && justCreated && value.length === 0}
        afterInit={(b) => {
          const draft = draftRef.current;
          if (!draft || draft.id !== doc.id) return;
          boardRef.current = b;
          enableBoardTouch(b);
          const viewport = PlaitBoard.getViewportContainer(b);
          viewport.tabIndex = 0;
          viewport.setAttribute("role", "region");
          viewport.setAttribute("aria-label", ui("画板画布"));
          if (phone) {
            requestAnimationFrame(() => {
              if (boardRef.current !== b) return;
              if (!initialViewport) fitPhoneBoard(b);
              setPhoneReady(true);
            });
          }
          // measure pacAutosize elements that were in the initial document
          const d = docRef.current;
          if (d?.id === doc.id) {
            const incoming = d.children ?? [];
            const fixed = draft.autosize(incoming, d.theme, (items: PlaitElement[]) => fixAutosize(b, items));
            if (fixed !== incoming) {
              applyingRef.current = true;
              try {
                setValue(fixed);
                setDoc({ ...d, children: fixed });
              } finally {
                setTimeout(() => { applyingRef.current = false; }, 0);
              }
            }
          }
        }}
        />
        </>}
      </div>
    </div>
  );
}
