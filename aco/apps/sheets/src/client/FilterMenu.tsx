import { ui } from "./i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { prepareCondition, relativeDates } from "../shared/filter.js";
import { formatValue } from "../shared/format.js";
import { ColorChoices } from "./ColorChoices";
import * as cmd from "./commands";
import { I } from "./icons";
import type { Criteria, FilterTerm, FilterView, Sheet } from "./types";
import { Popover } from "./ui";

const COND_OPS: [string, string][] = [
  ["", ui("无")],
  ["empty", ui("为空")],
  ["notEmpty", ui("不为空")],
  ["contains", ui("包含")],
  ["notContains", ui("不包含")],
  ["startsWith", ui("开头是")],
  ["endsWith", ui("结尾是")],
  ["eq", ui("等于")],
  ["neq", ui("不等于")],
  ["gt", ui("大于")],
  ["gte", ui("大于或等于")],
  ["lt", ui("小于")],
  ["lte", ui("小于或等于")],
  ["between", ui("介于")],
  ["notBetween", ui("不介于")],
];

type Item = [value: string, count: number];
type Filter = NonNullable<Sheet["filter"]>;

type FilterMenuProps = {
  anchor: DOMRect;
  col: number;
  ctx: cmd.Ctx;
  filter: Filter;
  view: FilterView | null;
  draft?: boolean;
  privateMode: boolean;
  onPrivateFilter: (filter: Filter | null) => void;
  onClose: () => void;
};

export function ValueChecklist({ items, values, exclude = false, assigned, onChange }: {
  items: Item[];
  values: Set<string>;
  exclude?: boolean;
  assigned?: Map<string, string>;
  onChange: (values: Set<string>) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const checked = (text: string) => values.has(text) !== exclude;
  const available = useMemo(() => assigned ? items.filter(([text]) => !assigned.has(text)) : items, [assigned, items]);
  const selected = useMemo(() => available.reduce((n, [text]) => n + Number(values.has(text) !== exclude), 0), [available, values, exclude]);
  const all = selected > 0 && selected === available.length;
  const total = useMemo(() => available.reduce((n, [, count]) => n + count, 0), [available]);
  const toggle = (rows: Item[], add: boolean) => {
    const next = new Set(values);
    for (const [text] of rows) {
      if (add !== exclude) next.add(text);
      else next.delete(text);
    }
    onChange(next);
  };

  // 十万行表格可以有十万个不同值。按固定行高只渲染可见窗口及其前后几行。
  const rowHeight = 30;
  const start = Math.max(0, Math.floor(offset / rowHeight) - 4);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    setOffset(0);
  }, [items]);

  return (
    <div className="filter-values" ref={list} onScroll={(e) => setOffset(e.currentTarget.scrollTop)}>
      {items.length ? (
        <>
          <label className="check-row">
            <input
              type="checkbox"
              ref={(el) => { if (el) el.indeterminate = selected > 0 && !all; }}
              checked={all}
              disabled={!available.length}
              onChange={() => toggle(available, !all)}
            />
            <span>{ui("全选")}</span>
            <em>{total}</em>
          </label>
          <div style={{ height: items.length * rowHeight, paddingTop: start * rowHeight }}>
            {items.slice(start, start + 20).map(([text, count]) => (
              <label key={text} className="check-row" style={{ height: rowHeight }}>
                <input type="checkbox" aria-label={text || ui("（空白）")} disabled={assigned?.has(text)}
                  checked={checked(text)} onChange={() => toggle([[text, count]], !checked(text))} />
                <span title={text}>{text || ui("（空白）")}</span>
                <em title={assigned?.get(text)}>{assigned?.get(text) ?? count}</em>
              </label>
            ))}
          </div>
        </>
      ) : <div className="empty-hint">{ui("没有匹配的值")}</div>}
    </div>
  );
}

export function FilterMenu({ anchor, col, ctx, onClose, filter, view, draft, privateMode, onPrivateFilter }: FilterMenuProps) {
  const options = useMemo(() => ctx.layout.filterOptions(col), [ctx.layout, col]);
  const onApply = (next: Criteria | null, onlyMe: boolean) => {
    if (privateMode && !onlyMe) {
      // 退出时直接恢复共享筛选，不把临时筛选条件发布出去。
      onPrivateFilter(null);
    } else if (onlyMe) {
      const criteria = { ...filter.criteria };
      if (next) criteria[col] = next;
      else delete criteria[col];
      onPrivateFilter({ range: filter.range, criteria });
    } else {
      const operation = view
        ? { type: "filterView", sheet: ctx.sheet.id, action: "criteria", id: view.id, col, criteria: next }
        : { type: "filterCriteria", sheet: ctx.sheet.id, col, criteria: next };
      return cmd.dispatch(ctx, [operation], { label: ui("筛选"), requireUnchanged: true });
    }
    return true;
  };

  const sort = (asc: boolean) => {
    if (cmd.dispatch(ctx, [{ type: "sort", sheet: ctx.sheet.id, range: filter.range, keys: [{ col, asc }], hasHeader: true }], { requireUnchanged: true })) onClose();
  };

  return (
    <FilterPicker anchor={anchor} {...options} initial={filter.criteria[col]} onApply={onApply}
      onClose={onClose} sort={sort} privateMode={privateMode} draft={draft} readOnly={ctx.ctl.readOnly}
      title={view ? ui("筛选视图「{0}」", view.name) : undefined} />
  );
}

type PickerProps = {
  anchor: DOMRect | HTMLElement;
  title?: string;
  initial?: Criteria;
  items: Item[];
  unavailable?: string[];
  colors?: { bg: string[]; fc: string[]; conditional?: boolean };
  privateMode?: boolean;
  draft?: boolean;
  readOnly?: boolean;
  useDates?: boolean;
  sort?: (asc: boolean) => void;
  onApply: (next: Criteria | null, onlyMe: boolean) => boolean;
  onClose: () => void;
};

const dateLabels: Record<string, string> = { eq: ui("当天"), neq: ui("不在当天"), gt: ui("晚于"), gte: ui("不早于"), lt: ui("早于"), lte: ui("不晚于") };

function ConditionEditor({ term, date, change, second }: {
  term: FilterTerm; date: boolean; change: (next: FilterTerm) => void; second?: boolean;
}) {
  const { op, a, b } = term;
  const needsValue = !!op && op !== "empty" && op !== "notEmpty" && !Object.hasOwn(relativeDates, op);
  const between = op === "between" || op === "notBetween";
  const display = (v: string | undefined) => date && typeof v === "number" ? formatValue(v, "yyyy-mm-dd") : v ?? "";
  return <>
    <select className="select" aria-label={second ? ui("第二个筛选条件") : ui("筛选条件")} value={op} onChange={(e) => change({ ...term, op: e.target.value })}>
      {COND_OPS.map(([v, label]) => (second && !v) || (date && ["contains", "notContains", "startsWith", "endsWith"].includes(v))
        ? null : <option key={v} value={v}>{date ? dateLabels[v] ?? label : label}</option>)}
      {date && <optgroup label={ui("相对日期")}>
        {Object.entries(relativeDates).map(([v, label]) => <option key={v} value={v}>{ui(label)}</option>)}
      </optgroup>}
    </select>
    {needsValue && <input className="input" type={date ? "date" : "text"} aria-label={between ? (second ? ui("第二个起始值") : ui("起始值")) : (second ? ui("第二个筛选值") : ui("筛选值"))}
      placeholder={ui("输入值")} value={display(a)} onChange={(e) => change({ ...term, a: e.target.value })} />}
    {between && <input className="input" type={date ? "date" : "text"} aria-label={second ? ui("第二个结束值") : ui("结束值")}
      placeholder={ui("和")} value={display(b)} onChange={(e) => change({ ...term, b: e.target.value })} />}
  </>;
}

// 普通筛选、视图和透视表都先编辑草稿，确认后再写入一次。
export function FilterPicker({
  anchor, title, initial, items, unavailable = [], colors = { bg: [], fc: [] },
  privateMode, draft, readOnly, useDates, sort, onApply, onClose,
}: PickerProps) {
  const crit: Criteria = initial ?? {};
  const [tab, setTab] = useState<"values" | "cond">(crit.cond || crit.color ? "cond" : "values");
  const [search, setSearch] = useState("");
  const [hidden, setHidden] = useState(() => new Set(crit.values ?? []));
  const [searchHidden, setSearchHidden] = useState(() => new Set<string>());
  const [append, setAppend] = useState(false);
  const [onlyMe, setOnlyMe] = useState(privateMode || !!draft || !!readOnly);
  const [first, setFirst] = useState<FilterTerm>(() => ({ op: crit.cond?.op ?? "", a: crit.cond?.a, b: crit.cond?.b }));
  const [second, setSecond] = useState<FilterTerm | undefined>(crit.cond?.second);
  const [join, setJoin] = useState<"and" | "or">(crit.cond?.join ?? "and");
  const date = !!crit.cond?.date || (useDates && !crit.cond);
  const cond = first.op ? { ...first, ...(date && { date: true }), ...(second && { second, join }) } : undefined;
  const [color, setColor] = useState(crit.color);
  const query = search.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!query) return items;
    const terms = query.split(/\s+/);
    return items.filter(([text]) => {
      const value = (text || ui("（空白）")).toLowerCase();
      return terms.some((term) => value.includes(term));
    });
  }, [items, query]);
  const restoring = privateMode && !onlyMe;
  let invalid = false;
  if (tab === "values") invalid = !shown.some(([t]) => !(query ? searchHidden : hidden).has(t));
  else if (cond) {
    try { prepareCondition(cond); } catch { invalid = true; }
  }

  const setCriteria = (next: Criteria | null) => {
    if (onApply(next, onlyMe)) onClose();
  };

  const apply = () => {
    if (restoring) return setCriteria(null);
    if (invalid) return;
    if (tab === "cond") {
      setCriteria(cond || color ? { ...(cond && { cond }), ...(color && { color }) } : null);
      return;
    }
    // 搜索默认只保留勾选的匹配项；追加时保留当前已有的筛选结果。
    const excluded = new Set(hidden);
    if (query) {
      if (!append || !hidden.size) {
        for (const [text] of items) excluded.add(text);
        for (const text of unavailable) excluded.add(text);
      }
      for (const [text] of shown) if (!searchHidden.has(text)) excluded.delete(text);
    } else if (items.some(([text]) => hidden.has(text))) {
      for (const text of unavailable) excluded.add(text);
    }
    setCriteria(excluded.size ? { values: [...excluded] } : null);
  };

  return (
    <Popover anchor={anchor} onClose={onClose} className="filter-popover">
      <div
        className="filter-menu"
        role="dialog"
        aria-label={ui("筛选器")}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement && e.target.type === "text") {
            e.preventDefault();
            apply();
          }
        }}
      >
        {title ? <div className="menu-title" title={title}>{title}</div> : sort && (
          <div className="filter-sort">
            <button disabled={onlyMe || restoring} onClick={() => sort(true)}>{ui("升序")}</button>
            <button disabled={onlyMe || restoring} onClick={() => sort(false)}>{ui("降序")}</button>
          </div>
        )}
        <div className="filter-tabs">
          <button aria-pressed={tab === "values"} onClick={() => setTab("values")}>{ui("按值筛选")}</button>
          <button aria-pressed={tab === "cond"} onClick={() => setTab("cond")}>{ui("按条件筛选")}</button>
        </div>
        {restoring ? <div className="filter-restore">{ui("确认后恢复共享筛选，临时条件不会保存。")}</div> : tab === "values" ? (
          <>
            <div className="search-box">
              <I.search size={15} />
              <input
                autoFocus
                aria-label={ui("搜索筛选值")}
                placeholder={ui("可用空格分隔多个关键词")}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setSearchHidden(new Set());
                }}
              />
              {search && <button className="icon-btn mini" aria-label={ui("清空搜索")} onClick={() => setSearch("")}><I.close size={13} /></button>}
            </div>
            <ValueChecklist items={shown} values={query ? searchHidden : hidden} exclude onChange={query ? setSearchHidden : setHidden} />
            {query && hidden.size > 0 && (
              <label className="check-row filter-append">
                <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} />
                {ui("添加到已有筛选条件")}
              </label>
            )}
          </>
        ) : (
          <div className="filter-cond">
            <ConditionEditor term={first} date={!!date} change={(term) => {
              setFirst(term);
              if (!term.op) setSecond(undefined);
            }} />
            {first.op && (!second ? (
              <button className="link-btn" style={{ alignSelf: "flex-start" }} onClick={() => setSecond({ op: "eq" })}>
                <I.plus size={13} /> {ui("添加筛选条件")}
              </button>
            ) : <>
              <div className="row-gap">
                <div className="seg small">
                  <button className={join === "and" ? "on" : ""} aria-pressed={join === "and"} onClick={() => setJoin("and")}>{ui("同时满足")}</button>
                  <button className={join === "or" ? "on" : ""} aria-pressed={join === "or"} onClick={() => setJoin("or")}>{ui("满足任一")}</button>
                </div>
                <button className="icon-btn mini" aria-label={ui("移除第二个筛选条件")} onClick={() => setSecond(undefined)}><I.close size={12} /></button>
              </div>
              <ConditionEditor term={second} date={!!date} change={setSecond} second />
            </>)}
            {invalid && <span className="muted" role="status">{date ? ui("请补全有效日期") : ui("请补全条件，大小和区间比较需输入数字")}</span>}
            {colors.conditional && (colors.bg.length > 1 || colors.fc.length > 1 || color) &&
              <span className="muted">{color && !color.conditional ? ui("当前按手动颜色筛选，重新选择会包含条件格式") : ui("颜色包含条件格式")}</span>}
            {(["bg", "fc"] as const).map((kind) => colors[kind].length > 1 || color?.kind === kind ? (
              <div key={kind}>
                <div className="menu-title">{kind === "bg" ? ui("按单元格颜色") : ui("按字体颜色")}</div>
                <ColorChoices colors={color?.kind === kind && !colors[kind].includes(color.value)
                  ? [color.value, ...colors[kind]] : colors[kind]} selected={color?.kind === kind ? color.value : undefined}
                  choose={(value) => setColor(color?.kind === kind && color.value === value ? undefined :
                    { kind, value, ...(colors.conditional && { conditional: true }) })} />
              </div>
            ) : null)}
          </div>
        )}
        {!title && (
          <label className="filter-private">
            {ui("筛选结果仅我可见")}
            <span title={ui("开启后只在当前窗口生效，刷新后恢复共享筛选")}><I.help size={14} /></span>
            <input type="checkbox" role="switch" checked={onlyMe} disabled={readOnly} onChange={(e) => setOnlyMe(e.target.checked)} />
          </label>
        )}
        <div className="filter-foot">
          <button className="link-btn" disabled={restoring || !initial} onClick={() => setCriteria(null)}>{ui("清除筛选")}</button>
          <span className="tb-flex" />
          <button className="btn" onClick={onClose}>{ui("取消")}</button>
          <button className="btn primary" disabled={!restoring && invalid} onClick={apply}>{ui("确认")}</button>
        </div>
      </div>
    </Popover>
  );
}
