import type { Editor } from "@tiptap/react";
import { exportMarkdown } from "../shared/markdown.js";

// Reading mode can have a DOM selection without a corresponding editor transaction.
export function domSelection(editor: Editor) {
  const { view } = editor;
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!range.intersectsNode(view.dom)) return null;
  // The wrapper contains the table, but ProseMirror maps offsets against its tbody.
  // A browser range ending just after the table can otherwise lose every row.
  const { startContainer, startOffset, endContainer, endOffset } = range;
  if (startContainer instanceof Element && startContainer.matches(".tableWrapper") && view.dom.contains(startContainer)) {
    if (startOffset === 0) range.setStartBefore(startContainer);
    else range.setStartAfter(startContainer);
  }
  if (endContainer instanceof Element && endContainer.matches(".tableWrapper") && view.dom.contains(endContainer)) {
    if (endOffset === 0) range.setEndBefore(endContainer);
    else range.setEndAfter(endContainer);
  }
  const from = view.dom.contains(range.startContainer)
    ? view.posAtDOM(range.startContainer, range.startOffset) : 0;
  const to = view.dom.contains(range.endContainer)
    ? view.posAtDOM(range.endContainer, range.endOffset) : view.state.doc.content.size;
  return from < 0 || from >= to ? null : { from, to };
}

export function selectedMarkdown(editor: Editor) {
  const range = domSelection(editor);
  if (!range) return null;
  const slice = editor.state.doc.slice(range.from, range.to, true);
  return () => exportMarkdown({ type: "doc", content: slice.content.toJSON() });
}

// An embedded page may never receive a drag outside the viewport. Extend the
// native selection at the visible edge even when the mouse is held still.
export function attachSelectionScroll(editor: Editor, scroller: HTMLElement) {
  const { view } = editor;
  const root = view.dom;
  let frame = 0;
  let x = 0;
  let y = 0;
  let last = 0;

  function tick(now: number) {
    frame = 0;
    const selection = window.getSelection();
    if (!selection || !root.contains(selection.anchorNode) || editor.isDestroyed) return;
    const { top, bottom } = scroller.getBoundingClientRect();
    const edge = 36;
    const distance = y < top + edge ? y - top - edge : Math.max(0, y - bottom + edge);
    if (!distance) return;
    const speed = Math.sign(distance) * Math.min(1, Math.abs(distance) / edge);
    const before = scroller.scrollTop;
    scroller.scrollTop += speed * Math.min(32, now - last) * 0.9;
    last = now;
    if (before === scroller.scrollTop) return;

    const rect = root.getBoundingClientRect();
    const at = view.posAtCoords({
      left: Math.max(rect.left + 1, Math.min(rect.right - 1, x)),
      top: Math.max(top + 2, Math.min(bottom - 2, y)),
    });
    const pos = y < rect.top ? 0 : y > rect.bottom ? view.state.doc.content.size : at?.pos;
    if (pos != null) {
      const { node, offset } = view.domAtPos(pos);
      selection.extend(node, offset);
    }
    frame = requestAnimationFrame(tick);
  }

  function move(event: MouseEvent) {
    if (!(event.buttons & 1)) return stop();
    x = event.clientX;
    y = event.clientY;
    if (!frame) {
      last = performance.now() - 16;
      frame = requestAnimationFrame(tick);
    }
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", stop, true);
    window.removeEventListener("blur", stop);
    root.removeEventListener("dragstart", stop);
  }

  function start(event: MouseEvent) {
    if (event.button !== 0 || document.body.classList.contains("resizing")) return;
    const control = (event.target as Element).closest("button, input, textarea, [contenteditable=false]");
    if (control && control !== root) return;
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", stop, true);
    window.addEventListener("blur", stop);
    root.addEventListener("dragstart", stop);
  }

  root.addEventListener("mousedown", start);
  return () => {
    stop();
    root.removeEventListener("mousedown", start);
  };
}
