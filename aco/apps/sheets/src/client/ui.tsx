import { ui, uiLocale } from "./i18n";
import { fileTime } from "@t3tools/pac-app-sdk/locale";
// 通用界面零件：轻提示、弹出层、菜单、对话框、取色板。

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { I } from "./icons";
import { useSheetLayout } from "./theme";

// ---------- 轻提示 ----------

type ToastItem = { id: number; text: string; kind: "ok" | "error" | "info" | "loading"; action?: { label: string; run: () => void } };
let toastSeq = 0;
const toastListeners = new Set<(t: ToastItem[]) => void>();
let toasts: ToastItem[] = [];
const emitToasts = () => toastListeners.forEach((l) => l(toasts));

// 工具栏和工作表标签可横向滚动，统一把提示绘制在滚动容器外。
export function Tooltip() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: number | undefined;
    let hovered: HTMLElement | null = null;
    const hide = () => {
      if (!hovered) return;
      hovered = null;
      window.clearTimeout(timer);
      setAnchor(null);
    };
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons) return;
      const el = (event.target as Element).closest<HTMLElement>("[data-tip]");
      if (!el?.dataset.tip || el === hovered) return;
      hide();
      hovered = el;
      timer = window.setTimeout(() => {
        if (el.isConnected && el.matches(":hover") && !el.matches('[aria-expanded="true"]')) setAnchor(el);
      }, 350);
    };
    const out = (event: PointerEvent) => {
      if (!(event.relatedTarget instanceof Node && hovered?.contains(event.relatedTarget))) hide();
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", hide, true);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);
  useLayoutEffect(() => {
    const el = tip.current;
    if (!el || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const x = r.left + (r.width - el.offsetWidth) / 2;
    const y = r.bottom + 6 + el.offsetHeight <= window.innerHeight - 4 ? r.bottom + 6 : r.top - el.offsetHeight - 6;
    el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4))}px`;
    el.style.top = `${Math.max(4, y)}px`;
  }, [anchor]);
  return anchor && createPortal(<div role="tooltip" className="tooltip" ref={tip}>{anchor.dataset.tip}</div>, document.body);
}

export function dismissToast(id: number) {
  if (!toasts.some((t) => t.id === id)) return;
  toasts = toasts.filter((t) => t.id !== id);
  emitToasts();
}

export function toast(text: string, kind: ToastItem["kind"] = "ok", action?: ToastItem["action"], ms?: number) {
  const item = { id: ++toastSeq, text, kind, action };
  if (!action) toasts = toasts.filter((t) => t.action || t.kind !== kind || (kind !== "ok" && t.text !== text));
  toasts = [...toasts.slice(-3), item];
  emitToasts();
  setTimeout(() => dismissToast(item.id), ms ?? (action ? 5000 : 2400));
  return item.id;
}

export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    toastListeners.add(setItems);
    return () => void toastListeners.delete(setItems);
  }, []);
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="toast-icon">{t.kind === "error" ? "!" : t.kind === "info" ? "i" : "✓"}</span>
          {t.text}
          {t.action && (
            <button
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------- 弹出层 ----------

export type Anchor = { x: number; y: number } | DOMRect | HTMLElement | null;

function rectOf(anchor: Anchor): DOMRect | null {
  if (!anchor) return null;
  if (anchor instanceof HTMLElement) return anchor.getBoundingClientRect();
  if ("width" in anchor) return anchor;
  return new DOMRect(anchor.x, anchor.y, 0, 0);
}

function topPopover() {
  const layers = document.querySelectorAll("body > .popover");
  return layers[layers.length - 1];
}

export function Popover({
  anchor,
  onClose,
  onEscape,
  children,
  placement = "bottom-start",
  className = "",
  offset = 4,
  closeOnOutside = true,
}: {
  anchor: Anchor;
  onClose: () => void;
  onEscape?: () => void;
  children: React.ReactNode;
  placement?: "bottom-start" | "bottom-end" | "right-start" | "top-start" | "bottom-center";
  className?: string;
  offset?: number;
  closeOnOutside?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const reposition = () => {
      const r = rectOf(anchor);
      const el = ref.current;
      if (!r || !el) return;
      // 工具栏下方空间不足时让长菜单内部滚动，避免遮住触发按钮。
      const toolbarMenu = anchor instanceof HTMLElement && anchor.closest(".toolbar") && placement.startsWith("bottom");
      if (toolbarMenu) {
        const below = Math.floor(window.innerHeight - r.bottom - offset - 4);
        el.style.maxHeight = below >= 100 ? `${below}px` : "";
      }
      const phoneMenu = document.documentElement.hasAttribute("data-sheets-phone") && el.querySelector(':scope > .menu[role="menu"]');
      const inset = phoneMenu ? 12 : 4;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let left = r.left;
      let top = r.bottom + offset;
      if (placement === "bottom-end") left = r.right - w;
      if (placement === "bottom-center") left = r.left + r.width / 2 - w / 2;
      if (placement === "right-start") {
        left = r.right + offset;
        top = r.top - 4;
        if (left + w > window.innerWidth - inset) left = r.left - w - offset;
      }
      if (placement === "top-start") top = r.top - h - offset;
      const parentMenu = phoneMenu && anchor instanceof HTMLElement && anchor.closest(".popover");
      if (parentMenu && el.querySelector(":scope > .submenu-back")) {
        const frame = parentMenu.getBoundingClientRect();
        left = frame.right - w;
        top = frame.top;
      }
      if (top + h > window.innerHeight - inset) {
        const above = r.top - h - offset;
        top = placement !== "right-start" && above >= inset ? above : window.innerHeight - h - inset;
      }
      left = Math.max(inset, Math.min(left, window.innerWidth - w - inset));
      top = Math.max(inset, top);
      setPos((old) => old?.left === left && old.top === top ? old : { left, top });
    };
    reposition();
    window.addEventListener("resize", reposition);
    const strip = anchor instanceof HTMLElement ? anchor.closest(".tb-viewport, .popover") : null;
    strip?.addEventListener("scroll", reposition);
    const observer = new ResizeObserver(reposition);
    if (ref.current) observer.observe(ref.current);
    if (anchor instanceof HTMLElement) observer.observe(anchor);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reposition);
      strip?.removeEventListener("scroll", reposition);
    };
  }, [anchor, placement, offset]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!closeOnOutside) return;
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (anchor instanceof HTMLElement && anchor.contains(t)) return;
      // 子菜单等其他弹出层
      if ((t as HTMLElement).closest?.(".popover, .file-preview")) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && topPopover() === ref.current && !document.querySelector(".file-preview")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
        onEscape?.();
      }
    };
    const t = setTimeout(() => document.addEventListener("mousedown", down, true), 0);
    document.addEventListener("keydown", key, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose, onEscape, closeOnOutside]);
  return createPortal(
    <div ref={ref} className={`popover ${className}`} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }} onMouseDown={(e) => e.stopPropagation()}>
      {children}
    </div>,
    document.body,
  );
}

// ---------- 菜单 ----------

export type MenuItem =
  | "-"
  | { title: string }
  | {
      label: React.ReactNode;
      icon?: React.ReactNode;
      shortcut?: string;
      detail?: string;
      disabled?: boolean;
      checked?: boolean;
      danger?: boolean;
      onClick?: () => void;
      submenu?: MenuItem[] | (() => React.ReactNode);
      keepOpen?: boolean;
    };

type MenuProps = {
  horizontal?: boolean;
  radioLabel?: string;
  items: MenuItem[];
  onClose: () => void;
  onBack?: () => void;
  focusFirst?: boolean;
  width?: number;
};

export function Menu({ items, onClose, onBack, focusFirst, width, horizontal, radioLabel }: MenuProps) {
  const layout = useSheetLayout();
  const [sub, setSub] = useState<{ index: number; el: HTMLElement; keyboard?: boolean } | null>(null);
  const timer = useRef<number>(undefined);
  const menu = useRef<HTMLDivElement>(null);

  // 鼠标打开菜单时保留编辑区光标。使用键盘导航后，收起时把焦点还给原控件。
  useLayoutEffect(() => {
    const root = menu.current!;
    const previous = document.activeElement;
    if (focusFirst) root.querySelector<HTMLElement>(":scope > .menu-item:not(.disabled)")?.focus({ preventScroll: true });
    return () => {
      clearTimeout(timer.current);
      if (root.contains(document.activeElement) && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [focusFirst]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const root = menu.current;
      if (!root || root.closest(".popover") !== topPopover() || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      const choices = Array.from(root.querySelectorAll<HTMLElement>(":scope > .menu-item:not(.disabled)"));
      const index = choices.findIndex((el) => el === document.activeElement);
      const current = choices[index];
      const nextKey = horizontal ? "ArrowRight" : "ArrowDown";
      const prevKey = horizontal ? "ArrowLeft" : "ArrowUp";
      const forward = horizontal ? "ArrowDown" : "ArrowRight";
      if (![nextKey, prevKey, "Home", "End", "Enter", " ", forward, "ArrowLeft", "Tab"].includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      clearTimeout(timer.current);
      if (!choices.length) return;
      if (e.key === "ArrowLeft" && !horizontal) {
        onBack?.();
        return;
      }
      if (e.key === "Enter" || e.key === " " || e.key === forward) {
        if (!current) choices[0].focus();
        else if (current.hasAttribute("aria-haspopup")) {
          setSub({ index: Number(current.dataset.index), el: current, keyboard: true });
        } else if (e.key !== forward) current.click();
        return;
      }
      const backward = e.key === prevKey || (e.key === "Tab" && e.shiftKey);
      const next = e.key === "Home" ? 0 : e.key === "End" ? choices.length - 1
        : backward ? (index <= 0 ? choices.length - 1 : index - 1) : (index + 1) % choices.length;
      choices[next].focus({ preventScroll: true });
      choices[next].scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [horizontal, onBack]);

  return (
    <div ref={menu} role="menu" aria-label={radioLabel} aria-orientation={horizontal ? "horizontal" : "vertical"}
      className={horizontal ? "menu menu-horizontal" : "menu"} style={{ minWidth: width }}>
      {items.map((it, i) => {
        if (it === "-") return <div key={i} className="menu-sep" />;
        if ("title" in it) return <div key={i} className="menu-title">{it.title}</div>;
        return (
          <div
            key={i}
            role={it.checked === undefined ? "menuitem" : radioLabel ? "menuitemradio" : "menuitemcheckbox"}
            aria-checked={it.checked}
            aria-disabled={!!it.disabled}
            aria-haspopup={it.submenu ? "menu" : undefined}
            aria-expanded={it.submenu ? sub?.index === i : undefined}
            tabIndex={-1}
            data-index={i}
            className={`menu-item${it.disabled ? " disabled" : ""}${it.danger ? " danger" : ""}${sub?.index === i ? " open" : ""}`}
            onPointerEnter={(e) => {
              if (e.pointerType === "touch" || layout === "phone") return;
              clearTimeout(timer.current);
              const el = e.currentTarget;
              timer.current = window.setTimeout(() => setSub(it.submenu && !it.disabled ? { index: i, el } : null), it.submenu ? 80 : 120);
            }}
            onClick={(e) => {
              e.stopPropagation();
              clearTimeout(timer.current);
              if (it.disabled) return;
              if (it.submenu) {
                setSub({ index: i, el: e.currentTarget });
                return;
              }
              it.onClick?.();
              if (!it.keepOpen) onClose();
            }}
          >
            <span className="menu-icon">{it.checked ? <I.check size={14} color={radioLabel ? "currentColor" : "#3370ff"} /> : it.icon}</span>
            <span className="menu-label">{it.label}</span>
            {it.detail && <span className="menu-shortcut">{it.detail}</span>}
            {layout !== "phone" && it.shortcut && <span className="menu-shortcut">{it.shortcut}</span>}
            {it.submenu && <I.chevronRight size={12} className="menu-arrow" />}
            {it.submenu && sub?.index === i && (
              <Popover anchor={sub.el} onClose={() => setSub(null)} placement={horizontal ? "bottom-center" : "right-start"} offset={horizontal ? 6 : 2} closeOnOutside={false}>
                {layout !== "regular" && (
                  <button type="button" className="submenu-back" aria-label={ui("返回上级菜单")}
                    onClick={(e) => { e.stopPropagation(); setSub(null); }}>
                    <I.chevronLeft /><span>{it.label}</span>
                  </button>
                )}
                {typeof it.submenu === "function" ? it.submenu() : (
                  <Menu items={it.submenu} onClose={onClose} onBack={() => setSub(null)} focusFirst={sub.keyboard} />
                )}
              </Popover>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------- 对话框 ----------

export function Dialog({
  title,
  children,
  onClose,
  onOk,
  okText = ui("确定"),
  cancelText = ui("取消"),
  width = 420,
  okDisabled,
  closeDisabled,
  danger,
  footer,
}: {
  title: React.ReactNode;
  children: React.ReactNode;
  onClose: () => void;
  onOk?: () => void;
  okText?: string;
  cancelText?: string;
  width?: number;
  okDisabled?: boolean;
  closeDisabled?: boolean;
  danger?: boolean;
  footer?: React.ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        if (!closeDisabled) onClose();
      }
      if (e.key === "Enter" && onOk && !okDisabled && !(e.target as HTMLElement).matches?.("textarea, button, [data-local-enter]")) {
        e.preventDefault();
        onOk();
      }
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [onClose, onOk, okDisabled, closeDisabled]);
  return createPortal(
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && !closeDisabled && onClose()}>
      <div className="dialog" style={{ width }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <span>{title}</span>
          <button className="icon-btn" disabled={closeDisabled} onClick={onClose} aria-label={ui("关闭")}>
            <I.close />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer !== undefined ? (
          footer
        ) : onOk ? (
          <div className="dialog-foot">
            <button className="btn" disabled={closeDisabled} onClick={onClose}>
              {cancelText}
            </button>
            <button className={`btn ${danger ? "danger" : "primary"}`} disabled={okDisabled} onClick={onOk}>
              {okText}
            </button>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

let openDialog: ((node: React.ReactNode | null) => void) | null = null;
export function DialogHost() {
  const [node, setNode] = useState<React.ReactNode | null>(null);
  useEffect(() => {
    openDialog = setNode;
    return () => void (openDialog = null);
  }, []);
  return <>{node}</>;
}
export function showDialog(render: (close: () => void) => React.ReactNode) {
  const close = () => openDialog?.(null);
  openDialog?.(render(close));
}

export function confirmDialog(opts: { title: string; message: React.ReactNode; okText?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    showDialog((close) => (
      <Dialog
        title={opts.title}
        onClose={() => {
          close();
          resolve(false);
        }}
        onOk={() => {
          close();
          resolve(true);
        }}
        okText={opts.okText}
        danger={opts.danger}
      >
        <div className="dialog-text">{opts.message}</div>
      </Dialog>
    ));
  });
}

export function promptDialog(opts: { title: string; label?: string; value?: string; placeholder?: string; okText?: string; validate?: (v: string) => string | null }): Promise<string | null> {
  return new Promise((resolve) => {
    showDialog((close) => <PromptBody opts={opts} close={close} resolve={resolve} />);
  });
}
function PromptBody({ opts, close, resolve }: { opts: Parameters<typeof promptDialog>[0]; close: () => void; resolve: (v: string | null) => void }) {
  const [v, setV] = useState(opts.value ?? "");
  const err = opts.validate?.(v) ?? null;
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <Dialog
      title={opts.title}
      onClose={() => {
        close();
        resolve(null);
      }}
      onOk={() => {
        if (err) return;
        close();
        resolve(v);
      }}
      okDisabled={!!err}
      okText={opts.okText}
    >
      {opts.label && <div className="field-label">{opts.label}</div>}
      <input ref={ref} className="input" value={v} placeholder={opts.placeholder} onChange={(e) => setV(e.target.value)} />
      {err && v && <div className="field-error">{err}</div>}
    </Dialog>
  );
}

// ---------- 取色板（飞书配色） ----------

export const PALETTE = [
  ["#1f2329", "#2b2f36", "#373c43", "#51565d", "#646a73", "#8f959e", "#bbbfc4", "#dee0e3", "#eff0f1", "#ffffff"],
  ["#f54a45", "#ff8800", "#ffc60a", "#34c724", "#00b2b2", "#14c0ff", "#3370ff", "#7f3bf5", "#d136d1", "#f14ba9"],
  ["#fde2e2", "#feead2", "#fff5cc", "#d9f5d6", "#ccf3f3", "#d4f4ff", "#e1eaff", "#ece2fe", "#f8def8", "#fde1f0"],
  ["#fbbfbc", "#fed4a4", "#ffe28f", "#b7edb1", "#a9efe6", "#b1e8fc", "#bacefd", "#cdb2fa", "#eeb4ee", "#f9b2dc"],
  ["#f76964", "#ffa53d", "#ffd94a", "#62d256", "#33d6c0", "#4dcfff", "#5b8cff", "#a275f6", "#e263e2", "#f56cbd"],
  ["#d83931", "#de7802", "#dc9b04", "#2ea121", "#078372", "#0a93c4", "#245bdb", "#6425d0", "#b02ab0", "#c71a83"],
  ["#812520", "#7a4300", "#7b5a00", "#1d6113", "#04524a", "#035878", "#133c9a", "#3d1b85", "#6b1a6b", "#7a0f4f"],
];

const RECENT_KEY = "pac-sheets-recent-colors";
function loadRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
}

export function ColorPicker({ value, onPick, resetLabel = ui("无填充色"), onReset }: { value?: string; onPick: (c: string) => void; resetLabel?: string; onReset: () => void }) {
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const [custom, setCustom] = useState(value ?? "#3370ff");
  const pick = (c: string) => {
    const next = [c, ...recent.filter((x) => x !== c)].slice(0, 10);
    setRecent(next);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {}
    onPick(c);
  };
  return (
    <div className="color-picker">
      <button className="color-reset" onClick={onReset}>
        <span className="swatch none" />
        {resetLabel}
      </button>
      <div className="palette">
        {PALETTE.map((row, i) => (
          <div key={i} className={`palette-row${i === 0 ? " first" : ""}`}>
            {row.map((c) => (
              <button key={c} className={`swatch${value?.toLowerCase() === c ? " active" : ""}`} style={{ background: c }} title={c} onClick={() => pick(c)} />
            ))}
          </div>
        ))}
      </div>
      {recent.length > 0 && (
        <>
          <div className="palette-title">{ui("最近使用")}</div>
          <div className="palette-row">
            {recent.map((c) => (
              <button key={c} className="swatch" style={{ background: c }} title={c} onClick={() => pick(c)} />
            ))}
          </div>
        </>
      )}
      <div className="palette-custom">
        <span>{ui("自定义")}</span>
        <input type="color" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <input className="input mini" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <button className="btn mini primary" onClick={() => /^#[0-9a-f]{6}$/i.test(custom) && pick(custom.toLowerCase())}>
          {ui("确定")}
        </button>
      </div>
    </div>
  );
}

// ---------- 时间 ----------

export function relativeTime(iso?: string | null) {
  return fileTime(uiLocale, iso);
}

export function Avatar({ name, color, size = 28, title }: { name: string; color?: string; size?: number; title?: string }) {
  const ch = (name || "?").trim().slice(-2);
  const palette = ["#3370ff", "#7f3bf5", "#00b2b2", "#ff8800", "#f54a45", "#34c724", "#d136d1"];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span className="avatar" title={title ?? name} style={{ width: size, height: size, background: color ?? palette[h % palette.length], fontSize: size * 0.38 }}>
      {ch}
    </span>
  );
}
