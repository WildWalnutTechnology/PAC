import { ui, uiLocale, sheetError, colon } from "./i18n";
// 工作表标签（新建、全部工作表、拖动排序、双击改名、右键菜单、标签颜色）和状态栏（求和/平均/计数、缩放）。

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatCell, isDateFormat } from "../shared/format.js";
import { refName } from "../shared/formula.js";
import { uid } from "../shared/model.js";
import { I } from "./icons";
import { PhoneIcons } from "./PhoneIcons";
import { canCreateImage } from "./commands";
import type { SheetLayout } from "./layout";
import type { Selection, Sheet, Value } from "./types";
import { ColorPicker, Menu, MenuItem, Popover, confirmDialog, toast } from "./ui";
import type { WorkbookController } from "./workbook";
import { useCompactControls } from "./theme";

export function SheetTabs({ ctl, activeId, onSwitch, focusGrid, editingFormula }: { ctl: WorkbookController; activeId: string; onSwitch: (id: string) => void; focusGrid: () => void; editingFormula: boolean }) {
  const sheets = ctl.doc.sheets;
  const phone = useCompactControls();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [listOpen, setListOpen] = useState<HTMLElement | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number | null } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const run = (ops: any[], undoable = true) => {
    try {
      ctl.dispatch(ops, { undoable });
      return true;
    } catch (e: any) {
      toast(sheetError(e.message), "error");
      return false;
    }
  };

  const add = () => {
    if (ctl.readOnly) return;
    const id = uid("s");
    const idx = sheets.findIndex((s) => s.id === activeId) + 1;
    if (run([{ type: "addSheet", id, index: idx }])) onSwitch(id);
    requestAnimationFrame(() => scroller.current?.querySelector(".tab.active")?.scrollIntoView({ inline: "nearest" }));
  };

  const commitRename = () => {
    if (!renaming) return;
    const s = sheets.find((x) => x.id === renaming);
    const n = name.trim();
    setRenaming(null);
    if (s && n && n !== s.name) run([{ type: "renameSheet", sheet: s.id, name: n }]);
    focusGrid();
  };

  const remove = async (id: string) => {
    const s = sheets.find((x) => x.id === id)!;
    const hasData = Object.keys(s.cells).length > 0;
    if (hasData && !(await confirmDialog({ title: ui("删除工作表"), message: ui("确定删除工作表「{0}」吗？引用它的公式会变成 #REF!。可以用撤销恢复。", s.name), okText: ui("删除"), danger: true }))) return;
    const visible = sheets.filter((x) => !x.hidden);
    const idx = visible.findIndex((x) => x.id === id);
    if (run([{ type: "deleteSheet", sheet: id }]) && id === activeId) {
      const next = visible[idx + 1] ?? visible[idx - 1];
      if (next) onSwitch(next.id);
    }
  };

  const visible = sheets.filter((s) => !s.hidden);
  const select = (id: string) => {
    onSwitch(id);
    if (!editingFormula) focusGrid();
  };

  useEffect(() => {
    scroller.current?.querySelector(".tab.active")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeId]);

  // 快捷键：⇧F11 新增工作表，⌥⇧K 显示工作表列表
  const listBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onNew = () => add();
    const onList = () => setListOpen(listBtn.current);
    window.addEventListener("pac-sheets:new-sheet", onNew);
    window.addEventListener("pac-sheets:sheet-list", onList);
    return () => {
      window.removeEventListener("pac-sheets:new-sheet", onNew);
      window.removeEventListener("pac-sheets:sheet-list", onList);
    };
  });

  const menuItems = (id: string): MenuItem[] => {
    const s = sheets.find((x) => x.id === id)!;
    const i = visible.findIndex((x) => x.id === id);
    return [
      {
        label: ui("重命名"),
        onClick: () => {
          setRenaming(id);
          setName(s.name);
        },
      },
      {
        label: ui("创建副本"),
        onClick: () => {
          const nid = uid("s");
          if (run([{ type: "duplicateSheet", sheet: id, id: nid }])) onSwitch(nid);
        },
      },
      { label: ui("删除"), danger: true, disabled: visible.length <= 1, onClick: () => remove(id) },
      ...(canCreateImage(ctl) ? [{ label: ui("导出为图片"), onClick: () => window.dispatchEvent(new Event("pac-sheets:export-image")) }] : []),
      { label: s.protectSheet ? ui("查看保护设置") : ui("保护工作表"), onClick: () => window.dispatchEvent(new Event("pac-sheets:protect")) },
      "-",
      {
        label: ui("标签颜色"),
        submenu: () => (
          <ColorPicker
            value={s.color}
            resetLabel={ui("无颜色")}
            onReset={() => {
              run([{ type: "sheetProps", sheet: id, props: { color: null } }]);
              setMenu(null);
            }}
            onPick={(c) => {
              run([{ type: "sheetProps", sheet: id, props: { color: c } }]);
              setMenu(null);
            }}
          />
        ),
      },
      {
        label: ui("隐藏工作表"),
        disabled: visible.length <= 1,
        onClick: () => {
          if (run([{ type: "sheetProps", sheet: id, props: { hidden: true } }]) && id === activeId) {
            const next = visible[i + 1] ?? visible[i - 1];
            if (next) onSwitch(next.id);
          }
        },
      },
      "-",
      { label: ui("向左移动"), disabled: i <= 0, onClick: () => run([{ type: "moveSheet", sheet: id, index: sheets.indexOf(visible[i - 1]) }]) },
      { label: ui("向右移动"), disabled: i >= visible.length - 1, onClick: () => run([{ type: "moveSheet", sheet: id, index: sheets.indexOf(visible[i + 1]) }]) },
    ];
  };

  const menuButton = (
    <button
      type="button"
      className="tab-arrow"
      aria-label={ui("工作表菜单")}
      aria-haspopup="menu"
      aria-expanded={menu?.id === activeId}
      onClick={(e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        setMenu({ id: activeId, x: r.left, y: r.bottom + 6 });
      }}
    >
      {phone ? <I.chevronDown size={16} /> : <I.caret size={12} />}
    </button>
  );

  return (
    <div className="sheet-tabs">
      <button ref={listBtn} className="icon-btn" data-tip={ui("全部工作表")} onClick={(e) => setListOpen(listOpen ? null : e.currentTarget)} aria-label={ui("全部工作表")} aria-expanded={!!listOpen}>
        {phone ? <I.menu size={20} /> : <I.layers />}
      </button>
      <div className="tabs-scroll" role="tablist" aria-label={ui("工作表")} ref={scroller} onWheel={(e) => scroller.current && (scroller.current.scrollLeft += e.deltaY)}>
        {visible.map((s, i) => (
          <div
            key={s.id}
            role="tab"
            aria-label={s.name}
            aria-selected={s.id === activeId}
            tabIndex={s.id === activeId ? 0 : -1}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                select(s.id);
                return;
              }
              const index = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: visible.length - 1 }[e.key];
              if (index === undefined) return;
              e.preventDefault();
              onSwitch(visible[(index + visible.length) % visible.length].id);
              requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(".tab.active")?.focus());
            }}
            className={`tab${s.id === activeId ? " active" : ""}${drag?.over === i ? " drop-before" : ""}${drag?.over === i + 1 && i === visible.length - 1 ? " drop-after" : ""}`}
            draggable={!ctl.readOnly && renaming !== s.id && !editingFormula}
            onDragStart={(e) => {
              setDrag({ id: s.id, over: null });
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setDrag({ ...drag, over: e.clientX > r.left + r.width / 2 ? i + 1 : i });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (drag && drag.over !== null) {
                const target = visible[drag.over];
                const from = sheets.findIndex((x) => x.id === drag.id);
                let to = target ? sheets.indexOf(target) : sheets.length;
                if (from < to) to -= 1;
                if (from !== to) run([{ type: "moveSheet", sheet: drag.id, index: to }]);
              }
              setDrag(null);
            }}
            onDragEnd={() => setDrag(null)}
            onMouseDown={(e) => {
              if (editingFormula) e.preventDefault();
            }}
            onClick={(e) => {
              if (renaming || e.detail > 1) return;
              if (phone && s.id === activeId) setListOpen(e.currentTarget);
              else select(s.id);
            }}
            onDoubleClick={() => {
              if (ctl.readOnly || editingFormula) return;
              setRenaming(s.id);
              setName(s.name);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (ctl.readOnly || editingFormula) return;
              onSwitch(s.id);
              setMenu({ id: s.id, x: e.clientX, y: e.clientY });
            }}
          >
            {phone && <PhoneIcons.grid size={19} />}
            {s.color && <span className="tab-color" style={{ background: s.color }} />}
            {s.protectSheet && <span className="tab-lock" data-tip={ui("此工作表已保护 · 查看保护设置")} onClick={(e) => {
              e.stopPropagation();
              onSwitch(s.id);
              window.dispatchEvent(new Event("pac-sheets:protect"));
            }}><I.lock size={12} /></span>}
            {renaming === s.id ? (
              <input
                className="tab-input"
                aria-label={ui("工作表名称")}
                autoFocus
                value={name}
                size={Math.max(4, name.length + 1)}
                onChange={(e) => setName(e.target.value)}
                onFocus={(e) => e.target.select()}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") {
                    setRenaming(null);
                    focusGrid();
                  }
                }}
              />
            ) : (
              <span className="tab-name" title={s.name}>{s.name}</span>
            )}
            {!phone && s.id === activeId && renaming !== s.id && !ctl.readOnly && !editingFormula && menuButton}
          </div>
        ))}
      </div>
      {phone && !renaming && !ctl.readOnly && !editingFormula && menuButton}
      <button className="icon-btn" data-tip={ui("新建工作表")} disabled={ctl.readOnly} onClick={add} aria-label={ui("新建工作表")}>
        <I.plus />
      </button>
      {menu && sheets.some((s) => s.id === menu.id) && (
        <Popover anchor={{ x: menu.x, y: menu.y }} onClose={() => setMenu(null)} onEscape={focusGrid}>
          <Menu items={menuItems(menu.id)} onClose={() => setMenu(null)} width={160} />
        </Popover>
      )}
      {listOpen && (
        <Popover anchor={listOpen} onClose={() => setListOpen(null)} onEscape={focusGrid}>
          <SheetList
            sheets={sheets}
            activeId={activeId}
            readOnly={ctl.readOnly}
            onSelect={(s) => {
              if (s.hidden && (ctl.readOnly || !run([{ type: "sheetProps", sheet: s.id, props: { hidden: false } }]))) return;
              setListOpen(null);
              select(s.id);
            }}
            onToggle={(s) => {
              if (!s.hidden && visible.length <= 1) return toast(ui("至少要显示一个工作表"), "error");
              if (!run([{ type: "sheetProps", sheet: s.id, props: { hidden: !s.hidden } }])) return;
              if (!s.hidden && s.id === activeId) {
                const i = visible.indexOf(s);
                onSwitch((visible[i + 1] ?? visible[i - 1]).id);
              }
            }}
          />
        </Popover>
      )}
    </div>
  );
}

function SheetList({ sheets, activeId, readOnly, onSelect, onToggle }: {
  sheets: Sheet[];
  activeId: string;
  readOnly: boolean;
  onSelect: (s: Sheet) => void;
  onToggle: (s: Sheet) => void;
}) {
  const phone = useCompactControls();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<string | null>(activeId);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const search = query.trim().toLowerCase();
  const matches = sheets.filter((s) => (!readOnly || !s.hidden) && s.name.toLowerCase().includes(search));
  const index = Math.max(0, matches.findIndex((s) => s.id === cursor));
  const current = matches[index];
  const hiddenCount = sheets.filter((s) => s.hidden).length;
  useEffect(() => {
    list.current?.querySelector(".open")?.scrollIntoView({ block: "nearest" });
  }, [current?.id, index, query]);
  return (
    <div className="menu sheet-list">
      <div className="menu-title">{ui("全部工作表（{0}）", sheets.length)}{hiddenCount ? " " + ui("· {0} 个已隐藏", hiddenCount) : ""}</div>
      <div className="sheet-search">
        <I.search size={15} />
        <input
          ref={input}
          autoFocus={!phone}
          type="text"
          placeholder={ui("搜索工作表")}
          aria-label={ui("搜索工作表")}
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={current ? `${listId}-${index}` : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(e.target.value.trim() ? null : activeId);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !current) return;
            if (e.key === "Enter") {
              e.preventDefault();
              onSelect(current);
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setCursor(matches[(index + step + matches.length) % matches.length].id);
            }
          }}
        />
        {query && (
          <button className="icon-btn mini" aria-label={ui("清除搜索")} onClick={() => {
            setQuery("");
            setCursor(activeId);
            input.current?.focus();
          }}><I.close size={13} /></button>
        )}
      </div>
      <div className="sheet-options" id={listId} role="listbox" aria-label={ui("工作表列表")} ref={list}>
        {matches.map((s, i) => (
          <div
            key={s.id}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={s.id === activeId}
            aria-label={s.name}
            className={`menu-item${s.id === activeId ? " current" : ""}${i === index ? " open" : ""}${s.hidden ? " is-hidden" : ""}`}
            onClick={() => onSelect(s)}
            title={s.hidden ? ui("取消隐藏并打开「{0}」", s.name) : s.name}
          >
            <span className="menu-icon">{s.id === activeId && <I.check size={14} color="var(--primary)" />}</span>
            {s.color && <span className="tab-dot" style={{ background: s.color }} />}
            <span className="tab-name">{s.name}</span>
            {s.protectSheet && <I.lock size={13} />}
            {!readOnly && (
              <button
                className="icon-btn mini"
                aria-label={ui("{0}工作表「{1}」", s.hidden ? ui("取消隐藏") : ui("隐藏"), s.name)}
                title={s.hidden ? ui("取消隐藏") : ui("隐藏")}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle(s);
                  if (!phone) input.current?.focus();
                }}
              >
                {s.hidden ? <I.eyeOff size={14} /> : <I.eye size={14} />}
              </button>
            )}
          </div>
        ))}
        {!matches.length && <div className="sheet-no-results" role="status">{ui("未找到相关工作表")}</div>}
      </div>
    </div>
  );
}

const STAT_KEYS = [
  ["sum", ui("求和")],
  ["avg", ui("平均值")],
  ["count", ui("计数")],
  ["numCount", ui("数值计数")],
  ["min", ui("最小值")],
  ["max", ui("最大值")],
] as const;

const CROSS_COLORS = ["#3370ff", "#14c0ff", "#00b2b2", "#34c724", "#ffc60a", "#ff8800", "#f54a45", "#f14ba9", "#d136d1", "#7f3bf5", "#8f959e", "#1f2329"];

// 多个区域相交时才需要去重。大范围走稀疏数据，跳过隐藏和筛选掉的行列。
function selectionStats(sheet: Sheet, sel: Selection, values: Record<string, Value>, layout: SheetLayout, includeDates: boolean) {
  let count = 0;
  let numCount = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  let cellsCount = 0;
  let dateCount = 0, dateSum = 0, dateMin = Infinity, dateMax = -Infinity;
  let dateFormat: string | undefined;
  const seen = sel.ranges.length > 1 ? new Set<string>() : null;
  let nf: string | undefined;
  for (const b of sel.ranges) {
    const r1 = Math.min(b.r1, sheet.rows - 1);
    const c1 = Math.min(b.c1, sheet.cols - 1);
    const big = (r1 - b.r0 + 1) * (c1 - b.c0 + 1) > 200000;
    const keys = big ? Object.keys(values) : null;
    const visit = (ref: string, c: number, r: number) => {
      if (seen?.has(ref)) return;
      seen?.add(ref);
      if (!layout.rows.visible(r) || !layout.cols.visible(c)) return;
      cellsCount++;
      const v = values[ref];
      if (v === null || v === undefined || v === "") return;
      count++;
      if (typeof v === "number") {
        const format = sheet.styles[ref]?.nf;
        if (format && isDateFormat(format) && !/\[[hms]+\]/i.test(format)) {
          dateCount++;
          dateSum += v;
          dateMin = Math.min(dateMin, v);
          dateMax = Math.max(dateMax, v);
          dateFormat ??= format;
          if (!includeDates) return;
        }
        if (!numCount) nf = format;
        else if (format !== nf) nf = undefined;
        numCount++;
        sum += v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    };
    if (keys) {
      // 空白格也属于选区。在稀疏表中只需判断是否至少有两个可见格。
      const r = layout.rows.nextVisible(b.r0 - 1, 1);
      const c = layout.cols.nextVisible(b.c0 - 1, 1);
      if (r < b.r0 || r > r1 || c < b.c0 || c > c1) continue;
      const nextR = layout.rows.nextVisible(r, 1);
      const nextC = layout.cols.nextVisible(c, 1);
      if ((nextR !== r && nextR <= r1) || (nextC !== c && nextC <= c1)) cellsCount = 2;
      for (const ref of keys) {
        const m = /^([A-Z]+)(\d+)$/.exec(ref);
        if (!m) continue;
        const c = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const r = Number(m[2]) - 1;
        if (c >= b.c0 && c <= c1 && r >= b.r0 && r <= r1) visit(ref, c, r);
      }
    } else for (let r = b.r0; r <= r1; r++) for (let c = b.c0; c <= c1; c++) visit(refName(c, r), c, r);
  }
  const fmt = (v: number) => {
    if (nf && (!isDateFormat(nf) || /\[[hms]+\]/i.test(nf))) return (formatCell(v, nf) as { text: string }).text;
    return Number.isInteger(v) ? v.toLocaleString(uiLocale) : (+v.toPrecision(12)).toLocaleString(uiLocale, { maximumFractionDigits: 6 });
  };
  const stats: Record<string, string> = {
    sum: fmt(sum),
    avg: numCount ? fmt(sum / numCount) : "0",
    count: count.toLocaleString(uiLocale),
    numCount: numCount.toLocaleString(uiLocale),
    min: numCount ? fmt(min) : "0",
    max: numCount ? fmt(max) : "0",
  };
  const datesOnly = dateCount > 0 && !numCount;
  if (datesOnly) {
    const date = (n: number) => (formatCell(n, dateFormat) as { text: string }).text;
    Object.assign(stats, { sum: "—", avg: date(dateSum / dateCount), min: date(dateMin), max: date(dateMax) });
  }
  return { stats, numCount, dateCount, datesOnly, showStats: cellsCount > 1 && count > 0 };
}

export function StatusBar({ sheet, sel, values, layout, zoom, setZoom, crosshair, setCrosshair, cardView, setCardView, toggleGridlines }: {
  sheet: Sheet;
  sel: Selection;
  values: Record<string, Value>;
  layout: SheetLayout;
  zoom: number;
  setZoom: (z: number) => void;
  crosshair: { on: boolean; color: string };
  setCrosshair: (v: { on: boolean; color: string }) => void;
  cardView: boolean;
  setCardView: (v: boolean) => void;
  toggleGridlines?: () => void;
}) {
  const [crossMenu, setCrossMenu] = useState<HTMLElement | null>(null);
  const [shown, setShown] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("pac-sheets-stats") ?? "null");
      if (Array.isArray(saved)) return saved;
    } catch {}
    return ["sum", "avg", "count"];
  });
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [zoomMenu, setZoomMenu] = useState<HTMLElement | null>(null);

  const [includeDates, setIncludeDates] = useState(false);
  const { stats, numCount, dateCount, datesOnly, showStats } = useMemo(() =>
    selectionStats(sheet, sel, values, layout, includeDates), [sheet, sel, values, layout, includeDates]);
  const selected = STAT_KEYS.filter(([k]) => shown.includes(k) && (numCount > 0 || k === "count" || (datesOnly && k !== "sum" && k !== "numCount")));
  return (
    <div className="status-bar">
      {showStats && (
        <button className="stats" aria-label={ui("选区统计")} aria-expanded={!!menu} onClick={(e) => setMenu(menu ? null : e.currentTarget)}>
          {!selected.length && <span>{ui("选区统计")}</span>}
          {selected.map(([k, label]) => (
            <span key={k} title={label + colon + stats[k]}>
              {label}{colon}<b>{stats[k]}</b>
            </span>
          ))}
          <I.caret size={12} />
        </button>
      )}
      {menu && (
        <Popover anchor={menu} placement="top-start" onClose={() => setMenu(null)}>
          <div className="menu">
            {STAT_KEYS.map(([k, label]) => (
              <div
                key={k}
                className="menu-item"
                onClick={() => {
                  const next = shown.includes(k) ? shown.filter((x) => x !== k) : [...shown, k];
                  setShown(next);
                  try {
                    localStorage.setItem("pac-sheets-stats", JSON.stringify(next));
                  } catch {}
                }}
              >
                <span className="menu-icon">{shown.includes(k) && <I.check size={14} color="#3370ff" />}</span>
                <span className="menu-label">{label}</span>
                <span className="menu-shortcut">{stats[k]}</span>
              </div>
            ))}
            {dateCount > 0 && <button className="menu-item" role="menuitemcheckbox" aria-checked={includeDates}
              onClick={() => setIncludeDates(!includeDates)}>
              <span className="menu-icon">{includeDates && <I.check size={14} color="#3370ff" />}</span>
              <span className="menu-label">{ui("按数值统计日期")}</span>
              <span className="menu-shortcut">{ui("{0} 个", dateCount.toLocaleString(uiLocale))}</span>
            </button>}
          </div>
        </Popover>
      )}
      <button className={`tb-btn${cardView ? " active" : ""}`} data-tip={cardView ? ui("切换到表格视图") : ui("卡片视图")} aria-label={ui("卡片视图")} aria-pressed={cardView} onClick={() => setCardView(!cardView)}>
        <I.template />
        <span className="card-mode-label">{cardView ? ui("表格") : ui("卡片")}</span>
      </button>
      {!cardView && toggleGridlines && (
        <button className={`tb-btn${sheet.gridlines === false ? " active" : ""}`} onClick={toggleGridlines}
          aria-label={sheet.gridlines === false ? ui("显示网格线") : ui("隐藏网格线")}
          data-tip={sheet.gridlines === false ? ui("显示网格线") : ui("隐藏网格线")}>
          <I.gridlines />
        </button>
      )}
      <span className={`tb-split cross${crosshair.on ? " on" : ""}`}>
        <button className="tb-btn" data-tip={ui("高亮所在行列")} aria-label={ui("高亮所在行列")} onClick={() => setCrosshair({ ...crosshair, on: !crosshair.on })}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="2.5" y="2.5" width="11" height="11" rx="1" stroke="currentColor" />
            <rect x="6.5" y="2.5" width="3" height="11" fill={crosshair.color} opacity="0.5" />
            <rect x="2.5" y="6.5" width="11" height="3" fill={crosshair.color} opacity="0.5" />
          </svg>
        </button>
        <button className="tb-btn arrow" aria-label={ui("高亮颜色")} onClick={(e) => setCrossMenu(e.currentTarget)}>
          <I.caret size={12} />
        </button>
      </span>
      {crossMenu && (
        <Popover anchor={crossMenu} placement="top-start" onClose={() => setCrossMenu(null)}>
          <div className="cross-colors">
            {CROSS_COLORS.map((c) => (
              <button
                key={c}
                className={`swatch big${crosshair.color === c ? " active" : ""}`}
                style={{ background: c }}
                onClick={() => {
                  setCrosshair({ on: true, color: c });
                  setCrossMenu(null);
                }}
              />
            ))}
          </div>
        </Popover>
      )}
      <div className="zoom">
        <button className="icon-btn mini" onClick={() => setZoom(Math.max(0.5, Math.round((zoom - 0.1) * 10) / 10))} aria-label={ui("缩小")}>
          <I.minus size={14} />
        </button>
        <button className="zoom-value" onClick={(e) => setZoomMenu(e.currentTarget)}>
          {Math.round(zoom * 100)}%
        </button>
        <button className="icon-btn mini" onClick={() => setZoom(Math.min(2, Math.round((zoom + 0.1) * 10) / 10))} aria-label={ui("放大")}>
          <I.plus size={14} />
        </button>
      </div>
      {zoomMenu && (
        <Popover anchor={zoomMenu} placement="top-start" onClose={() => setZoomMenu(null)}>
          <Menu
            onClose={() => setZoomMenu(null)}
            items={[0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map((z) => ({ label: `${z * 100}%`, checked: Math.abs(zoom - z) < 0.01, onClick: () => setZoom(z) }))}
          />
        </Popover>
      )}
    </div>
  );
}
