import { ui } from "./i18n";
// 评论里的 @人：输入 @ 弹出候选（在线协作者、改过这份表的人和 Bot、评论过的人、自己），选中后插入「@名字 」。

import { publicToken } from "./publicMode";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { mentionSpans } from "../shared/commentMentions.js";
import { request } from "./api";
import { Avatar, Popover } from "./ui";
import type { MentionTarget, Visitor } from "./types";
import type { WorkbookController } from "./workbook";

let visitor: Visitor | null = null;
let mePromise: Promise<Visitor | null | undefined> | null = null;
function loadMe(refresh = false) {
  if (publicToken) return Promise.resolve(null);
  if (refresh || !mePromise) {
    const pending = request<{ visitor: Visitor | null }>("api/me", { signal: AbortSignal.timeout(5000), cache: "no-store" }).then(
      (r) => r?.visitor === null || (r?.visitor?.id && r.visitor.kind) ? r.visitor : undefined,
      () => undefined,
    ).then((verified) => {
      if (mePromise === pending) {
        visitor = verified ?? null;
        if (verified === undefined) mePromise = null;
      }
      return verified;
    });
    mePromise = pending;
  }
  return mePromise;
}

export const getVisitor = () => visitor;
export const getMe = () => visitor?.label ?? ui("我");
export { loadMe };

export type Person = { name: string; hint: string; color?: string; account?: Visitor };

// 姓名只用于候选项搜索。授权和通知在选中账号时都要记录稳定的访客身份。
export function accountsNamed(ctl: WorkbookController, name: string, prior: Visitor[] = []) {
  const matches = new Map<string, Visitor>();
  for (const v of [ctl.doc.createdBy, ctl.doc.updatedBy, getVisitor(), ...ctl.presence.map((x) =>
    x.visitorId && { id: x.visitorId, label: x.name, kind: x.kind }), ...prior]) {
    if (v && v.id && v.label === name) matches.set(v.kind + "/" + v.id, v);
  }
  return [...matches.values()];
}

export const accountLabel = (v: Visitor) => (v.kind === "user" ? ui("用户") : v.kind === "bot" ? "Bot" : ui("会话")) + " · " + v.id;

export function peopleOf(ctl: WorkbookController): Person[] {
  const out = new Map<string, Person>();
  const add = (name: string | undefined, hint: string, color?: string) => {
    if (name && !out.has(name)) out.set(name, { name, hint, color });
  };
  for (const p of ctl.presence) add(p.name, p.kind === "bot" ? ui("Bot · 在线") : p.kind === "thread" ? ui("Agent · 在线") : ui("正在查看"), p.color);
  const by = ctl.doc.updatedBy;
  if (by) add(by.label, by.kind === "bot" ? ui("Bot · 最近修改") : by.kind === "thread" ? ui("Agent · 最近修改") : ui("最近修改"));
  if (ctl.doc.createdBy) add(ctl.doc.createdBy.label, ui("创建者"));
  for (const s of ctl.doc.sheets) for (const t of Object.values(s.comments)) for (const it of t.items) add(it.author, ui("评论过"));
  add("Agent", ui("让 Agent 处理（Agent 读取评论时能看到）"));
  if (visitor) add(visitor.label, ui("我"));
  return [...out.values()];
}

// 评论的候选项以账号去重，不能按名字合并成一个人。仍保留旧评论里的纯文字候选。
export function mentionPeople(ctl: WorkbookController): Person[] {
  const accounts = new Map<string, Person>();
  const names = new Set<string>();
  const add = (v: Visitor | undefined | null, hint: string, color?: string) => {
    if (!v?.id || !v.label?.trim()) return;
    const key = JSON.stringify([v.kind, v.id]);
    if (accounts.has(key)) return;
    const name = v.label.trim();
    names.add(name);
    accounts.set(key, { name, hint, color, account: { id: v.id, kind: v.kind, label: name } });
  };
  for (const p of ctl.presence) {
    if (p.visitorId) add({ id: p.visitorId, label: p.name, kind: p.kind }, p.kind === "bot" ? ui("Bot · 在线") : ui("正在查看"), p.color);
  }
  add(ctl.doc.createdBy, ui("创建者"));
  add(ctl.doc.updatedBy, ui("最近修改"));
  add(getVisitor(), ui("我"));
  for (const sheet of ctl.doc.sheets) for (const th of Object.values(sheet.comments)) for (const item of th.items) {
    if (item.by) add({ ...item.by, label: item.author }, ui("评论过"));
  }
  const list = [...accounts.values()];
  const counts = new Map<string, number>();
  for (const person of list) counts.set(person.name, (counts.get(person.name) ?? 0) + 1);
  for (const person of list) {
    if ((counts.get(person.name) ?? 0) > 1) person.hint = accountLabel(person.account!);
  }
  return [...list, ...peopleOf(ctl).filter((p) => !names.has(p.name))];
}

export function MentionText({
  value,
  onChange,
  onSubmit,
  identify,
  ctl,
  placeholder,
  multiline,
  autoFocus,
  className = "input",
  rows = 3,
}: {
  value: string;
  onChange: (v: string, target?: MentionTarget, caret?: number) => void;
  identify?: boolean;
  onSubmit?: () => void;
  ctl: WorkbookController;
  placeholder?: string;
  multiline?: boolean;
  autoFocus?: boolean;
  className?: string;
  rows?: number;
}) {
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const pickedCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pickedCaret.current === null || !ref.current) return;
    ref.current.focus();
    ref.current.setSelectionRange(pickedCaret.current, pickedCaret.current);
    pickedCaret.current = null;
  });
  const [q, setQ] = useState<{ word: string; start: number } | null>(null);
  const [idx, setIdx] = useState(0);
  useEffect(() => void loadMe(), []);
  const people = q ? (identify ? mentionPeople(ctl) : peopleOf(ctl)).filter((p) =>
    (p.name + " " + (p.account?.id ?? "")).toLowerCase().includes(q.word.toLowerCase())).slice(0, 8) : [];

  const sync = () => {
    const el = ref.current;
    if (!el || document.activeElement !== el) return;
    const pos = el.selectionStart ?? 0;
    const m = /@([^\s@]*)$/.exec(el.value.slice(0, pos));
    setQ(m ? { word: m[1], start: pos - m[1].length - 1 } : null);
    setIdx(0);
  };
  const pick = (p: Person) => {
    const el = ref.current!;
    const pos = el.selectionStart ?? value.length;
    const next = `${value.slice(0, q!.start)}@${p.name} ${value.slice(pos)}`;
    pickedCaret.current = q!.start + p.name.length + 2;
    onChange(next, p.account && { ...p.account, start: q!.start });
    setQ(null);
  };
  const keyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (people.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setIdx((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + people.length) % people.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(people[idx] ?? people[0]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setQ(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && onSubmit) {
      e.preventDefault();
      onSubmit();
    }
  };
  const props = {
    ref,
    className,
    value,
    placeholder,
    autoFocus,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement & HTMLInputElement>) => {
      onChange(e.target.value, undefined, e.target.selectionStart ?? undefined);
      requestAnimationFrame(sync);
    },
    onKeyDown: keyDown,
    onKeyUp: (e: React.KeyboardEvent) => !["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key) && sync(),
    onClick: sync,
    onBlur: () => setTimeout(() => setQ(null), 150),
  };
  return (
    <div className="mention-wrap" onClick={(e) => e.stopPropagation()}>
      {multiline ? <textarea {...props} rows={rows} /> : <input {...props} />}
      {people.length > 0 && ref.current && (
        <Popover anchor={ref.current} className="mention-popover" onClose={() => setQ(null)}>
        <div className="mention-list" role="listbox" aria-label={ui("选择提及的人")} onMouseDown={(e) => e.preventDefault()}>
          {people.map((p, i) => (
            <div key={p.account ? JSON.stringify([p.account.kind, p.account.id]) : p.name} role="option"
              aria-selected={i === idx} title={p.name + " · " + (p.account ? accountLabel(p.account) : p.hint)}
              className={`mention-item${i === idx ? " active" : ""}`} onMouseEnter={() => setIdx(i)} onClick={() => pick(p)}>
              <Avatar name={p.name} color={p.color} size={22} />
              <span className="mention-name">{p.name}</span>
              <span className="mention-hint">{p.hint}</span>
            </div>
          ))}
        </div>
        </Popover>
      )}
    </div>
  );
}

/** 评论正文：@名字 显示为蓝色 */
export function CommentBody({ text, targets }: { text: string; targets?: MentionTarget[] }) {
  const spans = mentionSpans(text, targets);
  if (!spans.length) return <>{text}</>;
  let pos = 0;
  const parts: React.ReactNode[] = [];
  for (const span of spans) {
    if (span.start > pos) parts.push(text.slice(pos, span.start));
    parts.push(<span key={span.start} className="mention" title={"id" in span ? accountLabel(span as MentionTarget) : undefined}>@{span.label}</span>);
    pos = span.start + span.label.length + 1;
  }
  return <>{parts}{text.slice(pos)}</>;
}
