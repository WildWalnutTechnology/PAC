import { ui } from "./i18n.js";
// 文档顶栏 ⋯ 菜单里的两个面板，和飞书一致：
// 「提及的人」：正文里 @ 到的人，分「未通知 / 已通知」，可逐个或「全部通知」；
// 「历史评论」：所有已解决的评论，可重新打开。

import React, { useEffect, useMemo, useState } from "react";
import type { Editor } from "@tiptap/react";
import { api, type CommentThread } from "./api.js";
import { Modal, Popover, relTime, toast } from "./ui.js";
import { WhoAvatar, WhoName } from "./agents.js";
import type { CommentApi } from "./DocEditor.js";
import { TEMPLATES, TEMPLATE_GROUPS, coverStyle, type Template } from "./data.js";
import { markdownToJson } from "../shared/markdown.js";
import { I } from "./icons.js";
import { DOC_COMMENT } from "./DocEditor.js";
import { revealElement } from "./plugins.js";

interface Mentioned {
  id: string;
  label: string;
  count: number;
}

/** 正文里的 @ 人（userMention 节点），按出现顺序去重 */
export function docMentions(editor: Editor | null): Mentioned[] {
  const out = new Map<string, Mentioned>();
  editor?.state.doc.descendants((node) => {
    if (node.type.name !== "userMention") return;
    const id = String(node.attrs.id ?? "");
    if (!id) return;
    const cur = out.get(id);
    if (cur) cur.count++;
    else out.set(id, { id, label: String(node.attrs.label ?? id), count: 1 });
  });
  return [...out.values()];
}

export function MentionsModal({ docId, editor, onClose }: { docId: string; editor: Editor | null; onClose: () => void }) {
  const people = useMemo(() => docMentions(editor), [editor]);
  const [notified, setNotified] = useState<Set<string> | null>(null);
  const [tab, setTab] = useState<"todo" | "done">("todo");
  useEffect(() => {
    api.getMentions(docId).then((ids) => setNotified(new Set(ids)), () => setNotified(new Set()));
  }, [docId]);
  const done = notified ?? new Set<string>();
  const todo = people.filter((p) => !done.has(p.id));
  const list = tab === "todo" ? todo : people.filter((p) => done.has(p.id));
  const notify = async (ids: string[]) => {
    if (!ids.length) return;
    try {
      const r = await api.notifyMentions(docId, ids);
      setNotified(new Set(r.notified));
      toast(ids.length > 1 ? ui("已通知 {0} 人", ids.length) : ui("已通知"));
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("通知失败"), "error");
    }
  };
  const jump = (id: string) => {
    if (!editor) return;
    const el = revealElement(editor.view, `[data-user-mention="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  return (
    <Modal title={ui("提及的人")} onClose={onClose} width={480} className="mentions-modal">
      <div className="mentions-tabs">
        <button className={tab === "todo" ? "on" : ""} onClick={() => setTab("todo")}>{ui("未通知")}</button>
        <button className={tab === "done" ? "on" : ""} onClick={() => setTab("done")}>{ui("已通知")}</button>
        <span className="spacer" />
        {tab === "todo" && (
          <button className="btn text" disabled={!notified || !todo.length} onClick={() => notify(todo.map((p) => p.id))}>
            {ui("全部通知")}
          </button>
        )}
      </div>
      <div className="mentions-list">
        {notified && list.length === 0 && <div className="mentions-empty muted">{tab === "todo" ? ui("暂无未通知的人") : ui("暂无已通知的人")}</div>}
        {list.map((p) => (
          <div key={p.id} className="mentions-row" data-user={p.id}>
            <WhoAvatar who={{ kind: "user", id: p.id, label: p.label }} size={28} />
            <button className="mentions-name" title={ui("在正文中定位")} onClick={() => jump(p.id)}>
              <WhoName who={{ kind: "user", id: p.id, label: p.label }} />
              {p.count > 1 && <span className="muted">{ui("· 提及 {0} 次", p.count)}</span>}
            </button>
            {tab === "todo" ? (
              <button className="btn" onClick={() => notify([p.id])}>{ui("通知")}</button>
            ) : (
              <span className="muted">{ui("已通知")}</span>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

export function HistoryComments({
  anchor,
  threads,
  commentApi,
  onOpen,
  onClose,
}: {
  anchor: HTMLElement;
  threads: CommentThread[];
  commentApi: React.MutableRefObject<CommentApi | null>;
  onOpen: (threadId: string) => void;
  onClose: () => void;
}) {
  const resolved = threads.filter((t) => t.resolved);
  return (
    <Popover anchor={anchor} onClose={onClose} placement="bottom-end" className="history-comments">
      <div className="hc-head" title={ui("在这可查看所有已解决的评论")}>{ui("历史评论")}</div>
      <div className="hc-list">
        {resolved.length === 0 && <div className="hc-empty muted">{ui("在这可查看所有已解决的评论")}</div>}
        {resolved.map((t) => {
          const first = t.messages[0];
          return (
            <div key={t.id} className="hc-item" data-thread={t.id}>
              {t.blockId !== DOC_COMMENT && t.quote && <div className="comment-quote">{t.quote}</div>}
              {first && (
                <div className="hc-msg">
                  <WhoAvatar who={first.author} size={20} />
                  <WhoName who={first.author} />
                  <span className="muted">{relTime(first.createdAt)}</span>
                </div>
              )}
              {first && <div className="hc-text">{first.text}</div>}
              {t.messages.length > 1 && <div className="muted hc-more">{ui("{0} 条回复", t.messages.length - 1)}</div>}
              <button className="btn text" onClick={() => { onOpen(t.id); onClose(); }}>{ui("查看讨论")}</button>
              {(t.private || commentApi.current?.canComment) && <button
                className="btn text"
                onClick={async () => {
                  try {
                    await commentApi.current?.resolve(t.id, false);
                    onOpen(t.id);
                    onClose();
                    toast(ui("评论已重新打开"));
                  } catch (e) {
                    toast(e instanceof Error ? e.message : ui("操作失败"), "error");
                  }
                }}
              >{ui("重新打开")}</button>}
            </div>
          );
        })}
      </div>
    </Popover>
  );
}

// 飞书空白文档底部的模板条：「输入关键词搜索模板」· 4 张热门模板 · 更多模板 · 隐藏。
// 点模板把内容填进这篇空文档（标题空着时用模板名）；文档有了内容就不再显示。
export function EmptyDocTemplates({
  editor,
  onApply,
  onMore,
}: {
  editor: Editor | null;
  onApply: (t: Template) => void;
  onMore: () => void;
}) {
  const [empty, setEmpty] = useState(() => !!editor?.isEmpty);
  const [hidden, setHidden] = useState(false);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (!editor) return;
    const on = () => setEmpty(editor.isEmpty);
    on();
    editor.on("update", on);
    return () => {
      editor.off("update", on);
    };
  }, [editor]);
  const hot = (TEMPLATE_GROUPS.find(([g]) => g === "热门模板")?.[1] ?? []).map((id) => TEMPLATES.find((t) => t.id === id)).filter((t): t is Template => !!t);
  const query = q.trim().toLowerCase();
  const list = (query ? TEMPLATES.filter((t) => t.id !== "blank" && (t.name + t.desc).toLowerCase().includes(query)) : hot).slice(0, 4);
  if (!editor || !empty || hidden || !editor.isEditable) return null;
  const apply = (t: Template) => {
    const json = markdownToJson(t.markdown());
    editor.chain().setContent(json).focus("start").run();
    onApply(t);
  };
  return (
    <div className="empty-tpl" data-testid="empty-doc-templates">
      <div className="empty-tpl-head">
        <label className="empty-tpl-search">
          <I.search size={14} />
          <input placeholder={ui("输入关键词搜索模板")} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <span className="spacer" />
        <button className="link-btn" onClick={() => setHidden(true)}>{ui("隐藏")}</button>
      </div>
      <div className="empty-tpl-cards">
        {list.map((t) => (
          <button key={t.id} className="empty-tpl-card" title={t.desc} onClick={() => apply(t)}>
            <span className="empty-tpl-name">{t.name}</span>
            <span className="empty-tpl-cover" style={coverStyle(t.cover, 50, "thumbnail") ?? undefined} />
            <span className="empty-tpl-lines" aria-hidden="true">
              {t.markdown().split("\n").filter((l) => l.startsWith("## ")).slice(0, 3).map((l) => <span key={l}>{l.slice(3)}</span>)}
            </span>
          </button>
        ))}
        {!list.length && <span className="muted empty-tpl-none">{ui("没有匹配的模板")}</span>}
        <button className="empty-tpl-card empty-tpl-more" onClick={onMore}>
          <I.templates />
          <span>{ui("更多模板")}</span>
        </button>
      </div>
    </div>
  );
}
