import { ui } from "./i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { listOptions } from "../shared/listCatalog.js";
import { I } from "./icons";
import type { ListOption } from "./types";
import { Menu, PALETTE, Popover } from "./ui";

export const OPTION_COLORS = PALETTE[3].concat(PALETTE[2]);
const PAGE = 32;
const DRAG = "application/x-pac-list-option";

export function ListOptions({ options, useColor, change }: {
  options: ListOption[]; useColor: boolean; change: (options: ListOption[]) => void;
}) {
  const [popover, open] = useState<{ el: HTMLElement; i: number; color: boolean } | null>(null);
  const [bulk, setBulk] = useState(false);
  const [page, goto] = useState(0);
  const [query, search] = useState("");
  const [match, mark] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const start = Math.min(page, Math.max(0, Math.ceil(options.length / PAGE) - 1)) * PAGE;
  const close = () => open(null);

  // Focus the row that was just rendered. A delayed frame could target a different page after a new search.
  const [target, setTarget] = useState<{ index: number; focus: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!target) return;
    const input = list.current?.querySelectorAll<HTMLInputElement>(".option-row .input")[target.index % PAGE];
    input?.scrollIntoView({ block: "nearest" });
    if (target.focus) input?.focus({ preventScroll: true });
  }, [target]);
  const reveal = (index: number, focus = false) => {
    goto(Math.floor(index / PAGE));
    setTarget({ index, focus });
  };
  const find = (value: string, direction = 0) => {
    const word = value.trim().toLowerCase();
    search(value);
    let next = -1;
    if (word) {
      for (let i = 0; i < options.length; i++) {
        const j = direction && match >= 0 ? (match + direction * (i + 1) + options.length) % options.length : i;
        if (options[j].value.toLowerCase().includes(word)) { next = j; break; }
      }
    }
    mark(next);
    if (next >= 0) reveal(next);
  };
  const move = (from: number, to: number) => {
    if (from === to || !options[from] || !options[to]) return;
    const next = [...options];
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
    mark(-1);
    search("");
    reveal(to, true);
  };
  const edit = (i: number, patch: Partial<ListOption>) => {
    const next = [...options];
    next[i] = { ...next[i], ...patch };
    change(next);
  };
  const add = () => {
    let n = options.length + 1;
    const used = new Set(options.map((o) => o.value));
    while (used.has(ui("选项{0}", n))) n++;
    const color = OPTION_COLORS[options.length % OPTION_COLORS.length];
    change([...options, { value: ui("选项{0}", n), color }]);
    reveal(options.length, true);
  };

  if (bulk) return <>
    <textarea className="input" rows={6} aria-label={ui("批量录入选项")} defaultValue={options.map((o) => o.value).join("\n")}
      onBlur={(e) => {
        const labels = e.target.value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
        change(listOptions(labels, null, options, OPTION_COLORS));
      }} />
    <button className="link-btn" onClick={() => setBulk(false)}>{ui("完成批量录入")}</button>
  </>;

  return <>
    {options.length > PAGE && <div className="list-locate">
      <input className="input" type="search" aria-label={ui("查找列表选项")} value={query} placeholder={ui("查找选项")}
        onChange={(e) => find(e.target.value)} onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          find(query, e.shiftKey ? -1 : 1);
        }} />
      <button className="icon-btn" aria-label={ui("上一个匹配选项")} disabled={match < 0} onClick={() => find(query, -1)}><I.chevronLeft size={14} /></button>
      <button className="icon-btn" aria-label={ui("下一个匹配选项")} disabled={match < 0} onClick={() => find(query, 1)}><I.chevronRight size={14} /></button>
    </div>}
    <div className="option-list" ref={list} key={start}>
      {options.slice(start, start + PAGE).map((o, offset) => {
        const i = start + offset;
        return <div key={i} className={"option-row" + (i === match ? " located" : "")}
          onDragOver={(e) => { if (drag.current != null) e.preventDefault(); }}
          onDrop={(e) => {
            e.preventDefault();
            const from = drag.current;
            drag.current = null;
            if (from != null && e.dataTransfer.getData(DRAG) === String(from)) move(from, i);
          }}>
          <button className="drag-dot" title={ui("拖动或点击调整顺序")} aria-label={ui("调整选项 {0} 的顺序", (i + 1))}
            draggable onDragStart={(e) => {
              drag.current = i;
              e.dataTransfer.setData(DRAG, String(i));
              e.dataTransfer.effectAllowed = "move";
            }} onDragEnd={() => { drag.current = null; }}
            onClick={(e) => open({ el: e.currentTarget, i, color: false })}>
            <I.dragDots size={14} />
          </button>
          {useColor && <button className="swatch" style={{ background: o.color }}
            onClick={(e) => open({ el: e.currentTarget, i, color: true })} aria-label={ui("选项颜色 {0}", (i + 1))} />}
          <input className="input" value={o.value} aria-label={ui("选项 {0}", (i + 1))} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onChange={(e) => edit(i, { value: e.target.value })} onKeyDown={(e) => {
              if (!e.altKey || e.nativeEvent.isComposing || !["ArrowDown", "ArrowUp"].includes(e.key)) return;
              e.preventDefault();
              e.stopPropagation();
              move(i, i + (e.key === "ArrowDown" ? 1 : -1));
            }} />
          <button className="icon-btn mini" aria-label={ui("删除选项 {0}", (i + 1))} onClick={() => {
            change(options.filter((_, j) => j !== i));
            mark(-1);
            search("");
            if (options.length > 1) reveal(Math.min(options.length - 2, i), true);
          }}><I.close size={12} /></button>
        </div>;
      })}
    </div>
    {options.length > PAGE && <div className="list-paging">
      <button className="link-btn" disabled={!start} onClick={() => goto(start / PAGE - 1)}>{ui("上一页")}</button>
      <span aria-live="polite">{query.trim() && match < 0 ? ui("没有匹配项") :
        (start + 1) + "–" + Math.min(options.length, start + PAGE) + " / " + options.length}</span>
      <button className="link-btn" disabled={start + PAGE >= options.length} onClick={() => goto(start / PAGE + 1)}>{ui("下一页")}</button>
    </div>}
    <div className="row-gap">
      <button className="link-btn" onClick={add}><I.plus size={12} /> {ui("添加选项")}</button>
      <button className="link-btn" onClick={() => { setBulk(true); search(""); mark(-1); goto(0); }}>{ui("批量录入")}</button>
    </div>
    {popover && <Popover anchor={popover.el} onClose={close}>
      {popover.color ? <div className="option-colors">
        {OPTION_COLORS.map((c) => <button key={c} className="swatch" style={{ background: c }} aria-label={ui("颜色 {0}", c)}
          onClick={() => { edit(popover.i, { color: c }); close(); }} />)}
      </div> : <Menu width={148} onClose={close} focusFirst items={[
        { label: ui("移到顶部"), disabled: !popover.i, onClick: () => move(popover.i, 0) },
        { label: ui("上移一项"), disabled: !popover.i, onClick: () => move(popover.i, popover.i - 1) },
        { label: ui("下移一项"), disabled: popover.i === options.length - 1, onClick: () => move(popover.i, popover.i + 1) },
        { label: ui("移到底部"), disabled: popover.i === options.length - 1, onClick: () => move(popover.i, options.length - 1) },
      ]} />}
    </Popover>}
  </>;
}
