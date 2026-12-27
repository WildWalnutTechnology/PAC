import { ui, uiLocale } from "./i18n.js";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { isoToday } from "../shared/tasks.js";
import { api, subscribeDocs, type MyTask } from "./api.js";
import { I } from "./icons.js";
import { Modal, toast } from "./ui.js";

const filters = [
  ["open", ui("未完成")], ["today", ui("今天到期")], ["overdue", ui("已逾期")],
  ["done", ui("已完成")], ["all", ui("全部")],
] as const;
const reminderTime = new Intl.DateTimeFormat(uiLocale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
// Deadlines are calendar dates, independent of the viewer's time zone.
const dueDate = new Intl.DateTimeFormat(uiLocale, { timeZone: "UTC" });
function dueLabel(date: string) {
  const time = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(time) ? dueDate.format(time) : date;
}

type Props = { onOpen: (id: string, blockId?: string | null) => void; readOnlyDoc?: string };

export function MyTasksButton(props: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return <>
    <button className="doc-tasks-btn my-tasks-btn" ref={ref} title={ui("查看跨文档任务")} aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setOpen(true)}><I.task size={15} />{ui("我的任务")}</button>
    {open && <MyTasks {...props} onClose={() => {
      setOpen(false);
      ref.current?.focus({ preventScroll: true });
    }} />}
  </>;
}

export function MyTasks({ onOpen, onClose, readOnlyDoc }: Props & { onClose: () => void }) {
  const [tasks, setTasks] = useState<MyTask[] | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<typeof filters[number][0]>("open");
  const [saving, setSaving] = useState<string | null>(null);
  const [reminding, setReminding] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const closeReminder = () => {
    setReminding(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const seq = ++request.current;
    setLoading(true);
    try {
      const data = await api.myTasks();
      if (seq !== request.current) return;
      setTasks(data);
      setError("");
    } catch {
      if (seq === request.current) {
        setTasks(null);
        setError(ui("无法获取任务，请检查连接后重试"));
      }
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(load, 160);
    };
    const off = subscribeDocs("tree", refresh);
    const edited = subscribeDocs("tasks", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      request.current++;
      off(); edited();
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);
  const save = async (task: MyTask, at?: number | null) => {
    if (saving || !task.taskId) return;
    setSaving(task.docId);
    try {
      if (at === undefined) {
        await api.setMyTask(task, !task.done);
        toast(task.done ? ui("已重新打开任务") : ui("已完成任务"));
      } else {
        await api.remindMe(task, at);
        toast(at ? ui("已设置个人提醒") : ui("已取消提醒"));
      }
    } catch (e) {
      const status = e instanceof Error && "status" in e ? e.status : null;
      toast(status === 409 ? at === undefined ? ui("文档有新修改，请核对更新后的任务") : ui("任务或提醒已变化，请重新核对") :
        status === 400 && at !== undefined ? ui("请选择未来的提醒时间") :
        status === 403 ? ui("任务负责人或文档权限已变化") : ui("未能确认保存结果，请核对任务状态"), "info");
    } finally {
      if (at !== undefined) closeReminder();
      await load();
      setSaving(null);
    }
  };
  const today = isoToday();
  const term = query.toLocaleLowerCase(uiLocale).trim();
  const matches = (tasks ?? []).filter((task) => {
    if (filter === "done" && !task.done) return false;
    if (filter !== "all" && filter !== "done" && task.done) return false;
    if (filter === "today" && task.due !== today) return false;
    if (filter === "overdue" && (!task.due || task.due >= today)) return false;
    return !term || [task.title, task.section, task.docTitle, task.due, task.due && dueLabel(task.due)]
      .some((s) => s?.toLocaleLowerCase(uiLocale).includes(term));
  });
  return <Modal title={ui("我的任务")} className="my-tasks" width={580} onClose={onClose}>
    <div className="tasks-controls" onKeyDown={(e) => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) {
        e.stopPropagation();
        if (query) setQuery("");
        else onClose();
      }
    }}>
      <div className="my-tasks-search">
        <label className="tasks-search">
          <I.search size={15} />
          <input type="search" value={query} placeholder={ui("搜索任务、来源文档或章节")} aria-label={ui("搜索我的任务")}
            autoFocus={!matchMedia("(pointer: coarse)").matches} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button className="icon-btn" title={ui("刷新任务")} disabled={loading || !!saving} onClick={load}><I.sync /></button>
      </div>
      <div className="tasks-filters" role="group" aria-label={ui("筛选我的任务")}>
        {filters.map(([id, name]) => <button key={id} aria-pressed={id === filter} onClick={() => setFilter(id)}>{name}</button>)}
      </div>
    </div>
    <div className="my-task-list" aria-busy={loading} onKeyDown={(e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (reminding) closeReminder();
        else onClose();
      }
    }}>
      {tasks && matches.length > 0 && <div className="muted" role="status">
        {ui("{0} 篇文档 · {1} 项任务", new Set(matches.map((task) => task.docId)).size, matches.length)}
      </div>}
      {matches.map((task, i) => {
        const title = task.title || ui("未命名任务");
        const readOnly = !task.editable || task.docId === readOnlyDoc;
        const late = !task.done && task.due && task.due < today;
        const key = task.docId + "/" + (task.taskId || i);
        const canRemind = !!task.taskId && !task.done && !task.pending;
        const open = canRemind && reminding === key;
        return <Fragment key={key}>
        <div className="task-row">
          <label className="task-check">
            <input type="checkbox" checked={task.done} disabled={!!saving || readOnly || task.pending || !task.taskId}
              aria-label={`${task.done ? ui("重新打开") : ui("完成")} · ${title}`} onChange={() => save(task)} />
          </label>
          <button className="task-locate" title={ui("打开来源文档 · {0}", task.docTitle)} onClick={() => {
            onClose();
            onOpen(task.docId, task.taskId || task.blockId);
          }}>
            <span className={task.done ? "task-done" : undefined}>{title}</span>
            <small>
              <span>{task.docTitle || ui("未命名文档")}{task.section ? " › " + task.section : ""}</span>
              {task.due && <time dateTime={task.due} className={late ? "late" : undefined}>
                {late ? ui("已逾期 ·") + " " : ""}{!task.done && task.due === today ? ui("今天到期") : dueLabel(task.due)}
              </time>}
              {task.pending && <span>{ui("待确认修订")}</span>}
              {readOnly && <span>{ui("只读")}</span>}
              {task.remindAt && <time className="task-alert-time" dateTime={new Date(task.remindAt).toISOString()}>{ui("{0} 提醒", reminderTime.format(task.remindAt))}</time>}
            </small>
          </button>
          {canRemind && <button type="button" className="task-settings icon-btn task-remind" disabled={!!saving}
            aria-label={(task.remindAt ? ui("更改提醒") : ui("设置提醒")) + " · " + title} title={task.remindAt ? ui("更改提醒") : ui("设置提醒")}
            aria-expanded={open} data-scheduled={!!task.remindAt}
            onClick={(e) => { trigger.current = e.currentTarget; setReminding(open ? null : key); }}>
            <I.bell size={16} />
          </button>}
        </div>
        {open && <ReminderForm task={task} busy={!!saving} onSave={save} onClose={closeReminder} />}
        </Fragment>;
      })}
      {!matches.length && <div className="panel-empty">
        <I.task size={26} />
        <p>{loading ? ui("正在加载任务…") : error || (tasks?.length ? ui("没有匹配的任务") : ui("暂无分配给你的文档任务"))}</p>
        {!loading && (error ? <button className="link-btn" onClick={load}>{ui("重试")}</button> :
          tasks?.length ? <button className="link-btn" onClick={() => { setQuery(""); setFilter("all"); }}>{ui("查看全部任务")}</button>
            : <span>{ui("文档任务的负责人设为你后，会显示在这里")}</span>)}
      </div>}
    </div>
  </Modal>;
}

function localTime(date: Date) {
  const two = (n: number) => String(n).padStart(2, "0");
  return isoToday(date) + "T" + two(date.getHours()) + ":" + two(date.getMinutes());
}

const inTenMinutes = () => new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 600_000);

function ReminderForm({ task, busy, onSave, onClose }: {
  task: MyTask;
  busy: boolean;
  onSave: (task: MyTask, at: number | null) => void;
  onClose: () => void;
}) {
  // 固定打开时的两个版本，不能让实时刷新把别处刚改的时间覆盖掉。
  const [initial] = useState(task);
  const [value, setValue] = useState(() => localTime(initial.remindAt ? new Date(initial.remindAt) : inTenMinutes()));
  const at = new Date(value);
  const valid = !!value && at.getTime() > Date.now() && localTime(at) === value;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const due = task.due ? new Date(task.due + "T09:00") : null;
  const form = useRef<HTMLFormElement | null>(null);
  useEffect(() => {
    form.current?.scrollIntoView({ block: "nearest" });
    if (!matchMedia("(pointer: coarse)").matches) form.current?.querySelector("input")?.focus({ preventScroll: true });
  }, []);
  return <form className="task-alert-form" ref={form} aria-label={ui("设置个人提醒")}
    onSubmit={(e) => { e.preventDefault(); if (valid && !busy) onSave(initial, at.getTime()); }}>
    <label>{ui("提醒时间（本地时间）")}
      <input type="datetime-local" value={value} disabled={busy} required onChange={(e) => setValue(e.target.value)} />
    </label>
    <div className="task-meta-quick">
      <button type="button" disabled={busy} onClick={() => setValue(localTime(inTenMinutes()))}>{ui("10 分钟后")}</button>
      <button type="button" disabled={busy} onClick={() => setValue(localTime(tomorrow))}>{ui("明天 09:00")}</button>
      {due && due.getTime() > Date.now() && due.getTime() !== tomorrow.getTime() &&
        <button type="button" disabled={busy} onClick={() => setValue(localTime(due))}>{ui("到期日 09:00")}</button>}
    </div>
    {!valid ? <span role="alert">{ui("请选择未来的有效时间")}</span> : <span>{ui("仅提醒你一次，时间不随截止日期调整。")}</span>}
    <div className="task-meta-foot">
      {initial.remindAt && <button className="link-btn" type="button" disabled={busy} onClick={() => onSave(initial, null)}>{ui("取消提醒")}</button>}
      <button className="btn small" type="button" disabled={busy} onClick={onClose}>{ui("返回")}</button>
      <button className="btn primary small" type="submit" disabled={busy || !valid}>{ui("保存提醒")}</button>
    </div>
  </form>;
}
