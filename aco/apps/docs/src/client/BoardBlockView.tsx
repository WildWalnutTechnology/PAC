import { ui, uiLocale } from "./i18n.js";
// 普通主题树直接用文档编辑器；含自由绘制或富文本等元素的画板继续由 Drawnix 编辑。
import React, { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { createMindmapData, createWhiteboardData, type EmbeddedBoardData } from "./boardSeed.js";
import { I } from "./icons.js";
import { getRoot } from "./mindmap/model.js";
import { MindMapView } from "./mindmap/MindMapView.js";
import { BoardTools } from "./boardTools.js";
import { activateThread, BOARD_FOCUS_EVENT, useBoardThreads } from "./boardComments.js";
import { toast } from "./ui.js";

type PlaitCore = typeof import("@plait/core");
type Board = import("@plait/core").PlaitBoard;

function findElement(list: any[], id: string): any | null {
  for (const el of list ?? []) {
    if (el?.id === id) return el;
    if (Array.isArray(el?.children)) {
      const hit = findElement(el.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

function screenRect(board: Board, core: PlaitCore, frame: DOMRect, el: any) {
  const r = core.getRectangleByElements(board, [el], false);
  const toScreen = (p: [number, number]) => core.toScreenPointFromHostPoint(board, core.toHostPointFromViewBoxPoint(board, p));
  const a = toScreen([r.x, r.y]);
  const b = toScreen([r.x + r.width, r.y + r.height]);
  return { left: a[0] - frame.left, top: a[1] - frame.top, width: b[0] - a[0], height: b[1] - a[1] };
}

/** 阅读模式下画板本身不可操作（inert），这里自己做点选：只用来选中图形发评论。 */
function ReadonlyPicker({ board, core, frame, picked, onPick }: {
  board: Board; core: PlaitCore; frame: HTMLElement; picked: any[]; onPick: (els: any[]) => void;
}) {
  const hit = (x: number, y: number) => {
    try {
      const p = core.toViewBoxPoint(board, core.toHostPoint(board, x, y));
      const el = core.getHitElementByPoint(board, p) ?? core.getHitElementByPoint(board, p, undefined, false);
      onPick(el ? [el] : []);
    } catch {
      onPick([]);
    }
  };
  const fr = frame.getBoundingClientRect();
  return (
    <>
      <div className="board-ro-hit" data-testid="board-ro-hit"
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onClick={(e) => hit(e.clientX, e.clientY)} />
      {picked.map((el) => {
        try {
          const r = screenRect(board, core, fr, el);
          return <div key={el.id} className="board-ro-selected" style={{ left: r.left - 3, top: r.top - 3, width: r.width + 6, height: r.height + 6 }} />;
        } catch {
          return null;
        }
      })}
    </>
  );
}

/** 画板里的评论标记：贴在图形右上角，平移 / 缩放 / 改动后重新定位；已解决的评论不显示。 */
function BoardPins({ board, core, blockId, frame }: { board: Board; core: PlaitCore; blockId: string; frame: HTMLElement }) {
  const { threads, activeId } = useBoardThreads();
  const groups = new Map<string, typeof threads>();
  for (const t of threads) {
    if (t.blockId !== blockId || !t.elementId || t.resolved || t.private) continue;
    groups.set(t.elementId, [...(groups.get(t.elementId) ?? []), t]);
  }
  if (!groups.size) return null;
  const fr = frame.getBoundingClientRect();
  const pins: React.ReactNode[] = [];
  for (const [elementId, list] of groups) {
    const el = findElement(board.children as any[], elementId);
    if (!el) continue;
    let left: number;
    let top: number;
    try {
      const r = screenRect(board, core, fr, el);
      left = r.left + r.width - 6;
      top = r.top - 18;
    } catch {
      continue;
    }
    // 图形在可视区外时贴在边上，评论卡片仍有锚点
    const edge = left < 0 || top < 0 || left > fr.width - 24 || top > fr.height - 24;
    left = Math.max(2, Math.min(fr.width - 30, left));
    top = Math.max(2, Math.min(fr.height - 26, top));
    const active = list.some((t) => t.id === activeId);
    pins.push(
      <button key={elementId} type="button" className={`board-pin ${active ? "active" : ""} ${edge ? "edge" : ""}`}
        style={{ left, top }} title={ui("{0} 条评论", list.length)} data-testid="board-comment-pin" data-element-id={elementId}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onClick={(e) => {
          e.stopPropagation();
          activateThread(list[list.length - 1].id);
        }}>
        <I.comment size={12} />
        {list.length > 1 && <span className="board-pin-count">{list.length}</span>}
        {list.map((t) => <span key={t.id} className="board-pin-anchor" data-comment={t.id} />)}
      </button>,
    );
  }
  return <>{pins}</>;
}

const Drawnix = lazy(() => import("@drawnix/drawnix").then(({ Drawnix }) => ({ default: Drawnix })));
export const BoardReading = createContext<boolean | null>(null);

export function BoardBlockView(props: NodeViewProps) {
  const [advanced, setAdvanced] = useState(false);
  const readOnly = useContext(BoardReading) ?? !props.editor.isEditable;
  const root = props.node.attrs.mode === "mindmap" ? getRoot(props.node.attrs.data) : null;
  if (root && (!advanced || readOnly)) {
    return <MindMapView props={props} root={root} readOnly={readOnly} openBoard={() => setAdvanced(true)} />;
  }
  return <FreeBoard {...props} readOnly={readOnly} back={root ? () => setAdvanced(false) : undefined} />;
}

// 为画板顶部工具和底部主题菜单预留空间。单纯切换视图不写入协同文档。
async function fitBoard(board: import("@plait/core").PlaitBoard) {
  const { PlaitBoard, BoardTransforms, getRectangleByElements, IS_BOARD_ALIVE } = await import("@plait/core");
  if (!IS_BOARD_ALIVE.get(board) || !board.children.length) return;
  const { width, height } = PlaitBoard.getBoardContainer(board).getBoundingClientRect();
  const bounds = getRectangleByElements(board, board.children, true);
  if (width < 60 || height < 180 || !bounds.width || !bounds.height) return;
  const zoom = Math.min(1, (width - 52) / bounds.width, (height - 172) / bounds.height);
  BoardTransforms.updateViewport(board, [
    bounds.x + bounds.width / 2 - width / (2 * zoom),
    bounds.y + bounds.height / 2 - (height / 2 + 12) / zoom,
  ], zoom);
}

const clone = <T,>(v: T): T => (v == null ? v : JSON.parse(JSON.stringify(v)));

function normalize(data: any, mode: string): EmbeddedBoardData {
  if (data && Array.isArray(data.children)) return data as EmbeddedBoardData;
  return mode === "mindmap" ? createMindmapData() : createWhiteboardData();
}

function FreeBoard({ node, updateAttributes, selected, editor, readOnly, back, getPos }: NodeViewProps & {
  readOnly: boolean; back?: () => void;
}) {
  const mode = (node.attrs.mode as string) || "whiteboard";
  const initialRef = useRef<EmbeddedBoardData | null>(null);
  if (!initialRef.current) initialRef.current = clone(normalize(node.attrs.data, mode));
  const boardRef = useRef<EmbeddedBoardData>(initialRef.current);
  const [value, setValue] = useState<any[]>(initialRef.current.children);
  const [height, setHeight] = useState<number>(Number(node.attrs.height) || 460);
  const [fullscreen, setFullscreen] = useState(false);
  const [board, setBoard] = useState<import("@plait/core").PlaitBoard | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedJson = useRef(JSON.stringify(node.attrs.data ?? null));
  const writtenJson = useRef<string | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [core, setCore] = useState<PlaitCore | null>(null);
  const [, setView] = useState(0);
  const [picked, setPicked] = useState<any[]>([]);
  const changeRaf = useRef(0);
  const blockId: string = node.attrs["block-id"] ?? "";

  // 画板平移 / 缩放 / 内容 / 选区变化：重新定位评论标记，记下选中的元素。
  const onBoardChange = useCallback(() => {
    cancelAnimationFrame(changeRaf.current);
    changeRaf.current = requestAnimationFrame(() => {
      setView((v) => v + 1);
      if (!board || !core || readOnly) return;
      let sel: any[] = [];
      try {
        sel = core.getSelectedElements(board) as any[];
      } catch {}
      setPicked((prev) => (prev.length === sel.length && prev.every((p, i) => p === sel[i]) ? prev : sel));
    });
  }, [board, core, readOnly]);
  useEffect(() => () => cancelAnimationFrame(changeRaf.current), []);
  useEffect(() => setPicked([]), [readOnly]);
  useEffect(() => {
    if (!board) return;
    let alive = true;
    import("@plait/core").then((c) => alive && setCore(() => c));
    window.addEventListener("resize", onBoardChange);
    return () => {
      alive = false;
      window.removeEventListener("resize", onBoardChange);
    };
  }, [board, onBoardChange]);
  useEffect(() => onBoardChange(), [height, fullscreen, onBoardChange]);

  // 点评论卡片：选中并居中对应的图形
  useEffect(() => {
    const focus = async (e: Event) => {
      const d = (e as CustomEvent<{ blockId: string; elementId: string }>).detail;
      if (!d || d.blockId !== blockId || !board) return;
      const c = core ?? (await import("@plait/core"));
      frameRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      const el = findElement(board.children as any[], d.elementId);
      if (!el) return toast(ui("评论的图形已被删除"));
      try {
        const r = c.getRectangleByElements(board, [el], false);
        c.BoardTransforms.moveToCenter(board, [r.x + r.width / 2, r.y + r.height / 2]);
        if (readOnly) setPicked([el]);
        else c.Transforms.addSelectionWithTemporaryElements(board, [el]);
      } catch {
        /* 元素尚未渲染时忽略定位 */
      }
      onBoardChange();
    };
    window.addEventListener(BOARD_FOCUS_EVENT, focus);
    return () => window.removeEventListener(BOARD_FOCUS_EVENT, focus);
  }, [blockId, board, core, onBoardChange, readOnly]);

  useEffect(() => setHeight(Number(node.attrs.height) || 460), [node.attrs.height]);

  // 远端协同 / MCP 改块属性时换入新数据。自己刚写回的同一份数据不重置画布，避免打断正在进行的绘制。
  useEffect(() => {
    const json = JSON.stringify(node.attrs.data ?? null);
    if (json === writtenJson.current) {
      appliedJson.current = json;
      return;
    }
    if (json === appliedJson.current) return;
    const next = clone(normalize(node.attrs.data, mode));
    appliedJson.current = json;
    boardRef.current = next;
    setValue(next.children);
  }, [node.attrs.data, mode]);

  const persist = useCallback(() => {
    if (editor.isDestroyed || !editor.isEditable || readOnly) return;
    const cur = boardRef.current;
    const payload = {
      ...node.attrs.data,
      children: clone(cur.children ?? []),
      ...(cur.viewport ? { viewport: clone(cur.viewport) } : {}),
      ...(cur.theme ? { theme: clone(cur.theme) } : {}),
    };
    const json = JSON.stringify(payload);
    if (json === appliedJson.current) return;
    writtenJson.current = json;
    updateAttributes({ data: payload });
  }, [updateAttributes, editor, readOnly, node.attrs.data]);

  const schedulePersist = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(persist, 650);
  }, [persist]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    if (!fullscreen) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setFullscreen(false);
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [fullscreen]);

  const beginResize = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = height;
    let current = startH;
    const move = (ev: MouseEvent) => {
      current = Math.max(280, Math.min(900, startH + ev.clientY - startY));
      setHeight(current);
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      updateAttributes({ height: Math.round(current) });
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  };

  return (
    <NodeViewWrapper className={`board-block ${selected ? "selected" : ""} ${fullscreen ? "fullscreen" : ""}`} data-board-block-ui="" data-mode={mode}>
      <div className="board-block-frame" ref={frameRef} data-board-id={blockId || undefined} contentEditable={false} style={{ height: fullscreen ? undefined : height }} onKeyDown={(e) => e.stopPropagation()}>
        <div className="board-type-chip">
          {mode === "mindmap" ? <I.mindmap size={13} /> : <I.board size={13} />}
          {mode === "mindmap" ? ui("思维导图 · 画板模式") : ui("画板")}
        </div>
        <button
          type="button"
          className="board-expand"
          title={fullscreen ? ui("退出全屏") : ui("全屏编辑")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            setFullscreen((v) => !v);
          }}
        >
          {fullscreen ? <I.shrink size={15} /> : <I.expand size={15} />}
        </button>
        {back && !readOnly && <button className="board-back btn small" onClick={back}>{ui("返回导图")}</button>}
        <Suspense fallback={<span className="muted small">{ui("画板加载中…")}</span>}>
          <Drawnix
            value={value}
            viewport={boardRef.current.viewport}
            theme={boardRef.current.theme}
            initialLanguage={uiLocale}
            afterInit={(b) => {
              setBoard(b);
              // 导图画板模式、以及由模板 / 代码生成、还没有视口的画板，首次打开时铺满可见区域。
              if ((mode === "mindmap" && back) || !boardRef.current.viewport) fitBoard(b);
            }}
            initialToolState={{ pointer: "selection" }}
            tutorial={false}
            onValueChange={mode === "mindmap" ? persist : undefined}
            onThemeChange={mode === "mindmap" ? persist : undefined}
            onChange={(data) => {
              onBoardChange();
              if (readOnly || !editor.isEditable) return;
              boardRef.current = {
                children: data.children ?? boardRef.current.children,
                viewport: data.viewport ?? boardRef.current.viewport,
                theme: data.theme ?? boardRef.current.theme,
              };
              if (mode !== "mindmap") schedulePersist();
            }}
          />
        </Suspense>
        {readOnly && board && core && frameRef.current && (
          <ReadonlyPicker board={board} core={core} frame={frameRef.current} picked={picked} onPick={setPicked} />
        )}
        {board && core && frameRef.current && blockId && <BoardPins board={board} core={core} blockId={blockId} frame={frameRef.current} />}
        <BoardTools board={board} readOnly={readOnly || !editor.isEditable} editor={editor} node={node} selected={picked} getPos={getPos as () => number | undefined} />
        {!readOnly && !fullscreen && <div className="board-resize" title={ui("拖拽调整高度")} onMouseDown={beginResize} />}
      </div>
    </NodeViewWrapper>
  );
}
