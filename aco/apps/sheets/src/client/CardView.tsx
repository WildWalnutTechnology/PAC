import { ui } from "./i18n";
// 窄屏按选中行查看和切换卡片，宽屏按页浏览。索引仅扫描实际有值的单元格。
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { isFormulaCell, parseRef, refName } from "../shared/formula.js";
import { parseInput } from "../shared/format.js";
import { checkboxState, checkValidation, MAX_ROWS, validationAt } from "../shared/model.js";
import { canCopy, commitInput, toggleCheckbox, single, type Ctx } from "./commands";
import { InputConflict } from "./InputConflict";
import { inputChanged } from "./inputChanges";
import { useUnloadWarning } from "./navigation";
import { readableOn } from "./theme";
import { I } from "./icons";
import type { SheetLayout } from "./layout";
import type { Rule, Sheet } from "./types";
import { toast } from "./ui";

type Props = {
  ref?: Ref<CardEditor>;
  ctx: Ctx;
  onOpenCell: (c: number, r: number) => void;
  onDropdown: (c: number, r: number, anchor: DOMRect) => void;
};
export type CardEditor = { commit: () => boolean };
type Edit = { c: number; r: number; text: string; before: Sheet; adding?: boolean };

export function cardIndex(layout: SheetLayout) {
  const rows = new Set<number>();
  const cols = new Set<number>();
  let last = 0;
  for (const ref of Object.keys(layout.values)) {
    const { col, row } = parseRef(ref);
    last = Math.max(last, row);
    if (!layout.cols.visible(col) || layout.isEmpty(col, row)) continue;
    cols.add(col);
    if (row > 0 && layout.rows.visible(row)) rows.add(row);
  }
  const ordered = (set: Set<number>) => Array.from(set).sort((a, b) => a - b);
  if (!cols.size) cols.add(Math.max(0, layout.cols.nextVisible(-1, 1)));
  // 末尾的隐藏行或返回空值的公式仍占用位置，新增记录应写在它们之后。
  while (last + 1 < layout.sheet.rows && !layout.rows.visible(last + 1)) last++;
  return { rows: ordered(rows), cols: ordered(cols), next: last + 1 };
}

export function matchingCards(layout: SheetLayout, rows: number[], query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  const matches = new Set<number>();
  for (const ref of Object.keys(layout.values)) {
    const { col, row } = parseRef(ref);
    if (row && !matches.has(row) && layout.cols.visible(col) && layout.text(ref).toLowerCase().includes(q)) matches.add(row);
  }
  return rows.filter((r) => matches.has(r));
}

function FieldValue({ rule, text, selected, color }: { rule?: Rule; text: string; selected: boolean | null; color?: string }) {
  if (rule?.kind === "checkbox" && selected !== null) return <span className={`card-check${selected ? " checked" : ""}`}
    style={color ? { borderColor: color, backgroundColor: selected ? color : undefined, color: readableOn(color) ?? "#fff" } : undefined}>
    {selected && <I.check size={14} />}</span>;
  if (rule?.kind === "list" && !rule.noColor && text) {
    const labels = rule.multiple ? text.split(",").map((s) => s.trim()) : [text];
    return <span className="card-chips">{labels.map((s, i) => {
      const color = rule.options.find((o) => o.value === s)?.color;
      return color ? <span className="chip" key={i} style={{ background: color }}>{s}</span> : <span key={i}>{s}</span>;
    })}</span>;
  }
  return text || <span className="muted">—</span>;
}

export function CardView({ ref, ctx, onOpenCell, onDropdown }: Props) {
  const { sheet, layout, sel, ctl } = ctx;
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [conflict, setConflict] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dirty = !!edit && edit.text !== String(edit.before.cells[refName(edit.c, edit.r)] ?? "");
  useUnloadWarning(dirty);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 640);
  const root = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const index = useMemo(() => cardIndex(layout), [layout]);
  const rows = useMemo(() => matchingCards(layout, index.rows, q), [layout, index, q]);
  const cols = index.cols;
  const headers = cols.map((c) => layout.text(refName(c, 0)) || ui("列{0}", c + 1));
  const cursor = Math.max(0, rows.indexOf(sel.active.r));
  const pageSize = narrow ? 1 : Math.min(18, Math.max(1, Math.floor(360 / cols.length)));
  const first = Math.floor(cursor / pageSize) * pageSize;
  const visible = rows.slice(first, first + pageSize);
  const select = (r: number, c = cols.includes(sel.active.c) ? sel.active.c : cols[0]) => ctx.setSel(single(c, r), { scroll: false });
  const step = (delta: number) => {
    const i = narrow ? cursor + delta : first + delta * pageSize;
    if (edit || i < 0 || i >= rows.length) return;
    select(rows[i]);
  };

  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => setNarrow(el.clientWidth < 640);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (root.current) root.current.scrollTop = 0;
  }, [first, q, narrow, !!edit?.adding]);
  useEffect(() => {
    if (!edit && rows.length && rows[cursor] !== sel.active.r) select(rows[cursor]);
  }, [rows, cursor, sel.active.r, edit]);

  const save = (reviewed?: Sheet) => {
    if (!edit) return true;
    const { c, r, text, before } = edit;
    const key = refName(c, r);
    if (!dirty) {
      setEdit(null);
      return true;
    }
    const latest = ctl.sheet(sheet.id);
    if (!latest || inputChanged(reviewed ?? before, latest, key)) {
      setConflict(true);
      return false;
    }
    const rule = validationAt(latest, c, r)?.rule;
    const value = latest.styles[key]?.nf === "@" ? text : parseInput(text).value;
    if (rule?.strict && (latest.styles[key]?.nf === "@" || !text.startsWith("=")) && !checkValidation(rule, value)) {
      toast(ui("{0} 不符合数据验证要求，未保存", key), "error");
      return false;
    }
    if (!commitInput({ ...ctx, sheet: latest }, c, r, text, undefined, undefined, true)) return false;
    if (edit.adding && text) {
      setQ("");
      select(r, c);
    }
    setEdit(null);
    return true;
  };
  useImperativeHandle(ref, () => ({ commit: () => !conflict && save() }));
  const input = (current: Edit, label: string) => (
    <input ref={inputRef} className="input" aria-label={label} autoFocus value={current.text}
      onChange={(e) => setEdit({ ...current, text: e.target.value })}
      onBlur={() => { if (!conflict) save(); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); save(); }
        if (e.key === "Escape") { e.preventDefault(); setEdit(null); }
      }} />
  );

  return (
    <div ref={root} className={`card-view${narrow ? " single" : ""}`} tabIndex={0} aria-label={ui("行卡片")}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || edit) return;
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          step(e.key === "ArrowRight" ? 1 : -1);
        }
      }}
      onTouchStart={(e) => {
        const t = e.touches[0];
        touch.current = narrow && e.touches.length === 1 && !edit ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchCancel={() => { touch.current = null; }}
      onTouchEnd={(e) => {
        const from = touch.current;
        touch.current = null;
        if (!from || e.touches.length) return;
        const end = e.changedTouches[0];
        const dx = end.clientX - from.x;
        if (Math.abs(dx) > Math.max(45, 1.4 * Math.abs(end.clientY - from.y))) step(dx > 0 ? -1 : 1);
      }}>
      <div className="card-view-head">
        <div className="search-box">
          <I.search size={14} />
          <input aria-label={ui("搜索记录")} placeholder={ui("在 {0} 条记录中搜索", index.rows.length)} value={q} onChange={(e) => setQ(e.target.value)} />
          {q && <button className="icon-btn mini" aria-label={ui("清除搜索")} onClick={() => setQ("")}><I.close size={13} /></button>}
        </div>
        {!ctl.readOnly && <button className="btn mini primary" disabled={!!edit || index.next >= MAX_ROWS}
          onClick={() => setEdit({ c: cols[0], r: index.next, text: "", adding: true, before: sheet })}>
          <I.plus size={12} /> {ui("新增记录")}
        </button>}
      </div>
      {conflict && edit && <InputConflict before={edit.before} latest={ctl.sheet(sheet.id)}
        cell={refName(edit.c, edit.r)} text={edit.text} copy={canCopy(ctl)}
        onContinue={() => { setConflict(false); requestAnimationFrame(() => inputRef.current?.focus()); }}
        onDiscard={() => { setConflict(false); setEdit(null); }}
        onReplace={(reviewed) => { setConflict(false); if (!save(reviewed)) requestAnimationFrame(() => inputRef.current?.focus()); }} />}
      <div className="cards">
        {edit?.adding && (
          <div className="card">
            <div className="card-title"><b>{ui("新记录")}</b></div>
            <div className="card-field"><span className="card-label">{headers[0]}</span>{input(edit, headers[0])}</div>
          </div>
        )}
        {visible.map((r) => (
          <article key={r} className={`card${sel.active.r === r ? " current" : ""}`}>
            <div className="card-title">
              <b>{layout.text(refName(cols[0], r)) || ui("（空）")}</b>
              <span className="muted">{ui("第 {0} 行", r + 1)}</span>
            </div>
            {cols.map((c, i) => {
              const key = refName(c, r);
              const rule = validationAt(sheet, c, r)?.rule as Rule | undefined;
              const before = sheet.cells[key];
              const calculated = before === undefined && layout.values[key] != null;
              const label = <span className="card-label" title={headers[i]}>{headers[i]}</span>;
              if (edit?.c === c && edit.r === r) return (
                <div key={c} className="card-field">{label}{input(edit, headers[i])}</div>
              );
              const checked = checkboxState(layout.values[key]);
              const checkbox = rule?.kind === "checkbox" && checked !== null;
              const computedCheck = checkbox && isFormulaCell(before, sheet.styles[key]);
              return (
                <button key={c} className="card-field" disabled={ctl.readOnly || calculated || computedCheck}
                  aria-pressed={checkbox ? checked : undefined}
                  onClick={(e) => {
                    if (edit) return;
                    select(r, c);
                    if (checkbox) {
                      toggleCheckbox(ctx, c, r);
                    } else if (rule?.kind === "list") onDropdown(c, r, e.currentTarget.getBoundingClientRect());
                    else setEdit({ c, r, text: String(before ?? ""), before: sheet });
                  }}>
                  {label}
                  <span className="card-value"><FieldValue rule={rule} text={layout.text(key)} selected={checked} color={sheet.styles[key]?.fc} /></span>
                  {rule?.kind === "list" && !rule.hideArrow && <I.chevronDown size={13} />}
                </button>
              );
            })}
            <button className="link-btn" onClick={() => onOpenCell(cols.includes(sel.active.c) ? sel.active.c : cols[0], r)}>
              {ui("在表格中查看")}
            </button>
          </article>
        ))}
        {!rows.length && !edit && <div className="empty-hint">{q ? ui("没有匹配的记录") : ui("没有记录")}</div>}
      </div>
      {rows.length > 0 && <div className="card-nav">
        <button className="icon-btn" disabled={!!edit || first === 0} aria-label={narrow ? ui("上一条") : ui("上一页")} onClick={() => step(-1)}>
          <I.chevronLeft size={16} />
        </button>
        <span aria-live="polite">{first + 1}{!narrow && visible.length > 1 ? ` – ${first + visible.length}` : ""} / {rows.length}</span>
        <button className="icon-btn" disabled={!!edit || first + pageSize >= rows.length} aria-label={narrow ? ui("下一条") : ui("下一页")} onClick={() => step(1)}>
          <I.chevronDown size={16} style={{ transform: "rotate(-90deg)" }} />
        </button>
      </div>}
    </div>
  );
}
