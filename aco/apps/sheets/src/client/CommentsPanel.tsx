import { ui } from "./i18n";
import { copyWorkbookLink } from "./workbookLinks";
import { useEffect, useMemo, useRef, useState } from "react";
import { mayDeleteThread, ownsComment } from "../shared/comments.js";
import { isCreator } from "../shared/permissions.js";
import { parseRef, refName } from "../shared/formula.js";
import { uid } from "../shared/model.js";
import { addComment, dispatch, type Ctx } from "./commands";
import { CommentBody, getVisitor } from "./Mention";
import { CommentInput, emptyDraft, type CommentDraft } from "./CommentInput";
import { CommentImages, CommentReactions } from "./CommentMedia";
import { Avatar, confirmDialog, relativeTime, toast } from "./ui";
import { I } from "./icons";
import type { CommentItem, FileRef, MentionTarget, Thread } from "./types";
import type { PanelKind } from "./Panels";

type Props = {
  ctx: Ctx; cell?: string; compose?: boolean; composeSheet?: string; itemId?: string;
  setPanel: (p: PanelKind | null) => void;
  onSelectCell: (sheetId: string, c: number, r: number) => void;
};
type Conversation = { sheetId: string; sheetName: string; ref: string; thread: Thread };
type Filter = "open" | "resolved" | "all";
type Edit = { key: string; item: CommentItem; draft: CommentDraft };

const PAGE_SIZE = 40;
export function CommentsPanel({ ctx, cell, compose, composeSheet, itemId, onSelectCell, setPanel }: Props) {
  const { ctl, sheet } = ctx;
  const me = getVisitor();
  const [filter, setFilter] = useState<Filter>(() => cell && sheet.comments[cell]?.resolved ? "resolved" : "open");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [drafts, setDrafts] = useState<Record<string, CommentDraft>>({});
  const [replies, setReplies] = useState<Record<string, CommentDraft>>({});
  const [editing, setEditing] = useState<Edit | null>(null);
  const focus = useRef<HTMLDivElement>(null);
  const focusedItem = useRef<HTMLDivElement>(null);
  const composeRef = compose && !ctl.readOnly ? cell ?? refName(ctx.sel.active.c, ctx.sel.active.r) : null;
  const targetId = composeSheet ?? sheet.id;
  const target = ctl.sheet(targetId);
  const draftKey = targetId + "!" + composeRef;
  const setDraft = (draft: CommentDraft) => setDrafts((prev) => ({ ...prev, [draftKey]: draft }));
  const all = useMemo(() => {
    const entries: Conversation[] = [];
    for (const s of ctl.doc.sheets) {
      for (const [ref, thread] of Object.entries(s.comments)) entries.push({ sheetId: s.id, sheetName: s.name, ref, thread });
    }
    return entries.sort((a, b) => String(b.thread.items.at(-1)?.at).localeCompare(String(a.thread.items.at(-1)?.at)));
  }, [ctl.doc.sheets]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(({ sheetName, ref, thread }) => {
      if (filter !== "all" && !!thread.resolved !== (filter === "resolved")) return false;
      return !q || (sheetName + "!" + ref).toLowerCase().includes(q) ||
        thread.items.some((it) => it.author.toLowerCase().includes(q) || it.text.toLowerCase().includes(q));
    });
  }, [all, filter, query]);
  const selected = shown.findIndex((t) => t.sheetId === sheet.id && t.ref === cell);
  // 外部链接或单元格角标可以直接打开较早的讨论，不必渲染前面所有的长评论。
  const visible = shown.slice(0, limit);
  if (selected >= limit) visible.unshift(shown[selected]);
  useEffect(() => {
    if (itemId && cell) {
      setQuery("");
      setFilter(sheet.comments[cell]?.resolved ? "resolved" : "open");
    }
  }, [itemId, cell, sheet.id]);
  useEffect(() => {
    if (!compose) (focusedItem.current ?? focus.current)?.scrollIntoView({ block: "nearest" });
  }, [cell, sheet.id, compose, filter, itemId, selected]);
  const view = (v: Filter) => { setFilter(v); setLimit(PAGE_SIZE); };
  const submit = (text: string, images: FileRef[], targets?: MentionTarget[]) => {
    if (!composeRef || !target) return;
    const { col, row } = parseRef(composeRef);
    if (addComment(ctx, text, { c: col, r: row }, images, targetId, targets)) {
      setDraft(emptyDraft);
      if (sheet.id !== targetId) onSelectCell(targetId, col, row);
      setQuery("");
      view("open");
      setPanel({ kind: "comments", cell: composeRef });
    }
  };
  return (
    <div className="panel-section comments-panel">
      {composeRef && (
        <div className="comment-compose">
          <div className="muted">{target?.name ?? ui("已删除的工作表")} · {composeRef}</div>
          <CommentInput key={draftKey} ctl={ctl} action="发送" placeholder={ui("输入评论，@ 提及他人，Enter 发送，Shift+Enter 换行")}
            draft={drafts[draftKey] ?? emptyDraft} change={setDraft} send={submit}
            error={target ? undefined : ui("这张工作表已被删除，请先复制草稿。")}
            onCancel={() => { setDraft(emptyDraft); setPanel({ kind: "comments" }); }} />
        </div>
      )}
      <div className="comment-tools">
        <div className="seg small">
          {(["open", "resolved", "all"] as const).map((k, i) =>
            <button key={k} aria-pressed={filter === k} className={filter === k ? "on" : ""} onClick={() => view(k)}>
              {[ui("未解决"), ui("已解决"), ui("全部")][i]}
            </button>)}
        </div>
        {!ctl.readOnly && !composeRef && <button className="icon-btn" title={ui("添加评论")} aria-label={ui("添加评论")}
          onClick={() => setPanel({ kind: "comments", cell: refName(ctx.sel.active.c, ctx.sel.active.r), compose: true, composeSheet: sheet.id })}>
          <I.plus />
        </button>}
      </div>
      {!!all.length && <div className="comment-search search-box">
        <I.search size={14} />
        <input placeholder={ui("搜索评论、作者或单元格")} aria-label={ui("搜索评论")} value={query}
          onChange={(e) => { setQuery(e.target.value); setLimit(PAGE_SIZE); }} />
        {query && <button className="icon-btn mini" aria-label={ui("清空评论搜索")} onClick={() => setQuery("")}><I.close size={12} /></button>}
      </div>}
      {shown.length === 0 && !composeRef && <div className="empty-hint">{query ? ui("没有找到匹配的评论") :
        all.length ? filter === "resolved" ? ui("暂无已解决的评论") : ui("暂无未解决的评论") :
        ctl.readOnly ? ui("此版本没有评论") : ui("选中单元格后点「添加评论」，或按 ⌘⌥M。")}</div>}
      {visible.map((conversation) => {
        const { sheetId, sheetName, ref, thread } = conversation;
        const key = sheetId + "!" + thread.id;
        const { col, row } = parseRef(ref);
        const active = cell === ref && sheet.id === sheetId;
        const run = (action: string, details: object = {}, undoable = true) => dispatch(ctx, [{
          type: "comment", sheet: sheetId, cell: ref, threadId: thread.id, at: new Date().toISOString(), action, ...details,
        }], { undoable, requireUnchanged: action !== "reply" });
        const updateReply = (v: CommentDraft) => setReplies((prior) => ({ ...prior, [key]: v }));
        const reply = (text: string, images: FileRef[], targets?: MentionTarget[]) => {
          if (run("reply", { itemId: uid("m"), text, images, targets })) updateReply(emptyDraft);
        };
        const select = (locate = false) => {
          if (ctl.sheet(sheetId)?.hidden) { toast(ui("该工作表已隐藏，请先取消隐藏"), "info"); return; }
          onSelectCell(sheetId, col, row);
          if (locate && !composeRef && window.matchMedia("(max-width: 640px)").matches) setPanel(null);
          else if (!composeRef) setPanel({ kind: "comments", cell: ref });
        };
        const canRemove = !ctl.readOnly && mayDeleteThread(ctl.doc, me, thread);
        const remove = async (item?: CommentItem) => {
          const undoable = (item ? [item] : thread.items).every((m) => ownsComment(ctl.doc, me, m) && !m.reactions?.length);
          if (!await confirmDialog({
            title: item ? ui("删除这条留言") : ui("删除整条讨论"),
            message: (item ? ui("仅删除这条留言，保留其他回复。") : ui("将删除这条评论和所有回复。")) + (undoable ? "" : " " + ui("包含他人留言或表情回应，删除后无法撤销。")),
            okText: ui("删除"), danger: true,
          })) return;
          const latest = ctl.sheet(sheetId)?.comments[ref];
          if (latest?.id !== thread.id || (item
            ? JSON.stringify(latest.items.find((v) => v.id === item.id)) !== JSON.stringify(item)
            : JSON.stringify(latest) !== JSON.stringify(thread))) {
            toast(ui("讨论已更新，请检查新回复后再删除"), "error");
            return;
          }
          if (item) run("deleteItem", { itemId: item.id, expectedText: item.text, expectedEditedAt: item.editedAt ?? null }, undoable);
          else run("delete", {}, undoable);
        };
        return (
          <div key={key} ref={active ? focus : null}
            className={"thread" + (active ? " focus" : "") + (thread.resolved ? " resolved" : "")}
            onClick={(e) => { if (!(e.target as Element).closest("button, input, textarea, a")) select(); }}>
            <div className="thread-head">
              <button className="thread-ref" onClick={() => select(true)} title={sheetName + " · " + ref}>{sheetName} · {ref}</button>
              <span className="tb-flex" />
              <button className="icon-btn mini" aria-label={ui("复制评论链接")} data-tip={ui("复制评论链接")} onClick={() => void copyWorkbookLink(ctl.id, { sheet: conversation.sheetId, range: conversation.ref, comment: conversation.thread.id, version: ctl.versionId }, ui("评论"))}>
                <I.link size={14} />
              </button>
              {ctl.readOnly ? null : thread.resolved ? (
                <button className="link-btn" onClick={() => { if (run("resolve", { resolved: false })) view("open"); }}>{ui("重新打开")}</button>
              ) : (
                <button className="icon-btn mini" aria-label={ui("解决")} data-tip={ui("解决")} onClick={() => run("resolve")}><I.check size={14} /></button>
              )}
              {canRemove && thread.items.length > 1 && <button className="icon-btn mini" aria-label={ui("删除整条讨论")} data-tip={ui("删除整条讨论")}
                onClick={() => void remove()}><I.trash size={14} /></button>}
            </div>
            {thread.items.map((it) => {
              const edit = editing?.key === key && editing.item.id === it.id ? editing : null;
              const own = ownsComment(ctl.doc, me, it);
              const stale = edit && (edit.item.text !== it.text || edit.item.editedAt !== it.editedAt ||
                JSON.stringify(edit.item.images) !== JSON.stringify(it.images));
              const save = (text: string, images: FileRef[], targets?: MentionTarget[]) => {
                if (!edit || stale) return;
                if ((text === it.text && JSON.stringify(targets) === JSON.stringify(it.targets) && JSON.stringify(images) === JSON.stringify(it.images ?? [])) || run("edit", {
                  itemId: it.id, text, images, targets, expectedText: edit.item.text, expectedEditedAt: edit.item.editedAt ?? null,
                })) setEditing(null);
              };
              const reactions = { ctx, sheet: sheetId, cell: ref, threadId: thread.id, item: it };
              return (
                <div key={it.id} className="comment-item" ref={active && itemId === it.id ? focusedItem : null}
                  data-targeted={active && itemId === it.id || undefined}>
                  <Avatar name={it.author} size={24} />
                  <div className="comment-content">
                    <div className="comment-meta">
                      <b title={it.author}>{it.author}</b>
                      <span className="muted" title={it.editedAt || it.at}>{relativeTime(it.at)}{it.editedAt && " " + ui("· 已编辑")}</span>
                      {!ctl.readOnly && !edit && <span className="comment-actions">
                        <CommentReactions {...reactions} picker />
                        {own && <button className="icon-btn mini" aria-label={ui("编辑留言")} data-tip={ui("编辑")}
                          onClick={() => setEditing({ key, item: it, draft: { text: it.text, images: it.images ?? [], targets: it.targets } })}><I.edit size={13} /></button>}
                        {(own || isCreator(ctl.doc, me)) && <button className="icon-btn mini" aria-label={ui("删除留言")} data-tip={ui("删除")}
                          onClick={() => void remove(it)}><I.trash size={13} /></button>}
                      </span>}
                    </div>
                    {edit ? <CommentInput ctl={ctl} action="保存" placeholder={ui("编辑留言")} draft={edit.draft}
                      change={(draft) => setEditing({ ...edit, draft })} send={save}
                      error={stale ? ui("原留言已更新。取消编辑后可查看最新内容。") : undefined} onCancel={() => setEditing(null)} /> : <>
                      {it.text && <div className="comment-text"><CommentBody text={it.text} targets={it.targets} /></div>}
                      {!!it.images?.length && <CommentImages ctl={ctl} images={it.images} />}
                      <CommentReactions {...reactions} />
                    </>}
                  </div>
                </div>
              );
            })}
            {!ctl.readOnly && !thread.resolved && (
              <div className="comment-respond">
                <CommentInput ctl={ctl} action="回复" placeholder={ui("回复，@ 提及他人")} draft={replies[key] ?? emptyDraft}
                  change={updateReply} send={reply} />
              </div>
            )}
          </div>
        );
      })}
      {visible.length < shown.length && <button className="link-btn comment-next" onClick={() => setLimit(limit + PAGE_SIZE)}>{ui("加载更多评论（剩余 {0}）", shown.length - visible.length)}</button>}
    </div>
  );
}
