import { ui } from "./i18n.js";
// "/" 插入菜单、"@" / "[[" 提及菜单的公共渲染。
// 飞书式：无搜索词时上方一排基础块图标网格，下面分组列表；输入后变成扁平的过滤结果。

import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { followViewport, placeInViewport } from "./ui.js";
import type { Editor, Range } from "@tiptap/core";
import type { SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";

export interface MenuItem {
  title: string;
  keywords: string[];
  icon?: React.ReactNode;
  group?: string;
  grid?: boolean; // 放在顶部图标网格里
  hint?: string; // 右侧快捷键 / 说明
  sub?: string; // 第二行说明（提及菜单用）；「/」菜单里悬停时在右侧卡片显示
  command: (editor: Editor, range: Range) => void;
}

// 飞书「/」菜单：鼠标停在条目上时，右侧出现说明卡片。弹窗本身会滚动，卡片挂在 body 上。
function HoverTip({ list, idx, item }: { list: HTMLDivElement | null; idx: number; item: MenuItem | undefined }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const row = list?.querySelector(`[data-idx="${idx}"]`) as HTMLElement | null;
    const popup = list?.closest(".suggestion-popup") as HTMLElement | null;
    if (!row || !popup || !item?.sub) return setPos(null);
    const r = row.getBoundingClientRect();
    const p = popup.getBoundingClientRect();
    const right = p.right + 8 + 220 <= window.innerWidth;
    setPos({ left: right ? p.right + 8 : Math.max(8, p.left - 228), top: Math.max(8, Math.min(r.top, window.innerHeight - 80)) });
  }, [list, idx, item]);
  if (!pos || !item?.sub) return null;
  return createPortal(
    <div className="sg-tip" style={pos} data-testid="slash-tip">
      {item.sub}
    </div>,
    document.body,
  );
}

export interface ListRef {
  onKeyDown: (e: { event: KeyboardEvent }) => boolean;
}

const MenuList = forwardRef<ListRef, { items: MenuItem[]; query: string; command: (item: MenuItem) => void; empty: string; tips?: boolean }>(
  (props, ref) => {
    const [selected, setSelected] = useState(0);
    const [hovered, setHovered] = useState<number | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const showGrid = !props.query && props.items.some((i) => i.grid);
    const grid = showGrid ? props.items.filter((i) => i.grid) : [];
    const rows = showGrid ? props.items.filter((i) => !i.grid) : props.items;
    const flat = [...grid, ...rows];
    useEffect(() => {
      setSelected(0);
      setHovered(null);
    }, [props.items]);
    useEffect(() => {
      listRef.current?.querySelector(`[data-idx="${selected}"]`)?.scrollIntoView({ block: "nearest" });
    }, [selected]);
    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (!flat.length) return false;
        const cols = 6;
        if (event.key === "ArrowUp") {
          setSelected((s) => (s < grid.length && s >= cols ? s - cols : (s + flat.length - 1) % flat.length));
          return true;
        }
        if (event.key === "ArrowDown") {
          setSelected((s) => (s < grid.length && s + cols < grid.length ? s + cols : (s + 1) % flat.length));
          return true;
        }
        if (event.key === "ArrowLeft" && selected < grid.length) {
          setSelected((s) => Math.max(0, s - 1));
          return true;
        }
        if (event.key === "ArrowRight" && selected < grid.length) {
          setSelected((s) => Math.min(flat.length - 1, s + 1));
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = flat[selected];
          if (item) props.command(item);
          return true;
        }
        return false;
      },
    }));
    if (!flat.length) return <div className="sg-empty">{props.empty}</div>;
    let lastGroup: string | undefined;
    return (
      <div className="sg-list" ref={listRef} onMouseLeave={() => setHovered(null)}>
        {props.tips && hovered !== null && <HoverTip list={listRef.current} idx={hovered} item={flat[hovered]} />}
        {grid.length > 0 && (
          <>
            <div className="sg-group">{ui("基础")}</div>
            <div className="sg-grid">
              {grid.map((item, i) => (
                <button
                  key={item.title}
                  data-idx={i}
                  className={`sg-cell ${i === selected ? "active" : ""}`}
                  title={item.hint ? `${item.title}  ${item.hint}` : item.title}
                  onMouseEnter={() => setSelected(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    props.command(item);
                  }}
                >
                  {item.icon}
                </button>
              ))}
            </div>
          </>
        )}
        {rows.map((item, j) => {
          const i = grid.length + j;
          const head =
            item.group && item.group !== lastGroup ? (
              <div className="sg-group" key={`g-${item.group}-${j}`}>
                {item.group}
              </div>
            ) : null;
          lastGroup = item.group;
          return (
            <React.Fragment key={`${item.title}-${j}`}>
              {head}
              <button
                data-idx={i}
                data-command={item.title}
                className={`sg-row ${i === selected ? "active" : ""}`}
                onMouseEnter={() => {
                  setSelected(i);
                  setHovered(i);
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  props.command(item);
                }}
              >
                <span className="sg-icon">{item.icon ?? "·"}</span>
                <span className="sg-text">
                  <span className="sg-title">{item.title}</span>
                  {item.sub && <span className="sg-sub">{item.sub}</span>}
                </span>
                {item.hint && <span className="sg-hint">{item.hint}</span>}
              </button>
            </React.Fragment>
          );
        })}
      </div>
    );
  },
);

export function renderSuggestionList(empty = ui("没有匹配的结果"), className = "", tips = false): NonNullable<SuggestionOptions<MenuItem, MenuItem>["render"]> {
  return () => {
    let root: ReturnType<typeof createRoot> | null = null;
    let listRef: ListRef | null = null;
    let props: SuggestionProps<MenuItem, MenuItem> | null = null;
    let stopFollowing: (() => void) | undefined;
    let mount: HTMLDivElement | undefined;

    const paint = () => {
      if (!props || !root) return;
      const current = root;
      root.render(
        <MenuList
          ref={(r) => {
            if (current === root) listRef = r;
          }}
          items={props.items}
          query={props.query}
          empty={empty}
          tips={tips}
          command={(item) => props!.command(item)}
        />,
      );
    };
    const place = () => {
      const target = mount;
      requestAnimationFrame(() => {
        if (!target?.isConnected) return;
        const rect = props?.clientRect?.();
        if (!rect) return;
        // 按可见区域放（iOS 键盘弹起时不被遮住或顶出屏幕），放不下时限制高度、列表内滚动
        const { top, left } = placeInViewport(rect, target);
        target.style.left = `${left}px`;
        target.style.top = `${top}px`;
      });
    };

    return {
      onStart(p) {
        // A space can close one command and start another before the previous
        // React root unmounts. Each popup needs its own container.
        props = p;
        mount = document.createElement("div");
        mount.className = "suggestion-popup " + className;
        root = createRoot(mount);
        document.body.appendChild(mount);
        stopFollowing = followViewport(place);
        paint();
        place();
      },
      onUpdate(p) {
        props = p;
        paint();
        place();
      },
      onKeyDown(p) {
        if (p.event.key === "Escape") {
          stopFollowing?.();
          mount?.remove();
          return true;
        }
        return listRef?.onKeyDown(p) ?? false;
      },
      onExit() {
        stopFollowing?.();
        mount?.remove();
        const oldRoot = root;
        setTimeout(() => oldRoot?.unmount(), 0);
        root = null;
        props = null;
        listRef = null;
        mount = undefined;
      },
    };
  };
}

export function filterItems(items: MenuItem[], query: string): MenuItem[] {
  const q = query.toLowerCase().trim();
  if (!q) return items;
  return items.filter(
    (i) => i.title.toLowerCase().includes(q) || i.keywords.some((k) => k.toLowerCase().includes(q)),
  );
}

export { MenuList as SuggestionMenuList };
