import { ui } from "./i18n";
import { useEffect, useState } from "react";
import {
  PlaitBoard,
  WritableClipboardOperationType,
  toImage,
  toSvgData,
  type PlaitElement,
} from "@plait/core";
import { nextPlacement } from "../shared/elements.js";
import { fitPhoneBoard } from "./boardTouch";
import { BoardIcon } from "./BoardIcon";
import { BoardDialog } from "./PhoneBoardLibrary";

type DialogProps = { board: PlaitBoard; close: () => void };
type Diagram = "markdown" | "mermaid";

async function parseDiagram(type: Diagram, text: string): Promise<PlaitElement[]> {
  if (type === "markdown") {
    const { parseMarkdownToDrawnix } = await import("@plait-board/markdown-to-drawnix");
    const mind = parseMarkdownToDrawnix(text);
    return [{ ...mind, points: [[0, 0]] }];
  }
  const { parseMermaidToDrawnix } = await import("@plait-board/mermaid-to-drawnix");
  return (await parseMermaidToDrawnix(text)).elements;
}

export function DiagramImport({ board, type, close }: DialogProps & { type: Diagram }) {
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const markdown = type === "markdown";
  const insert = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const elements = await parseDiagram(type, text.trim());
      if (!elements.length) throw new Error("Empty diagram");
      const container = PlaitBoard.getBoardContainer(board);
      if (!container?.isConnected) return;
      // Use the same drop point as the server's flow and mind-map tools.
      const { x, y } = nextPlacement(board.children);
      board.insertFragment(
        { elements: structuredClone(elements) },
        [x, y],
        WritableClipboardOperationType.paste,
      );
      requestAnimationFrame(() => {
        if (container.isConnected) fitPhoneBoard(board);
      });
      close();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <BoardDialog
      title={markdown ? ui("导入 Markdown") : ui("导入 Mermaid")}
      close={close}
      full
      confirm={insert}
      disabled={busy}
      confirmDisabled={!text.trim()}
    >
      <div className="board-import">
        <h3>{markdown ? ui("生成思维导图") : ui("生成流程图")}</h3>
        <textarea
          autoFocus
          aria-label={markdown ? ui("Markdown 提纲") : ui("Mermaid 代码")}
          value={text}
          disabled={busy}
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            setFailed(false);
          }}
          placeholder={
            markdown ? ("# " + ui("主题") + "\n- " + ui("分支") + "\n  - " + ui("子主题")) : ("flowchart TD\n  A[" + ui("开始") + "] --> B[" + ui("结束") + "]")
          }
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            )
              void insert();
          }}
        />
        <p>{markdown ? ui("根据标题和列表的层级生成分支。") : ui("根据 Mermaid 代码生成图形及连线。")}</p>
        {failed && <p role="alert">{ui("无法生成，请检查输入格式后再试。")}</p>}
        <button
          type="button"
          className="board-primary"
          onClick={insert}
          disabled={busy || !text.trim()}
        >
          <BoardIcon icon={markdown ? "mind" : "mermaid"} />
          {busy ? ui("正在生成…") : markdown ? ui("生成导图") : ui("生成流程图")}
        </button>
      </div>
    </BoardDialog>
  );
}

const formats = [
  { id: "png", label: ui("PNG 图片"), icon: "image" },
  { id: "svg", label: ui("SVG 矢量图"), icon: "shapes" },
  { id: "jpg", label: ui("JPG 图片"), icon: "markdown" },
] as const;
type Format = (typeof formats)[number]["id"];

async function boardImage(board: PlaitBoard, format: Format) {
  const options = { fillStyle: "white", padding: 20, ratio: 2 };
  if (format === "svg") {
    const svg = await toSvgData(board, {
      ...options,
      inlineStyleClassNames: ".plait-text-container",
      styleNames: ["position"],
    });
    return new Blob([svg], { type: "image/svg+xml" });
  }
  const png = await toImage(board, options);
  if (!png) throw new Error("No image");
  if (format === "png") {
    const bytes = atob(String(png).split(",")[1]);
    return new Blob([Uint8Array.from(bytes, (byte) => byte.charCodeAt(0))], { type: "image/png" });
  }
  const image = new Image();
  image.src = String(png);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image unavailable");
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Image unavailable"))),
      "image/jpeg",
      0.94,
    ),
  );
}

export function BoardExport({ board, title, close }: DialogProps & { title: string }) {
  const [format, setFormat] = useState<Format>("png");
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    let source = "";
    setError(false);
    setUrl("");
    void boardImage(board, format).then(
      (blob) => {
        if (!current) return;
        source = URL.createObjectURL(blob);
        setUrl(source);
      },
      () => {
        if (current) setError(true);
      },
    );
    return () => {
      current = false;
      if (source) URL.revokeObjectURL(source);
    };
  }, [board, format, retry]);
  return (
    <BoardDialog title={ui("导出图片")} close={close}>
      <div className="board-export-preview">
        {error ? (
          <span role="alert">
            {ui("图片生成失败")}{" "}
            <button type="button" onClick={() => setRetry((n) => n + 1)}>
              {ui("重试")}
            </button>
          </span>
        ) : url ? (
          <img src={url} alt={ui("导出预览")} />
        ) : (
          <span role="status">{ui("正在生成…")}</span>
        )}
      </div>
      <div className="board-group" role="group" aria-label={ui("图片格式")}>
        {formats.map((item) => (
          <button
            type="button"
            aria-pressed={format === item.id}
            key={item.id}
            onClick={() => setFormat(item.id)}
          >
            <BoardIcon icon={item.icon} />
            {item.label}
            {item.id === format && <BoardIcon icon="check" />}
          </button>
        ))}
      </div>
      <a
        className="board-primary"
        aria-disabled={!url}
        href={url || undefined}
        download={title.replaceAll(/[\\/:*?"<>|]/g, "-") + "." + format}
      >
        {ui("保存到文件")}
      </a>
    </BoardDialog>
  );
}
