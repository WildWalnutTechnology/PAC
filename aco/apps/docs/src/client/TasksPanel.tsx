import { memberName, ui } from "./i18n.js";
import { Fragment, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import type { TaskEntry } from "../shared/tasks.js";
import { I } from "./icons.js";
import { dispatchSeparately, isoToday, openTaskPop, revealPosition, showAnchor } from "./plugins.js";
import { toast, usePanelFocus } from "./ui.js";
import { MyTasksButton } from "./MyTasks.js";

const filters = [ui("全部"), ui("未完成"), ui("我负责的"), ui("已逾期"), ui("已完成")] as const;

export function TasksPanel({ editor, tasks, visitorId, editable, onClose, onOpen, docId }: {
  docId: string;
  onOpen: (id: string, blockId?: string | null) => void;
  editor: Editor;
  tasks: TaskEntry[];
  visitorId: string;
  editable: boolean;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<typeof filters[number]>(ui("全部"));
  const [query, setQuery] = useState("");
  const panel = usePanelFocus();
  const closeSettings = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => closeSettings.current?.(), []);
  const today = isoToday();
  const completed = tasks.filter(({ task }) => task.done).length;
  const term = query.toLocaleLowerCase().trim();
  const matches = tasks.filter(({ task }) => {
    if (filter === ui("未完成") && task.done) return false;
    if (filter === ui("已完成") && !task.done) return false;
    if (filter === ui("我负责的") && task.owner?.id !== visitorId) return false;
    if (filter === ui("已逾期") && (task.done || !task.due || task.due >= today)) return false;
    return !term || [task.title, task.section, task.owner && memberName(task.owner), task.due].some((s) => s?.toLocaleLowerCase().includes(term));
  });
  const current = ({ pos, node }: TaskEntry) => {
    if (!editor.isDestroyed && pos < editor.state.doc.content.size && editor.state.doc.nodeAt(pos) === node) return true;
    toast(ui("任务已变化，请在列表中重新选择"), "info");
    return false;
  };
  const jump = (entry: TaskEntry) => {
    if (!current(entry)) return;
    const overlay = panel.current && getComputedStyle(panel.current).position === "absolute";
    if (overlay) onClose();
    revealPosition(editor.view, entry.pos);
    const el = editor.view.nodeDOM(entry.pos);
    if (el instanceof Element) showAnchor(el);
  };
  return (
    <aside className="comments-panel tasks-panel" aria-label={ui("文档任务")} tabIndex={-1} ref={panel}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
        e.preventDefault();
        e.stopPropagation();
        if (query) setQuery("");
        else onClose();
      }}>
      <div className="panel-head">
        <strong>{ui("文档任务")}</strong>
        <span role="status">{ui("已完成 {0}/{1}", completed, tasks.length)}</span>
        <MyTasksButton readOnlyDoc={editable ? undefined : docId} onOpen={(id, blockId) => {
          onClose();
          onOpen(id, blockId);
        }} />
        <button className="icon-btn" title={ui("关闭任务列表")} onClick={onClose}><I.close /></button>
      </div>
      {!!tasks.length && <div className="tasks-controls">
        <label className="tasks-search">
          <I.search size={15} />
          <input type="search" value={query} placeholder={ui("搜索任务、负责人或章节")} aria-label={ui("搜索任务")}
            onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="tasks-filters" role="group" aria-label={ui("筛选任务")}>
          {filters.map((name) => (
            <button key={name} aria-pressed={name === filter} onClick={() => setFilter(name)}>{name}</button>
          ))}
        </div>
      </div>}
      <div className="panel-body">
        {!matches.length && <div className="panel-empty">
          <I.task size={24} />
          <p>{tasks.length ? ui("没有匹配的任务") : ui("文档中还没有任务")}</p>
          {tasks.length ? <button className="btn small" onClick={() => { setQuery(""); setFilter(ui("全部")); }}>{ui("查看全部任务")}</button>
            : editable && <span>{ui("在正文输入 /任务 即可创建")}</span>}
        </div>}
        {matches.map((entry, i) => {
          const { task } = entry;
          const { section, owner, due, done, pending } = task;
          const title = task.title || ui("未命名任务");
          const late = due && due < today && !done;
          return <Fragment key={task.taskId || entry.pos}>
            {section && section !== matches[i - 1]?.task.section && <h3 title={section}>{section}</h3>}
            <div className="task-row">
              <label className="task-check">
                <input type="checkbox" checked={done} disabled={!editable || pending}
                  aria-label={`${done ? ui("重新打开") : ui("完成")} · ${title}`}
                  onChange={() => {
                    if (editable && editor.isEditable && !pending && current(entry)) {
                      dispatchSeparately(editor.view, editor.state.tr.setNodeAttribute(entry.pos, "checked", !done));
                    }
                  }} />
              </label>
              <button className="task-locate" title={ui("定位到正文 · {0}", title)} onClick={() => jump(entry)}>
                <span className={done ? "task-done" : undefined}>{title}</span>
                {(owner || due || pending) && <small>
                  {owner && <span>@{memberName(owner)}</span>}
                  {due && <time dateTime={due} className={late ? "late" : undefined}>
                    {late ? ui("已逾期 ·") + " " : ""}{due === today && !done ? ui("今天到期") : due}
                  </time>}
                  {pending && <span>{ui("待确认修订")}</span>}
                </small>}
              </button>
              {editable && !pending && <button className="icon-btn task-settings" title={ui("设置负责人和截止日期")}
                aria-label={ui("任务设置 · {0}", title)} onClick={(e) => {
                  if (!current(entry)) return;
                  const people = editor.extensionManager.extensions.find((ext) => ext.name === "taskMeta")?.options.getPeople;
                  closeSettings.current = openTaskPop(editor.view, e.currentTarget, entry.pos + 2, people ?? (() => []));
                }}><I.more /></button>}
            </div>
          </Fragment>;
        })}
      </div>
    </aside>
  );
}
