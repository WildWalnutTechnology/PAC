import { ui, uiLocale } from "./i18n.js";
import { fileTime } from "@t3tools/pac-app-sdk/locale";
// 通用界面零件：弹出菜单、对话框、轻提示、时间格式。

import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { I } from "./icons.js";

// ---------- 轻提示 ----------

type ToastItem = { id: number; text: string; kind: "ok" | "error" | "info"; action?: { label: string; run: () => void } };
let toastSeq = 0;
const listeners = new Set<(t: ToastItem[]) => void>();
let toasts: ToastItem[] = [];

export function toast(text: string, kind: ToastItem["kind"] = "ok", action?: ToastItem["action"]) {
  const item = { id: ++toastSeq, text, kind, action };
  toasts = [...toasts, item];
  listeners.forEach((l) => l(toasts));
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== item.id);
    listeners.forEach((l) => l(toasts));
  }, action ? 5000 : 2400);
}

export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    listeners.add(setItems);
    return () => void listeners.delete(setItems);
  }, []);
  return (
    <div className="toasts">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="toast-dot" />
          {t.text}
          {t.action && (
            <button
              onClick={() => {
                t.action!.run();
                toasts = toasts.filter((x) => x.id !== t.id);
                listeners.forEach((l) => l(toasts));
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

// ---------- 弹出层：锚在某个元素或坐标上，点外面/Esc 关闭 ----------

export type Anchor = { x: number; y: number } | DOMRect | HTMLElement | null;

function rectOf(anchor: Anchor) {
  if (!anchor) return null;
  if (anchor instanceof HTMLElement) return anchor.getBoundingClientRect();
  if ("width" in anchor) return anchor;
  return { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 } as DOMRect;
}

// 子菜单等嵌套弹层渲染在 body 下的另一个节点里，DOM 上不在外层弹层里面。
// 每个弹层把自己登记给所有外层弹层，外层判断"点在外面"时把它们算作自己的一部分，
// 否则按下子菜单项时外层先关掉，整个菜单被卸载，click 落空。
type RegisterNested = (el: HTMLElement) => () => void;
const NestedPopovers = createContext<RegisterNested | null>(null);

/** 可见区域（position: fixed 坐标）。iOS 弹出键盘时可见区域比 window.innerHeight 小，且可能有偏移。 */
export function viewportBox() {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  if (!vv) return { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
  return { top: vv.offsetTop, left: vv.offsetLeft, bottom: vv.offsetTop + vv.height, right: vv.offsetLeft + vv.width };
}

export function followViewport(update: () => void) {
  window.addEventListener("resize", update);
  window.visualViewport?.addEventListener("resize", update);
  window.visualViewport?.addEventListener("scroll", update);
  return () => {
    window.removeEventListener("resize", update);
    window.visualViewport?.removeEventListener("resize", update);
    window.visualViewport?.removeEventListener("scroll", update);
  };
}

/** 在可见区域里放一个弹层：下方放得下放下方，否则放空间更大的一侧并限制高度。 */
export function placeInViewport(rect: { top: number; bottom: number; left: number }, el: HTMLElement, gap = 6) {
  const box = viewportBox();
  const w = el.offsetWidth;
  el.style.maxHeight = "";
  const h = el.offsetHeight;
  const below = box.bottom - rect.bottom - gap - 8;
  const above = rect.top - box.top - gap - 8;
  const down = h <= below || below >= above;
  const fit = Math.max(0, Math.min(h, box.bottom - box.top - 16, Math.max(120, down ? below : above)));
  if (h > fit) el.style.maxHeight = `${fit}px`;
  const top = Math.min(box.bottom - 8 - fit, down ? rect.bottom + gap : rect.top - gap - fit);
  let left = rect.left;
  if (left + w > box.right - 8) left = box.right - w - 8;
  return { top: Math.max(box.top + 8, top), left: Math.max(box.left + 8, left) };
}

export function Popover({
  anchor,
  onClose,
  children,
  className = "",
  placement = "bottom-start",
  offset = 6,
}: {
  anchor: Anchor;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  placement?: "bottom-start" | "bottom-end" | "right-start" | "top-start" | "left-start";
  offset?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const registerInParent = useContext(NestedPopovers);
  const nested = useRef(new Set<HTMLElement>());
  const [register] = useState<RegisterNested>(() => (el: HTMLElement) => {
    nested.current.add(el);
    const unregisterParent = registerInParent?.(el);
    return () => {
      nested.current.delete(el);
      unregisterParent?.();
    };
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !registerInParent) return;
    return registerInParent(el);
  }, [registerInParent]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const position = () => {
      const r = rectOf(anchor);
      if (!r) return;
      const box = viewportBox();
      const menu = el.querySelector<HTMLElement>(":scope > .menu");
      if (menu && placement !== "left-start" && placement !== "right-start") {
        // 两边都放不下时让菜单在较大的一侧滚动，避免遮住触发按钮。
        const room = Math.max(r.top - box.top, box.bottom - r.bottom) - offset - 8;
        const border = el.offsetHeight - el.clientHeight;
        menu.style.setProperty("--menu-room", `${Math.max(0, Math.floor(room - border))}px`);
      }
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let left = r.left;
      let top = r.bottom + offset;
      if (placement === "bottom-end") left = r.right - w;
      if (placement === "right-start") {
        left = r.right + offset;
        top = r.top - 4;
      }
      if (placement === "left-start") {
        left = r.left - w - offset;
        top = r.top - 4;
      }
      if (placement === "top-start" && (!menu || r.top - h - offset >= box.top + 8)) top = r.top - h - offset;
      // 按可见区域收进来（iOS 键盘弹起时可见区域变小）
      if (left + w > box.right - 8) left = placement === "right-start" ? r.left - w - offset : box.right - w - 8;
      if (left < box.left + 8) left = box.left + 8;
      if (top + h > box.bottom - 8) top = Math.max(box.top + 8, placement === "bottom-start" || placement === "bottom-end" ? r.top - h - offset : box.bottom - h - 8);
      if (top < box.top + 8) top = box.top + 8;
      setPos({ left, top });
    };
    position();
    const stopFollowing = followViewport(position);
    const observer = new ResizeObserver(position);
    observer.observe(el);
    return () => {
      stopFollowing();
      observer.disconnect();
    };
  }, [anchor, placement, offset]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current?.contains(t)) return;
      for (const el of nested.current) if (el.contains(t)) return;
      if (anchor instanceof HTMLElement && anchor.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented || nested.current.size) return;
      e.preventDefault();
      onClose();
    };
    const t = setTimeout(() => document.addEventListener("mousedown", down), 0);
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div
      ref={ref}
      className={`popover ${className}`}
      // Portal 的 click 仍会沿 React 树冒泡，菜单操作不能触发所在文档行的打开动作。
      onClick={(event) => event.stopPropagation()}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      onMouseDown={(e) => {
        // 在编辑器上弹出时不抢走选区
        if (!(e.target as HTMLElement).closest("input,textarea,select")) e.preventDefault();
      }}
    >
      <NestedPopovers.Provider value={register}>{children}</NestedPopovers.Provider>
    </div>,
    anchor instanceof HTMLElement ? anchor.closest("dialog.pd-file-menu") ?? document.body : document.body,
  );
}

export type MenuEntry =
  | {
      label: string;
      icon?: React.ReactNode;
      hint?: string;
      danger?: boolean;
      checked?: boolean;
      disabled?: boolean;
      onClick?: () => void;
      submenu?: MenuEntry[];
      render?: () => React.ReactNode;
    }
  | "-"
  | { group: string };

export function MenuList({ items, onClose, focusOnOpen, onBack, className = "", label, drillDown }: {
  items: MenuEntry[];
  onClose: () => void;
  focusOnOpen?: boolean;
  onBack?: () => void;
  className?: string;
  label?: string;
  drillDown?: (title: string, items: MenuEntry[]) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<{ label: string; el: HTMLElement; focus?: boolean } | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const cancelHover = () => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  };
  useEffect(() => cancelHover, []);
  const radio = items.every((it) => it === "-" || "group" in it || it.checked !== undefined);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const edges = () => {
      el.toggleAttribute("data-above", el.scrollTop > 1);
      el.toggleAttribute("data-below", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    };
    const observer = new ResizeObserver(edges);
    observer.observe(el);
    el.addEventListener("scroll", edges);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", edges);
    };
  }, [items.length]);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el || !focusOnOpen) return;
    if (document.activeElement?.matches(":focus-visible:not(body)")) el.dataset.keyboard = "true";
    const current = el.querySelector<HTMLButtonElement>(':scope > [role=menuitemradio][aria-checked=true]:enabled');
    const first = el.querySelector<HTMLButtonElement>(":scope > .menu-row:enabled");
    (current ?? first)?.focus({ preventScroll: true });
  }, [focusOnOpen]);
  const navigate = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const target = e.target as HTMLElement;
    // 子菜单在另一个 Portal 中，键盘事件只交给实际所在的那一层。
    if (e.nativeEvent.isComposing || target.closest(".menu") !== el || !target.matches(".menu-row")) return;
    cancelHover();
    if (e.key === "Tab") {
      onClose();
      return;
    }
    if (e.key === "Escape" || (e.key === "ArrowLeft" && (sub || onBack))) {
      e.preventDefault();
      e.stopPropagation();
      if (sub) setSub(null);
      else (onBack ?? onClose)();
      return;
    }
    if (e.key === "ArrowRight" && target.getAttribute("aria-haspopup") === "menu") {
      e.preventDefault();
      e.stopPropagation();
      target.click();
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const rows = Array.from(el.querySelectorAll<HTMLButtonElement>(":scope > .menu-row:enabled"));
    if (!rows.length) return;
    const hovered = !el.dataset.keyboard && rows.find((row) => row.matches(":hover"));
    const next = rows.indexOf(hovered || (target as HTMLButtonElement)) + (e.key === "ArrowUp" ? -1 : 1);
    el.dataset.keyboard = "true";
    setSub(null);
    rows[e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : (next + rows.length) % rows.length].focus();
  };
  return (
    <div className={`menu ${className}`} ref={menu} role="menu" aria-label={label} onKeyDown={navigate}
      onPointerMove={(e) => { if (e.currentTarget.dataset.keyboard) delete e.currentTarget.dataset.keyboard; }}>
      {items.map((it, i) => {
        if (it === "-") return <div key={i} className="menu-sep" />;
        if ("group" in it) return <div key={i} className="menu-group-title">{it.group}</div>;
        if (it.render) return <React.Fragment key={i}>{it.render()}</React.Fragment>;
        return (
          <button
            key={it.label}
            role={it.checked === undefined ? "menuitem" : radio ? "menuitemradio" : "menuitemcheckbox"}
            aria-checked={it.checked}
            aria-haspopup={it.submenu ? "menu" : undefined}
            aria-expanded={it.submenu ? sub?.label === it.label : undefined}
            tabIndex={focusOnOpen ? -1 : undefined}
            className={`menu-row ${it.danger ? "danger" : ""} ${sub?.label === it.label ? "hover" : ""}`}
            disabled={it.disabled}
            onMouseMove={drillDown ? undefined : (e) => {
              if (it.submenu && !it.disabled) {
                const el = e.currentTarget;
                if (sub?.el === el || hoverTimer.current !== undefined) return;
                hoverTimer.current = window.setTimeout(() => {
                  hoverTimer.current = undefined;
                  setSub({ label: it.label, el });
                }, 200);
              } else if (sub) setSub(null);
            }}
            onMouseLeave={cancelHover}
            onClick={(e) => {
              cancelHover();
              if (it.submenu) {
                if (drillDown) return drillDown(it.label, it.submenu);
                setSub({ label: it.label, el: e.currentTarget, focus: e.detail === 0 });
                return;
              }
              onClose();
              it.onClick?.();
            }}
          >
            {(!radio || it.icon) && <span className="menu-row-icon">{it.icon}</span>}
            <span className="menu-row-label">{it.label}</span>
            {it.hint && <span className="menu-row-hint">{it.hint}</span>}
            {it.checked && <span aria-hidden className="menu-row-check"><I.check size={14} /></span>}
            {it.submenu && <span aria-hidden className="menu-row-arrow"><I.chevronRight size={13} /></span>}
          </button>
        );
      })}
      {sub && (() => {
        const entry = items.find((it) => typeof it === "object" && "label" in it && it.label === sub.label);
        if (!entry || entry === "-" || "group" in entry || !entry.submenu) return null;
        const back = () => {
          setSub(null);
          if (menu.current) menu.current.dataset.keyboard = "true";
          sub.el.focus({ preventScroll: true });
        };
        return (
          <Popover anchor={sub.el} onClose={() => setSub(null)} placement="right-start" offset={4}>
            <MenuList items={entry.submenu} onClose={onClose} onBack={back} label={sub.label} focusOnOpen={sub.focus} />
          </Popover>
        );
      })()}
    </div>
  );
}

function PhoneFileMenu({ title, detail, items, onClose }: {
  title: string;
  detail?: string;
  items: MenuEntry[];
  onClose: () => void;
}) {
  const [stack, setStack] = useState<{ title: string; items: MenuEntry[] }[]>([]);
  const current = stack.at(-1);
  const back = () => setStack((path) => path.slice(0, -1));
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className="pd-file-menu" aria-label={current?.title ?? title}
      onCancel={(event) => {
        event.preventDefault();
        if (current) back();
        else onClose();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}>
      <header>
        {current && <button className="icon-btn" aria-label={ui("返回")} onClick={back}><I.chevronLeft size={24} /></button>}
        <div className="pd-menu-title">
          <strong>{current?.title ?? title}</strong>
          {!current && detail && <small>{detail}</small>}
        </div>
        <button className="icon-btn" aria-label={ui("关闭")} onClick={onClose}><I.close size={24} /></button>
      </header>
      <MenuList key={stack.length} items={current?.items ?? items} onClose={onClose}
        drillDown={(title, items) => setStack((path) => [...path, { title, items }])} />
    </dialog>,
    document.body,
  );
}

export function Menu({
  phoneTitle,
  phoneDetail,
  anchor,
  items,
  onClose,
  placement,
  className,
  label,
}: {
  anchor: Anchor;
  items: MenuEntry[];
  onClose: () => void;
  placement?: "bottom-start" | "bottom-end" | "right-start" | "top-start" | "left-start";
  phoneTitle?: string;
  phoneDetail?: string;
  className?: string;
  label?: string;
}) {
  // 编辑器内的鼠标菜单保留正文选区。组合按钮使用实际触发的子按钮还原焦点。
  const [trigger] = useState(() => {
    const focused = document.activeElement;
    if (!(anchor instanceof HTMLElement)) return null;
    if (focused instanceof HTMLElement && anchor.contains(focused)) return focused;
    if (focused?.closest('[contenteditable=true], textarea, input')) return null;
    return anchor.matches("button") ? anchor : anchor.querySelector("button");
  });
  const close = () => {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    onClose();
  };
  if (phoneTitle) return <PhoneFileMenu title={phoneTitle} detail={phoneDetail} items={items} onClose={onClose} />;
  return (
    <Popover anchor={anchor} onClose={onClose} placement={placement}>
      <MenuList items={items} onClose={close} focusOnOpen={!!trigger} className={className}
        label={label ?? trigger?.getAttribute("aria-label") ?? trigger?.title} />
    </Popover>
  );
}

// 文档右侧面板接管键盘。若用户已经点回正文或打开了别的窗口，关闭时不抢回焦点。
export function usePanelFocus(enabled = true) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!enabled || !panel.current) return;
    const back = document.activeElement;
    panel.current.focus({ preventScroll: true });
    return () => {
      if (back instanceof HTMLElement && back.isConnected && document.activeElement === document.body) {
        back.focus({ preventScroll: true });
      }
    };
  }, [enabled]);
  return panel;
}

// ---------- 对话框 ----------

export function Modal({
  title,
  onClose,
  children,
  width = 480,
  footer,
  className = "",
}: {
  title?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  width?: number;
  footer?: React.ReactNode;
  className?: string;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const el = dialog.current;
    if (el && !el.contains(document.activeElement)) {
      const close = el.querySelector<HTMLButtonElement>(":scope > .modal-head > button");
      (close ?? el).focus({ preventScroll: true });
    }
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [opener]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.key !== "Tab" && e.key !== "Escape") || e.isComposing || e.defaultPrevented) return;
      // 用户组、确认框等会在现有对话框上方打开。一次 Esc 只返回一层。
      const dialogs = document.querySelectorAll(".modal-mask > .modal");
      const el = dialog.current;
      if (!el || dialogs[dialogs.length - 1] !== el || document.querySelector(".popover")) return;
      if (e.key === "Tab") {
        const nodes = el.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex], [contenteditable=true]");
        const stops = Array.from(nodes).filter((node) =>
          node.tabIndex >= 0 && !node.matches(":disabled") && node.getClientRects().length && getComputedStyle(node).visibility === "visible"
        );
        const first = stops[0] ?? el;
        const last = stops[stops.length - 1] ?? el;
        const active = document.activeElement;
        if (!el.contains(active) || active === el || active === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
        return;
      }
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  return createPortal(
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className={`modal ${className}`} style={{ width }} role="dialog"
        aria-labelledby={title ? titleId : undefined} aria-modal="true" tabIndex={-1}>
        {title && (
          <div className="modal-head">
            <span id={titleId}>{title}</span>
            <button className="icon-btn" onClick={onClose} aria-label={ui("关闭")}>
              ✕
            </button>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function confirmDialog(opts: {
  title: string;
  body?: string;
  ok?: string;
  danger?: boolean;
  /** 另一个选择（代替「取消」），如飞书删除确认里的「仅移除访问记录」：点它执行 onAlt，结果为 false */
  alt?: { label: string; onAlt: () => void };
}): Promise<boolean> {
  const phoneDanger = opts.danger && document.documentElement.hasAttribute("data-docs-phone");
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    {
      const root = createRoot(host);
      const done = (v: boolean) => {
        root.unmount();
        host.remove();
        resolve(v);
      };
      root.render(
        <Modal
          title={opts.title}
          className={phoneDanger ? "pd-confirm" : undefined}
          onClose={() => done(false)}
          width={420}
          footer={
            <>
              {opts.alt && (
                <button
                  className="btn"
                  onClick={() => {
                    done(false);
                    opts.alt!.onAlt();
                  }}
                >
                  {opts.alt.label}
                </button>
              )}
              {(!opts.alt || phoneDanger) && (
                <button className="btn" autoFocus={phoneDanger} onClick={() => done(false)}>
                  {ui("取消")}
                </button>
              )}
              <button className={`btn ${opts.danger ? "danger" : "primary"}`} autoFocus={!opts.danger} onClick={() => done(true)}>
                {opts.ok ?? ui("确定")}
              </button>
            </>
          }
        >
          {opts.body && <p className="confirm-body">{opts.body}</p>}
        </Modal>,
      );
    }
  });
}

function PromptBody({
  opts,
  onDone,
}: {
  opts: { title: string; body?: string; placeholder?: string; defaultValue?: string; ok?: string };
  onDone: (v: string | null) => void;
}) {
  const [val, setVal] = useState(opts.defaultValue ?? "");
  return (
    <Modal
      title={opts.title}
      onClose={() => onDone(null)}
      width={420}
      footer={
        <>
          <button className="btn" onClick={() => onDone(null)}>
            {ui("取消")}
          </button>
          <button className="btn primary" onClick={() => onDone(val.trim())}>
            {opts.ok ?? ui("确定")}
          </button>
        </>
      }
    >
      {opts.body && <p className="confirm-body">{opts.body}</p>}
      <input
        className="prompt-input"
        autoFocus
        placeholder={opts.placeholder}
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onDone(val.trim());
          }
        }}
      />
    </Modal>
  );
}

/** 代替 window.prompt（Electron 嵌入式页面里不支持原生 prompt()）。 */
export function promptDialog(opts: {
  title: string;
  body?: string;
  placeholder?: string;
  defaultValue?: string;
  ok?: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (v: string | null) => {
      root.unmount();
      host.remove();
      resolve(v);
    };
    root.render(<PromptBody opts={opts} onDone={done} />);
  });
}

// ---------- 时间 ----------

export function relTime(iso?: string) {
  return fileTime(uiLocale, iso);
}

export function fullTime(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString(uiLocale, { dateStyle: "medium", timeStyle: "short" });
}

export function hmTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleTimeString(uiLocale, { hour: "2-digit", minute: "2-digit" });
}

export function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return ui("今天");
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return ui("昨天");
  return d.toLocaleDateString(uiLocale, { dateStyle: "long" });
}

// ---------- 头像 ----------

const AVATAR_COLORS = ["#3370ff", "#2ea121", "#ff8800", "#7f3bf5", "#f54a45", "#00a1c2", "#d136d1", "#8f959e"];

export function colorFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function Avatar({
  name,
  id,
  size = 24,
  color,
  title,
}: {
  name: string;
  id?: string;
  size?: number;
  color?: string;
  title?: string;
}) {
  return (
    <span
      className="avatar"
      title={title ?? name}
      style={{ width: size, height: size, fontSize: size * 0.44, background: color ?? colorFor(id ?? name) }}
    >
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

// 切换阅读 / 编辑时 editor.setEditable 不会让节点视图重新渲染：盯住编辑器根节点的 contenteditable。
export function useEditable(editor: { isEditable: boolean; view: { dom: HTMLElement } }) {
  const [editable, setEditable] = useState(editor.isEditable);
  useEffect(() => {
    const dom = editor.view.dom;
    const mo = new MutationObserver(() => setEditable(editor.isEditable));
    mo.observe(dom, { attributes: true, attributeFilter: ["contenteditable"] });
    setEditable(editor.isEditable);
    return () => mo.disconnect();
  }, [editor]);
  return editable;
}
