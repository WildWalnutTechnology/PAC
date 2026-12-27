import { ui } from "./i18n.js";
// 飞书「文档小组件」第三批：目录导航、时间轴、词条助手（含正文标注）、飞书快译；
// 以及批量设置格式、文字排版助手两个对话框。

import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { Extension, type Editor, type Range } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { createPacAppBridge } from "@t3tools/pac-app-sdk/browser";
import { copyText } from "./io.js";
import { revealBlock, showAnchor } from "./plugins.js";

import {
  collectHeadings,
  outlineNumbers,
  findTermMatches,
  inlineText,
  typesetScan,
  typesetApply,
  TYPESET_RULES,
  EMPTY_PARAS_RULE,
  BATCH_TARGETS,
  batchTargets,
  applyBatchFormat,
  translateMarkdown,
  TRANSLATE_LANGS,
  langName,
} from "../shared/nodes2.js";
import { I } from "./icons.js";
import { Modal, toast, useEditable } from "./ui.js";
import { FONT_COLORS, BG_COLORS_LIGHT } from "./data.js";
import type { MenuItem } from "./suggestion.js";
import "./widgets3.css";

const rid = () => Math.random().toString(36).slice(2, 8);

// 刚插入的块：光标就停在它后面。只对插入的人自动填示例，协作者收到同步时不填。
function justInserted(editor: Editor, getPos: NodeViewProps["getPos"], size: number) {
  const pos = getPos();
  if (typeof pos !== "number" || !editor.isFocused) return false;
  const { from } = editor.state.selection;
  return from >= pos && from <= pos + size + 1;
}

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

// 文档内容变化（本地或协作者）时重新计算；同一帧内合并。
function useDocValue<T>(editor: Editor, compute: (doc: PMNode) => T, deps: unknown[]): T {
  const [value, setValue] = useState(() => compute(editor.state.doc));
  useEffect(() => {
    let raf = 0;
    const refresh = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!editor.isDestroyed) setValue(compute(editor.state.doc));
      });
    };
    const onTr = ({ transaction }: { transaction: { docChanged: boolean } }) => transaction.docChanged && refresh();
    refresh();
    editor.on("transaction", onTr);
    return () => {
      cancelAnimationFrame(raf);
      editor.off("transaction", onTr);
    };
  }, [editor, ...deps]);
  return value;
}

// 和 DocEditor.scrollToBlock 一样（那边会引入 extensions → 这里，避免循环引用，就在编辑器内查找）。
function jumpToBlock(editor: Editor, blockId: string) {
  const el = revealBlock(editor.view, blockId);
  if (!el) return;
  showAnchor(el, true, "start");
}

// ---------- 目录导航 ----------

export function TocBlockView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const { title, maxLevel, numbered } = node.attrs as { title: string; maxLevel: number; numbered: boolean };
  const editable = useEditable(editor);
  const max = Math.min(6, Math.max(1, Number(maxLevel) || 3));
  const heads = useDocValue(editor, (doc) => collectHeadings(doc, max) as { id: string | null; level: number; text: string }[], [max]);
  const nums = numbered ? outlineNumbers(heads.map((h) => h.level)) : [];
  const min = heads.length ? Math.min(...heads.map((h) => h.level)) : 1;
  return (
    <NodeViewWrapper className={`toc-block ${selected ? "selected" : ""}`} data-toc-block="">
      <div className="tocw-card" contentEditable={false}>
        <div className="tocw-head">
          <I.toc size={15} />
          {editable ? (
            <input className="tocw-title" value={title} maxLength={40} placeholder={ui("目录")} onChange={(e) => updateAttributes({ title: e.target.value })} />
          ) : <span className="tocw-title">{title || ui("目录")}</span>}
          {editable && (
            <span className="tocw-settings w3-edit-only">
              <select value={max} title={ui("显示的标题层级")} onChange={(e) => updateAttributes({ maxLevel: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5, 6].map((l) => <option key={l} value={l}>{ui("显示到第{0}级标题", l)}</option>)}
              </select>
              <label className="inline small"><input type="checkbox" checked={!!numbered} onChange={(e) => updateAttributes({ numbered: e.target.checked })} /> {ui("显示编号")}</label>
            </span>
          )}
        </div>
        {heads.length === 0 ? (
          <div className="tocw-empty muted small">{ui("在正文中添加标题后，这里会自动生成目录")}</div>
        ) : (
          <nav className="tocw-list">
            {heads.map((h, i) => (
              <button
                key={`${h.id ?? i}-${i}`}
                className={`tocw-item l${h.level - min}`}
                style={{ paddingLeft: 8 + (h.level - min) * 18 }}
                title={h.text}
                onClick={() => h.id && jumpToBlock(editor, h.id)}
              >
                {numbered && <span className="tocw-num">{nums[i]}</span>}
                <span className="tocw-text">{h.text}</span>
              </button>
            ))}
          </nav>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 时间轴 ----------

type TLEvent = { id: string; date: string; title: string; desc: string; color: string };

const TL_COLORS: [string, string, string][] = [
  ["blue", "#3370ff", ui("蓝")],
  ["green", "#2ea121", ui("绿")],
  ["orange", "#ff8800", ui("橙")],
  ["red", "#f54a45", ui("红")],
  ["purple", "#7f3bf5", ui("紫")],
  ["gray", "#8f959e", ui("灰")],
];
const tlColor = (c: string) => TL_COLORS.find(([k]) => k === c)?.[1] ?? "#3370ff";

function seedEvents(): TLEvent[] {
  const d = new Date();
  const iso = (add: number) => {
    const x = new Date(d.getTime() + add * 864e5);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  };
  return [
    { id: rid(), date: iso(0), title: ui("项目启动"), desc: ui("明确目标与分工"), color: "blue" },
    { id: rid(), date: iso(14), title: ui("方案评审"), desc: "", color: "orange" },
    { id: rid(), date: iso(30), title: ui("正式上线"), desc: "", color: "green" },
  ];
}

export function TimelineBlockView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const a = node.attrs as { title: string; layout: string; events: TLEvent[] };
  const editable = useEditable(editor);
  const events: TLEvent[] = Array.isArray(a.events) ? a.events : [];
  const horizontal = a.layout === "horizontal";
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => {
    if (!events.length && editable && justInserted(editor, getPos, node.nodeSize)) updateAttributes({ events: seedEvents() });
  }, []);
  const set = (next: TLEvent[]) => updateAttributes({ events: next });
  const patch = (id: string, p: Partial<TLEvent>) => set(events.map((e) => (e.id === id ? { ...e, ...p } : e)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= events.length) return;
    const next = [...events];
    [next[i], next[j]] = [next[j], next[i]];
    set(next);
  };
  const add = () => {
    const e: TLEvent = { id: rid(), date: "", title: "", desc: "", color: TL_COLORS[events.length % TL_COLORS.length][0] };
    set([...events, e]);
    setEditing(e.id);
  };
  const sortByDate = () => set([...events].sort((x, y) => (x.date || "￿").localeCompare(y.date || "￿")));
  return (
    <NodeViewWrapper className={`timeline-block ${selected ? "selected" : ""}`} data-timeline-block="">
      <div className="timeline-card" contentEditable={false}>
        <div className="timeline-head">
          <I.timeline size={15} />
          {editable ? (
            <input className="timeline-title" value={a.title} maxLength={60} placeholder={ui("时间轴标题")} onChange={(e) => updateAttributes({ title: e.target.value })} />
          ) : a.title ? <span className="timeline-title">{a.title}</span> : null}
          <span className="grow" />
          {editable && (
            <span className="timeline-tools w3-edit-only">
              <span className="seg">
                <button className={!horizontal ? "on" : ""} onClick={() => updateAttributes({ layout: "vertical" })}>{ui("纵向")}</button>
                <button className={horizontal ? "on" : ""} onClick={() => updateAttributes({ layout: "horizontal" })}>{ui("横向")}</button>
              </span>
              {events.length > 1 && <button className="btn small" onClick={sortByDate}>{ui("按日期排序")}</button>}
            </span>
          )}
        </div>
        {events.length === 0 && <div className="muted small timeline-empty">{ui("还没有事件")}</div>}
        <div className={`timeline-track ${horizontal ? "horizontal" : "vertical"}`}>
          {events.map((e, i) => (
            <div key={e.id} className={`timeline-item ${editing === e.id ? "editing" : ""}`} style={{ ["--tl" as any]: tlColor(e.color) }}>
              <span className="timeline-dot" />
              <div className="timeline-body">
                {editable && editing === e.id ? (
                  <div className="timeline-form">
                    <input value={e.date} placeholder={ui("日期，如 2026-03-01 或 第一季度")} maxLength={40} onChange={(ev) => patch(e.id, { date: ev.target.value })} />
                    <input autoFocus value={e.title} placeholder={ui("事件标题")} maxLength={80} onChange={(ev) => patch(e.id, { title: ev.target.value })} />
                    <textarea rows={2} value={e.desc} placeholder={ui("描述（可选）")} maxLength={500} onChange={(ev) => patch(e.id, { desc: ev.target.value })} />
                    <div className="timeline-form-foot">
                      <span className="timeline-colors">
                        {TL_COLORS.map(([k, hex, name]) => (
                          <button key={k} title={name} className={`timeline-swatch ${e.color === k ? "on" : ""}`} style={{ background: hex }} onClick={() => patch(e.id, { color: k })} />
                        ))}
                      </span>
                      <span className="grow" />
                      <button className="btn primary small" onClick={() => setEditing(null)}>{ui("完成")}</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="timeline-date">{e.date || ui("未设置日期")}</div>
                    <div className="timeline-title-text">{e.title || ui("未命名事件")}</div>
                    {e.desc && <div className="timeline-desc">{e.desc}</div>}
                  </>
                )}
                {editable && editing !== e.id && (
                  <span className="timeline-item-tools w3-edit-only">
                    <button className="icon-btn small" title={horizontal ? ui("左移") : ui("上移")} disabled={i === 0} onClick={() => move(i, -1)}>{horizontal ? "←" : "↑"}</button>
                    <button className="icon-btn small" title={horizontal ? ui("右移") : ui("下移")} disabled={i === events.length - 1} onClick={() => move(i, 1)}>{horizontal ? "→" : "↓"}</button>
                    <button className="icon-btn small" title={ui("编辑")} onClick={() => setEditing(e.id)}><I.edit size={12} /></button>
                    <button className="icon-btn small" title={ui("删除")} onClick={() => set(events.filter((x) => x.id !== e.id))}><I.trash size={12} /></button>
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
        {editable && (
          <button className="link-btn timeline-add w3-edit-only" onClick={add}><I.plus size={12} /> {ui("添加事件")}</button>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 词条 ----------

type Term = { id: string; term: string; definition: string };

export function GlossaryBlockView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const a = node.attrs as { title: string; terms: Term[] };
  const editable = useEditable(editor);
  const terms: Term[] = Array.isArray(a.terms) ? a.terms : [];
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!terms.length && editable && justInserted(editor, getPos, node.nodeSize)) {
      updateAttributes({ terms: [{ id: rid(), term: "", definition: "" }] });
      setEditing(true);
    }
  }, []);
  const set = (next: Term[]) => updateAttributes({ terms: next });
  const patch = (id: string, p: Partial<Term>) => set(terms.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const counts = useDocValue(editor, (doc) => {
    const out = new Map<string, number>();
    const list = terms.map((t) => t.term);
    doc.descendants((n) => {
      if (n.isTextblock) {
        if (!n.type.spec.code) for (const m of findTermMatches(inlineText(n), list)) out.set(m.term.toLowerCase(), (out.get(m.term.toLowerCase()) ?? 0) + 1);
        return false;
      }
      return !n.isAtom;
    });
    return out;
  }, [terms.map((t) => t.term).join("\u0000")]);
  const show = editing && editable;
  return (
    <NodeViewWrapper className={`glossary-block ${selected ? "selected" : ""}`} data-glossary-block="">
      <div className="glossary-card" contentEditable={false}>
        <div className="glossary-head">
          <I.glossary size={15} />
          {show ? (
            <input className="glossary-title" value={a.title} maxLength={40} placeholder={ui("词条")} onChange={(e) => updateAttributes({ title: e.target.value })} />
          ) : <span className="glossary-title">{a.title || ui("词条")}</span>}
          <span className="poll-tag">{terms.filter((t) => t.term.trim()).length} {ui("个词条")}</span>
          <span className="grow" />
          {editable && (
            <button className="btn small w3-edit-only" onClick={() => setEditing((v) => !v)}>{show ? ui("完成") : ui("编辑词条")}</button>
          )}
        </div>
        {show ? (
          <div className="glossary-edit">
            {terms.map((t) => (
              <div key={t.id} className="glossary-row">
                <input className="glossary-term-input" value={t.term} placeholder={ui("词条，如 OKR")} maxLength={40} onChange={(e) => patch(t.id, { term: e.target.value })} />
                <textarea rows={1} value={t.definition} placeholder={ui("释义")} maxLength={500} onChange={(e) => patch(t.id, { definition: e.target.value })} />
                <button className="icon-btn small" title={ui("删除词条")} onClick={() => set(terms.filter((x) => x.id !== t.id))}><I.close size={12} /></button>
              </div>
            ))}
            <button className="link-btn" onClick={() => set([...terms, { id: rid(), term: "", definition: "" }])}><I.plus size={12} /> {ui("添加词条")}</button>
          </div>
        ) : terms.filter((t) => t.term.trim()).length === 0 ? (
          <div className="muted small">{ui("还没有词条。添加后，正文中出现的词条会被标出，悬停可查看释义。")}</div>
        ) : (
          <dl className="glossary-list">
            {terms.filter((t) => t.term.trim()).map((t) => (
              <div key={t.id} className="glossary-item">
                <dt>{t.term}<span className="glossary-count" title={ui("正文中出现的次数")}>{counts.get(t.term.trim().toLowerCase()) ?? 0}</span></dt>
                <dd>{t.definition || <span className="muted">{ui("暂无释义")}</span>}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// 正文里标出词条，悬停显示释义。词条来自文档里所有词条块。
type GlossaryState = { decos: DecorationSet; defs: Map<string, { term: string; definition: string }> };
const glossaryKey = new PluginKey<GlossaryState>("glossaryTerms");

function buildGlossary(doc: PMNode): GlossaryState {
  const defs = new Map<string, { term: string; definition: string }>();
  doc.descendants((n) => {
    if (n.type.name === "glossaryBlock") {
      for (const t of (n.attrs.terms ?? []) as Term[]) {
        const term = String(t?.term ?? "").trim();
        if (term && !defs.has(term.toLowerCase())) defs.set(term.toLowerCase(), { term, definition: String(t.definition ?? "") });
      }
      return false;
    }
    return !n.isTextblock;
  });
  if (!defs.size) return { decos: DecorationSet.empty, defs };
  const list = [...defs.values()].map((d) => d.term);
  const decos: Decoration[] = [];
  doc.descendants((n, pos) => {
    if (n.isTextblock) {
      if (!n.type.spec.code) {
        for (const m of findTermMatches(inlineText(n), list)) {
          decos.push(Decoration.inline(pos + 1 + m.from, pos + 1 + m.to, { class: "glossary-term", "data-glossary": m.term }));
        }
      }
      return false;
    }
    return !n.isAtom;
  });
  return { decos: DecorationSet.create(doc, decos), defs };
}

export const GlossaryTerms = Extension.create({
  name: "glossaryTerms",
  addProseMirrorPlugins() {
    return [
      new Plugin<GlossaryState>({
        key: glossaryKey,
        state: {
          init: (_, state) => buildGlossary(state.doc),
          apply: (tr, old) => (tr.docChanged ? buildGlossary(tr.doc) : old),
        },
        props: {
          decorations: (state) => glossaryKey.getState(state)?.decos,
        },
        view: (view) => {
          const tip = document.createElement("div");
          tip.className = "glossary-tip";
          tip.hidden = true;
          document.body.appendChild(tip);
          let current: Element | null = null;
          const hide = () => {
            tip.hidden = true;
            current = null;
          };
          const over = (e: Event) => {
            const el = e.target instanceof Element ? e.target.closest(".glossary-term") : null;
            if (!el) return hide();
            if (el === current) return;
            const term = el.getAttribute("data-glossary") ?? "";
            const def = glossaryKey.getState(view.state)?.defs.get(term.toLowerCase());
            if (!def) return hide();
            current = el;
            const head = document.createElement("div");
            head.className = "glossary-tip-term";
            head.textContent = def.term;
            const body = document.createElement("div");
            body.className = "glossary-tip-def";
            body.textContent = def.definition || ui("暂无释义");
            tip.replaceChildren(head, body);
            tip.hidden = false;
            const r = el.getBoundingClientRect();
            const w = Math.min(320, window.innerWidth - 16);
            tip.style.maxWidth = `${w}px`;
            tip.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
            tip.style.top = `${r.bottom + 6}px`;
          };
          view.dom.addEventListener("mouseover", over);
          view.dom.addEventListener("mouseleave", hide);
          window.addEventListener("scroll", hide, true);
          return {
            destroy() {
              view.dom.removeEventListener("mouseover", over);
              view.dom.removeEventListener("mouseleave", hide);
              window.removeEventListener("scroll", hide, true);
              tip.remove();
            },
          };
        },
      }),
    ];
  },
});

// ---------- 飞书快译 ----------

function docIdOf(editor: Editor): string {
  const ext = editor.extensionManager.extensions.find((e) => e.name === "privateComments");
  return String((ext?.options as any)?.docId ?? new URLSearchParams(location.search).get("doc") ?? "");
}

export function TranslateBlockView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const a = node.attrs as { source: string; target: string; translation: string };
  const editable = useEditable(editor);
  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => {
    if (a.translation) setAsked(null);
  }, [a.translation]);
  const translate = () => {
    if (!a.source.trim()) return toast(ui("请先输入要翻译的内容"), "error");
    if (window.parent === window) return toast(ui("在 PAC 中打开文档后可用"));
    const docId = docIdOf(editor);
    const blockId = String(node.attrs["block-id"] ?? "");
    if (!docId || !blockId) return toast(ui("文档还没准备好，请稍后再试"), "error");
    const line = translateMarkdown({ source: a.source, target: a.target, translation: "<译文>" });
    const prompt =
      ui("请完成文档（id {0}）里「飞书快译」小组件的翻译，块 id 是 {1}。把它的原文翻译成{2}，保持原意、语气和换行，专有名词保留原文。", docId, blockId, ui(langName(a.target))) + "\n" +
      ui("先用 {0} 确认这个块当前的原文和 {1}，再用 {2}（{3}）把它替换成同一个小组件，Markdown 只有一行。", "doc.read", "expectedRevision", "block.update", "blockId " + blockId) + "\n" + line + "\n" +
      ui("只把 {0} 的值换成译文（按 JSON 字符串转义，换行写成 {1}），{2} 和 {3} 保持不变。写入时带上 {4}。", "translation", "\\n", "source", "target", "expectedRevision");
    const host = createPacAppBridge({ appId: "pac.docs" });
    try {
      host.askAgent({ target: docId, prompt });
      setAsked(a.source);
      toast(ui("已交给 Agent 翻译"));
    } finally {
      host.dispose();
    }
  };
  const copy = async () => {
    const ok = await copyText(a.translation);
    toast(ok ? ui("已复制译文") : ui("复制失败"), ok ? "ok" : "error");
  };
  const stale = asked !== null && asked === a.source && !a.translation;
  return (
    <NodeViewWrapper className={`translate-block ${selected ? "selected" : ""}`} data-translate-block="">
      <div className="translate-card" contentEditable={false}>
        <div className="translate-head">
          <I.translate size={15} />
          <span className="translate-name">{ui("快译")}</span>
          <span className="grow" />
          <span className="translate-lang">{ui("译为")}</span>
          {editable ? (
            <select value={a.target} onChange={(e) => updateAttributes({ target: e.target.value })}>
              {TRANSLATE_LANGS.map(([c, n]) => <option key={c} value={c}>{ui(n)}</option>)}
            </select>
          ) : <span className="translate-lang-name">{ui(langName(a.target))}</span>}
          {editable && (
            <button className="btn primary small w3-edit-only" onClick={translate}>{a.translation ? ui("重新翻译") : ui("翻译")}</button>
          )}
        </div>
        <div className="translate-panes">
          <div className="translate-pane">
            <div className="translate-label">{ui("原文")}</div>
            {editable ? (
              <textarea value={a.source} rows={Math.min(10, Math.max(3, a.source.split("\n").length))} placeholder={ui("输入或粘贴要翻译的内容")}
                onChange={(e) => updateAttributes({ source: e.target.value })} />
            ) : <div className="translate-text">{a.source || <span className="muted">{ui("（空）")}</span>}</div>}
          </div>
          <div className="translate-pane result">
            <div className="translate-label">
              {ui("译文 ·")} {ui(langName(a.target))}
              {a.translation && (
                <span className="translate-actions">
                  <button className="link-btn" onClick={copy}>{ui("复制")}</button>
                  {editable && <button className="link-btn w3-edit-only" onClick={() => updateAttributes({ translation: "" })}>{ui("清除")}</button>}
                </span>
              )}
            </div>
            {a.translation ? (
              <div className="translate-text">{a.translation}</div>
            ) : (
              <div className="translate-text muted">{stale ? ui("已交给 PAC Agent 翻译，完成后会自动显示在这里…") : ui("点击「翻译」，由 PAC Agent 翻译后填入")}</div>
            )}
          </div>
        </div>
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 批量设置格式 ----------

type Tri = "keep" | "on" | "off";

function SwatchRow({ value, onChange, colors, kind }: { value: string | undefined; onChange: (v: string | undefined) => void; colors: { name: string; value: string }[]; kind: "text" | "bg" }) {
  return (
    <div className="bf-swatches">
      <button className={`bf-chip ${value === undefined ? "on" : ""}`} onClick={() => onChange(undefined)}>{ui("不修改")}</button>
      <button className={`bf-chip ${value === "" ? "on" : ""}`} onClick={() => onChange("")}>{ui("清除")}</button>
      {colors.map((c) => (
        <button key={c.value} title={c.name} className={`bf-swatch ${value === c.value ? "on" : ""}`}
          style={kind === "text" ? { color: c.value } : { background: c.value }} onClick={() => onChange(c.value)}>
          {kind === "text" ? "A" : ""}
        </button>
      ))}
    </div>
  );
}

function TriSeg({ value, onChange, on, off }: { value: Tri; onChange: (v: Tri) => void; on: string; off: string }) {
  return (
    <span className="seg">
      <button className={value === "keep" ? "on" : ""} onClick={() => onChange("keep")}>{ui("不修改")}</button>
      <button className={value === "on" ? "on" : ""} onClick={() => onChange("on")}>{on}</button>
      <button className={value === "off" ? "on" : ""} onClick={() => onChange("off")}>{off}</button>
    </span>
  );
}

function BatchFormatDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [target, setTarget] = useState("h2");
  const [color, setColor] = useState<string | undefined>(undefined);
  const [bg, setBg] = useState<string | undefined>(undefined);
  const [bold, setBold] = useState<Tri>("keep");
  const [italic, setItalic] = useState<Tri>("keep");
  const [align, setAlign] = useState<string>("keep");
  const count = useMemo(() => batchTargets(editor.state.doc, target).length, [target]);
  const nothing = color === undefined && bg === undefined && bold === "keep" && italic === "keep" && align === "keep";
  const apply = () => {
    if (!editor.isEditable) return toast(ui("阅读模式下不能修改"), "error");
    const tr = editor.state.tr;
    const n = applyBatchFormat(tr, {
      target, color, bg,
      bold: bold === "keep" ? undefined : bold,
      italic: italic === "keep" ? undefined : italic,
      align: align === "keep" ? undefined : align,
    });
    if (tr.docChanged) editor.view.dispatch(tr);
    toast(n ? ui("已为 {0} 个{1}设置格式", n, BATCH_TARGETS.find(([k]) => k === target)?.[1] ?? ui("块")) : ui("没有可设置的内容"));
    onClose();
  };
  return (
    <Modal title={ui("批量设置格式")} onClose={onClose} width={520} className="bf-modal"
      footer={<><button className="btn" onClick={onClose}>{ui("取消")}</button><button className="btn primary" disabled={nothing || !count} onClick={apply}>{ui("应用")}</button></>}>
      <div className="bf-form">
        <div className="bf-row">
          <span className="bf-label">{ui("应用到")}</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {BATCH_TARGETS.map(([k, n]) => <option key={k} value={k}>{ui(n)}</option>)}
          </select>
          <span className="muted small">{ui("文档中共 {0} 个", count)}</span>
        </div>
        <div className="bf-row"><span className="bf-label">{ui("字体颜色")}</span><SwatchRow kind="text" value={color} onChange={setColor} colors={FONT_COLORS} /></div>
        <div className="bf-row"><span className="bf-label">{ui("背景颜色")}</span><SwatchRow kind="bg" value={bg} onChange={setBg} colors={BG_COLORS_LIGHT} /></div>
        <div className="bf-row"><span className="bf-label">{ui("加粗")}</span><TriSeg value={bold} onChange={setBold} on={ui("加粗")} off={ui("取消加粗")} /></div>
        <div className="bf-row"><span className="bf-label">{ui("斜体")}</span><TriSeg value={italic} onChange={setItalic} on={ui("斜体")} off={ui("取消斜体")} /></div>
        <div className="bf-row">
          <span className="bf-label">{ui("对齐")}</span>
          <span className="seg">
            {[["keep", ui("不修改")], ["left", ui("左对齐")], ["center", ui("居中")], ["right", ui("右对齐")], ["justify", ui("两端对齐")]].map(([k, n]) => (
              <button key={k} className={align === k ? "on" : ""} onClick={() => setAlign(k)}>{n}</button>
            ))}
          </span>
        </div>
        <div className="muted small">{ui("一次应用到所有选中类型的内容块，可用 {0} 撤销。行内代码不受影响。", navigator.platform.includes("Mac") ? "⌘Z" : "Ctrl+Z")}</div>
      </div>
    </Modal>
  );
}

export function openBatchFormat(editor: Editor) {
  mountModal((close) => <BatchFormatDialog editor={editor} onClose={close} />);
}

// ---------- 文字排版助手 ----------

const RULES = [...TYPESET_RULES, EMPTY_PARAS_RULE] as { key: string; label: string; example: string }[];

function TypesetDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const counts = useMemo(() => typesetScan(editor.state.doc) as Record<string, number>, []);
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(RULES.map((r) => [r.key, counts[r.key] > 0])));
  // 规则会相互影响（如改全角标点时顺带去掉了空格）：勾选的规则按实际依次应用的结果计数。
  const effective = useMemo(
    () => typesetApply(editor.state.tr, RULES.filter((r) => on[r.key]).map((r) => r.key)) as Record<string, number>,
    [on],
  );
  const shown = (k: string) => (on[k] ? effective[k] : counts[k]);
  const total = RULES.reduce((s, r) => s + (on[r.key] ? effective[r.key] : 0), 0);
  const apply = () => {
    if (!editor.isEditable) return toast(ui("阅读模式下不能修改"), "error");
    const tr = editor.state.tr;
    const done = typesetApply(tr, RULES.filter((r) => on[r.key]).map((r) => r.key)) as Record<string, number>;
    if (tr.docChanged) editor.view.dispatch(tr);
    const n = Object.values(done).reduce((s, v) => s + v, 0);
    toast(n ? ui("已修正 {0} 处", n) : ui("没有需要修正的地方"));
    onClose();
  };
  return (
    <Modal title={ui("文字排版助手")} onClose={onClose} width={500} className="ts-modal"
      footer={<><button className="btn" onClick={onClose}>{ui("取消")}</button><button className="btn primary" disabled={!total} onClick={apply}>{ui("一键修正")}{total ? " " + ui("{0} 处", total) : ""}</button></>}>
      <div className="ts-form">
        <div className="muted small">{ui("扫描全文，按中文排版规范修正。只改文字，保留原有格式；代码块和行内代码不受影响。")}</div>
        {RULES.map((r) => (
          <label key={r.key} className={`ts-rule ${counts[r.key] ? "" : "none"}`}>
            <input type="checkbox" checked={!!on[r.key]} disabled={!counts[r.key]} onChange={(e) => setOn({ ...on, [r.key]: e.target.checked })} />
            <span className="ts-rule-main">
              <span className="ts-rule-label">{ui(r.label)}</span>
              {r.example && <span className="ts-rule-example">{r.example}</span>}
            </span>
            <span className={`ts-count ${shown(r.key) ? "has" : ""}`}>{shown(r.key) ? ui("{0} 处", shown(r.key)) : ui("无")}</span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

export function openTypeset(editor: Editor) {
  mountModal((close) => <TypesetDialog editor={editor} onClose={close} />);
}

// ---------- 斜杠菜单条目 ----------

type Run = (fn: (e: Editor) => void) => (editor: Editor, range: Range) => void;

export function widgets3Items(run: Run): MenuItem[] {
  return [
    {
      title: ui("目录"),
      group: ui("小组件"),
      keywords: ["toc", "outline", "ml", "mulu", "mldh", "daohang", "目录导航", "大纲", "dagang"],
      icon: <I.toc />,
      sub: ui("根据标题自动生成，点击跳转"),
      command: run((e) => e.chain().insertContent({ type: "tocBlock" }).run()),
    },
    {
      title: ui("时间轴"),
      group: ui("小组件"),
      keywords: ["timeline", "sjz", "shijianzhou", "里程碑", "lcb", "milestone", "lichengbei"],
      icon: <I.timeline />,
      sub: ui("按时间展示事件和里程碑"),
      command: run((e) => e.chain().insertContent({ type: "timelineBlock" }).run()),
    },
    {
      title: ui("词条"),
      group: ui("小组件"),
      keywords: ["glossary", "term", "ct", "citiao", "词条助手", "ctzs", "术语", "shuyu", "名词解释"],
      icon: <I.glossary />,
      sub: ui("定义术语，正文中悬停查看释义"),
      command: run((e) => e.chain().insertContent({ type: "glossaryBlock" }).run()),
    },
    {
      title: ui("快译"),
      group: ui("小组件"),
      keywords: ["translate", "ky", "kuaiyi", "飞书快译", "fy", "fanyi", "翻译"],
      icon: <I.translate />,
      sub: ui("交给 PAC Agent 翻译成多种语言"),
      command: run((e) => e.chain().insertContent({ type: "translateBlock" }).run()),
    },
    {
      title: ui("批量设置格式"),
      group: ui("小组件"),
      keywords: ["batch", "format", "plszgs", "piliang", "geshi", "格式", "格式刷"],
      icon: <I.batchFormat />,
      sub: ui("统一设置所有同类内容块的格式"),
      command: run((e) => openBatchFormat(e)),
    },
    {
      title: ui("排版助手"),
      group: ui("小组件"),
      keywords: ["typeset", "pangu", "pbzs", "paiban", "文字排版助手", "文字排版", "空格", "标点", "biaodian"],
      icon: <I.typeset />,
      sub: ui("中英文空格、全角标点、多余空行"),
      command: run((e) => openTypeset(e)),
    },
  ];
}
