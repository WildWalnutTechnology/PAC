import { ui } from "./i18n";
// 日期提醒和日期选择器。

import React, { useEffect, useState } from "react";
import { dateToSerial, isDateFormat, serialToDate } from "../shared/format.js";
import { parseRef, refName } from "../shared/formula.js";
import { MAX_REMINDER_NOTE, MAX_REMINDER_RECIPIENTS, resolveReminder } from "../shared/reminders.js";
import { checkValidation, nonVisibleCols, nonVisibleRows, uid, validationAt } from "../shared/model.js";
import * as cmd from "./commands";
import type { Ctx } from "./commands";
import { accountLabel, accountsNamed, getMe, getVisitor, MentionText, mentionPeople } from "./Mention";
import { Dialog, dismissToast, showDialog, toast } from "./ui";
import type { WorkbookController } from "./workbook";
import type { Style, Visitor } from "./types";
type Remind = NonNullable<Style["remind"]>;

// ------------------------------------------------------------ 日期提醒

function toLocalInput(iso: string | Date) {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 插入或编辑日期提醒（每个单元格一个；单元格里只放提醒的日期时间） */
export function openReminder(ctx: Ctx) {
  const { c, r } = ctx.sel.active;
  const ref = refName(c, r);
  const st = ctx.sheet.styles[ref];
  const cur = st?.remind;
  const raw = ctx.sheet.cells[ref];
  const date = typeof raw === "number" && isDateFormat(st?.nf) && /[yd]/i.test(st.nf ?? "") ? serialToDate(raw) : null;
  if (!cur && (st?.img || st?.files?.length || (raw !== undefined && (!date || !Number.isFinite(+date))))) {
    toast(ui("请选择空单元格或已有日期的单元格"), "info");
    return;
  }
  const base = date && Number.isFinite(+date)
    ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours() || (date.getUTCMinutes() ? 0 : 9), date.getUTCMinutes())
    : new Date(Date.now() + 3600_000);
  const me = getVisitor();
  const init: Remind = {
    id: cur?.id, at: cur?.at && Number.isFinite(Date.parse(cur.at)) ? cur.at : base.toISOString(),
    users: cur?.users?.length ? cur.users : [getMe()], accounts: cur?.users?.length ? cur.accounts : me?.id ? [me] : [],
    sentAt: cur?.sentAt, note: cur?.note ?? "", on: cur?.on ?? true,
  };
  showDialog((close) => <ReminderDialog ctx={ctx} cell={ref} init={init} close={close} existing={!!cur} />);
}

function ReminderDialog({ ctx, cell, init, close, existing }: { ctx: Ctx; cell: string; init: Remind; close: () => void; existing: boolean }) {
  // 对话框独立挂载。打开后新上线的同名协作者也必须参与消歧。
  const [, refresh] = React.useReducer((x: number) => x + 1, 0);
  useEffect(() => ctx.ctl.subscribe(refresh), [ctx.ctl]);
  const [when, setWhen] = useState(toLocalInput(init.at));
  const [recipients, setRecipients] = useState(() => {
    const result: { name: string; account?: Visitor }[] = [];
    for (const name of new Set(init.users)) {
      const bound = init.accounts?.filter((v) => v.label === name);
      if (bound?.length) result.push(...bound.map((account) => ({ name, account })));
      else result.push({ name });
    }
    return result;
  });
  const [pick, setPick] = useState("");
  const [note, setNote] = useState(init.note);
  const [on, setOn] = useState(init.on);
  const name = pick.trim().replace(/^@/, "").trim();
  const people = mentionPeople(ctx.ctl);
  const prior = [...(init.accounts ?? []), ...people.flatMap((p) => p.account ? [p.account] : [])];
  const byName = new Map<string, Set<string>>();
  for (const v of [...prior, ...recipients.flatMap((r) => r.account ? [r.account] : [])]) {
    if (!byName.has(v.label)) byName.set(v.label, new Set());
    byName.get(v.label)!.add(v.kind + "/" + v.id);
  }
  const known = name ? accountsNamed(ctx.ctl, name, prior) : [];
  const selected = (v: Visitor) => recipients.some(({ account: a }) => a?.kind === v.kind && a.id === v.id);
  const candidates = known.filter((v) => !selected(v));
  const pending = !!name && (known.length ? !!candidates.length : !recipients.some((r) => r.name === name));
  const ambiguous = pending && known.length > 1;
  const withPick = (account = candidates[0]) => pending
    ? [...recipients.filter((r) => r.name !== name || r.account), { name, account }] : recipients;
  const picked = withPick();
  const full = picked.length > MAX_REMINDER_RECIPIENTS;
  const add = (v?: Visitor) => {
    if (!pending || full || (ambiguous && !v)) return;
    setRecipients(withPick(v));
    setPick("");
  };
  const save = () => {
    if (on && (ambiguous || full)) return;
    const actual = ctx.ctl.sheet(ctx.sheet.id);
    if (!actual || actual.cells[cell] !== ctx.sheet.cells[cell] ||
      JSON.stringify(actual.styles[cell]) !== JSON.stringify(ctx.sheet.styles[cell])) {
      return toast(ui("单元格已变化，请关闭后重新设置提醒"), "error");
    }
    const users = [...new Set(picked.map((r) => r.name))];
    const accounts = picked.flatMap((r) => r.account ? [r.account] : []);
    if (on && !users.length) return toast(ui("请选择提醒人"), "error");
    if (on && note.length > MAX_REMINDER_NOTE) return toast(ui("提醒备注不能超过 1,000 个字"), "error");
    const d = new Date(when);
    if (!Number.isFinite(+d) || d.getFullYear() < 1900 || d.getFullYear() > 9999 || toLocalInput(d) !== when)
      return toast(ui("请选择有效的本地提醒时间"), "error");
    const unchangedTime = existing && toLocalInput(init.at) === when && typeof actual.cells[cell] === "number";
    const serial = unchangedTime ? actual.cells[cell] : dateToSerial(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes())));
    const { col, row } = parseRef(cell);
    const rule = validationAt(actual, col, row)?.rule;
    if (rule?.strict && !checkValidation(rule, serial)) return toast(ui("日期不符合单元格的数据验证要求"), "error");
    const at = unchangedTime ? init.at : d.toISOString();
    const remind = on ? { id: init.id ?? uid("rem"), at, users, accounts, note, on, ...(init.sentAt && unchangedTime && { sentAt: init.sentAt }) } : null;
    const old = actual.styles[cell]?.nf;
    const nf = isDateFormat(old) && /h/i.test(old ?? "") ? old : "yyyy/mm/dd hh:mm";
    if (!cmd.dispatch(ctx, [{ type: "setCells", sheet: actual.id, cells: { [cell]: serial },
      styles: { [cell]: { remind, nf } } }], { requireUnchanged: true })) return;
    toast(on ? ui("已设置日期提醒") : existing ? ui("已关闭提醒") : ui("已插入日期时间"));
    close();
  };
  return (
    <Dialog title={existing ? ui("日期提醒") : ui("插入日期提醒")} onClose={close} onOk={save} okDisabled={on && (ambiguous || full || !picked.length || note.length > MAX_REMINDER_NOTE)} width={408}>
      <label className="field-label" htmlFor="remind-at">{ui("日期和时间")}</label>
      <input className="input" id="remind-at" type="datetime-local" value={when} min="1900-01-01T00:00" max="9999-12-31T23:59" onChange={(e) => setWhen(e.target.value)} />
      <label className="check-row remind-toggle">
        <input type="checkbox" checked={on} onChange={() => setOn(!on)} />
        <span>{ui("提醒")}</span>
      </label>
      {on ? <>
        <label className="field-label" htmlFor="remind-name">{ui("提醒人")}</label>
        <div className="remind-users">
          {recipients.map(({ name, account }, i) => {
            const text = account && (byName.get(name)?.size ?? 0) > 1
              ? name + " · " + accountLabel(account) : name;
            return <span key={account ? account.kind + "/" + account.id : "/" + name} className="chip"
              title={account ? name + " · " + accountLabel(account) : name}>
              <span>{text}</span>
              <button className="chip-x" onClick={() => setRecipients(recipients.filter((_, j) => j !== i))}
                aria-label={ui("移除提醒人 {0}", text)}>×</button>
            </span>;
          })}
        </div>
        <div className="row-gap">
          <input className="input" id="remind-name" data-local-enter list="remind-people" placeholder={ui("输入姓名，回车添加")} value={pick} onChange={(e) => setPick(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && name) {
                e.preventDefault();
                e.stopPropagation();
                add();
              }
            }} />
          <datalist id="remind-people">
            {[...new Set(people.map((p) => p.name))].map((name) => <option key={name} value={name} />)}
          </datalist>
          <button className="btn" disabled={!pending || ambiguous || full} onClick={() => add()}>{ui("添加")}</button>
        </div>
        {full && <div className="remind-warning" role="alert">{ui("最多可添加 500 位提醒人")}</div>}
        {ambiguous && !full && <div className="remind-matches">
          <span>{ui("有多位同名协作者，请选择账号")}</span>
          {candidates.map((v) => <button className="btn" key={v.kind + "/" + v.id} onClick={() => add(v)}>{v.label} · {accountLabel(v)}</button>)}
        </div>}
        <div className="field-label">{ui("备注")}</div>
        <MentionText ctl={ctx.ctl} multiline rows={2} value={note} onChange={setNote} placeholder={ui("提醒内容（可选）")} />
        {note.length > MAX_REMINDER_NOTE && <div className="remind-warning" role="alert">{ui("提醒备注不能超过 1,000 个字")}</div>}
        <p className="remind-help">{ui("到点时在已打开的表格中提醒。可在「更多 → 我的提醒」里回查。")}{picked.some((r) => !r.account && r.name !== ui("我")) && ui("未识别账号的姓名会按显示名称匹配。")}</p>
      </> : existing && <p className="remind-help">{ui("关闭后保留日期和时间，移除提醒人和备注。")}</p>}
    </Dialog>
  );
}

// 定位不修改共享筛选、隐藏行列或本机正在查看的筛选视图。
export function reminderTarget(ctx: Ctx, sheetId: string, ref: string) {
  const sheet = ctx.ctl.displaySheet(sheetId);
  if (!sheet || sheet.hidden || !sheet.styles[ref]?.remind) {
    toast(ui("提醒已变更或工作表已隐藏"), "info");
    return;
  }
  const position = parseRef(ref);
  const { col, row } = position;
  const values = ctx.ctl.valuesOf(sheetId);
  const visible = sheetId === ctx.sheet.id
    ? ctx.layout.cols.visible(col) && ctx.layout.rows.visible(row)
    : !nonVisibleCols(sheet).has(col) && !nonVisibleRows(sheet, values, undefined, ctx.ctl.rulesFor(values)).has(row);
  if (visible) return position;
  toast(ui("目标行列已隐藏或被筛选，请先显示该单元格"), "info");
}

/** 有人设置的提醒到点时：在打开着的表格里弹出通知 */
export function useReminderNotice(ctl: WorkbookController, onGo: (sheet: string, cell: string) => void) {
  const go = React.useRef(onGo);
  React.useLayoutEffect(() => { go.current = onGo; });
  useEffect(() => {
    const active: number[] = [];
    ctl.onReminder = (evt: { sheet: string; sheetName: string; cell: string; at: string; title: string; note: string; id?: string }) => {
      const note = typeof evt.note === "string" ? [...evt.note] : [];
      const label = note.slice(0, 80).join("") + (note.length > 80 ? "…" : "");
      const text = ui("日期提醒 · {0}!{1}{2}", evt.sheetName, evt.cell, (label ? "「" + label + "」" : ""));
      const id = toast(text, "info", { label: ui("查看"), run: () => {
        const match = resolveReminder(ctl.doc.sheets, getVisitor(), evt);
        if (match) go.current(match.sheet, match.ref);
        else toast(ui("提醒已变更或不可见，请在「我的提醒」中核对"), "info");
      } }, 15000);
      active.push(id);
      if (active.length > 4) active.shift();
      try {
        if ("Notification" in window && Notification.permission === "granted") new Notification(ui("{0} · 日期提醒", evt.title), { body: text });
      } catch {}
    };
    return () => {
      ctl.onReminder = undefined;
      for (const id of active) dismissToast(id);
    };
  }, [ctl]);
}
