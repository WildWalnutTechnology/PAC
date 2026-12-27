import { ui, uiLocale } from "./i18n";
import React, { useLayoutEffect, useRef, useState } from "react";
import { dateToSerial, serialToDate } from "../shared/format.js";
import { checkValidation } from "../shared/model.js";
import type { Rule } from "./types";
import { I } from "./icons";
import { Popover } from "./ui";

const DAY = 86400000;
const MIN = Date.UTC(1900, 0, 1);
const MAX = Date.UTC(9999, 11, 31);
const clamp = (at: number) => Math.max(MIN, Math.min(MAX, at));
const monday = (day: Date) => (day.getUTCDay() + 6) % 7;

// 用 UTC 字段表示日历上的年月日，「今天」取访问者的本地日期，换日期不改原来的时刻。
export function DatePicker({ value, rule, anchor, manual, onPick, onClose, onEscape, onReminder }: {
  value: number | null;
  rule?: Rule;
  anchor: DOMRect;
  manual?: boolean;
  onPick: (serial: number) => void;
  onClose: () => void;
  onEscape: () => void;
  onReminder?: () => void;
}) {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const selected = value === null ? NaN : +serialToDate(Math.floor(value));
  const time = value !== null && Number.isFinite(selected) ? value - Math.floor(value) : 0;
  const [cursor, setCursor] = useState(selected >= MIN && selected <= MAX ? selected : today);
  const active = useRef<HTMLButtonElement>(null);
  const date = new Date(cursor);
  const year = date.getUTCFullYear(), month = date.getUTCMonth();
  const first = new Date(Date.UTC(year, month, 1));
  const start = +first - monday(first) * DAY;
  const serial = (at: number) => dateToSerial(new Date(at)) + time;
  const valid = (at: number) => at >= MIN && at <= MAX && (!rule || !("strict" in rule) || !rule.strict || checkValidation(rule, serial(at)));
  const monthMove = (step: number) => {
    const last = new Date(Date.UTC(year, month + step + 1, 0)).getUTCDate();
    return clamp(Date.UTC(year, month + step, Math.min(date.getUTCDate(), last)));
  };
  useLayoutEffect(() => {
    if (manual) active.current?.focus({ preventScroll: true });
  }, [cursor, manual]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const days: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -monday(date), End: 6 - monday(date) };
    if (Object.hasOwn(days, e.key)) setCursor(clamp(cursor + days[e.key] * DAY));
    else if (e.key === "PageUp" || e.key === "PageDown") setCursor(monthMove((e.key === "PageUp" ? -1 : 1) * (e.shiftKey ? 12 : 1)));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const arrows = (step: -1 | 1) => {
    const Icon = step < 0 ? I.chevronLeft : I.chevronRight;
    const single = <button className="icon-btn mini" aria-label={step < 0 ? ui("上个月") : ui("下个月")}
      disabled={monthMove(step) === cursor} onClick={() => setCursor(monthMove(step))}><Icon size={15} /></button>;
    const double = <button className="icon-btn mini dp-year" aria-label={step < 0 ? ui("上一年") : ui("下一年")}
      disabled={monthMove(step * 12) === cursor} onClick={() => setCursor(monthMove(step * 12))}><Icon size={14} /><Icon size={14} /></button>;
    return step < 0 ? <>{double}{single}</> : <>{single}{double}</>;
  };
  return (
    <Popover anchor={anchor} onClose={onClose} onEscape={onEscape} closeOnOutside={!!manual} className="date-picker">
      <div role="dialog" aria-label={ui("选择日期")} onMouseDown={(e) => e.preventDefault()}
        onBlur={(e) => { if (manual && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) onClose(); }}>
        <div className="dp-head">
          {arrows(-1)}
          <span aria-live="polite">{date.toLocaleDateString(uiLocale, { timeZone: "UTC", year: "numeric", month: "long" })}</span>
          {arrows(1)}
        </div>
        <div className="dp-grid" onKeyDown={onKey} role="grid" aria-label={ui("日历")}>
          <div role="row">
            {Array.from({ length: 7 }, (_, n) => <span role="columnheader" key={n} className="dp-dow">
              {new Date(Date.UTC(2024, 0, 1 + n)).toLocaleDateString(uiLocale, { timeZone: "UTC", weekday: "narrow" })}
            </span>)}
          </div>
          {Array.from({ length: 6 }, (_, row) => (
            <div role="row" key={row}>
              {Array.from({ length: 7 }, (_, col) => {
                const at = start + (row * 7 + col) * DAY;
                const day = new Date(at);
                const enabled = valid(at);
                const label = day.toLocaleDateString(uiLocale, { timeZone: "UTC", dateStyle: "long" });
                return (
                  <button key={col} role="gridcell" tabIndex={cursor === at ? 0 : -1} ref={cursor === at ? active : undefined}
                    className={"dp-day" + (day.getUTCMonth() !== month ? " dim" : "") + (today === at ? " today" : "") + (selected === at ? " on" : "")}
                    aria-label={label} aria-current={today === at ? "date" : undefined} aria-disabled={!enabled} aria-selected={selected === at}
                    onClick={() => { if (enabled) onPick(serial(at)); }}>
                    {day.getUTCDate()}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="dp-foot">
          <button className="link-btn" disabled={!valid(today)} onClick={() => onPick(serial(today))}>{ui("今天")}</button>
          {onReminder && <button className="link-btn" onClick={onReminder}><I.clock size={14} />{ui("日期提醒")}</button>}
        </div>
      </div>
    </Popover>
  );
}
