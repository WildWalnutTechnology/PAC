import { ui } from "./i18n.js";
import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { I } from "./icons.js";

export const MOD = /Mac|iPad|iPhone/.test(navigator.platform) ? "⌘" : "Ctrl";
export type Anchor = { x: number; y: number } | HTMLElement;
export type Notice = (message: string, kind?: "ok" | "info" | "error", action?: { label: string; run: () => void }) => void;

export function Popover({ anchor, onClose, children, placement = "bottom-start", keepFocus = false }: {
  anchor: Anchor; onClose: () => void; children: React.ReactNode; keepFocus?: boolean;
  placement?: "bottom-start" | "bottom-end" | "top-start";
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const position = () => {
      const vv = window.visualViewport;
      const x = (vv?.offsetLeft ?? 0) + 8, y = (vv?.offsetTop ?? 0) + 8;
      const right = x + (vv?.width ?? innerWidth) - 16, bottom = y + (vv?.height ?? innerHeight) - 16;
      const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect()
        : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
      el.style.maxHeight = (bottom - y) + "px";
      const { offsetHeight: h, offsetWidth: w } = el;
      const left = placement === "bottom-end" ? r.right - w : r.left;
      const above = placement === "top-start" ? r.top - h > y : r.bottom + h + 6 > bottom && r.top - h > y;
      const top = above ? r.top - h - 6 : r.bottom + 6;
      el.style.left = Math.max(x, Math.min(right - w, left)) + "px";
      el.style.top = Math.max(y, Math.min(bottom - h, top)) + "px";
    };
    position();
    if (!keepFocus && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(el);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", position);
    vv?.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      vv?.removeEventListener("resize", position);
      vv?.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
    };
  }, [anchor, placement]);
  useLayoutEffect(() => {
    const outside = (e: Event) => {
      const el = e.target as Node;
      if (ref.current?.contains(el) || (anchor instanceof HTMLElement && anchor.contains(el))) return;
      onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={ref} className="mm-popover" data-board-block-ui="" contentEditable={false} tabIndex={-1}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        const field = (e.target as HTMLElement).closest("input, textarea, select");
        if (field && !field.matches(".mm-filter")) return;
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
        if (field && (e.key === "Home" || e.key === "End")) return;
        const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
        if (!buttons.length) return;
        const i = buttons.indexOf(document.activeElement as HTMLElement);
        const destination = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 :
          e.key === "ArrowUp" ? (i < 0 ? buttons.length - 1 : (i - 1 + buttons.length) % buttons.length) : (i + 1) % buttons.length;
        e.preventDefault();
        e.stopPropagation();
        buttons[destination].focus({ preventScroll: true });
        buttons[destination].scrollIntoView({ block: "nearest" });
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => { if (!(e.target as Element).closest("input, textarea, a, select")) e.preventDefault(); }}>
      {children}
    </div>, document.body,
  );
}

export type MenuEntry = "-" | {
  label: string; key?: string; onClick: () => void; icon?: React.ReactNode; danger?: boolean;
  hint?: string; checked?: boolean; disabled?: boolean;
};

export function MenuList({ items, onClose }: { items: MenuEntry[]; onClose: () => void }) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const visible = query ? items.filter((it) => it !== "-" && it.label.toLowerCase().includes(query)) : items;
  return <div className="mm-menu">
    {items.filter((item) => item !== "-").length > 12 &&
      <input type="search" className="mm-filter" aria-label={ui("查找操作")} placeholder={ui("查找操作")} value={filter}
        onChange={(e) => setFilter(e.target.value)} />}
    {!visible.length && <div className="mm-caption">{ui("没有匹配的操作")}</div>}
    {visible.map((entry, i) => entry === "-" ? <div className="mm-separator" key={i} /> :
      <button type="button" key={entry.key ?? entry.label} aria-label={entry.label} disabled={entry.disabled} data-danger={entry.danger}
        role={entry.checked !== undefined ? "menuitemradio" : undefined} aria-checked={entry.checked}
        onClick={() => { onClose(); entry.onClick(); }}>
        {entry.icon}<span>{entry.label}</span>{entry.hint && <kbd>{entry.hint}</kbd>}
        {entry.checked && <I.check />}
      </button>
    )}
  </div>;
}

export function Dialog({ className, title, close, children, keys }: {
  className: string; title: string; close: () => void; children: React.ReactNode;
  keys?: (event: React.KeyboardEvent) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={ref} className={"mm-dialog " + className} aria-label={title}
    onCancel={(e) => { e.preventDefault(); close(); }}
    onKeyDown={(e) => { e.stopPropagation(); keys?.(e); }}
    onClick={(e) => { if (e.target === ref.current) close(); }}>
    {children}
  </dialog>;
}
