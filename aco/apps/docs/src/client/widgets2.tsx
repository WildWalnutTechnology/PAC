import { memberName, ui, uiLocale, listSeparator } from "./i18n.js";
// 飞书「插入多样内容」第二批：同步块、日程卡片、OKR、信息收集；以及局部模板的保存与插入。

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { NodeViewWrapper, useEditor, EditorContent, type NodeViewProps } from "@tiptap/react";
import { Node as TNode, type Editor, type AnyExtension } from "@tiptap/core";

import { api, type DocMeta, type SyncedSource } from "./api.js";
import { SyncedSourceSession } from "./syncedSource.js";
import { I } from "./icons.js";
import { confirmDialog, Modal, Popover, toast, useEditable } from "./ui.js";
import { triggerBlobDownload } from "./io.js";

// 子编辑器的扩展由 extensions.ts 注入（避免 widgets2 ↔ extensions 循环引用）。
let viewExtensions: () => AnyExtension[] = () => [];
export function registerNestedExtensions(fn: () => AnyExtension[]) {
  viewExtensions = fn;
}

const rid = () => Math.random().toString(36).slice(2, 8);

function currentUser(editor: Editor): { id: string; label: string } {
  const caret = editor.extensionManager.extensions.find((e) => e.name === "collaborationCaret");
  const user = (caret?.options as any)?.user;
  return { id: String(user?.id ?? "local"), label: String(user?.name ?? ui("访客")) };
}

export function openDoc(id: string, blockId?: string | null) {
  window.dispatchEvent(new CustomEvent("pac-docs-open", { detail: { id, blockId: blockId ?? null } }));
}

// ---------- 同步块 ----------

const syncClipKey = () => "pac-docs-synced-clip:" +
  (document.querySelector<HTMLMetaElement>('meta[name="pac-docs-viewer"]')?.content || "dev");

export function readSyncClip(): { docId: string; blockId: string; title: string } | null {
  try {
    const v = JSON.parse(localStorage.getItem(syncClipKey()) ?? "null");
    return v?.docId && v?.blockId ? v : null;
  } catch {
    return null;
  }
}

export function copySyncClip(docId: string, blockId: string, title: string) {
  try {
    localStorage.setItem(syncClipKey(), JSON.stringify({ docId, blockId, title, at: Date.now() }));
  } catch {}
  toast(ui("已复制为同步块，在任意文档中输入“/同步块”粘贴"));
}

// 子编辑器只装一块：文档内容限定为单个块，回车拆分不会产生第二块。
const SingleDoc = TNode.create({ name: "doc", topNode: true, content: "block" });

function nestedExtensions(): AnyExtension[] {
  const exts = viewExtensions().map((ext) =>
    ext.name === "starterKit" ? (ext as any).configure({ document: false }) : ext,
  );
  return [SingleDoc, ...exts];
}

function SyncedBody({ source, editable, session, dirty }: {
  source: SyncedSource; editable: boolean; session?: SyncedSourceSession; dirty?: boolean;
}) {
  const editor = useEditor({
    extensions: nestedExtensions(),
    editable,
    content: { type: "doc", content: [source.node] },
    onUpdate: ({ editor: e, transaction }) => {
      if (!session || !transaction.docChanged || !e.isEditable) return;
      const node = e.getJSON().content?.[0];
      if (node) session.edit(node);
    },
    onFocus: () => session?.focus(),
    onBlur: () => session?.blur(),
  });
  // 源块在别处被改：没在这里编辑时同步过来。
  useEffect(() => {
    if (!editor || dirty || editor.isFocused) return;
    const now = JSON.stringify(editor.getJSON().content?.[0] ?? null);
    if (now === JSON.stringify(source.node)) return;
    editor.commands.setContent({ type: "doc", content: [source.node] }, { emitUpdate: false });
  }, [editor, source, dirty]);
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editor, editable]);
  return <EditorContent editor={editor} className="synced-body" />;
}

function SyncedPicker({ selfDocId, onPick }: { selfDocId: string | null; onPick: (p: { docId: string; blockId: string; title: string }) => void }) {
  const [docs, setDocs] = useState<DocMeta[]>([]);
  const [q, setQ] = useState("");
  const [doc, setDoc] = useState<DocMeta | null>(null);
  const [blocks, setBlocks] = useState<{ id: string; type: string; text: string }[] | null>(null);
  const clip = readSyncClip();
  useEffect(() => {
    api.listDocs().then((d) => setDocs(d.filter((x) => !x.trashedAt)), () => {});
  }, []);
  useEffect(() => {
    if (!doc) return;
    setBlocks(null);
    api.listBlocks(doc.id).then((b) => setBlocks(b.filter((x) => x.type !== "syncedBlock")), () => setBlocks([]));
  }, [doc]);
  const shown = docs.filter((d) => !q || (d.title || ui("未命名文档")).toLowerCase().includes(q.toLowerCase())).slice(0, 30);
  return (
    <div className="synced-picker">
      {clip && !doc && docs.some((d) => d.id === clip.docId) && (
        <button className="synced-clip" onClick={() => onPick(clip)}>
          <I.copy size={14} /> {ui("粘贴刚复制的同步块")}<span className="muted">{ui("（来自《{0}》）", clip.title || ui("未命名文档"))}</span>
        </button>
      )}
      {!doc ? (
        <>
          <div className="synced-picker-title">{ui("选择源文档")}</div>
          <input placeholder={ui("搜索文档")} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="synced-list">
            {shown.map((d) => (
              <button key={d.id} onClick={() => setDoc(d)}>
                <span className="synced-icon">{d.icon ?? <I.docBlue size={14} />}</span>
                {d.title || ui("未命名文档")}
                {d.id === selfDocId && <span className="muted small">{ui("（当前文档）")}</span>}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="synced-picker-title">
            <button className="icon-btn small" onClick={() => setDoc(null)} title={ui("返回")}><I.chevronLeft size={14} /></button>
            {ui("选择《{0}》中要同步的内容块", doc.title || ui("未命名文档"))}
          </div>
          <div className="synced-list">
            {blocks === null ? <div className="muted small">{ui("加载中…")}</div> : blocks.length === 0 ? <div className="muted small">{ui("没有可同步的内容块")}</div> : blocks.map((b) => (
              <button key={b.id} onClick={() => onPick({ docId: doc.id, blockId: b.id, title: doc.title })}>
                <span className="synced-type">{b.type}</span>
                <span className="synced-text">{b.text || ui("（无文字内容）")}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function SyncedBlockView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const { docId, blockId } = node.attrs as { docId: string; blockId: string };
  const editable = useEditable(editor);
  const session = useMemo(() => new SyncedSourceSession(docId, blockId), [docId, blockId]);
  const { source, newer, dirty, saving, error } = useSyncExternalStore(session.subscribe, session.snapshot);
  const selfDocId = useMemo(() => new URL(location.href).searchParams.get("doc"), []);
  useEffect(session.connect, [session]);

  const unsync = async () => {
    if (!source?.canCopy || dirty || saving || !editor.isEditable) return;
    const current = await api.getBlock(docId, blockId).catch(() => null);
    if (editor.isDestroyed || !editor.isEditable) return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    const active = editor.state.doc.nodeAt(pos);
    // 协同更新会重建节点对象。核对当前位置仍指向同一源块即可。
    if (!current?.canCopy || current.blockRevision !== source.blockRevision || session.snapshot().dirty ||
      active?.type.name !== "syncedBlock" || active.attrs.docId !== docId || active.attrs.blockId !== blockId) {
      void session.load();
      return toast(ui("源内容或复制权限有变化，请核对后再试"), "info");
    }
    const json = structuredClone(current.node);
    const strip = (n: any) => {
      if (n.attrs && "block-id" in n.attrs) n.attrs["block-id"] = null;
      if (n.marks) n.marks = n.marks.filter((mark: { type: string }) => mark.type !== "comment");
      (n.content ?? []).forEach(strip);
    };
    strip(json);
    editor.chain().focus().insertContentAt({ from: pos, to: pos + active.nodeSize }, json).run();
    toast(ui("已取消同步，内容已转为普通内容"));
  };

  const handleCopy = (e: React.ClipboardEvent) => {
    if (!source?.canCopy) {
      e.preventDefault();
      e.stopPropagation();
      toast(ui("源文档未开放复制权限"), "info");
    }
  };

  if (!docId || !blockId) {
    return (
      <NodeViewWrapper className={`synced-block empty ${selected ? "selected" : ""}`} data-synced-block="">
        <div className="synced-head" contentEditable={false}><I.sync size={14} /> {ui("同步块")}</div>
        {editable ? (
          <div contentEditable={false}>
            <SyncedPicker selfDocId={selfDocId} onPick={(p) => updateAttributes({ docId: p.docId, blockId: p.blockId })} />
          </div>
        ) : (
          <div className="embed-empty" contentEditable={false}>{ui("未选择同步内容")}</div>
        )}
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper className={`synced-block ${selected ? "selected" : ""}`} data-synced-block="">
      <div className="synced-head" contentEditable={false}>
        <I.sync size={14} />
        <span>{ui("同步自")}</span>
        <button className="synced-source" onClick={() => openDoc(docId, blockId)} title={ui("打开源文档")}>
          {ui("《{0}》", source ? source.title || ui("未命名文档") : ui("源文档"))}
        </button>
        {source && <span className={`muted small ${saving || dirty || !source.editable ? "visible" : ""}`} role="status">
          {saving ? ui("同步中…") : !source.editable ? ui("源文档只读") : dirty ? ui("尚未同步") : ui("在任意位置修改都会同步到所有引用处")}
        </span>}
        {editable && source?.canCopy && !dirty && !error && (
          <span className="synced-tools">
            <button className="btn small" onClick={unsync}>{ui("取消同步")}</button>
          </span>
        )}
      </div>
      <div className="synced-content" contentEditable={false} onCopyCapture={handleCopy} onCutCapture={handleCopy}
        data-export={!!source?.canExport && !dirty && !error}>
        {newer && dirty && <div className="sync-conflict">
          <strong>{ui("源内容已更新，下方保留了你的修改")}</strong>
          <details>
            <summary>{ui("对照最新内容")}</summary>
            <SyncedBody source={newer} editable={false} />
          </details>
          <div>
            <button className="btn small" onClick={async () => {
              if (await confirmDialog({ title: ui("使用最新内容？"), body: ui("将放弃此处尚未同步的修改。"), ok: ui("使用最新内容") })) session.useLatest();
            }}>{ui("使用最新内容")}</button>
            {editable && newer.editable && <button className="btn small" onClick={async () => {
              if (await confirmDialog({ title: ui("用你的修改替换源内容？"), body: ui("这会影响源文档和所有引用。如果对方再次修改，需要重新核对。"), ok: ui("替换源内容") })) {
                session.replaceLatest(newer.blockRevision);
              }
            }}>{ui("使用我的修改")}</button>}
          </div>
        </div>}
        {error && !newer && <div className="sync-failed" role="alert">
          {error}
          <button className="link-btn" onClick={dirty && source?.editable ? session.flush : session.load}>{ui("重试")}</button>
        </div>}
        {source ? (
          <SyncedBody key={docId + "/" + blockId} source={source} dirty={dirty} editable={editable && source.editable} session={session} />
        ) : !error && <div className="embed-empty">{ui("加载中…")}</div>}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 日程卡片 ----------

const pad = (n: number) => String(n).padStart(2, "0");
function toInput(iso: string, allDay: boolean) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return allDay ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const WEEK = ui("日一二三四五六");

export function eventTimeText(start: string, end: string, allDay: boolean) {
  const s = new Date(start);
  if (Number.isNaN(s.getTime())) return ui("未设置时间");
  const e = end ? new Date(end) : null;
  const day = (d: Date) => ui("{0}月{1}日 周{2}", d.getMonth() + 1, d.getDate(), WEEK[d.getDay()]);
  const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (allDay) return e && e.toDateString() !== s.toDateString() ? ui("{0} - {1}（全天）", day(s), day(e)) : ui("{0}（全天）", day(s));
  if (!e || Number.isNaN(e.getTime())) return `${day(s)} ${hm(s)}`;
  return e.toDateString() === s.toDateString() ? `${day(s)} ${hm(s)} - ${hm(e)}` : `${day(s)} ${hm(s)} - ${day(e)} ${hm(e)}`;
}

export function eventIcs(a: { title: string; start: string; end: string; allDay: boolean; location: string; note: string }) {
  const esc = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, "\\n");
  const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const s = new Date(a.start);
  const e = a.end ? new Date(a.end) : new Date(s.getTime() + (a.allDay ? 864e5 : 36e5));
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PAC Docs//CN", "BEGIN:VEVENT",
    `UID:${rid()}${Date.now()}@pac-docs`, `DTSTAMP:${utc(new Date())}`,
    a.allDay ? `DTSTART;VALUE=DATE:${date(s)}` : `DTSTART:${utc(s)}`,
    a.allDay ? `DTEND;VALUE=DATE:${date(new Date(e.getTime() + (e.toDateString() === s.toDateString() ? 864e5 : 0)))}` : `DTEND:${utc(e)}`,
    `SUMMARY:${esc(a.title || ui("日程"))}`,
    ...(a.location ? [`LOCATION:${esc(a.location)}`] : []),
    ...(a.note ? [`DESCRIPTION:${esc(a.note)}`] : []),
    "END:VEVENT", "END:VCALENDAR",
  ];
  return lines.join("\r\n");
}

export function EventBlockView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const a = node.attrs as { title: string; start: string; end: string; allDay: boolean; location: string; attendees: { id: string; label: string }[]; note: string };
  const [edit, setEdit] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState({ ...a, attendeesText: "" });
  const box = useRef<HTMLDivElement>(null);
  const editable = useEditable(editor);
  useEffect(() => {
    if (!a.start && editable && box.current && editor.isFocused) setEdit(box.current);
  }, []);
  useEffect(() => setDraft({ ...a, attendeesText: (a.attendees ?? []).map((x) => x.label).join(listSeparator) }), [edit]);
  const s = a.start ? new Date(a.start) : null;
  const valid = s && !Number.isNaN(s.getTime());
  const past = valid && new Date(a.end || a.start).getTime() < Date.now();
  const commit = () => {
    const parse = (v: string) => (v ? new Date(draft.allDay && v.length === 10 ? `${v}T00:00` : v) : null);
    const st = parse(draft.start);
    if (!st || Number.isNaN(st.getTime())) {
      toast(ui("请选择开始时间"), "error");
      return;
    }
    const en = parse(draft.end);
    if (en && en.getTime() < st.getTime()) {
      toast(ui("结束时间不能早于开始时间"), "error");
      return;
    }
    const attendees = draft.attendeesText.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean).slice(0, 50).map((label) => ({ id: label, label }));
    updateAttributes({
      title: draft.title.trim(), start: st.toISOString(), end: en && !Number.isNaN(en.getTime()) ? en.toISOString() : "",
      allDay: draft.allDay, location: draft.location.trim(), attendees, note: draft.note.trim(),
    });
    setEdit(null);
  };
  const download = () => {
    triggerBlobDownload(new Blob([eventIcs(a)], { type: "text/calendar" }), `${a.title || ui("日程")}.ics`);
    toast(ui("已开始下载日程文件"));
  };
  return (
    <NodeViewWrapper className={`event-block ${selected ? "selected" : ""} ${past ? "past" : ""}`} data-event-block="">
      <div ref={box} className="event-card" contentEditable={false}>
        <div className="event-date">
          {valid ? (
            <>
              <span className="event-month">{ui("{0}月", s!.getMonth() + 1)}</span>
              <span className="event-day">{s!.getDate()}</span>
            </>
          ) : <I.calendar size={22} />}
        </div>
        <div className="event-main">
          <div className="event-title">{a.title || ui("未命名日程")}</div>
          <div className="event-line"><I.clock size={13} /> {valid ? eventTimeText(a.start, a.end, a.allDay) : ui("未设置时间")}</div>
          {a.location && <div className="event-line"><I.pin size={13} /> {a.location}</div>}
          {a.attendees?.length > 0 && <div className="event-line"><I.user size={13} /> {a.attendees.map((x) => x.label).join(listSeparator)}</div>}
          {a.note && <div className="event-note">{a.note}</div>}
        </div>
        <div className="event-actions">
          {valid && <button className="btn small" onClick={download} title={ui("下载 .ics，导入系统日历")}>{ui("添加到日历")}</button>}
          {editable && <button className="icon-btn small" title={ui("编辑日程")} onClick={(e) => setEdit(e.currentTarget)}><I.edit size={14} /></button>}
        </div>
      </div>
      {edit && (
        <Popover anchor={edit} onClose={() => setEdit(null)}>
          <div className="widget-form wide">
            <label>{ui("日程标题")}<input autoFocus value={draft.title} maxLength={80} placeholder={ui("如：需求评审会")} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
            <label className="inline"><input type="checkbox" checked={draft.allDay} onChange={(e) => setDraft({ ...draft, allDay: e.target.checked, start: toInput(draft.start, e.target.checked), end: toInput(draft.end, e.target.checked) })} /> {ui("全天")}</label>
            <div className="widget-form-two">
              <label>{ui("开始")}<input type={draft.allDay ? "date" : "datetime-local"} value={toInput(draft.start, draft.allDay) || draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></label>
              <label>{ui("结束")}<input type={draft.allDay ? "date" : "datetime-local"} value={toInput(draft.end, draft.allDay) || draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} /></label>
            </div>
            <label>{ui("地点")}<input value={draft.location} maxLength={120} onChange={(e) => setDraft({ ...draft, location: e.target.value })} /></label>
            <label>{ui("参与人")}<input value={draft.attendeesText} placeholder={ui("多个名字用顿号或逗号分隔")} onChange={(e) => setDraft({ ...draft, attendeesText: e.target.value })} /></label>
            <label>{ui("备注")}<textarea rows={2} value={draft.note} maxLength={500} onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></label>
            <div className="widget-form-foot"><button className="btn primary small" onClick={commit}>{ui("确定")}</button></div>
          </div>
        </Popover>
      )}
    </NodeViewWrapper>
  );
}

// ---------- OKR ----------

type KR = { id: string; text: string; progress: number };
type Objective = { id: string; text: string; krs: KR[] };

export function okrProgress(objectives: Objective[]) {
  const per = objectives.map((o) => (o.krs.length ? Math.round(o.krs.reduce((s, k) => s + (k.progress || 0), 0) / o.krs.length) : 0));
  const total = per.length ? Math.round(per.reduce((a, b) => a + b, 0) / per.length) : 0;
  return { per, total };
}

export function OkrBlockView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const { period, owner, objectives } = node.attrs as { period: string; owner: string; objectives: Objective[] };
  const editable = useEditable(editor);
  const list: Objective[] = objectives?.length ? objectives : [];
  const { per, total } = okrProgress(list);
  const set = (next: Objective[]) => updateAttributes({ objectives: next });
  const patchO = (id: string, p: Partial<Objective>) => set(list.map((o) => (o.id === id ? { ...o, ...p } : o)));
  const patchK = (oid: string, kid: string, p: Partial<KR>) =>
    set(list.map((o) => (o.id === oid ? { ...o, krs: o.krs.map((k) => (k.id === kid ? { ...k, ...p } : k)) } : o)));
  useEffect(() => {
    if (!objectives?.length && editable) {
      updateAttributes({
        period: period || `${new Date().getFullYear()} Q${Math.floor(new Date().getMonth() / 3) + 1}`,
        objectives: [{ id: rid(), text: "", krs: [{ id: rid(), text: "", progress: 0 }] }],
      });
    }
  }, []);
  const tone = (p: number) => (p >= 70 ? "good" : p >= 30 ? "mid" : "low");
  return (
    <NodeViewWrapper className={`okr-block ${selected ? "selected" : ""}`} data-okr-block="">
      <div className="okr-card" contentEditable={false}>
        <div className="okr-head">
          <span className="okr-badge">OKR</span>
          {editable ? (
            <input className="okr-period" value={period} placeholder={ui("周期，如 2026 Q1")} onChange={(e) => updateAttributes({ period: e.target.value })} />
          ) : <span className="okr-period">{period}</span>}
          {editable ? (
            <input className="okr-owner" value={owner} placeholder={ui("负责人")} onChange={(e) => updateAttributes({ owner: e.target.value })} />
          ) : owner ? <span className="okr-owner">{owner}</span> : null}
          <span className="okr-total">{ui("整体进度")} <b className={tone(total)}>{total}%</b></span>
        </div>
        {list.map((o, i) => (
          <div key={o.id} className="okr-o">
            <div className="okr-o-row">
              <span className="okr-tag o">O{i + 1}</span>
              {editable ? (
                <input className="okr-text strong" value={o.text} placeholder={ui("目标（Objective）")} onChange={(e) => patchO(o.id, { text: e.target.value })} />
              ) : <span className="okr-text strong">{o.text || ui("未填写目标")}</span>}
              <span className={`okr-pct ${tone(per[i])}`}>{per[i]}%</span>
              {editable && list.length > 1 && (
                <button className="icon-btn small" title={ui("删除目标")} onClick={() => set(list.filter((x) => x.id !== o.id))}><I.close size={12} /></button>
              )}
            </div>
            {o.krs.map((k, j) => (
              <div key={k.id} className="okr-kr-row">
                <span className="okr-tag kr">KR{j + 1}</span>
                {editable ? (
                  <input className="okr-text" value={k.text} placeholder={ui("关键结果（Key Result）")} onChange={(e) => patchK(o.id, k.id, { text: e.target.value })} />
                ) : <span className="okr-text">{k.text || ui("未填写关键结果")}</span>}
                <span className="okr-bar"><span className={tone(k.progress)} style={{ width: `${k.progress}%` }} /></span>
                {editable ? (
                  <input className="okr-num" type="number" min={0} max={100} value={k.progress}
                    onChange={(e) => patchK(o.id, k.id, { progress: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
                ) : <span className="okr-num">{k.progress}%</span>}
                {editable && o.krs.length > 1 && (
                  <button className="icon-btn small" title={ui("删除关键结果")} onClick={() => patchO(o.id, { krs: o.krs.filter((x) => x.id !== k.id) })}><I.close size={12} /></button>
                )}
              </div>
            ))}
            {editable && (
              <button className="link-btn okr-add" onClick={() => patchO(o.id, { krs: [...o.krs, { id: rid(), text: "", progress: 0 }] })}>
                <I.plus size={12} /> {ui("添加关键结果")}
              </button>
            )}
          </div>
        ))}
        {editable && (
          <button className="link-btn okr-add" onClick={() => set([...list, { id: rid(), text: "", krs: [{ id: rid(), text: "", progress: 0 }] }])}>
            <I.plus size={12} /> {ui("添加目标")}
          </button>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 信息收集 ----------

type QType = "text" | "textarea" | "single" | "multi" | "date" | "number";
type Question = { id: string; label: string; type: QType; options?: string[]; required?: boolean };
type Response = { id: string; by: { id: string; label: string }; at: string; values: Record<string, string | string[]> };

const QTYPES: [QType, string][] = [["text", ui("单行文本")], ["textarea", ui("多行文本")], ["single", ui("单选")], ["multi", ui("多选")], ["date", ui("日期")], ["number", ui("数字")]];

export function formCsv(questions: Question[], responses: Response[], anonymous: boolean) {
  const cell = (v: unknown) => {
    const s = Array.isArray(v) ? v.join(listSeparator) : String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = [...(anonymous ? [] : [ui("提交人")]), ui("提交时间"), ...questions.map((q) => q.label)];
  const rows = responses.map((r) => [...(anonymous ? [] : [r.by.label]), r.at, ...questions.map((q) => r.values[q.id])]);
  return [head, ...rows].map((row) => row.map(cell).join(",")).join("\n");
}

function FormSetup({ init, onSave, onCancel }: {
  init: { title: string; description: string; questions: Question[]; anonymous: boolean };
  onSave: (v: { title: string; description: string; questions: Question[]; anonymous: boolean }) => void;
  onCancel?: () => void;
}) {
  const [d, setD] = useState(init);
  const setQ = (id: string, p: Partial<Question>) => setD({ ...d, questions: d.questions.map((q) => (q.id === id ? { ...q, ...p } : q)) });
  return (
    <div className="form-setup">
      <input className="form-title-input" autoFocus placeholder={ui("信息收集标题")} value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
      <input placeholder={ui("说明（可选）")} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} />
      {d.questions.map((q, i) => (
        <div key={q.id} className="form-q-edit">
          <div className="form-q-row">
            <span className="muted small">{i + 1}.</span>
            <input placeholder={ui("问题")} value={q.label} onChange={(e) => setQ(q.id, { label: e.target.value })} />
            <select value={q.type} onChange={(e) => setQ(q.id, { type: e.target.value as QType, options: ["single", "multi"].includes(e.target.value) ? (q.options?.length ? q.options : [ui("选项 1"), ui("选项 2")]) : undefined })}>
              {QTYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <label className="inline small"><input type="checkbox" checked={!!q.required} onChange={(e) => setQ(q.id, { required: e.target.checked })} />{ui("必填")}</label>
            {d.questions.length > 1 && (
              <button className="icon-btn small" title={ui("删除问题")} onClick={() => setD({ ...d, questions: d.questions.filter((x) => x.id !== q.id) })}><I.close size={12} /></button>
            )}
          </div>
          {(q.type === "single" || q.type === "multi") && (
            <textarea rows={2} className="form-options" placeholder={ui("每行一个选项")} value={(q.options ?? []).join("\n")}
              onChange={(e) => setQ(q.id, { options: e.target.value.split("\n") })} />
          )}
        </div>
      ))}
      <button className="link-btn" onClick={() => setD({ ...d, questions: [...d.questions, { id: rid(), label: "", type: "text" }] })}>
        <I.plus size={12} /> {ui("添加问题")}
      </button>
      <div className="poll-setup-foot">
        <label><input type="checkbox" checked={d.anonymous} onChange={(e) => setD({ ...d, anonymous: e.target.checked })} /> {ui("匿名收集")}</label>
        <span className="grow" />
        {onCancel && <button className="btn small" onClick={onCancel}>{ui("取消")}</button>}
        <button className="btn primary small" onClick={() => {
          const questions = d.questions
            .map((q) => ({ ...q, label: q.label.trim(), options: q.options?.map((o) => o.trim()).filter(Boolean) }))
            .filter((q) => q.label);
          if (!questions.length) {
            toast(ui("至少需要一个问题"), "error");
            return;
          }
          if (questions.some((q) => (q.type === "single" || q.type === "multi") && !(q.options?.length))) {
            toast(ui("单选、多选题至少需要一个选项"), "error");
            return;
          }
          onSave({ ...d, title: d.title.trim(), questions });
        }}>{ui("完成")}</button>
      </div>
    </div>
  );
}

export function FormBlockView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const a = node.attrs as { title: string; description: string; questions: Question[]; responses: Response[]; closed: boolean; anonymous: boolean };
  const editable = useEditable(editor);
  const me = currentUser(editor);
  const responses = a.responses ?? [];
  const mine = responses.find((r) => r.by.id === me.id);
  const [setup, setSetup] = useState(!a.questions?.length);
  const [view, setView] = useState<"fill" | "results">("fill");
  const [values, setValues] = useState<Record<string, string | string[]>>(mine?.values ?? {});
  const [editing, setEditing] = useState(!mine);
  useEffect(() => {
    if (mine && !editing) setValues(mine.values);
  }, [mine?.at]);

  if (setup && editable) {
    return (
      <NodeViewWrapper className={`form-block ${selected ? "selected" : ""}`} data-form-block="">
        <div className="form-card" contentEditable={false}>
          <FormSetup
            init={{ title: a.title, description: a.description, anonymous: a.anonymous, questions: a.questions?.length ? a.questions : [{ id: rid(), label: ui("姓名"), type: "text", required: true }, { id: rid(), label: "", type: "single", options: [ui("选项 1"), ui("选项 2")] }] }}
            onCancel={a.questions?.length ? () => setSetup(false) : undefined}
            onSave={(v) => {
              updateAttributes(v);
              setSetup(false);
            }}
          />
        </div>
      </NodeViewWrapper>
    );
  }

  const submit = () => {
    for (const q of a.questions) {
      const v = values[q.id];
      if (q.required && (v === undefined || v === "" || (Array.isArray(v) && !v.length))) {
        toast(ui("请填写「{0}」", q.label), "error");
        return;
      }
    }
    const entry: Response = { id: mine?.id ?? rid(), by: me, at: new Date().toISOString(), values };
    updateAttributes({ responses: [...responses.filter((r) => r.by.id !== me.id), entry] });
    setEditing(false);
    toast(mine ? ui("已更新回答") : ui("提交成功"));
  };
  const exportCsv = () => {
    triggerBlobDownload(
      new Blob([`\uFEFF${formCsv(a.questions, responses, a.anonymous)}`], { type: "text/csv;charset=utf-8" }),
      `${a.title || ui("信息收集")}.csv`,
    );
    toast(ui("已开始下载 CSV"));
  };
  const field = (q: Question) => {
    const v = values[q.id];
    const set = (nv: string | string[]) => setValues({ ...values, [q.id]: nv });
    const disabled = !editing || a.closed;
    switch (q.type) {
      case "textarea":
        return <textarea rows={3} disabled={disabled} value={(v as string) ?? ""} onChange={(e) => set(e.target.value)} />;
      case "single":
        return (
          <div className="form-choices">
            {(q.options ?? []).map((o) => (
              <label key={o}><input type="radio" disabled={disabled} name={`${node.attrs["block-id"]}-${q.id}`} checked={v === o} onChange={() => set(o)} /> {o}</label>
            ))}
          </div>
        );
      case "multi": {
        const arr = Array.isArray(v) ? v : [];
        return (
          <div className="form-choices">
            {(q.options ?? []).map((o) => (
              <label key={o}><input type="checkbox" disabled={disabled} checked={arr.includes(o)} onChange={(e) => set(e.target.checked ? [...arr, o] : arr.filter((x) => x !== o))} /> {o}</label>
            ))}
          </div>
        );
      }
      case "date":
        return <input type="date" disabled={disabled} value={(v as string) ?? ""} onChange={(e) => set(e.target.value)} />;
      case "number":
        return <input type="number" disabled={disabled} value={(v as string) ?? ""} onChange={(e) => set(e.target.value)} />;
      default:
        return <input disabled={disabled} value={(v as string) ?? ""} onChange={(e) => set(e.target.value)} />;
    }
  };
  return (
    <NodeViewWrapper className={`form-block ${selected ? "selected" : ""}`} data-form-block="">
      <div className="form-card" contentEditable={false}>
        <div className="form-head">
          <I.form size={16} />
          <span className="form-title">{a.title || ui("信息收集")}</span>
          <span className="poll-tag">{ui("回答数：{0}", responses.length)}{a.anonymous ? " " + ui("· 匿名") : ""}{a.closed ? " " + ui("· 已停止收集") : ""}</span>
          <span className="seg form-tabs">
            <button className={view === "fill" ? "on" : ""} onClick={() => setView("fill")}>{ui("填写")}</button>
            <button className={view === "results" ? "on" : ""} onClick={() => setView("results")}>{ui("结果")}</button>
          </span>
          {editable && (
            <span className="poll-tools">
              <button className="icon-btn small" title={ui("编辑问题")} onClick={() => setSetup(true)}><I.edit size={13} /></button>
              <button className="btn small" onClick={() => updateAttributes({ closed: !a.closed })}>{a.closed ? ui("重新收集") : ui("停止收集")}</button>
            </span>
          )}
        </div>
        {a.description && <div className="form-desc">{a.description}</div>}
        {view === "fill" ? (
          <div className="form-fill">
            {a.questions.map((q, i) => (
              <div key={q.id} className="form-q">
                <div className="form-q-label">{i + 1}. {q.label}{q.required && <span className="req">*</span>}</div>
                {field(q)}
              </div>
            ))}
            <div className="form-foot">
              {a.closed ? (
                <span className="muted small">{ui("已停止收集")}</span>
              ) : editing ? (
                <>
                  {mine && <button className="btn small" onClick={() => { setValues(mine.values); setEditing(false); }}>{ui("取消")}</button>}
                  <button className="btn primary small" onClick={submit}>{mine ? ui("更新回答") : ui("提交")}</button>
                </>
              ) : (
                <>
                  <span className="muted small">{ui("已于 {0} 提交", new Date(mine!.at).toLocaleString(uiLocale))}</span>
                  <button className="btn small" onClick={() => setEditing(true)}>{ui("修改回答")}</button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="form-results">
            {responses.length === 0 ? (
              <div className="muted small">{ui("还没有人提交")}</div>
            ) : (
              <>
                <div className="form-table-wrap">
                  <table className="form-table">
                    <thead>
                      <tr>
                        {!a.anonymous && <th>{ui("提交人")}</th>}
                        <th>{ui("提交时间")}</th>
                        {a.questions.map((q) => <th key={q.id}>{q.label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {responses.map((r) => (
                        <tr key={r.id}>
                          {!a.anonymous && <td>{memberName(r.by)}</td>}
                          <td>{new Date(r.at).toLocaleString(uiLocale)}</td>
                          {a.questions.map((q) => {
                            const v = r.values[q.id];
                            return <td key={q.id}>{Array.isArray(v) ? v.join(listSeparator) : v ?? ""}</td>;
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <button className="btn small" onClick={exportCsv}><I.download size={13} /> {ui("导出 CSV")}</button>
              </>
            )}
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 局部模板 ----------

type Snippet = { id: string; name: string; content: any[]; createdAt: string; createdBy?: { label: string } | null };

function mountModal(render: (close: () => void) => React.ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    root.unmount();
    host.remove();
  };
  root.render(render(close));
}

function SaveSnippet({ count, onSave, onClose }: { count: number; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSave(name.trim());
      onClose();
    } catch (e) {
      toast(ui("保存失败：{0}", e instanceof Error ? e.message : e), "error");
      setBusy(false);
    }
  };
  return (
    <Modal title={ui("保存为模板")} onClose={onClose} width={420}
      footer={<><button className="btn" onClick={onClose}>{ui("取消")}</button><button className="btn primary" disabled={!name.trim() || busy} onClick={go}>{ui("保存")}</button></>}>
      <div className="snippet-save">
        <div className="muted small">{ui("将所选的 {0} 个内容块保存为模板，之后可在任意文档中输入“/模板”插入。", count)}</div>
        <input autoFocus maxLength={60} placeholder={ui("模板名称，如：会议纪要结构")} value={name}
          onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} />
      </div>
    </Modal>
  );
}

export function saveSnippetDialog(content: any[]) {
  mountModal((close) => (
    <SaveSnippet count={content.length} onClose={close} onSave={async (name) => {
      await api.addSnippet(name, content);
      toast(ui("已保存为模板"));
    }} />
  ));
}

function SnippetPicker({ onPick, onClose }: { onPick: (s: Snippet) => void; onClose: () => void }) {
  const [list, setList] = useState<Snippet[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    api.listSnippets().then(setList, () => setList([]));
  }, []);
  const shown = (list ?? []).filter((s) => !q || s.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal title={ui("局部模板")} onClose={onClose} width={520}>
      <div className="snippet-picker">
        <input autoFocus placeholder={ui("搜索模板")} value={q} onChange={(e) => setQ(e.target.value)} />
        {list === null ? (
          <div className="muted small">{ui("加载中…")}</div>
        ) : shown.length === 0 ? (
          <div className="snippet-empty muted small">{ui("还没有模板。选中若干内容块后，在块菜单中选择“保存为模板”。")}</div>
        ) : (
          <div className="snippet-list">
            {shown.map((s) => (
              <div key={s.id} className="snippet-item">
                <button className="snippet-main" onClick={() => onPick(s)}>
                  <I.template size={16} />
                  <span className="snippet-name">{s.name}</span>
                  <span className="muted small">{ui("内容块数：{0}", s.content.length)}{s.createdBy?.label ? ` · ${s.createdBy.label}` : ""}</span>
                </button>
                <button className="icon-btn small" title={ui("删除模板")} onClick={async () => {
                  await api.deleteSnippet(s.id);
                  setList((l) => (l ?? []).filter((x) => x.id !== s.id));
                }}><I.trash size={13} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function openSnippetPicker(editor: Editor, at: number) {
  mountModal((close) => (
    <SnippetPicker onClose={close} onPick={(s) => {
      close();
      editor.chain().focus().insertContentAt(at, s.content).run();
      toast(ui("已插入「{0}」", s.name));
    }} />
  ));
}
