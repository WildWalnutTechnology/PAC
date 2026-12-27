import { ui } from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { refName } from "../shared/formula.js";
import { searchCells, searchPattern } from "../shared/search.js";
import { I } from "./icons";
import type { Sheet } from "./types";
import type { AttachmentResult } from "./WorkbookPreview";
import "./previewFind.css";

type Hit = { sheetId: string; c: number; r: number };
type Cursor = { index: number; manual?: boolean };

// 附件与 PAC 文件页只搜索解析结果。不会重新执行文件中的公式或触发工作簿导入。
export function usePreviewFind(visible: Sheet[], results: AttachmentResult | undefined, grid: React.RefObject<HTMLDivElement | null>) {
  const [query, setQuery] = useState("");
  const [open, show] = useState(false);
  const [cursor, setCursor] = useState<Cursor>({ index: 0 });
  const input = useRef<HTMLInputElement>(null);
  const { hits, matches } = useMemo(() => {
    const hits: Hit[] = [], matches = new Map<string, Hit[]>();
    const pattern = open && results && searchPattern(query);
    if (results && pattern) for (const sheet of visible) {
      const items: Hit[] = searchCells(sheet, results[sheet.id] ?? {}, pattern, { visibleOnly: true, mode: "any" });
      matches.set(sheet.id, items);
      for (const hit of items) hits.push(hit);
    }
    return { hits, matches };
  }, [visible, query, open, results]);
  const begin = useCallback(() => {
    show(true);
    input.current?.select();
  }, []);
  const close = useCallback(() => {
    show(false);
    grid.current?.focus({ preventScroll: true });
  }, [grid]);
  const step = (dir: number) => {
    if (!hits.length) return;
    setCursor(({ index }) => ({ index: index < 0 ? dir < 0 ? hits.length - 1 : 0 : (index + dir + hits.length) % hits.length }));
  };
  useEffect(() => {
    if (!results) return;
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey || document.querySelector(".dialog-mask,dialog[open]:not(.file-preview)")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopImmediatePropagation();
        begin();
      } else if (open && e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [results, open, begin, close]);
  const target = useMemo(() => {
    const hit = hits[cursor.index];
    return hit && !cursor.manual ? { sheetId: hit.sheetId, ref: refName(hit.c, hit.r) } : undefined;
  }, [cursor, hits]);
  const pick = (sheetId: string, c: number, r: number) => {
    if (open) setCursor({ index: hits.findIndex((v) => v.sheetId === sheetId && v.c === c && v.r === r), manual: true });
  };
  return {
    matches, target, pick,
    button: results && <button className="icon-btn preview-find-trigger" aria-label={ui("在预览中查找")} aria-expanded={open}
      onClick={open ? close : begin} title={ui("在预览中查找")}><I.search size={15} /></button>,
    bar: open && <div className="preview-find" role="search" aria-label={ui("在所有可见工作表中查找")}>
      <I.search size={15} />
      <input ref={input} autoFocus value={query} aria-label={ui("查找文件内容")} placeholder={ui("查找可见单元格或公式")} maxLength={512}
        onChange={(e) => { setQuery(e.target.value); setCursor({ index: 0 }); }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          step(e.shiftKey ? -1 : 1);
        }} />
      <span role="status">{query && (hits.length ? (cursor.index + 1) + " / " + hits.length : ui("无结果"))}</span>
      <button className="icon-btn" aria-label={ui("上一个结果")} disabled={!hits.length} onClick={() => step(-1)}><I.chevronDown style={{ transform: "rotate(180deg)" }} /></button>
      <button className="icon-btn" aria-label={ui("下一个结果")} disabled={!hits.length} onClick={() => step(1)}><I.chevronDown /></button>
      <button className="icon-btn" aria-label={ui("关闭预览查找")} onClick={close}><I.close /></button>
    </div>,
  };
}
