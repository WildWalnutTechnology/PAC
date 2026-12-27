import { ui } from "./i18n.js";
import React, { useLayoutEffect, useRef, useState } from "react";
import { limits, validReference, type Reference } from "./attributes.js";
import { Popover } from "./ui.js";
import { I } from "./icons.js";
import { readBranch } from "./io.js";
import type { Draft, Finish } from "./draft.js";

export type References = {
  lookup: (query: string, docsOnly: boolean) => Reference[];
  open: (id: string) => void;
};

export function TopicInput({ draft: initial, onText: change, finish, list, references, image, pasteOutline, format }: {
  list: boolean;
  draft: Draft;
  onText: (next: Draft) => void;
  finish: (action: Finish) => boolean;
  references?: References;
  image: (file: File) => void;
  pasteOutline: (text: string) => boolean;
  format: (key: "bold" | "italic" | "underline") => void;
}) {
  // The input owns its live text. An outline row expands with its textarea,
  // and a large map only needs to reflow when the input gains or loses a line.
  const [local, setLocal] = useState<Draft>();
  const draft = local?.id === initial.id ? local : initial;
  function onText(text: string, refs = draft.references, link = draft.pastedLink) {
    const next = { ...draft, text, references: refs, pastedLink: link && text.includes(link.text) ? link : undefined };
    setLocal(next);
    change(next);
  }
  const input = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(-1);
  const [current, select] = useState(0);
  const [composing, setComposing] = useState(false);
  const prefix = draft.text.slice(0, cursor);
  const match = !composing && cursor >= 0 && references && /(?:^|[^\w@])(@|\[\[)([^@\[\]\n]{0,48})$/.exec(prefix);
  const options = match ? references.lookup(match[2].trim(), match[1] !== "@").filter(validReference).slice(0, 8) : [];
  const index = Math.min(options.length - 1, current);
  const updateCursor = () => {
    const field = input.current;
    setCursor(field && field.selectionStart === field.selectionEnd ? field.selectionStart : -1);
    select(0);
  };
  useLayoutEffect(() => {
    const field = input.current!;
    field.focus({ preventScroll: true });
    if (draft.caret == null) field.select();
    else field.setSelectionRange(draft.caret, draft.caret);
    updateCursor();
  }, [draft.id]);
  useLayoutEffect(() => {
    if (!list || CSS.supports("field-sizing", "content")) return;
    const field = input.current!;
    let width = field.clientWidth;
    function fit() {
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
    }
    fit();
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return;
      width = field.clientWidth;
      fit();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [list, draft.text]);
  function pick(ref: Reference) {
    if (!match) return;
    const before = prefix.slice(0, cursor - match[1].length - match[2].length) + "@" + ref.label + " ";
    const text = before + draft.text.slice(cursor);
    if (text.length > limits.title) return;
    const refs = [...(draft.references ?? []).filter((r) => r.kind !== ref.kind || r.id !== ref.id), ref];
    onText(text, refs.slice(-24));
    setCursor(-1);
    requestAnimationFrame(() => input.current?.setSelectionRange(before.length, before.length));
  }
  return <>
    <textarea ref={input} aria-label={ui("编辑主题文字")} className="mm-input" value={draft.text}
      rows={1} spellCheck={false} maxLength={limits.title} onChange={(e) => { onText(e.target.value); updateCursor(); }}
      onBlur={() => finish("blur")} onClick={updateCursor}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => { setComposing(false); updateCursor(); }}
      onPointerDown={(e) => e.stopPropagation()}
      onCopy={(e) => e.stopPropagation()} onCut={(e) => e.stopPropagation()}
      onPaste={(e) => {
        e.stopPropagation();
        const picture = Array.from(e.clipboardData.files).find((file) => file.type.startsWith("image/"));
        if (picture) { e.preventDefault(); if (finish("save")) image(picture); return; }
        const { text, link } = readBranch(e.clipboardData);
        const field = e.currentTarget;
        const full = field.selectionStart === 0 && field.selectionEnd === field.value.length;
        if (link && (full || !draft.initialLink)) {
          const before = field.value.slice(0, field.selectionStart) + text;
          const next = before + field.value.slice(field.selectionEnd);
          if (next.length > limits.title) return;
          e.preventDefault();
          onText(next, draft.references, { text, url: link });
          setCursor(-1);
          requestAnimationFrame(() => input.current?.setSelectionRange(before.length, before.length));
        } else if (list && full && text.trim().includes("\n") && pasteOutline(text)) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (((e.ctrlKey || e.metaKey) && e.code === "KeyF") || (e.ctrlKey && e.key.toLowerCase() === "h")) return;
        e.stopPropagation();
        if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return;
        const mod = e.ctrlKey || e.metaKey;
        if (options.length && !mod) {
          if (e.key === "Escape") { e.preventDefault(); setCursor(-1); return; }
          if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(options[index]); return; }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            select((index + options.length + (e.key === "ArrowDown" ? 1 : -1)) % options.length);
            return;
          }
        }
        const field = e.currentTarget;
        const caret = field.selectionStart === field.selectionEnd ? field.selectionStart : -1;
        if (list && !mod && !e.shiftKey && !e.altKey && caret >= 0) {
          if (e.key === "Backspace" && draft.fresh && !field.value) {
            e.preventDefault();
            finish("removeEmpty");
            return;
          }
          if ((e.key === "ArrowUp" && caret === 0) || (e.key === "ArrowDown" && caret === field.value.length)) {
            e.preventDefault();
            finish(e.key === "ArrowUp" ? "previous" : "next");
            return;
          }
        }
        if (e.key === "Escape") {
          e.preventDefault();
          finish("cancel");
        } else if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          if (list && !mod && caret >= 0 && caret < field.value.length) finish({ split: caret });
          else finish(list ? (mod ? "save" : "sibling") : (mod ? "sibling" : "save"));
        } else if (e.key === "Tab") {
          e.preventDefault();
          finish(list ? (e.shiftKey ? "outdent" : "indent") : (e.shiftKey ? "parent" : "child"));
        } else if (mod && e.key.toLowerCase() === "s") {
          e.preventDefault();
          finish("save");
        } else if (mod && ["b", "i", "u"].includes(e.key.toLowerCase())) {
          e.preventDefault();
          format(e.key.toLowerCase() === "b" ? "bold" : e.key.toLowerCase() === "i" ? "italic" : "underline");
        }
      }}
    />
    {input.current && !!options.length && <Popover anchor={input.current} keepFocus onClose={() => setCursor(-1)}>
      <div className="mm-menu mm-references" role="listbox" aria-label={ui("引用文档或提及人员")}>
        {options.map((ref, i) => <button type="button" key={ref.kind + ref.id} aria-selected={i === index}
          role="option" tabIndex={-1} onMouseEnter={() => select(i)} onClick={() => pick(ref)}>
          {ref.kind === "doc" ? <I.doc /> : "@"}<span>{ref.label}</span><small>{ref.kind === "doc" ? ui("文档") : ui("人员")}</small>
        </button>)}
      </div>
    </Popover>}
  </>;
}
