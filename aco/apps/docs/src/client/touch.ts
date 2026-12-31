import { useLayoutEffect, useRef, useState, type Touch, type TouchEvent } from "react";
import type { Editor } from "@tiptap/react";

// iPhone 横屏仍使用单栏。桌面窄窗口只收起侧栏，不切换编辑手势。
const ua = globalThis.navigator?.userAgent ?? "";
const phoneHost = new URLSearchParams(location.search).get("pac_layout") === "phone";
const shortSide = typeof screen === "undefined" ? 0 : Math.min(screen.width, screen.height);
const phoneDevice = !/iPad/i.test(ua) && (
  phoneHost || /iPhone|iPod/i.test(ua) ||
  (!/Macintosh|Windows NT|CrOS|X11/i.test(ua) && shortSide > 0 && shortSide <= 500 &&
    matchMedia("(any-pointer: coarse)").matches)
);
const phoneQuery = matchMedia("(pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-width: 1000px) and (max-height: 450px)");
const narrowQuery = matchMedia("(max-width: 760px)");

function layout() {
  // iPad 分屏只折叠侧栏，窗口高度变化不应切换手机编辑手势。
  return { phone: phoneDevice, compact: phoneDevice || phoneQuery.matches || narrowQuery.matches };
}

export function useDocsLayout() {
  const [current, setCurrent] = useState(layout);
  useLayoutEffect(() => {
    const update = () => setCurrent(layout());
    phoneQuery.addEventListener("change", update);
    narrowQuery.addEventListener("change", update);
    return () => {
      phoneQuery.removeEventListener("change", update);
      narrowQuery.removeEventListener("change", update);
    };
  }, []);
  useLayoutEffect(() => {
    if (!current.phone) return;
    const root = document.documentElement;
    root.dataset.docsPhone = "";
    // 嵌入 PAC 时宿主已扣除安全区和软键盘；独立网页用可视区域，保留双指缩放。
    const viewport = window.parent === window ? window.visualViewport : null;
    const sync = () => {
      if (!viewport || viewport.scale !== 1) return;
      root.style.setProperty("--docs-top", `${viewport.offsetTop}px`);
      root.style.setProperty("--docs-height", `${viewport.height}px`);
    };
    sync();
    viewport?.addEventListener("resize", sync);
    viewport?.addEventListener("scroll", sync);
    return () => {
      viewport?.removeEventListener("resize", sync);
      viewport?.removeEventListener("scroll", sync);
      root.style.removeProperty("--docs-top");
      root.style.removeProperty("--docs-height");
      delete root.dataset.docsPhone;
    };
  }, [current.phone]);
  return current;
}

// 手机旋转、工具栏或键盘弹出只会改变编辑区大小，不一定触发 ProseMirror 选区更新。
export function watchCaret(editor: Editor, scroller: HTMLElement) {
  const observer = new ResizeObserver(() => {
    if (editor.isDestroyed || !editor.view.hasFocus() || !editor.state.selection.empty) return;
    const caret = editor.view.coordsAtPos(editor.state.selection.head);
    const box = scroller.getBoundingClientRect();
    const margin = Math.min(24, box.height / 5);
    if (caret.bottom > box.bottom - margin) scroller.scrollTop += caret.bottom - box.bottom + margin;
    else if (caret.top < box.top + margin) scroller.scrollTop += caret.top - box.top - margin;
  });
  observer.observe(scroller);
  return () => observer.disconnect();
}

// 应用 iframe 内的触摸不会冒泡给 PAC。只接管文档左侧留白，避开选字、画布与横滚表格。
export function useDocBackSwipe(onBack: (() => void) | null) {
  const origin = useRef<Touch | null>(null);
  if (!onBack) return {};
  return {
    onTouchStart(event: TouchEvent<HTMLElement>) {
      const touch = event.touches[0];
      const target = event.target as Element;
      origin.current = event.touches.length === 1 && touch.clientX <= 24 &&
        event.currentTarget.contains(target) && !target.closest("button, a, input, textarea, [contenteditable], .comment-gutter") &&
        !document.querySelector(".modal-mask, .popover") ? touch : null;
    },
    onTouchCancel() { origin.current = null; },
    onTouchEnd(event: TouchEvent<HTMLElement>) {
      const start = origin.current;
      const end = event.changedTouches[0];
      origin.current = null;
      if (start && end && end.identifier === start.identifier && end.clientX - start.clientX > 72 &&
        Math.abs(end.clientY - start.clientY) < 40) onBack();
    },
  };
}
