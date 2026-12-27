import { commentsTitle, memberName, ui, listSeparator } from "./i18n.js";
// 文档两侧：左侧目录（随滚动高亮）、右侧评论卡片（对齐锚点）、全文评论、历史版本覆盖层。

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { api, type CommentNotices, type CommentThread, type HistoryEntry, type DiffEntry, type Visitor, type DocMeta } from "./api.js";
import type { CommentApi } from "./DocEditor.js";
import { getDraft, useCommentDraft, type Person } from "./commentDrafts.js";
import { CommentPicture } from "./CommentImages.js";
import { IMAGE_TYPES, MAX_COMMENT_IMAGES } from "../shared/commentImages.js";
import { DOC_COMMENT } from "./DocEditor.js";
import { sharedExtensions } from "../shared/schema.js";
import { withViews } from "./extensions.js";
import { I } from "./icons.js";
import { Menu, Modal, usePanelFocus, relTime, hmTime, dayLabel, confirmDialog, toast, type MenuEntry } from "./ui.js";
import type { Doc as YDoc } from "yjs";
import type { Node as PMNode } from "@tiptap/pm/model";
import { matchesThread, REACTIONS, withReview } from "../shared/comments.js";
import { coverStyle } from "./data.js";
import { WhoAvatar, WhoName, whoName } from "./agents.js";
import { findKey, foldKey, headingNumbers, revealBlock, toggleHeading } from "./plugins.js";
import { privateThreads, subscribePrivate } from "./personal.js";

// ---------- 目录 ----------

export interface OutlineItem {
  blockId: string;
  level: number;
  text: string;
  bodyFolded: boolean;
}

export function useOutline(editor: Editor | null) {
  const [items, setItems] = useState<OutlineItem[]>([]);
  useEffect(() => {
    if (!editor) return setItems([]);
    let previous: typeof editor.state | undefined;
    const read = () => {
      const state = editor.state;
      if (previous && previous.doc === state.doc && foldKey.getState(state) === foldKey.getState(previous) &&
          findKey.getState(state)?.open === findKey.getState(previous)?.open) return;
      previous = state;
      const folded = findKey.getState(state)?.open ? undefined : foldKey.getState(state)?.folded;
      const out: OutlineItem[] = [];
      state.doc.forEach((n) => {
        if (n.type.name !== "heading") return;
        const blockId = n.attrs["block-id"];
        out.push({ blockId, level: n.attrs.level, text: n.textContent, bodyFolded: !!folded?.has(blockId) });
      });
      setItems((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out));
    };
    read();
    editor.on("transaction", read);
    return () => void editor.off("transaction", read);
  }, [editor]);
  return items;
}

export function PhoneOutline({ doc, docs, items, editor, scrollerRef, onOpen, onClose }: {
  editor: Editor | null;
  doc: DocMeta;
  docs: DocMeta[];
  items: OutlineItem[];
  scrollerRef: React.RefObject<HTMLElement | null>;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const term = query.toLocaleLowerCase().trim();
  const matches = all ? docs.filter((d) => !d.shortcutOf && !d.isFolder && (d.title || ui("未命名文档")).toLocaleLowerCase().includes(term)) : [];
  const toggleSearch = () => { setSearch(!search); setQuery(""); };
  return (
    <Modal className="pd-full pd-outline" onClose={search ? toggleSearch : onClose}>
      <header className="pd-header">
        <button className="pd-circle" title={ui("返回")} onClick={onClose}><I.chevronLeft size={21} /></button>
        <strong>{ui("文档目录")}</strong>
        <button className="pd-circle pd-header-end" title={ui("搜索目录")} onClick={toggleSearch}><I.search size={21} /></button>
      </header>
      <div className="pd-scroll">
        {search ? <label className="pd-search"><I.search /><input type="search" placeholder={ui("搜索目录")} autoFocus
          value={query} onChange={(e) => setQuery(e.target.value)} /></label> : (
          <button className="pd-button pd-current" onClick={() => { scrollerRef.current?.scrollTo({ top: 0 }); onClose(); }}>
            <span className="pd-cover" style={coverStyle(doc.cover, doc.coverY, "thumbnail") ?? undefined}>
              {!doc.cover && (doc.icon || <I.doc size={28} />)}
            </span>
            <span><b>{doc.title || ui("未命名文档")}</b>
              <small>{doc.createdBy && `${whoName(doc.createdBy)}　·　`}{hmTime(doc.updatedAt)}</small></span>
          </button>
        )}
        <div className="pd-segment">
          <button className="pd-button" aria-pressed={!all} onClick={() => setAll(false)}>{ui("本页目录")}</button>
          <button className="pd-button" aria-pressed={all} onClick={() => setAll(true)}>{ui("全部文档")}</button>
        </div>
        {all ? (
          <nav className="pd-rows">
            {matches.map((d) => (
              <button key={d.id} className="pd-button" aria-current={doc.id === d.id ? "page" : undefined}
                onClick={() => { onClose(); if (d.id !== doc.id) onOpen(d.id); }}>
                <I.doc />{d.title || ui("未命名文档")}
              </button>
            ))}
            {!matches.length && <div className="pd-empty">{ui("没有匹配的文档")}</div>}
          </nav>
        ) : (
          <Outline editor={editor} title={doc.title} items={items} phoneQuery={term} scrollerRef={scrollerRef} numbered={doc.headingNumbers} onJump={onClose} />
        )}
      </div>
      <button className="pd-button pd-return" onClick={onClose}><I.doc size={20} />{ui("返回文档")}</button>
    </Modal>
  );
}

export function Outline({
  editor,
  title,
  onJump,
  items,
  scrollerRef,
  onClose,
  numbered,
  phoneQuery,
}: {
  editor: Editor | null;
  phoneQuery?: string;
  title: string;
  onJump?: () => void;
  items: OutlineItem[];
  scrollerRef: React.RefObject<HTMLElement | null>;
  onClose?: () => void;
  numbered?: boolean;
}) {
  const nums = useMemo(() => (numbered ? headingNumbers(items.map((i) => i.level)) : []), [numbered, items]);
  const [active, setActive] = useState<string | null>(null);
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState<string | null>(null);
  const term = phoneQuery ?? query?.toLocaleLowerCase().trim() ?? "";
  const list = useRef<HTMLDivElement>(null);
  const searchBtn = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (query === null && restoreFocus.current) {
      restoreFocus.current = false;
      searchBtn.current?.focus({ preventScroll: true });
    }
  }, [query]);
  const toggle = (item: OutlineItem) => {
    if (item.bodyFolded && editor) toggleHeading(editor.view, item.blockId);
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(item.blockId) || item.bodyFolded) next.delete(item.blockId);
      else next.add(item.blockId);
      return next;
    });
  };
  const jumpTarget = useRef<{ id: string; top: number } | null>(null);
  const jump = (id: string | null) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let top = 0;
    if (id) {
      if (!editor) return;
      const el = revealBlock(editor.view, id);
      if (!el) return;
      if (term) {
        const next = new Set(folded);
        let level = 99;
        for (let i = items.findIndex((item) => item.blockId === id); i >= 0; i--) {
          if (items[i].level >= level) continue;
          level = items[i].level;
          if (items[i].blockId !== id) next.delete(items[i].blockId);
        }
        setFolded(next);
      }
      const offset = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      top = Math.min(scroller.scrollHeight - scroller.clientHeight, Math.max(0, scroller.scrollTop + offset - 48));
    }
    // 文末不足一屏时，滚动容器无法把目标标题推到顶端。此时仍高亮点击的那一节。
    jumpTarget.current = id ? { id, top } : null;
    setActive(id);
    scroller.scrollTo({ top, behavior: "smooth" });
    onJump?.();
  };
  const minLevel = Math.min(...items.map((i) => i.level), 9);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onScroll = () => {
      const target = jumpTarget.current;
      if (target && Math.abs(scroller.scrollTop - target.top) < 1) {
        setActive(target.id);
        jumpTarget.current = null;
        return;
      }
      const top = scroller.getBoundingClientRect().top + 80;
      let cur: string | null = null;
      const headings = editor?.view.dom.querySelectorAll<HTMLElement>(":scope > :is(h1,h2,h3,h4,h5,h6)[data-block-id]:not(.fold-hidden)");
      for (const el of headings ?? []) {
        if (el.getBoundingClientRect().top > top) break;
        cur = el.dataset.blockId ?? null;
      }
      setActive(cur);
    };
    onScroll();
    let frame = 0;
    const update = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; onScroll(); });
    };
    scroller.addEventListener("scroll", update, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", update);
      cancelAnimationFrame(frame);
    };
  }, [scrollerRef, items, editor]);
  const visible = useMemo(() => {
    let hiddenAfter = Infinity;
    return items.flatMap((item, i) => {
      if (item.level > hiddenAfter) return [];
      const collapsed = item.bodyFolded || folded.has(item.blockId);
      hiddenAfter = collapsed && !term ? item.level : Infinity;
      if (term && !item.text.toLocaleLowerCase().includes(term)) return [];
      return [{ item, i, collapsed, hasChildren: !term && items[i + 1]?.level > item.level }];
    });
  }, [items, folded, term]);
  useLayoutEffect(() => {
    const root = list.current;
    const row = root?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!row || !root || term) return;
    const offset = row.getBoundingClientRect().top - root.getBoundingClientRect().top;
    if (offset < 0) root.scrollTop += offset;
    else if (offset + row.offsetHeight > root.clientHeight) root.scrollTop += offset + row.offsetHeight - root.clientHeight;
  }, [active, term, visible]);
  if (phoneQuery !== undefined) {
    return <nav className="pd-outline-list" aria-label={ui("目录")}>
      {visible.map(({ item, i, collapsed, hasChildren }) => (
        <div key={item.blockId} className="pd-outline-row" aria-current={active === item.blockId ? "location" : undefined}>
          <button className="pd-button" style={{ paddingLeft: 10 + 22 * (item.level - minLevel) }}
            onClick={() => jump(item.blockId)}>
            <span>H<sub>{item.level}</sub></span>
            <span>{nums[i] ? `${nums[i]} ` : ""}{item.text || ui("未命名标题")}</span>
          </button>
          {hasChildren && <button className="pd-button" title={collapsed ? ui("展开子标题") : ui("折叠子标题")}
            aria-expanded={!collapsed} onClick={() => toggle(item)}>
            {collapsed ? <I.chevronRight /> : <I.chevronDown />}
          </button>}
        </div>
      ))}
      {!visible.length && <div className="pd-empty">{items.length ? ui("没有匹配的标题") : ui("文档中的标题会显示在这里")}</div>}
    </nav>;
  }
  const endSearch = () => {
    restoreFocus.current = true;
    setQuery(null);
  };
  return (
    <nav className="toc" aria-label={ui("目录")}>
      <div className="toc-head">
        {query === null ? <>
          {onClose && <button className="icon-btn small" title={ui("隐藏目录")} onClick={onClose}>
            <I.chevronLeft size={14} /><I.chevronLeft size={14} />
          </button>}
          <button ref={searchBtn} className="icon-btn small" title={ui("搜索目录")} onClick={() => setQuery("")}>
            <I.search size={14} />
          </button>
        </> : <>
          <input autoFocus type="search" value={query} placeholder={ui("搜索目录")} aria-label={ui("搜索目录")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); endSearch(); }
              if (e.key === "Enter" && visible.length) jump(visible[0].item.blockId);
              if (e.key === "ArrowDown") { e.preventDefault(); list.current?.querySelector<HTMLButtonElement>(".toc-item")?.focus(); }
            }} />
          <button className="icon-btn small" title={ui("关闭目录搜索")} onClick={endSearch}><I.close size={14} /></button>
        </>}
      </div>
      <div ref={list} className="toc-list" onKeyDown={(e) => {
        if (e.key === "Escape" && query !== null) { e.stopPropagation(); endSearch(); }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".toc-item")];
        const i = buttons.indexOf(e.target as HTMLButtonElement);
        if (i < 0) return;
        e.preventDefault();
        buttons[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
      }}>
        {!term && <button className={active ? "toc-item" : "toc-item active"} onClick={() => jump(null)}>
          {title || ui("未命名文档")}
        </button>}
        {visible.map(({ item, i, collapsed, hasChildren }) => (
          <div className="toc-row" key={item.blockId} style={{ paddingLeft: 16 * (item.level - minLevel) }}>
            {hasChildren && <button className="toc-toggle" aria-expanded={!collapsed}
              aria-label={ui("{0}子标题 · {1}", collapsed ? ui("展开") : ui("折叠"), item.text || ui("未命名标题"))}
              title={collapsed ? ui("展开子标题") : ui("折叠子标题")} onClick={() => toggle(item)}>
              {collapsed ? <I.chevronRight size={14} /> : <I.chevronDown size={14} />}
            </button>}
            <button className={`toc-item${active === item.blockId ? " active" : ""}`}
              aria-current={active === item.blockId ? "location" : undefined}
              title={item.text} onClick={() => jump(item.blockId)}
              onKeyDown={(e) => {
                if (hasChildren && e.key === (collapsed ? "ArrowRight" : "ArrowLeft")) {
                  e.preventDefault(); toggle(item);
                }
              }}>
              {nums[i] && <span className="toc-num">{nums[i]}</span>}
              {item.text || ui("未命名标题")}
            </button>
          </div>
        ))}
        {!visible.length && <div className="toc-empty">{term ? ui("没有匹配的标题") : ui("文档中的标题会显示在这里")}</div>}
      </div>
    </nav>
  );
}

// ---------- 评论 ----------

/** 待发评论：正文选区；带 elementId 时是画板里的图形（from 是画板块位置）。 */
export type PendingComment = {
  from: number; to: number; quote: string; blockId?: string; elementId?: string;
  suggestionId?: string; doc?: PMNode;
};

export function useThreads(ydoc: YDoc, docId: string) {
  const [threads, setThreads] = useState<CommentThread[]>([]);
  useEffect(() => {
    const map = ydoc.getMap<CommentThread>("comments");
    const results = ydoc.getMap<boolean>("reviewResults");
    const update = () => {
      const out = [...privateThreads(docId), ...Array.from(map.values(), (thread) => withReview(thread, results))];
      setThreads(out.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
    };
    map.observe(update);
    results.observe(update);
    const unPriv = subscribePrivate(docId, update);
    update();
    return () => { map.unobserve(update); results.unobserve(update); unPriv(); };
  }, [docId, ydoc]);
  return threads;
}

function commentError(e: unknown) {
  toast(e instanceof Error ? e.message : ui("评论操作失败，请重试"), "error");
}

function anchorSelector(thread: CommentThread) {
  if (thread.suggestionId) return `[data-suggest="${CSS.escape(thread.suggestionId)}"]`;
  if (thread.blockOnly || thread.elementId) return `[data-block-id="${CSS.escape(thread.blockId)}"]`;
  return `[data-comment="${CSS.escape(thread.id)}"]`;
}

function CommentBox({
  placeholder, onSubmit, autoFocus, onCancel, submitLabel = ui("发送"), phone, api, draftKey, personal,
}: {
  phone?: boolean;
  placeholder: string;
  onSubmit: (body: import("./api.js").CommentBody) => Promise<unknown> | undefined;
  api?: CommentApi | null;
  draftKey?: string;
  personal?: boolean;
  autoFocus?: boolean;
  onCancel?: () => void;
  submitLabel?: string;
}) {
  const { text: v, sending, edit, send, images, attach, update } = useCommentDraft(api?.drafts, draftKey);
  const files = useRef<HTMLInputElement>(null);
  const canSend = !sending && (!!v.trim() || !!images.length) && !(personal && images.length);
  const withImages = !!api && !personal;
  const choose = (list: FileList) => {
    if (personal) return toast(ui("仅自己可见的评论目前只支持文字"), "info");
    try {
      attach(Array.from(list, (file) => ({ file, boxes: [] })));
    } catch (error) {
      commentError(error);
    }
  };
  const [at, setAt] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const match = at !== null && api && !personal && !sending ? /(?:^|[\s，。！？、])@([^@\s]{0,40})$/.exec(v.slice(0, at)) : null;
  const users = match && api ? api.people() : [];
  const people = match ? users.filter((p) => memberName(p).toLocaleLowerCase().includes(match[1].toLocaleLowerCase())).slice(0, 6) : [];
  const change = (value: string, cursor: number | null, person?: Person) => {
    edit(value, person);
    setAt(cursor);
    setIndex(0);
  };
  const insert = (text: string, from: number, to: number, person?: Person) => {
    const next = from + text.length;
    change(v.slice(0, from) + text + v.slice(to), next, person);
    ref.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => ref.current?.setSelectionRange(next, next));
  };
  const mention = (person: Person) => {
    if (match && at != null) insert("@" + person.label + " ", at - match[1].length - 1, at, person);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, el.scrollHeight)}px`;
  }, [v]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, []);
  const submit = async () => {
    if (!canSend) return;
    setAt(null);
    try {
      await send(!personal && api && v.includes("@") ? api.people() : [], onSubmit);
    } catch (e) {
      commentError(e);
    }
  };
  return (
    <div className={`comment-box${withImages ? " with-images" : ""}`} onClick={(e) => e.stopPropagation()}
      onPaste={(e) => {
        if (!e.clipboardData.files.length) return;
        e.preventDefault(); e.stopPropagation();
        choose(e.clipboardData.files);
      }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault(); e.stopPropagation();
        choose(e.dataTransfer.files);
      }}>
      {images.length > 0 && api && <div className="comment-pictures draft">
        {images.map((image, i) => <CommentPicture key={i} docId={api.docId} image={image} index={i} disabled={sending}
          onRemove={() => update(image)} onSave={({ boxes }) => update(image, boxes)} />)}
        {personal && <span role="alert">{ui("仅自己可见的评论只支持文字，请先移除图片")}</span>}
      </div>}
      {phone && api && !personal && <button className="pd-button" title={ui("提及")} disabled={sending} onClick={() => {
        const pos = ref.current?.selectionStart ?? v.length;
        insert(pos && !/\s/.test(v[pos - 1]) ? " @" : "@", pos, ref.current?.selectionEnd ?? pos);
      }}>@</button>}
      <div className="comment-field">
      <textarea
        ref={ref} rows={1} placeholder={placeholder} value={v} readOnly={sending}
        onChange={(e) => change(e.target.value, e.target.selectionStart)}
        onClick={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (people.length && ["ArrowDown", "ArrowUp", "Escape", "Enter"].includes(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape") setAt(null);
            else if (e.key === "Enter") mention(people[index] ?? people[0]);
            else setIndex((index + (e.key === "ArrowDown" ? 1 : -1) + people.length) % people.length);
            return;
          }
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); }
          if (e.key === "Escape" && !sending) onCancel?.();
        }}
      />
      {withImages && <>
        <input ref={files} type="file" hidden multiple accept={IMAGE_TYPES.join(",")} onChange={(e) => {
          if (e.target.files?.length) choose(e.target.files);
          e.target.value = "";
          ref.current?.focus({ preventScroll: true });
        }} />
        <button type="button" className="icon-btn comment-attach" title={ui("添加图片")} aria-label={ui("添加图片")}
          disabled={sending || images.length >= MAX_COMMENT_IMAGES} onClick={() => files.current?.click()}><I.image size={phone ? 21 : 16} /></button>
      </>}
      </div>
      {people.length > 0 && <div className="comment-mentions" role="listbox" aria-label={ui("提及人员")}>
        {people.map((p, i) => <button key={p.id} type="button" role="option" aria-selected={index === i}
          tabIndex={-1} onPointerDown={(e) => e.preventDefault()} onMouseEnter={() => setIndex(i)}
          onClick={() => mention(p)}>{memberName(p)}{users.some((u) => u.id !== p.id && memberName(u) === memberName(p)) ? " · " + p.id : ""}</button>)}
      </div>}
      {phone ? <button className="pd-button pd-send" title={submitLabel} disabled={!canSend} onClick={submit}>
        <I.arrowUp size={19} />
      </button> : (v || images.length > 0 || onCancel) && (
        <div className="comment-box-actions">
          {onCancel && <button className="btn small" disabled={sending} onClick={onCancel}>{ui("取消")}</button>}
          <button className="btn primary small" disabled={!canSend} onClick={submit}>
            {sending ? ui("发送中…") : submitLabel}
          </button>
        </div>
      )}
    </div>
  );
}

export function CommentCard({
  thread,
  active,
  onActivate,
  commentApi,
  visitor,
  showQuote = true,
  cardRef,
  style,
  phone,
}: {
  phone?: boolean;
  thread: CommentThread;
  active: boolean;
  onActivate: (id: string | null) => void;
  commentApi: React.MutableRefObject<CommentApi | null>;
  visitor: Visitor;
  showQuote?: boolean;
  cardRef?: (el: HTMLDivElement | null) => void;
  style?: React.CSSProperties;
}) {
  const [menu, setMenu] = useState<{ el: HTMLElement; msgId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const actions = commentApi.current;
  const allowed = !!thread.private || !!actions?.canComment;
  const docLevel = thread.blockId === DOC_COMMENT;
  const missing = !docLevel && !document.querySelector(anchorSelector(thread));
  const selected = menu && thread.messages.find((m) => m.id === menu.msgId);
  const mayRemove = (author: Visitor) => allowed && (actions?.canManage || (author?.kind === visitor.kind && author?.id === visitor.id));
  const run = async (op: () => Promise<unknown>, success?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await op();
      if (success) toast(success);
    } catch (e) {
      commentError(e);
    } finally {
      setBusy(false);
    }
  };
  const react = (messageId: string, emoji: string) => {
    if (!actions || !allowed || thread.private) return;
    const msg = thread.messages.find((m) => m.id === messageId);
    if (!msg) return;
    const active = msg.reactions?.[emoji]?.some((p) => p.id === visitor.id);
    setMenu(null);
    void run(() => actions.react(thread.id, messageId, emoji, !active));
  };
  const items: MenuEntry[] = [];
  if (actions && selected) {
    if (!thread.private) {
      if (allowed && !thread.resolved) items.push({ label: ui("表情回应"), render: () =>
        <div className="reaction-picker" role="group" aria-label={ui("表情回应")}>
          {REACTIONS.map((emoji) => <button key={emoji} type="button" title={emoji}
            aria-pressed={!!selected.reactions?.[emoji]?.some((p) => p.id === visitor.id)}
            onClick={() => react(selected.id, emoji)}>{emoji}</button>)}
        </div> });
      if (actions.copyLink) items.push({ label: ui("复制评论链接"), icon: <I.link />, onClick: () => actions.copyLink?.(thread.id) });
      if (actions.ask) items.push({ label: ui("让 Agent 起草回复"), icon: <I.sparkle />, onClick: () => actions.ask?.(thread.id) });
    }
    if (mayRemove(selected.author)) items.push({
      label: ui("删除"), icon: <I.trash />, danger: true,
      onClick: async () => {
        if (await confirmDialog({ title: ui("删除评论？"), body: ui("删除后无法恢复。"), ok: ui("删除"), danger: true })) {
          await run(() => actions.removeMessage(thread.id, selected.id));
        }
      },
    });
  }
  const activate = () => {
    if (phone && active) return;
    onActivate(thread.id);
    if (!docLevel) actions?.focusAnchor(thread.id);
  };
  return (
    <div
      ref={cardRef} style={style} data-thread={thread.id}
      className={`comment-card ${active ? "active" : ""} ${thread.resolved ? "resolved" : ""} ${thread.private ? "private" : ""}`}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          activate();
        }
      }}
      onClick={activate}
    >
      {thread.private && <div className="comment-private-tag"><I.lock size={12} /> {ui("私有评论，仅自己可见")}</div>}
      {thread.suggestionId && <div className="comment-review-tag">
        <I.suggest size={13} />{!missing ? ui("修订讨论") : thread.review === "accepted" ? ui("修订已接受") :
          thread.review === "rejected" ? ui("修订已拒绝") : ui("修订已处理或移除")}
      </div>}
      {showQuote && !docLevel && (
        <div className="comment-quote" title={thread.quote ?? ""}>
          {missing && !thread.suggestionId ? ui("原文已变更或删除") : thread.quote ?? ""}
        </div>
      )}
      {thread.messages.map((m, i) => (
        <div className="comment-msg" key={m.id}>
          <div className="comment-msg-head">
            <WhoAvatar who={m.author} size={phone ? 44 : 22} />
            <span className="comment-author"><WhoName who={m.author} /></span>
            <span className="comment-time">{phone ? hmTime(m.createdAt) : relTime(m.createdAt)}</span>
            <span className="comment-msg-tools">
              {actions && allowed && i === 0 && !(phone && active) && (
                <button className="icon-btn small" title={thread.resolved ? ui("重新打开") : ui("解决")} disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void run(() => actions.resolve(thread.id, !thread.resolved), thread.resolved ? ui("评论已重新打开") : ui("评论已解决"));
                  }}>
                  {thread.resolved ? <I.restore size={14} /> : <I.check size={14} />}
                </button>
              )}
              {(mayRemove(m.author) || (!thread.private && (actions?.copyLink || actions?.ask || (allowed && !thread.resolved)))) &&
                <button className="icon-btn small" title={ui("更多")} aria-label={ui("更多评论操作")} aria-expanded={menu?.msgId === m.id} disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenu({ el: e.currentTarget, msgId: m.id });
                  }}>
                  <I.more size={14} />
                </button>}
            </span>
          </div>
          {m.text && <div className="comment-text">{renderCommentText(m.text)}</div>}
          {actions && m.images?.length && !thread.private ? <div className="comment-pictures">
            {m.images.map((image, j) => <CommentPicture key={image.id} docId={actions.docId} image={image} index={j}
              onSave={allowed && !thread.resolved && actions.copyLink && actions.drafts ? (upload) => {
                getDraft(actions.drafts!, thread.id).attach([upload]);
                onActivate(thread.id);
                toast(ui("已添加到回复草稿"));
              } : undefined} />)}
          </div> : null}
          {m.reactions && <div className="comment-reactions">
            {REACTIONS.map((emoji) => {
              const people = m.reactions?.[emoji];
              if (!people?.length) return null;
              return <button key={emoji} type="button" title={people.map((person) => whoName(person)).join(listSeparator)}
                aria-pressed={people.some((u) => u.id === visitor.id)} disabled={busy || !allowed || thread.resolved}
                onClick={(e) => { e.stopPropagation(); react(m.id, emoji); }}>{emoji} {people.length}</button>;
            })}
          </div>}
        </div>
      ))}
      {active && allowed && !thread.resolved && (
        <CommentBox phone={phone} placeholder={phone && thread.messages[0] ? ui("回复{0}", whoName(thread.messages[0].author)) : ui("回复")}
          draftKey={thread.id} personal={!!thread.private} api={actions}
          onSubmit={(body) => commentApi.current?.reply(thread.id, body)} />
      )}
      {!active && allowed && !thread.resolved && <div className="comment-reply-hint">{ui("回复")}</div>}
      {menu && !!items.length && <Menu anchor={menu.el} onClose={() => setMenu(null)} items={items} />}
    </div>
  );
}

function renderCommentText(text: string) {
  return text.split(/(@\S+)/g).map((part, i) =>
    part.startsWith("@") ? (
      <span key={i} className="user-mention">
        {part}
      </span>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    ),
  );
}

// 右侧评论栏：卡片按锚点纵向位置排开，避免重叠；激活的卡片优先对齐锚点。
export function CommentsColumn({
  threads,
  activeId,
  onActivate,
  commentApi,
  visitor,
  editor,
  pending,
  onPendingDone,
  tick,
  phone,
}: {
  phone?: boolean;
  threads: CommentThread[];
  activeId: string | null;
  onActivate: (id: string | null) => void;
  commentApi: React.MutableRefObject<CommentApi | null>;
  visitor: Visitor;
  editor: Editor | null;
  pending: PendingComment | null;
  onPendingDone: () => void;
  tick: number;
}) {
  const open = threads.filter((t) => !t.resolved && t.blockId !== DOC_COMMENT);
  const [priv, setPriv] = useState(false);
  const col = useRef<HTMLDivElement>(null);
  const refs = useRef(new Map<string, HTMLDivElement>());
  const [tops, setTops] = useState<Record<string, number>>({});
  const [, bump] = useState(0);
  useLayoutEffect(() => {
    const host = col.current;
    if (!host) return;
    const base = host.getBoundingClientRect().top;
    const root = host.closest(".doc-canvas");
    const items: { id: string; anchor: number; h: number }[] = [];
    for (const t of open) {
      const el = root?.querySelector(anchorSelector(t))
        ?? (t.suggestionId && root?.querySelector(`[data-block-id="${CSS.escape(t.blockId)}"]`));
      const anchor = el ? el.getBoundingClientRect().top - base : Number.POSITIVE_INFINITY;
      items.push({ id: t.id, anchor, h: refs.current.get(t.id)?.offsetHeight ?? 90 });
    }
    if (pending && editor) {
      let top = 0;
      try {
        top = editor.view.coordsAtPos(pending.from).top - base;
      } catch {}
      items.push({ id: "__pending__", anchor: top, h: refs.current.get("__pending__")?.offsetHeight ?? 120 });
    }
    items.sort((a, b) => a.anchor - b.anchor);
    const placed: Record<string, number> = {};
    const GAP = 10;
    const activeIdx = items.findIndex((i) => i.id === (pending ? "__pending__" : activeId));
    if (activeIdx >= 0 && Number.isFinite(items[activeIdx].anchor)) {
      // 激活卡片贴住锚点，下面的往下推，上面的往上推
      placed[items[activeIdx].id] = items[activeIdx].anchor;
      let bottom = items[activeIdx].anchor + items[activeIdx].h + GAP;
      for (let i = activeIdx + 1; i < items.length; i++) {
        const top = Math.max(Number.isFinite(items[i].anchor) ? items[i].anchor : bottom, bottom);
        placed[items[i].id] = top;
        bottom = top + items[i].h + GAP;
      }
      let limit = items[activeIdx].anchor - GAP;
      for (let i = activeIdx - 1; i >= 0; i--) {
        const top = Math.min(items[i].anchor, limit - items[i].h);
        placed[items[i].id] = top;
        limit = top - GAP;
      }
    } else {
      let bottom = 0;
      for (const it of items) {
        const top = Math.max(Number.isFinite(it.anchor) ? it.anchor : bottom, bottom);
        placed[it.id] = top;
        bottom = top + it.h + GAP;
      }
    }
    setTops((prev) => (JSON.stringify(prev) === JSON.stringify(placed) ? prev : placed));
  });
  useEffect(() => {
    if (phone) return;
    const re = () => bump((n) => n + 1);
    // 回复换行、图片加载、悬停工具条会改变卡片高度，正文并不一定发生变化。
    const observer = new ResizeObserver(re);
    for (const el of refs.current.values()) observer.observe(el);
    window.addEventListener("resize", re);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", re);
    };
  }, [phone, threads, pending]);
  const thread = phone ? open.find((t) => activeId === t.id) : null;
  const close = () => { onActivate(null); onPendingDone(); };
  const contents = (
    <div className="comments-col" ref={phone ? undefined : col}>
      {pending && (
        <div
          className="comment-card active pending"
          ref={(el) => {
            if (el) refs.current.set("__pending__", el);
            else refs.current.delete("__pending__");
          }}
          style={phone ? undefined : { top: tops.__pending__ ?? 0 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="comment-quote">{pending.quote}</div>
          <div className="comment-msg-head">
            <WhoAvatar who={visitor} size={22} />
            <span className="comment-author">
              <WhoName who={visitor} />
            </span>
          </div>
          <CommentBox
            phone={phone}
            autoFocus
            placeholder={priv ? ui("私有评论只有你自己看得到") : phone ? ui("输入评论") : ui("输入评论，Enter 发送，Shift+Enter 换行")}
            submitLabel={ui("评论")}
            onCancel={onPendingDone}
            api={commentApi.current} personal={priv && !pending.elementId && !pending.suggestionId}
            onSubmit={async (body) => {
              const actions = commentApi.current;
              if (!actions) throw new Error(ui("正在连接文档，请稍后重试"));
              const t = await actions.add(body, pending, priv && !pending.elementId && !pending.suggestionId);
              onPendingDone();
              onActivate(t.id);
            }}
          />
          {!pending.elementId && !pending.suggestionId && (
            <label className="comment-private-toggle" title={ui("私有评论不会同步给其他协作者，也不会发通知")}>
              <input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} />
              <I.lock size={12} /> {ui("仅自己可见")}
            </label>
          )}
        </div>
      )}
      {(phone ? (thread ? [thread] : []) : open).map((t) => (
        <CommentCard
          phone={phone}
          key={t.id}
          thread={t}
          active={activeId === t.id}
          onActivate={onActivate}
          commentApi={commentApi}
          visitor={visitor}
          cardRef={(el) => {
            if (el) refs.current.set(t.id, el);
            else refs.current.delete(t.id);
          }}
          style={phone ? undefined : { top: tops[t.id] ?? 0, visibility: tops[t.id] === undefined ? "hidden" : undefined }}
        />
      ))}
    </div>
  );
  if (!phone) return contents;
  return (
    <Modal className="pd-sheet pd-comments" onClose={close}>
      <header className="pd-header">
        <button className="pd-circle" title={ui("关闭评论")} onClick={close}><I.close size={21} /></button>
        <strong>{commentsTitle}</strong>
        {thread && (thread.private || commentApi.current?.canComment) && <button className="pd-circle pd-header-end pd-solve" title={ui("解决")} onClick={() => {
          void commentApi.current?.resolve(thread.id, true).then(close, commentError);
        }}><I.check size={21} /></button>}
      </header>
      {contents}
    </Modal>
  );
}

function ThreadOptions<T extends string>({ label, options, value, onChange, disabled, children }: {
  label: string;
  options: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return <>
    <button className="thread-filter" aria-label={label} aria-haspopup="menu" aria-expanded={!!anchor}
      title={label + " · " + options[value]} disabled={disabled}
      onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>{children}</button>
    {anchor && <Menu anchor={anchor} placement="bottom-end" onClose={() => setAnchor(null)}
      className="thread-options" label={label} items={[
        { group: label },
        ...(Object.keys(options) as T[]).map((key) => ({
          label: options[key], checked: key === value, onClick: () => onChange(key),
        })),
      ]} />}
  </>;
}

// 评论面板（顶栏"评论"按钮）：全部 / 未解决 / 已解决
export function CommentsPanel({
  notices, savingNotices, onNotices,
  threads,
  activeId,
  onActivate,
  commentApi,
  visitor,
  onClose,
  phone,
}: {
  notices: CommentNotices | null;
  savingNotices: boolean;
  onNotices: (next: CommentNotices) => void;
  phone?: boolean;
  threads: CommentThread[];
  activeId: string | null;
  onActivate: (id: string | null) => void;
  commentApi: React.MutableRefObject<CommentApi | null>;
  visitor: Visitor;
  onClose: () => void;
}) {
  const active = threads.find((t) => t.id === activeId);
  const [tab, setTab] = useState<"open" | "resolved">(active?.resolved ? "resolved" : "open");
  const [query, setQuery] = useState("");
  const filters = { all: ui("全部"), mine: ui("我参与的"), mentioned: ui("@ 我的"), review: ui("修订讨论"), private: ui("仅自己可见") };
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const panel = usePanelFocus(!phone);
  const listRef = useRef<HTMLDivElement>(null);
  const matching = threads.filter((t) => matchesThread(t, query, filter, visitor.id));
  const list = matching.filter((t) => t.resolved === (tab === "resolved"));
  const filtered = !!query.trim() || filter !== "all";
  const open = matching.filter((t) => !t.resolved).length;
  useLayoutEffect(() => {
    if (!activeId) return;
    const item = listRef.current?.querySelector<HTMLElement>(".comment-card.active");
    item?.scrollIntoView({ block: "nearest" });
  }, [activeId, tab]);
  const tabs = <div className={phone ? "pd-segment" : "seg"} role="group" aria-label={ui("评论状态")}>
    {(["open", "resolved"] as const).map((key) => {
      const count = key === "open" ? open : matching.length - open;
      const name = key === "open" ? ui("未解决") : ui("已解决");
      return <button key={key} aria-pressed={tab === key} aria-label={name}
        className={phone ? "pd-button" : tab === key ? "on" : ""} onClick={() => setTab(key)}>
        {name}{count > 0 ? " " + count : ""}
      </button>;
    })}
  </div>;
  const controls = <div className="thread-search">
    <label><I.search size={14} /><input type="search" placeholder={phone ? ui("搜索评论") : ui("搜索评论、引用或作者")} aria-label={ui("搜索评论")}
      title={ui("搜索评论、引用或作者")}
      value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
        if (e.key === "Escape" && query && !e.nativeEvent.isComposing) {
          e.preventDefault(); e.stopPropagation(); setQuery("");
        }
      }}/></label>
    <ThreadOptions label={ui("筛选评论")} options={filters} value={filter} onChange={setFilter}>
      {filters[filter]} <I.chevronDown size={12} />
    </ThreadOptions>
    {notices && <ThreadOptions label={ui("评论通知")} options={{ inherit: ui("跟随文档关注状态"), all: ui("全部公开评论"), involved: ui("仅与我相关") }}
      value={notices} onChange={onNotices} disabled={savingNotices}><I.bell size={16} /></ThreadOptions>}
  </div>;
  const contents = <div ref={listRef} className="thread-results">
    {!list.length && <div className={phone ? "pd-empty" : "panel-empty"}>
      {!phone && <I.comment size={32} />}
      <p>{filtered ? ui("没有匹配的评论") : tab === "open" ? ui("暂无评论") : ui("没有已解决的评论")}</p>
      {filtered ? <button className="link-btn" onClick={() => { setFilter("all"); setQuery(""); }}>{ui("清除筛选")}</button>
        : tab === "open" && commentApi.current?.canComment && <span>{ui("选中文字后点击「评论」即可添加")}</span>}
    </div>}
    {list.map((t) => <CommentCard key={t.id} thread={t} active={activeId === t.id} visitor={visitor}
      onActivate={(id) => {
        if (phone && t.blockId !== DOC_COMMENT && !t.resolved) onClose();
        onActivate(id);
      }} commentApi={commentApi} />)}
  </div>;
  if (phone) return (
    <Modal className="pd-sheet pd-thread-list" onClose={onClose}>
      <header className="pd-header">
        <button className="pd-circle" title={ui("关闭评论")} onClick={onClose}><I.close size={21} /></button>
        <strong>{commentsTitle}</strong>
      </header>
      <div className="pd-scroll">
        <div className="pd-thread-filters">{tabs}{controls}</div>
        {contents}
      </div>
    </Modal>
  );
  return (
    <aside className="comments-panel" aria-label={commentsTitle} tabIndex={-1} ref={panel} onKeyDown={(e) => {
      if (e.key !== "Escape" || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }}>
      <div className="panel-head">
        {tabs}
        <button className="icon-btn" onClick={onClose} title={ui("关闭")} aria-label={ui("关闭评论")}><I.close /></button>
      </div>
      {controls}
      <div className="panel-body">{contents}</div>
    </aside>
  );
}

// 文末：点赞 + 全文评论
export function DocFooter({
  threads,
  commentApi,
  visitor,
  likes,
  onLike,
  activeId,
  onActivate,
  hideAvatars,
}: {
  threads: CommentThread[];
  commentApi: React.MutableRefObject<CommentApi | null>;
  visitor: Visitor;
  likes: (Visitor & { at?: string })[];
  onLike: (liked: boolean) => void;
  activeId: string | null;
  onActivate: (id: string | null) => void;
  /** 所有者把点赞者头像设为仅自己可见：只显示人数 */
  hideAvatars?: boolean;
}) {
  const docThreads = threads.filter((t) => t.blockId === DOC_COMMENT);
  const liked = likes.some((l) => l.id === visitor.id);
  const names = hideAvatars ? "" : likes.slice(0, 3).map((l) => whoName(l)).join(listSeparator);
  return (
    <div className="doc-footer">
      <div className="like-row">
        <button type="button" className={`like-btn ${liked ? "on" : ""}`} aria-label={ui("点赞")} aria-pressed={liked} onClick={() => onLike(!liked)}>
          {liked ? <I.thumbFill size={20} /> : <I.thumb size={20} />}
        </button>
        <div className="like-info">
          {likes.length && hideAvatars ? (
            <span>{liked
              ? likes.length === 1 ? ui("你已点赞") : ui("共 {0} 人点赞，包括你", likes.length)
              : ui("点赞人数：{0}", likes.length)}</span>
          ) : likes.length ? (
            <>
              <span className="like-avatars">
                {likes.slice(0, 5).map((l) => (
                  <WhoAvatar key={l.id} who={l} size={20} />
                ))}
              </span>
              <span>{likes.length > 3 ? ui("{0}等 {1} 人觉得很赞", names, likes.length) : ui("{0}觉得很赞", names)}</span>
            </>
          ) : (
            <span className="muted">{ui("还没有人点赞，来做第一个吧")}</span>
          )}
        </div>
      </div>
      <div className="doc-comments">
        <div className="doc-comments-title">{ui("全文评论")} {docThreads.length > 0 && <span>{docThreads.length}</span>}</div>
        {docThreads.map((t) => (
          <CommentCard
            key={t.id}
            thread={t}
            active={activeId === t.id}
            onActivate={onActivate}
            commentApi={commentApi}
            visitor={visitor}
            showQuote={false}
          />
        ))}
        {commentApi.current?.canComment && <div className="doc-comment-new">
          <WhoAvatar who={visitor} size={28} />
          <CommentBox api={commentApi.current} draftKey={DOC_COMMENT} placeholder={ui("发表全文评论")} onSubmit={(body) => commentApi.current?.addDocComment(body)} />
        </div>}
      </div>
    </div>
  );
}

// ---------- 历史版本 ----------

const reasonText: Record<string, string> = {
  auto: ui("自动保存"),
  manual: ui("手动保存"),
  agent: ui("Agent 修改"),
  restore: ui("恢复版本"),
  "before-restore": ui("恢复前的版本"),
};

export function HistoryPanel({ docId, title, onClose, phoneDoc, editor, viewOnly }: {
  docId: string;
  title: string;
  onClose: () => void;
  phoneDoc?: DocMeta;
  editor?: Editor | null;
  viewOnly?: boolean;
}) {
  const [versions, setVersions] = useState<HistoryEntry[]>([]);
  const [sel, setSel] = useState<HistoryEntry | null>(null);
  const [previewRevision, setPreviewRevision] = useState<string | null>(null);
  const [docJson, setDocJson] = useState<any>(null);
  const [diff, setDiff] = useState<Map<string, DiffEntry>>(new Map());
  const [orderA, setOrderA] = useState<string[]>([]);
  const [showDiff, setShowDiff] = useState(!phoneDoc);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [error, setError] = useState("");
  const request = useRef(0);
  const current = useMemo(() => phoneDoc && editor?.getJSON(), [editor, phoneDoc?.id]);
  const emptyDiff = useMemo(() => new Map<string, DiffEntry>(), []);
  const [name, setName] = useState("");
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async (keep = false) => {
    try {
      setError("");
      const v = await api.listHistory(docId);
      setVersions(v);
      if ((!keep || !sel) && v.length) void pick(v[0]);
    } catch {
      if (phoneDoc) setError(ui("无法读取历史版本"));
      else toast(ui("无法读取历史版本"), "error");
    }
  };
  useEffect(() => {
    load();
  }, [docId]);

  const pick = async (v: HistoryEntry) => {
    const id = ++request.current;
    setError("");
    setSel(v);
    setDocJson(null);
    setPreviewRevision(null);
    try {
      const [data, d] = await Promise.all([api.historyDoc(docId, v.seq), api.historyDiff(docId, String(v.seq), "current")]);
      if (id !== request.current) return;
      setDocJson(data);
      setPreviewRevision(d.currentRevision ?? null);
      setDiff(new Map(d.diff.map((x) => [x.blockId, x])));
      setOrderA(d.orderA ?? []);
    } catch {
      if (id !== request.current) return;
      if (phoneDoc) setError(ui("无法读取此版本"));
      else toast(ui("无法读取此版本"), "error");
    }
  };

  const save = async () => {
    if (busy || (phoneDoc && viewOnly)) return;
    setBusy(true);
    try {
      await api.saveSnapshot(docId, name || undefined);
      setName("");
      setNaming(false);
      toast(ui("已保存当前版本"));
      await load();
    } catch {
      toast(ui("无法保存当前版本"), "error");
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!sel || busy || !docJson || !previewRevision || viewOnly) return;
    const preview = request.current;
    const ok = await confirmDialog({
      title: ui("还原到此版本？"),
      body: ui("文档将还原到 {0} {1} 的版本，当前内容会自动保存为一个历史版本。", dayLabel(sel.at), hmTime(sel.at)),
      ok: ui("还原"),
    });
    if (!ok || preview !== request.current) return;
    setBusy(true);
    try {
      await api.restoreVersion(docId, sel.seq, previewRevision);
      toast(ui("已还原"));
      onClose();
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "version_conflict") {
        toast(ui("预览后正文有新修改，请重新核对差异再还原"), "info");
        if (preview === request.current) await pick(sel);
      } else toast(ui("无法还原此版本"), "error");
    } finally {
      setBusy(false);
    }
  };

  const groups = useMemo(() => {
    const g = new Map<string, HistoryEntry[]>();
    if (phoneDoc) g.set(dayLabel(phoneDoc.updatedAt), []);
    for (const v of versions) {
      const k = dayLabel(v.at);
      (g.get(k) ?? g.set(k, []).get(k)!).push(v);
    }
    return [...g.entries()];
  }, [versions, phoneDoc?.updatedAt]);

  if (phoneDoc) {
    const preview = sel ? docJson : current;
    const author = phoneDoc.updatedBy ?? phoneDoc.createdBy;
    return (
      <div className="history-overlay pd-history" role="dialog" aria-label={ui("历史版本")}>
        <header className="pd-header">
          <button className="pd-circle" title={ui("返回文档")} onClick={onClose}><I.chevronLeft size={21} /></button>
          <strong>{ui("历史版本")}</strong>
          <button className="pd-circle pd-header-end" title={ui("版本操作")} onClick={(e) => setMore(e.currentTarget)}><I.more size={23} /></button>
        </header>
        {more && <Menu anchor={more} placement="bottom-end" onClose={() => setMore(null)} items={[
          { label: ui("保存当前版本"), disabled: viewOnly || busy, icon: <I.plus />, onClick: () => setNaming(true) },
          { label: ui("显示更改"), checked: showDiff, onClick: () => setShowDiff(!showDiff) },
          { label: ui("刷新"), icon: <I.restore />, onClick: () => void load() },
        ]} />}
        {naming && <Modal title={ui("保存当前版本")} onClose={() => setNaming(false)}
          footer={<button className="btn primary" onClick={save} disabled={busy}>{ui("保存")}</button>}>
          <input autoFocus placeholder={ui("版本名称（可选）")} value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && save()} />
        </Modal>}
        <div className="pd-scroll">
          <div className="history-doc" key={sel?.seq ?? "current"}>
            {phoneDoc.cover && <div className="pd-cover" style={coverStyle(phoneDoc.cover, phoneDoc.coverY) ?? undefined} />}
            <h2>{title || ui("未命名文档")}</h2>
            {error ? <button className="pd-button pd-retry" onClick={() => void load()}>{ui("{0}，重试", error)}</button> : preview
              ? <HistoryPreview docJson={preview} diff={sel && showDiff ? diff : emptyDiff} orderA={orderA} />
              : <div className="pd-empty">{ui("正在加载…")}</div>}
          </div>
          {groups.map(([day, entries], i) => (
            <section key={day}>
              <h3>{day}</h3>
              <div className="pd-rows">
                {i === 0 && <button className="pd-button" onClick={() => {
                  request.current++; setSel(null); setError("");
                }} aria-pressed={!sel}>
                  <I.clock size={21} />
                  <time>{hmTime(phoneDoc.updatedAt)}</time>
                  <span>{author && whoName(author)}</span>
                  <small>{ui("当前版本")}</small>
                </button>}
                {entries.map((v) => (
                  <button key={v.seq} className="pd-button" aria-pressed={sel?.seq === v.seq} onClick={() => void pick(v)}>
                    <I.history size={21} />
                    <time>{hmTime(v.at)}</time>
                    <span>{v.name || v.authors?.filter(Boolean).map((a) => whoName(a)).join(listSeparator) || reasonText[v.reason]}</span>
                    {sel?.seq === v.seq && <I.check size={21} />}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
        {!viewOnly && <button className="pd-button pd-blue" disabled={busy || !!error || (!!sel && !previewRevision)}
          onClick={() => sel ? void restore() : setNaming(true)}>{sel ? ui("恢复此版本") : ui("保存当前版本")}</button>}
      </div>
    );
  }

  return (
    <div className="history-overlay">
      <div className="history-top">
        <button className="btn small" onClick={onClose} title={ui("返回文档")}>
          <I.chevronLeft size={14} /> {ui("返回文档")}
        </button>
        <b>{title}</b>
        <span className="muted">{ui("历史记录")}</span>
        <span className="flex1" />
        {sel && (
          <button className="btn primary" disabled={busy || !previewRevision} onClick={restore}>
            {ui("还原此历史记录")}
          </button>
        )}
      </div>
      <div className="history-main">
        <div className="history-doc">
          {docJson ? (
            <HistoryPreview docJson={docJson} diff={showDiff ? diff : new Map()} orderA={orderA} />
          ) : (
            <div className="panel-empty">{ui("选择一个版本以预览")}</div>
          )}
        </div>
        <div className="history-side">
          <div className="history-save">
            {naming ? (
              <>
                <input autoFocus placeholder={ui("版本名称（可选）")} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && save()} />
                <button className="btn primary small" onClick={save}>
                  {ui("保存")}
                </button>
              </>
            ) : (
              <button className="btn block" onClick={() => setNaming(true)}>
                <I.plus size={14} /> {ui("保存当前版本")}
              </button>
            )}
          </div>
          <div className="history-list">
            {groups.map(([day, vs]) => (
              <div key={day}>
                <div className="history-day">{day}</div>
                {vs.map((v) => (
                  <div key={v.seq} className={`history-item ${sel?.seq === v.seq ? "active" : ""}`} onClick={() => pick(v)}>
                    <div className="history-line1">
                      <span className="history-time">{hmTime(v.at)}</span>
                      {v.name && <span className="history-name">{v.name}</span>}
                    </div>
                    <div className="history-reason">{reasonText[v.reason] ?? v.reason}</div>
                    <div className="history-authors">
                      {(v.authors ?? []).filter(Boolean).map((a, i) => (
                        <span key={i} className={`author-chip ${a?.kind}`}>
                          <WhoAvatar who={a} size={16} /> <WhoName who={a} />
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ))}
            {versions.length === 0 && <div className="panel-empty">{ui("还没有历史版本")}</div>}
          </div>
          <div className="history-foot">
            <label className="switch-row">
              <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} />
              {ui("显示更改")}
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}

function withGhosts(doc: any, diff: Map<string, DiffEntry>, orderA: string[]): any {
  const content = [...(doc?.content ?? [])];
  const removed = [...diff.values()]
    .filter((d) => d.change === "removed" && (d.before ?? "").trim())
    .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
  if (!removed.length) return doc;
  const idsAt = () => content.map((n: any) => n.attrs?.["block-id"] ?? "");
  for (const d of removed) {
    const after = orderA.slice((d.pos ?? 0) + 1).find((id) => !diff.get(id) || diff.get(id)!.change !== "removed");
    const ids = idsAt();
    let at = after ? ids.indexOf(after) : -1;
    if (at === -1) at = content.length;
    content.splice(at, 0, {
      type: "paragraph",
      attrs: { "block-id": `ghost:${d.blockId}` },
      content: [{ type: "text", text: d.before ?? "", marks: [{ type: "strike" }] }],
    });
  }
  return { ...doc, content };
}

function HistoryPreview({ docJson, diff, orderA }: { docJson: any; diff: Map<string, DiffEntry>; orderA: string[] }) {
  const host = useRef<HTMLDivElement>(null);
  const content = useMemo(() => withGhosts(docJson, diff, orderA), [docJson, diff, orderA]);
  const editor = useEditor({ extensions: withViews(sharedExtensions() as any), editable: false, content }, [content]);
  useEffect(() => {
    host.current?.querySelectorAll("[data-block-id]").forEach((el) => {
      const bid = el.getAttribute("data-block-id") ?? "";
      el.classList.remove("diff-added", "diff-changed", "diff-moved", "diff-removed");
      if (bid.startsWith("ghost:")) return el.classList.add("diff-removed");
      const d = diff.get(bid);
      if (d?.change === "added") el.classList.add("diff-added");
      else if (d?.change === "changed") el.classList.add("diff-changed");
      else if (d?.change === "moved") el.classList.add("diff-moved");
    });
  });
  return (
    <div ref={host} className="history-prosemirror">
      <EditorContent editor={editor} />
    </div>
  );
}
