import { ui } from "./i18n.js";
// 词典（飞书「在文档中使用词典功能」）：选中词语后点工具栏的「词典」，
// 先看本文档词条块里的定义，再看英文释义（音标、词性、例句）和百科摘要。

import React, { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { api, type DictResult } from "./api.js";
import { Popover, useEditable } from "./ui.js";
import { I } from "./icons.js";
import { domSelection } from "./textSelection.js";

/** 阅读模式不依赖编辑器选区，保留用户实际划选的范围。 */
export function ReadingDict({ editor, onComment }: {
  editor: Editor;
  onComment?: (range: { from: number; to: number; quote: string }) => void;
}) {
  const editable = useEditable(editor);
  const [hit, setHit] = useState<{ q: string; rect: DOMRect; from: number; to: number } | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (editable) return setHit(null);
    const dom = editor.view.dom;
    const check = () => {
      const sel = getSelection();
      const q = sel?.toString().trim() ?? "";
      if (!sel || sel.isCollapsed || !q || editor.isDestroyed || !dom.contains(sel.anchorNode) || !dom.contains(sel.focusNode)) {
        if (!open) setHit(null);
        return;
      }
      const bounds = domSelection(editor);
      if (!bounds) return setHit(null);
      setHit({ q, rect: sel.getRangeAt(0).getBoundingClientRect(), ...bounds });
      setOpen(false);
    };
    let timer: ReturnType<typeof setTimeout>;
    const onUp = () => {
      clearTimeout(timer);
      timer = setTimeout(check, 0);
    };
    const clear = () => {
      clearTimeout(timer);
      setHit(null);
    };
    const outside = (event: PointerEvent) => {
      if (!open && !(event.target as Element).closest(".reading-dict-btn")) clear();
    };
    const dismiss = (event: KeyboardEvent) => {
      if (!open && event.key === "Escape") clear();
    };
    const scroll = dom.closest(".doc-scroll");
    editor.on("update", clear);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", dismiss);
    scroll?.addEventListener("scroll", clear);
    window.addEventListener("resize", clear);
    dom.addEventListener("mouseup", onUp);
    dom.addEventListener("keyup", onUp);
    dom.addEventListener("touchend", onUp);
    return () => {
      clearTimeout(timer);
      editor.off("update", clear);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", dismiss);
      scroll?.removeEventListener("scroll", clear);
      window.removeEventListener("resize", clear);
      dom.removeEventListener("mouseup", onUp);
      dom.removeEventListener("keyup", onUp);
      dom.removeEventListener("touchend", onUp);
    };
  }, [editor, editable, open]);
  if (!hit || editable || (!onComment && hit.q.length > 80)) return null;
  const center = hit.rect.left + hit.rect.width / 2;
  return (
    <>
      {!open && (
        <div
          className="text-toolbar reading-dict-btn"
          style={{
            position: "fixed", top: Math.max(8, hit.rect.top - 44), left: 0,
            // Percentages in translateX use the actual width of the translated buttons.
            transform: `translateX(clamp(8px, ${center}px - 50%, 100vw - 100% - 8px))`,
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {hit.q.length <= 80 && <button className="tb-btn tb-dict" onClick={() => setOpen(true)}>{ui("词典")}</button>}
          {onComment && <button className="tb-btn" title={ui("评论")} onClick={() => {
            onComment({ from: hit.from, to: hit.to, quote: hit.q.slice(0, 200) });
            setHit(null);
          }}><I.comment size={15} />{ui("评论")}</button>}
        </div>
      )}
      {open && (
        <Popover anchor={hit.rect} onClose={() => { setOpen(false); setHit(null); }}>
          <DictPanel editor={editor} query={hit.q} onClose={() => { setOpen(false); setHit(null); }} />
        </Popover>
      )}
    </>
  );
}

function docTerms(editor: Editor, q: string) {
  const out: { term: string; definition: string }[] = [];
  const key = q.toLowerCase();
  editor.state.doc.descendants((n) => {
    if (n.type.name === "glossaryBlock") {
      for (const t of (n.attrs.terms ?? []) as { term?: string; definition?: string }[]) {
        if (String(t?.term ?? "").trim().toLowerCase() === key) out.push({ term: String(t.term), definition: String(t.definition ?? "") });
      }
      return false;
    }
    return !n.isTextblock;
  });
  return out;
}

export function DictPanel({ editor, query, onClose }: { editor: Editor; query: string; onClose: () => void }) {
  const [res, setRes] = useState<DictResult | null>(null);
  const [err, setErr] = useState("");
  const local = docTerms(editor, query);
  useEffect(() => {
    let live = true;
    setRes(null);
    setErr("");
    api.dict(query).then((r) => live && setRes(r), (e) => live && setErr(e instanceof Error ? e.message : ui("查询失败")));
    return () => {
      live = false;
    };
  }, [query]);
  const en = res?.english;
  const wiki = res?.wiki;
  return (
    <div className="dict-pop" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="dict-head">
        <span className="dict-word">{en?.word ?? query}</span>
        {en?.phonetic && <span className="dict-phonetic">{en.phonetic}</span>}
        {en?.audio && (
          <button className="icon-btn dict-say" title={ui("朗读")} onClick={() => new Audio(en.audio).play().catch(() => {})}>
            🔊
          </button>
        )}
      </div>
      {local.map((t, i) => (
        <div key={`l${i}`} className="dict-sec">
          <div className="dict-label">{ui("本文词条")}</div>
          <div className="dict-def">{t.definition || ui("（未填写释义）")}</div>
        </div>
      ))}
      {!res && !err && <div className="muted small dict-loading">{ui("查询中…")}</div>}
      {err && <div className="muted small">{err}</div>}
      {en?.meanings.map((m) => (
        <div key={m.pos} className="dict-sec">
          <div className="dict-label">{m.pos}</div>
          <ol className="dict-defs">
            {m.defs.map((d, i) => (
              <li key={i}>
                {d.text}
                {d.example && <div className="dict-example">{d.example}</div>}
              </li>
            ))}
          </ol>
        </div>
      ))}
      {wiki && (
        <div className="dict-sec">
          <div className="dict-label">{ui("百科")}{wiki.description ? ` · ${wiki.description}` : ""}</div>
          <div className="dict-def">{wiki.extract.length > 280 ? `${wiki.extract.slice(0, 280)}…` : wiki.extract}</div>
          <a className="dict-more" href={wiki.url} target="_blank" rel="noreferrer">
            {ui("查看更多")}
          </a>
        </div>
      )}
      {res && !en && !wiki && !local.length && <div className="muted small dict-empty">{ui("没有找到「{0}」的释义", query)}</div>}
    </div>
  );
}
