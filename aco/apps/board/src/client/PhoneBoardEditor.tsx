import { ui } from "./i18n";
import { useRef, useState } from "react";
import { useBoard, useListRender } from "@plait-board/react-board";
import {
  ATTACHED_ELEMENT_CLASS_NAME,
  BoardTransforms,
  PlaitBoard,
  PlaitPointerType,
  Transforms,
  canSetZIndex,
  deleteFragment,
  duplicateElements,
  getSelectedElements,
} from "@plait/core";
import { BoardCreationMode, setCreationMode } from "@plait/common";
import { ArrowLineShape, BasicShapes } from "@plait/draw";
import { MindPointerType } from "@plait/mind";
import { useDrawnix, type DrawnixPointerType } from "../../vendor/drawnix/src/hooks/use-drawnix";
import { FreehandShape } from "../../vendor/drawnix/src/plugins/freehand/type";
import { setFillColor, setStrokeColor } from "../../vendor/drawnix/src/transforms/property";
import { insertImage } from "../../vendor/drawnix/src/data/image";
import { IMAGE_MIME_TYPES } from "../../vendor/drawnix/src/constants";
import { ThemePicker } from "../../vendor/drawnix/src/components/toolbar/theme-toolbar";
import { isClosedElement } from "../../vendor/drawnix/src/utils/property";
import { saveAsJSON, loadFromJSON } from "../../vendor/drawnix/src/data/json";
import { fitPhoneBoard } from "./boardTouch";

import { BoardIcon } from "./BoardIcon";
import { BoardDialog, BoardRecordActions, type PhoneBoardActions } from "./PhoneBoardLibrary";
import { DiagramImport, BoardExport } from "./PhoneBoardTransfer";

const insertTools = [
  { id: "image", label: ui("图片") },
  { id: "text", label: ui("文本") },
  { id: "mind", label: ui("思维导图") },
  { id: "arrow", label: ui("箭头") },
  { id: "shapes", label: ui("图形") },
  { id: "pen", label: ui("画笔") },
] as const;
const tools = [
  { id: "pointer", label: ui("选择") },
  { id: "hand", label: ui("移动画布") },
  { id: "pen", label: ui("画笔") },
  { id: "shapes", label: ui("图形") },
  { id: "mind", label: ui("思维导图") },
  { id: "text", label: ui("文本") },
  { id: "plus", label: ui("插入") },
] as const;
const shapes = [
  { label: ui("矩形"), icon: "rectangle", type: BasicShapes.rectangle },
  { label: ui("圆角矩形"), icon: "rectangle", type: BasicShapes.roundRectangle },
  { label: ui("椭圆"), icon: "ellipse", type: BasicShapes.ellipse },
  { label: ui("菱形"), icon: "diamond", type: BasicShapes.diamond },
  { label: ui("三角形"), icon: "triangle", type: BasicShapes.triangle },
  { label: ui("箭头"), icon: "arrow", type: ArrowLineShape.straight },
] as const;
const colors = [
  [ui("黑色"), "#1f2a43"],
  [ui("蓝色"), "#2080de"],
  [ui("紫色"), "#7957cf"],
  [ui("绿色"), "#1ea875"],
  [ui("橙色"), "#ef784c"],
  [ui("黄色"), "#ffe37b"],
  [ui("白色"), "#ffffff"],
  [ui("浅蓝"), "#cde7ff"],
  [ui("浅紫"), "#e5dbff"],
  [ui("浅绿"), "#c8efd6"],
  [ui("浅红"), "#ffd9dc"],
  [ui("浅黄"), "#fff2a7"],
] as const;
type Tool = (typeof tools)[number]["id"] | (typeof insertTools)[number]["id"];
type Menu =
  | "more"
  | "title"
  | "zoom"
  | "pen"
  | "color"
  | "insert"
  | "shapes"
  | "markdown"
  | "mermaid"
  | "imageExport"
  | "open";

function toolFor(pointer: DrawnixPointerType) {
  if (pointer === PlaitPointerType.hand) return "hand";
  if (pointer === PlaitPointerType.selection) return "pointer";
  if (pointer === FreehandShape.feltTipPen || pointer === FreehandShape.eraser) return "pen";
  if (pointer === BasicShapes.text) return "text";
  if (pointer === MindPointerType.mind) return "mind";
  return "shapes";
}

export function PhoneBoardEditor({
  record,
  actions,
  back,
}: {
  record: { id: string; title: string };
  actions: PhoneBoardActions;
  back: () => void;
}) {
  const board = useBoard();
  const listRender = useListRender();
  const { appState, setAppState } = useDrawnix();
  const [menu, setMenu] = useState<Menu>();
  const [paint, setPaint] = useState<"fill" | "stroke">("fill");
  const [error, setError] = useState("");
  const imageInput = useRef<HTMLInputElement>(null);
  const [inserting, setInserting] = useState(false);
  const selected = getSelectedElements(board);
  const editing = PlaitBoard.hasBeenTextEditing(board);
  const active = toolFor(appState.toolState.pointer);
  const activeTool =
    selected.length && active === "pointer"
      ? selected[0].type === "mindmap"
        ? "mind"
        : "shapes"
      : active;
  const canFill = selected.some((element) => isClosedElement(board, element));
  const zoom = board.viewport?.zoom ?? 1;
  const percent = Math.round(zoom * 100) + "%";
  const preset = appState.toolState.freehandPresets[appState.toolState.activeFreehandPresetIndex];
  const close = () => setMenu(undefined);
  const transfer = async (read: boolean) => {
    try {
      if (read) {
        const { data, fileHandle } = await loadFromJSON(board);
        if (!PlaitBoard.getBoardContainer(board)?.isConnected) return;
        board.children = data.elements;
        board.viewport = data.viewport ?? { zoom: 1 };
        if (data.theme) board.theme = data.theme;
        listRender.update(board.children, {
          board,
          parent: board,
          parentG: PlaitBoard.getElementHost(board),
        });
        fitPhoneBoard(board);
        setAppState((prev) => ({ ...prev, fileHandle }));
      } else {
        await saveAsJSON(board, record.title);
      }
    } catch (reason) {
      if (reason?.name !== "AbortError")
        setError(read ? ui("文件打开失败，请检查格式。") : ui("画板文件保存失败，请重试。"));
    } finally {
      close();
    }
  };
  const choose = (pointer: DrawnixPointerType) => {
    BoardTransforms.updatePointerType(board, pointer);
    setCreationMode(board, BoardCreationMode.drawing);
    setAppState((prev) => ({ ...prev, toolState: { ...prev.toolState, pointer } }));
    close();
  };
  const activate = (tool: Tool) => {
    setError("");
    switch (tool) {
      case "plus":
        return setMenu("insert");
      case "hand":
        return choose(PlaitPointerType.hand);
      case "pointer":
        return choose(PlaitPointerType.selection);
      case "text":
        return choose(BasicShapes.text);
      case "mind":
        return choose(MindPointerType.mind);
      case "arrow":
        return choose(ArrowLineShape.straight);
      case "shapes":
        return setMenu("shapes");
      case "pen":
        return active === "pen" ? setMenu("pen") : choose(FreehandShape.feltTipPen);
      case "image":
        return imageInput.current?.click();
    }
  };
  const setPen = (options: { strokeColor?: string; strokeWidth?: number }) => {
    setAppState((prev) => ({
      ...prev,
      toolState: {
        ...prev.toolState,
        freehandPresets: prev.toolState.freehandPresets.map((item, i) =>
          i === prev.toolState.activeFreehandPresetIndex ? { ...item, ...options } : item,
        ),
      },
    }));
  };
  const updateColor = (color: string) => {
    if (menu === "pen") {
      setPen({ strokeColor: color });
      choose(FreehandShape.feltTipPen);
    } else {
      if (paint === "fill") setFillColor(board, color);
      else setStrokeColor(board, color);
      close();
    }
  };
  return (
    <div
      className={"board-editor-tools " + ATTACHED_ELEMENT_CLASS_NAME}
      data-editing={editing || undefined}
    >
      <header>
        <button type="button" className="board-circle" onClick={back} aria-label={ui("返回画板列表")}>
          <BoardIcon icon="back" />
        </button>
        <button
          type="button"
          className="board-pill board-document-title"
          onClick={() => setMenu("title")}
          aria-label={ui("画板选项，{0}", record.title)}
        >
          <BoardIcon icon="down" size={18} />
          <span>{record.title}</span>
        </button>
        <button
          type="button"
          className="board-circle"
          onClick={() => board.undo()}
          aria-label={ui("撤销")}
          disabled={!board.history.undos.length}
        >
          <BoardIcon icon="undo" />
        </button>
        <button
          type="button"
          className="board-circle"
          onClick={() => setMenu("more")}
          aria-label={ui("更多")}
        >
          <BoardIcon icon="more" />
        </button>
      </header>
      {error && (
        <button
          type="button"
          role="alert"
          className="board-pill board-alert"
          onClick={() => setError("")}
        >
          {error}
        </button>
      )}
      {selected.length > 0 && !editing && (
        <div role="group" aria-label={ui("所选图形")} className="board-pill board-selection">
          <button type="button" aria-label={ui("复制图形")} onClick={() => duplicateElements(board)}>
            <BoardIcon icon="copy" />
          </button>
          <button
            type="button"
            aria-label={ui("颜色")}
            onClick={() => {
              setPaint(canFill ? "fill" : "stroke");
              setMenu("color");
            }}
          >
            <BoardIcon icon="color" />
          </button>
          <button
            type="button"
            aria-label={ui("置于顶层")}
            disabled={!canSetZIndex(board)}
            onClick={() => Transforms.moveToTop(board)}
          >
            <BoardIcon icon="front" />
          </button>
          <button
            type="button"
            aria-label={ui("删除图形")}
            className="board-danger"
            onClick={() => deleteFragment(board)}
          >
            <BoardIcon icon="delete" />
          </button>
        </div>
      )}
      <div className="board-canvas-zoom">
        <button
          type="button"
          className="board-pill"
          onClick={() => setMenu("zoom")}
          aria-label={ui("缩放 {0}", percent)}
        >
          <BoardIcon icon="down" size={18} />
          {percent}
        </button>
        <button
          type="button"
          className="board-circle"
          onClick={() => fitPhoneBoard(board)}
          aria-label={ui("适合窗口")}
        >
          <BoardIcon icon="fit" />
        </button>
      </div>
      <div role="toolbar" className="board-pill board-tools" aria-label={ui("画板工具")}>
        {tools.map(({ id, label }) => (
          <button
            type="button"
            key={id}
            aria-label={label}
            aria-pressed={activeTool === id}
            onClick={() => activate(id)}
          >
            <BoardIcon icon={id} size={23} />
          </button>
        ))}
      </div>
      {(menu === "more" || menu === "title") && (
        <BoardRecordActions record={record} actions={actions} close={close}>
          {menu === "title" && (
            <div className="board-group">
              <label>
                {ui("画板主题")}
                <ThemePicker />
              </label>
              <button
                type="button"
                onClick={() => (board.children.length ? setMenu("open") : void transfer(true))}
              >
                <BoardIcon icon="markdown" />
                {ui("打开画板文件")}
              </button>
              <button type="button" onClick={() => void transfer(false)}>
                <BoardIcon icon="copy" />
                {ui("另存为画板文件")}
              </button>
            </div>
          )}
          <div className="board-group">
            <button
              type="button"
              onClick={() => setMenu("imageExport")}
              disabled={!board.children.length}
            >
              <BoardIcon icon="image" />
              {ui("导出图片")}
              <BoardIcon icon="next" />
            </button>
            <button
              type="button"
              disabled={!board.history.redos.length}
              onClick={() => {
                board.redo();
                close();
              }}
            >
              <BoardIcon icon="redo" />
              {ui("重做")}
            </button>
            <button
              type="button"
              onClick={() => {
                close();
                back();
              }}
            >
              <BoardIcon icon="grid" />
              {ui("我的画板")}
            </button>
          </div>
        </BoardRecordActions>
      )}
      {menu === "open" && (
        <BoardDialog title={ui("打开画板文件")} close={close}>
          <p>{ui("打开文件将替换当前画板的内容。是否继续？")}</p>
          <div className="board-group">
            <button type="button" onClick={() => void transfer(true)}>
              {ui("选择文件")}
            </button>
            <button type="button" onClick={close}>
              {ui("取消")}
            </button>
          </div>
        </BoardDialog>
      )}
      {menu === "insert" && (
        <BoardDialog title={ui("插入")} close={close} disabled={inserting}>
          <input
            ref={imageInput}
            type="file"
            accept={Object.values(IMAGE_MIME_TYPES).join(",")}
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setInserting(true);
              try {
                await insertImage(board, file);
              } catch {
                setError(ui("无法插入图片，请重试。"));
              } finally {
                setInserting(false);
                close();
              }
            }}
          />
          <div className="board-insert">
            {insertTools.map(({ id, label }) => (
              <button type="button" key={id} disabled={inserting} onClick={() => activate(id)}>
                <BoardIcon icon={id} size={30} />
                {label}
              </button>
            ))}
          </div>
          <div className="board-group">
            <button type="button" disabled={inserting} onClick={() => setMenu("markdown")}>
              <BoardIcon icon="markdown" />{ui("从 Markdown 生成导图")}
              <BoardIcon icon="next" />
            </button>
            <button type="button" disabled={inserting} onClick={() => setMenu("mermaid")}>
              <BoardIcon icon="mermaid" />{ui("从 Mermaid 生成流程图")}
              <BoardIcon icon="next" />
            </button>
          </div>
        </BoardDialog>
      )}
      {menu === "shapes" && (
        <BoardDialog title={ui("图形")} close={close}>
          <div className="board-insert">
            {shapes.map(({ label, icon, type }) => (
              <button type="button" key={type} onClick={() => choose(type)}>
                <BoardIcon icon={icon} size={30} />
                {label}
              </button>
            ))}
          </div>
        </BoardDialog>
      )}
      {menu === "zoom" && (
        <BoardDialog title={ui("缩放")} close={close}>
          <div className="board-group board-zoom-options">
            <button
              type="button"
              aria-label={ui("缩小")}
              onClick={() => BoardTransforms.updateZoom(board, zoom - 0.1)}
            >
              <BoardIcon icon="minus" />
            </button>
            <button
              type="button"
              aria-label={ui("还原为 100%")}
              onClick={() => BoardTransforms.updateZoom(board, 1)}
            >
              {percent}
            </button>
            <button
              type="button"
              aria-label={ui("放大")}
              onClick={() => BoardTransforms.updateZoom(board, zoom + 0.1)}
            >
              <BoardIcon icon="plus" />
            </button>
          </div>
        </BoardDialog>
      )}
      {(menu === "color" || menu === "pen") && (
        <BoardDialog title={menu === "pen" ? ui("画笔") : ui("颜色")} close={close}>
          {menu === "color" ? (
            <div className="board-group board-zoom-options">
              <button
                type="button"
                disabled={!canFill}
                aria-pressed={paint === "fill"}
                onClick={() => setPaint("fill")}
              >
                {ui("填充")}
              </button>
              <button
                type="button"
                aria-pressed={paint === "stroke"}
                onClick={() => setPaint("stroke")}
              >
                {ui("描边")}
              </button>
            </div>
          ) : (
            <div className="board-group">
              <label>
                {ui("粗细")}
                <input
                  type="range"
                  aria-label={ui("粗细")}
                  min="1"
                  max="24"
                  value={preset?.strokeWidth ?? 2}
                  onChange={(event) => setPen({ strokeWidth: Number(event.target.value) })}
                />
              </label>
              <button type="button" onClick={() => choose(FreehandShape.eraser)}>
                <BoardIcon icon="eraser" />
                {ui("橡皮擦")}
              </button>
            </div>
          )}
          <div className="board-colors">
            {colors.map(([label, color]) => (
              <button
                type="button"
                key={color}
                aria-label={label}
                onClick={() => updateColor(color)}
              >
                <span style={{ background: color }} />
              </button>
            ))}
          </div>
        </BoardDialog>
      )}
      {(menu === "markdown" || menu === "mermaid") && (
        <DiagramImport board={board} type={menu} close={close} />
      )}
      {menu === "imageExport" && <BoardExport title={record.title} board={board} close={close} />}
    </div>
  );
}
