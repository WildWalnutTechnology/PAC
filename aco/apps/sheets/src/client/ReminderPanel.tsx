import { ui, uiLocale } from "./i18n";
import { observeListEdges } from "./listEdges";
import { useEffect, useMemo, useState } from "react";
import { refName } from "../shared/formula.js";
import { personalReminders } from "../shared/reminders.js";
import { getVisitor } from "./Mention";
import { openReminder, reminderTarget } from "./Extras";
import { I } from "./icons";
import type { Ctx } from "./commands";
import "./reminders.css";

type Props = { ctx: Ctx; onSelect: (sheet: string, col: number, row: number) => void };
const PAGE = 24;
const date = new Intl.DateTimeFormat(uiLocale, {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function ReminderPanel({ ctx, onSelect }: Props) {
  const { ctl, sheet, sel } = ctx;
  const visitor = getVisitor();
  const [query, search] = useState("");
  const [now, tick] = useState(Date.now);
  const [due, selectDue] = useState<boolean>();
  const [index, move] = useState(0);
  const items = useMemo(() => personalReminders(ctl.doc.sheets, visitor), [ctl.doc.sheets, ctl.doc.version, visitor]);
  const upcoming = items.findIndex((item) => item.time > now);
  const split = upcoming < 0 ? items.length : upcoming;
  const past = due ?? (split > 0 && split === items.length);
  const next = items[split]?.time;
  useEffect(() => {
    if (next == null) return;
    const timer = setTimeout(() => tick(Date.now()), Math.max(1, Math.min(60000, next - Date.now())));
    return () => clearTimeout(timer);
  }, [next, now]);

  const q = query.trim().toLowerCase();
  const group = past ? items.slice(0, split).reverse() : items.slice(split);
  const matches = q ? group.filter(({ name, ref, note }) => [name, ref, note].some((s) => s.toLowerCase().includes(q))) : group;
  const pages = Math.ceil(matches.length / PAGE);
  const page = Math.max(0, Math.min(index, pages - 1));
  const active = refName(sel.active.c, sel.active.r);
  return <div className="panel-section reminder-panel">
    <label className="search-box">
      <I.search size={15} />
      <input type="search" aria-label={ui("搜索我的提醒")} placeholder={ui("搜索备注、工作表或地址")} value={query}
        onChange={(e) => { search(e.target.value); move(0); }} />
    </label>
    <div className="seg small">
      {[false, true].map((tab) => <button key={String(tab)} className={tab === past ? "on" : ""}
        aria-pressed={tab === past} onClick={() => { selectDue(tab); move(0); }}>
        {tab ? ui("已到期 {0}", split) : ui("待提醒 {0}", (items.length - split))}
      </button>)}
    </div>
    <div className="reminder-rows list-edges" ref={observeListEdges} key={page + "/" + past + "/" + query} role="group" aria-label={ui("提醒列表")}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        e.stopPropagation();
        const b = e.target as HTMLButtonElement;
        const sibling = e.key === "ArrowUp" ? b.previousElementSibling : b.nextElementSibling;
        if (sibling instanceof HTMLButtonElement) sibling.focus();
      }}>
      {!matches.length && <div role="status" className="empty-hint">
        {q ? ui("没有匹配的提醒") : !items.length ? ui("本工作簿中还没有给你的提醒") : past ? ui("没有已到期的提醒") : ui("没有待提醒事项")}
      </div>}
      {matches.slice(page * PAGE, (page + 1) * PAGE).map((item) => {
        const at = date.format(item.time);
        return <button key={item.sheet + "/" + item.ref} className="reminder-row"
          aria-current={item.sheet === sheet.id && item.ref === active ? "location" : undefined}
          title={at + " · " + item.name + "!" + item.ref + (item.note ? "\n" + item.note : "")}
          onClick={() => {
            const target = reminderTarget(ctx, item.sheet, item.ref);
            if (target) onSelect(item.sheet, target.col, target.row);
          }}>
          <time dateTime={item.at}>{at}</time>
          {item.note && <span>{item.note}</span>}
          <small><span>{item.name}</span> · {item.ref}</small>
        </button>;
      })}
    </div>
    {pages > 1 && <div className="reminder-pages">
      <button className="link-btn" disabled={!page} onClick={() => move(page - 1)}>{ui("上一页")}</button>
      <span>{page + 1} / {pages}</span>
      <button className="link-btn" disabled={page + 1 >= pages} onClick={() => move(page + 1)}>{ui("下一页")}</button>
    </div>}
    <div className="remind-help">{ui("仅显示本工作簿中发给你的提醒。点击定位，双击日期可以修改或关闭提醒。")}</div>
    <button className="btn" onClick={() => openReminder(ctx)}>{ui("设置 {0} 的日期提醒", active)}</button>
  </div>;
}
